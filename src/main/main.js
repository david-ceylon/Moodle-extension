'use strict';
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const { Readable } = require('stream');
const { pipeline } = require('stream/promises');
const { app, BrowserWindow, ipcMain, shell, dialog, Notification, safeStorage, nativeTheme, clipboard, net, powerMonitor } = require('electron');

const { Store } = require('./store');
const { MoodleClient, MoodleError, findSite, isAuthError, stripToken, safeName, planFiles } = require('./moodle-client');
const { loginWithBrowser, openMoodlePage, clearAllSessionData } = require('./auth');
const { fetchEverything, applySync, mapLimit, followed, settingsForSite, filterForNotification, buildNotifications, dueReminders, DEFAULT_NOTIFY } = require('./sync');
const { createDemoClient } = require('./demo');
const QRCode = require('qrcode');

const DEMO_FLAG = process.argv.includes('--demo');
// Permet d'isoler les données (tests, plusieurs comptes) : MOODLEPLUS_USER_DATA=/chemin npm start
if (process.env.MOODLEPLUS_USER_DATA) app.setPath('userData', process.env.MOODLEPLUS_USER_DATA);
// Adresse de la web-app téléphone (publiée par GitHub Pages, voir .github/workflows/web.yml)
const DEFAULT_WEB_APP_URL = 'https://david-ceylon.github.io/Moodle-extension/';
const DEFAULT_SETTINGS = { autoSyncMinutes: 30, notifications: true, theme: 'system', webAppUrl: DEFAULT_WEB_APP_URL, ...DEFAULT_NOTIFY };
const DEMO_ACCOUNT = { demo: true, siteUrl: 'https://moodle.demo-universite.fr', siteName: 'Moodle — Université de Démonstration' };
const SYNC_KEYS = ['data', 'snapshot', 'feed', 'lastSync', 'sentReminders'];
const DAY = 86400;

const TEXTS = {
  fr: { demoTitle: 'Mode démonstration', demoText: 'Les fichiers de la démo ne sont pas réels. Connectez-vous à votre Moodle pour ouvrir et télécharger vos vrais documents.', saveHere: 'Enregistrer ici' },
  en: { demoTitle: 'Demo mode', demoText: 'Demo files aren’t real. Sign in to your Moodle to open and download your actual documents.', saveHere: 'Save here' },
  he: { demoTitle: 'מצב הדגמה', demoText: 'הקבצים בהדגמה אינם אמיתיים. התחברו ל-Moodle שלכם כדי לפתוח ולהוריד את המסמכים האמיתיים.', saveHere: 'שמירה כאן' },
};
const say = (k) => (TEXTS[lang()] || TEXTS.fr)[k];

let mainWindow = null;
let store = null;
let client = null;
let current = null; // synchronisation en cours : { client, promise }
let syncError = null; // message de la dernière synchronisation ratée
let expiredShown = false; // l'écran « session expirée » a déjà été montré
let pendingRoute = null; // écran à afficher dès que la fenêtre est prête (clic sur une notification)
let autoSyncTimer = null;
let lastAutologin = 0;

/** Réseau de Chromium (et non de Node) : il suit le proxy et les certificats installés sur l'ordinateur, comme la fenêtre de connexion. */
const netFetch = (url, opts) => net.fetch(url, { credentials: 'omit', cache: 'no-store', ...opts });

// ---------------------------------------------------------------------------
// État
// ---------------------------------------------------------------------------

function account() {
  return store.get('account', null);
}

function settings() {
  return { ...DEFAULT_SETTINGS, ...store.get('settings', {}) };
}

/** Langue choisie dans les réglages, sinon celle du système (hébreu, sinon français). */
function lang() {
  const l = store && settings().lang;
  if (l) return l;
  return /^(he|iw)/.test(app.getLocale()) ? 'he' : 'fr';
}

function publicState() {
  const acc = account();
  const data = store.get('data', null);
  const user = data?.site?.user;
  return {
    platform: 'desktop',
    loggedIn: !!acc,
    demo: !!acc?.demo,
    account: acc ? { siteUrl: acc.siteUrl, siteName: acc.siteName } : null,
    // Le jeton n'est pas enregistré avec les données : on ne l'ajoute que pour afficher la photo
    data: user?.picture && client ? { ...data, site: { ...data.site, user: { ...user, picture: client.fileUrl(user.picture) } } } : data,
    feed: store.get('feed', []),
    lastSync: store.get('lastSync', 0),
    settings: settings(),
    syncing: !!current,
    syncError,
    version: app.getVersion(),
  };
}

function send(channel, payload) {
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send(channel, payload);
}

function buildClient() {
  const acc = account();
  if (!acc) return null;
  if (acc.demo) return createDemoClient();
  const token = store.getSecret('token');
  // Jeton illisible (trousseau du système réinitialisé…) : un client sans jeton mènera à l'écran « reconnectez-vous »
  return new MoodleClient(acc.siteUrl, token || '', netFetch);
}

// ---------------------------------------------------------------------------
// Synchronisation
// ---------------------------------------------------------------------------

/**
 * Lance une synchronisation (ou rejoint celle qui est en cours). Rejette en cas d'échec.
 * `manual` : demandée par l'utilisateur → tous les cours sont vérifiés, même ceux terminés depuis longtemps.
 */
function runSync({ manual = false } = {}) {
  if (!client) client = buildClient();
  if (!client) return Promise.reject(new Error('[notLoggedIn] Non connecté'));
  if (current && current.client === client) return current.promise;
  const mine = { client };
  current = mine;
  mine.promise = syncWith(mine.client, manual).then(
    (r) => { syncError = null; expiredShown = false; return r; },
    (e) => {
      if (mine.client !== client) throw Object.assign(new Error('[cancelled] Compte modifié pendant la synchronisation'), { code: 'cancelled' });
      syncError = e.message;
      if (isAuthError(e) && (manual || !expiredShown)) {
        expiredShown = true;
        send('auth:expired', {});
      }
      throw e;
    },
  ).finally(() => {
    if (current !== mine) return; // une autre synchronisation (autre compte) a pris le relais
    current = null;
    send('sync:progress', null);
    send('state', publicState());
  });
  return mine.promise;
}
/** Synchronisation automatique : un échec n'est pas signalé (l'affichage garde les données précédentes). */
const autoSync = () => runSync().catch(() => {});

async function syncWith(c, manual) {
  send('sync:progress', { step: 'start', ratio: 0 });
  const now = Math.floor(Date.now() / 1000);
  if (c.demo && store.get('lastSync', 0)) c.publishSomething();
  const data = await fetchEverything(c, {
    now,
    prev: store.get('data', null),
    snapshot: store.get('snapshot', null),
    dormantMaxAge: manual ? 3600 : DAY,
    onProgress: (step, ratio, detail) => { if (c === client) send('sync:progress', { step, ratio, detail }); },
  });
  if (c !== client) throw new Error('[cancelled]'); // déconnexion ou changement de compte entre-temps
  const before = { data: store.get('data', null), snapshot: store.get('snapshot', null), feed: store.get('feed', []), lastSync: store.get('lastSync', 0) };
  const r = applySync(data, before, now);
  store.assign({
    data, snapshot: r.snapshot, feed: r.feed, lastSync: now,
    account: { ...account(), siteName: data.site.name || account().siteName },
    ...(r.otherUser ? { sentReminders: {} } : {}),
  });
  if (!r.first && r.newItems.length) notifyNewItems(r.newItems, data);
  checkReminders();
  return { newItems: r.newItems.length };
}

// Sans référence, une notification peut être détruite avant qu'on clique dessus
const shownNotifications = new Set();
function showNotification(title, body, view) {
  const n = new Notification({ title, body: body || '', silent: false });
  const forget = () => shownNotifications.delete(n);
  shownNotifications.add(n);
  n.on('click', () => { forget(); showWindow({ view }); });
  n.on('close', forget);
  n.on('failed', forget);
  n.show();
}

function notifyNewItems(items, data) {
  const s = settings();
  if (!s.notifications || !Notification.isSupported()) return;
  const wanted = filterForNotification(items, s);
  for (const n of buildNotifications(wanted, data, 3, lang())) showNotification(n.title, n.largeBody || n.body, 'feed');
}

/** Rappels d'échéance (moins de 24 h, puis moins de 2 h) — vérifiés après chaque synchro et toutes les 10 min. */
function checkReminders() {
  const s = settings();
  const data = store.get('data', null);
  if (!data || !s.notifications || !s.notifyReminders || !Notification.isSupported()) return;
  const sent = store.get('sentReminders', {});
  const r = dueReminders(followed(data.deadlines, s), sent, Math.floor(Date.now() / 1000), data, lang());
  if (JSON.stringify(r.sent) !== JSON.stringify(sent)) store.set('sentReminders', r.sent);
  for (const n of r.reminders) showNotification(n.title, n.body, 'deadlines');
}

function scheduleAutoSync() {
  clearInterval(autoSyncTimer);
  const minutes = settings().autoSyncMinutes;
  if (!minutes || !account()) return;
  autoSyncTimer = setInterval(autoSync, minutes * 60 * 1000);
}

/** Au démarrage et au réveil de l'ordinateur : synchronise si les données datent (sauf si l'utilisateur a désactivé la synchro automatique). */
function syncIfStale(maxAgeSeconds) {
  if (!account()) return;
  if (store.get('data', null) && !settings().autoSyncMinutes) return;
  if (Date.now() / 1000 - store.get('lastSync', 0) >= maxAgeSeconds) autoSync();
}

// ---------------------------------------------------------------------------
// Fichiers
// ---------------------------------------------------------------------------

const downloads = new Map(); // téléchargements en cours : un double-clic ne télécharge pas deux fois

function download(url, dest) {
  if (!downloads.has(dest)) downloads.set(dest, downloadTo(url, dest).finally(() => downloads.delete(dest)));
  return downloads.get(dest);
}

async function downloadTo(url, dest) {
  const c = client;
  const ctrl = new AbortController();
  let timer;
  const alive = () => { clearTimeout(timer); timer = setTimeout(() => ctrl.abort(), 60000); }; // 60 s sans rien recevoir → on abandonne
  const part = `${dest}.${process.pid}.part`; // jamais de fichier à moitié écrit sous le vrai nom
  try {
    alive();
    let res;
    try {
      res = await netFetch(c && !c.demo ? c.fileUrl(url, { download: true }) : url, { signal: ctrl.signal });
    } catch (e) {
      throw new Error(ctrl.signal.aborted ? '[timeout] Pas de réponse' : `[unreachable] ${e.message}`);
    }
    const isJson = /json/i.test(res.headers.get('content-type') || '');
    if (!res.ok || (isJson && Number(res.headers.get('content-length') || 0) < 5000)) {
      const body = Buffer.from(await res.arrayBuffer());
      // Jeton refusé, fichier supprimé… : Moodle renvoie une erreur en JSON à la place du fichier
      let j = null;
      try { j = JSON.parse(body.toString('utf8')); } catch { /* ce n'est pas une erreur Moodle */ }
      if (j && j.errorcode) throw new MoodleError(`[fileRefused] ${j.error || j.errorcode}`, j.errorcode);
      if (!res.ok) throw new Error(`[fileRefused] HTTP ${res.status}`);
      await fs.promises.mkdir(path.dirname(dest), { recursive: true });
      await fs.promises.writeFile(part, body);
    } else {
      await fs.promises.mkdir(path.dirname(dest), { recursive: true });
      await pipeline(
        Readable.fromWeb(res.body),
        async function* (source) { for await (const chunk of source) { alive(); yield chunk; } },
        fs.createWriteStream(part),
      );
    }
    await fs.promises.rename(part, dest);
    return dest;
  } catch (e) {
    fs.promises.rm(part, { force: true }).catch(() => {});
    if (isAuthError(e)) send('auth:expired', {});
    throw ctrl.signal.aborted ? new Error('[timeout] Pas de réponse') : e;
  } finally {
    clearTimeout(timer);
  }
}

/** Fichiers ouverts depuis l'appli. */
const openedDir = () => path.join(app.getPath('userData'), 'fichiers');

/**
 * Emplacement du fichier ouvert : change quand l'enseignant remplace le fichier, sinon on rouvrirait l'ancienne version.
 * Date inconnue (lien trouvé dans un texte) : une copie par jour.
 */
function cachePathFor(url, name, time) {
  const version = time || `jour ${Math.floor(Date.now() / 1000 / DAY)}`;
  const hash = crypto.createHash('sha1').update(`${stripToken(url)}@${version}`).digest('hex').slice(0, 12);
  return path.join(openedDir(), hash, safeName(name));
}

/**
 * Ne remplace jamais un fichier déjà présent (un énoncé a pu être complété sur place) :
 * même taille → déjà téléchargé (renvoie null), sinon « nom (2).pdf ».
 */
function freePath(dest, size, taken) {
  const { dir, name, ext } = path.parse(dest);
  for (let n = 1; ; n++) {
    const p = n === 1 ? dest : path.join(dir, `${name} (${n})${ext}`);
    let found = null;
    try { found = fs.statSync(p); } catch { /* libre */ }
    if (found && size && found.size === size) return null;
    if (!found && !taken.has(p)) { taken.add(p); return p; }
  }
}

// Fichiers que le système EXÉCUTERAIT au lieu de les afficher : on montre où ils sont, sans les lancer
const RUNNABLE = /\.(exe|msi|msix|appx|bat|cmd|com|scr|pif|ps1|vbs|vbe|js|jse|wsf|wsh|hta|lnk|url|reg|jar|app|command|sh|bash|zsh|desktop|run|appimage|deb|rpm|dmg|pkg|py|pyw|pl|rb)$/i;

function demoFileNotice() {
  dialog.showMessageBox(mainWindow, { type: 'info', message: say('demoTitle'), detail: say('demoText') });
}

/** N'ouvre que des pages web et des adresses e-mail : un lien de cours ne doit jamais pouvoir lancer un programme (file:, smb:…). */
async function openExternal(url) {
  let u;
  try { u = new URL(url); } catch { throw new Error('[badLink] Lien invalide'); }
  if (!['http:', 'https:', 'mailto:'].includes(u.protocol)) throw new Error('[badLink] Lien non pris en charge');
  await shell.openExternal(u.toString());
}

// ---------------------------------------------------------------------------
// IPC (appelé depuis l'interface)
// ---------------------------------------------------------------------------

function registerIpc() {
  ipcMain.handle('state:get', () => {
    const route = pendingRoute;
    pendingRoute = null;
    return { ...publicState(), route };
  });

  ipcMain.handle('auth:checkSite', (_e, input) => findSite(input, netFetch));

  ipcMain.handle('auth:login', async (_e, { siteUrl, siteName, launchUrl }) => {
    const result = await loginWithBrowser({ siteUrl, launchUrl, parent: mainWindow });
    const prev = account();
    const next = new MoodleClient(siteUrl, result.token, netFetch);
    let keep = !!prev && !prev.demo && prev.siteUrl === siteUrl;
    if (keep && store.get('data')) {
      // Reconnexion : si c'est quelqu'un d'autre, ne pas lui montrer les données du compte précédent
      const info = await next.tryCall('core_webservice_get_site_info', {}, null).catch(() => null);
      keep = !info || info.userid === store.get('data').site?.user?.id;
    }
    if (!keep) store.delete(...SYNC_KEYS);
    store.setSecret('token', result.token);
    if (result.privateToken) store.setSecret('privateToken', result.privateToken); else store.delete('privateToken');
    store.assign({ account: { siteUrl, siteName, launchUrl }, settings: settingsForSite(store.get('settings'), siteUrl) });
    client = next;
    syncError = null;
    expiredShown = false;
    scheduleAutoSync();
    runSync({ manual: true }).catch(() => {}); // l'interface s'affiche tout de suite et suit la progression
    return publicState();
  });

  ipcMain.handle('demo:start', async () => {
    store.delete(...SYNC_KEYS, 'token', 'privateToken');
    store.assign({ account: DEMO_ACCOUNT, settings: settingsForSite(store.get('settings'), DEMO_ACCOUNT.siteUrl) });
    client = createDemoClient();
    syncError = null;
    scheduleAutoSync();
    await runSync();
    return publicState();
  });

  ipcMain.handle('auth:logout', async (_e, { forgetDevice } = {}) => {
    client = null; // une synchronisation en cours sera ignorée
    current = null;
    syncError = null;
    clearInterval(autoSyncTimer);
    store.delete(...SYNC_KEYS, 'token', 'privateToken', 'account');
    send('sync:progress', null);
    if (forgetDevice) {
      await fs.promises.rm(openedDir(), { recursive: true, force: true }).catch(() => {}); // un fichier encore ouvert peut être verrouillé
      await clearAllSessionData();
    }
    return publicState();
  });

  ipcMain.handle('sync:run', async () => {
    const r = await runSync({ manual: true });
    return { ...r, state: publicState() };
  });

  const updateFeed = (fn) => {
    const feed = store.get('feed', []).map(fn);
    store.set('feed', feed);
    return feed;
  };
  ipcMain.handle('feed:markRead', (_e, ids) => {
    const all = ids === 'all';
    const set = new Set(all ? [] : ids);
    return updateFeed((i) => (all || set.has(i.id) ? { ...i, read: true } : i));
  });
  ipcMain.handle('feed:markUnread', (_e, id) => updateFeed((i) => (i.id === id ? { ...i, read: false } : i)));

  ipcMain.handle('file:open', async (_e, { url, name, time }) => {
    if (account()?.demo) return demoFileNotice();
    if (!client?.isSiteFile(url)) return openExternal(url);
    const dest = cachePathFor(url, name, time);
    if (!fs.existsSync(dest)) await download(url, dest);
    if (RUNNABLE.test(dest)) return shell.showItemInFolder(dest);
    if (await shell.openPath(dest)) shell.showItemInFolder(dest); // aucune application pour ce type de fichier
  });

  ipcMain.handle('file:save', async (_e, { url, name }) => {
    if (account()?.demo) return demoFileNotice();
    const { canceled, filePath } = await dialog.showSaveDialog(mainWindow, { defaultPath: path.join(app.getPath('downloads'), safeName(name)) });
    if (canceled || !filePath) return null;
    await download(url, filePath);
    shell.showItemInFolder(filePath);
    return filePath;
  });

  /** Enregistre plusieurs fichiers dans un dossier. Un fichier en échec n'arrête pas les autres. */
  ipcMain.handle('files:saveMany', async (_e, { files, folderName }) => {
    if (account()?.demo) return demoFileNotice();
    const { canceled, filePaths } = await dialog.showOpenDialog(mainWindow, { properties: ['openDirectory', 'createDirectory'], defaultPath: app.getPath('downloads'), buttonLabel: say('saveHere') });
    if (canceled || !filePaths[0]) return null;
    const dir = path.join(filePaths[0], safeName(folderName, 'Moodle'));
    const list = planFiles(files.filter((f) => client?.isSiteFile(f.url)));
    const taken = new Set();
    const jobs = list.map((f) => ({ url: f.url, dest: freePath(path.join(dir, ...f.path.split('/')), f.size, taken) })).filter((j) => j.dest);
    let failed = 0;
    let lastError = null;
    await mapLimit(jobs, 4, async (j) => {
      try {
        await download(j.url, j.dest);
      } catch (e) {
        failed++;
        lastError = e;
      }
    });
    if (failed && failed === list.length) throw lastError;
    shell.openPath(dir);
    return { saved: list.length - failed, failed };
  });

  ipcMain.handle('moodle:open', async (_e, url) => {
    if (!url) return;
    if (account()?.demo) return demoFileNotice();
    const sameSite = (() => { try { return new URL(url).host === new URL(account().siteUrl).host; } catch { return false; } })();
    if (!sameSite) return openExternal(url);
    let target = url;
    const privateToken = store.getSecret('privateToken');
    // Connexion automatique (comme l'appli officielle), limitée par Moodle à 1 fois / 6 min.
    if (privateToken && client && Date.now() - lastAutologin > 6 * 60 * 1000) {
      try {
        // Moodle lent : on n'attend pas plus de 8 s, la page s'ouvrira sans connexion automatique
        const r = await Promise.race([client.call('tool_mobile_get_autologin_key', { privatetoken: privateToken }), new Promise((done) => { setTimeout(done, 8000, null); })]);
        const info = store.get('data')?.site?.user;
        if (r?.key && info?.id) {
          const u = new URL(r.autologinurl);
          u.searchParams.set('userid', info.id);
          u.searchParams.set('key', r.key);
          u.searchParams.set('urltogo', url);
          target = u.toString();
          lastAutologin = Date.now();
        }
      } catch { /* on ouvre simplement l'URL */ }
    }
    openMoodlePage(target, openExternal);
  });

  ipcMain.handle('clipboard:write', (_e, text) => clipboard.writeText(String(text)));
  // Moodle token for the owner's own MCP server (Claude connector)
  ipcMain.handle('token:export', () => {
    const acc = account();
    const token = store.getSecret('token');
    if (!acc || acc.demo || !token) throw new Error('[notLoggedIn] Non connecté');
    return { siteUrl: acc.siteUrl, token };
  });
  ipcMain.handle('external:open', (_e, url) => openExternal(url));

  // Jumelage du téléphone : lien (et QR code) contenant l'adresse du site et le jeton.
  // Le jeton est après le « # » : il n'est jamais envoyé au serveur qui héberge la web-app.
  ipcMain.handle('phone:pairing', async () => {
    const acc = account();
    if (!acc || acc.demo) throw new Error('[pairingFirst] Connectez-vous d\'abord à votre Moodle (le jumelage n\'est pas disponible en démo).');
    const token = store.getSecret('token');
    if (!token) throw new Error('[notLoggedIn] Jeton introuvable, reconnectez-vous.');
    const payload = Buffer.from(JSON.stringify({ s: acc.siteUrl, n: acc.siteName, t: token })).toString('base64url');
    let base = settings().webAppUrl;
    if (!/^https?:\/\/\S+$/i.test(base || '')) base = DEFAULT_WEB_APP_URL;
    const link = `${base.replace(/#.*$/, '')}#pair=${payload}`;
    const qr = await QRCode.toDataURL(link, { margin: 1, width: 320, errorCorrectionLevel: 'M' });
    return { link, qr };
  });

  ipcMain.handle('settings:set', (_e, patch) => {
    store.set('settings', { ...store.get('settings', {}), ...patch });
    if (patch.theme) nativeTheme.themeSource = patch.theme;
    if ('autoSyncMinutes' in patch) scheduleAutoSync();
    return settings();
  });
}

// ---------------------------------------------------------------------------
// Fenêtre principale
// ---------------------------------------------------------------------------

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1320,
    height: 860,
    minWidth: 900,
    minHeight: 600,
    title: 'Moodle+',
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#0f1115' : '#f5f6fa',
    titleBarStyle: process.platform === 'darwin' ? 'hiddenInset' : 'default',
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, '..', 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  mainWindow.loadFile(path.join(__dirname, '..', 'renderer', 'index.html'));
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    openExternal(url).catch(() => {});
    return { action: 'deny' };
  });
  // Un fichier ou un lien déposé sur la fenêtre ne doit pas remplacer l'interface
  mainWindow.webContents.on('will-navigate', (e) => e.preventDefault());
  mainWindow.on('closed', () => (mainWindow = null));
}

/** Ramène la fenêtre au premier plan (en la recréant si besoin) et y affiche un écran. */
function showWindow(route) {
  if (!mainWindow) {
    pendingRoute = route || null; // lu par l'interface au chargement (state:get)
    return createWindow();
  }
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
  if (route) send('navigate', route);
}

// Une seule instance à la fois : deux appli ouvertes écraseraient les données l'une de l'autre
if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => { if (app.isReady()) showWindow(); });

  app.whenReady().then(() => {
    if (process.platform === 'win32') app.setAppUserModelId('fr.moodleplus.app'); // nécessaire aux notifications de Windows
    const canEncrypt = safeStorage.isEncryptionAvailable();
    store = new Store(app.getPath('userData'), canEncrypt
      ? { encrypt: (s) => safeStorage.encryptString(s).toString('base64'), decrypt: (s) => safeStorage.decryptString(Buffer.from(s, 'base64')) }
      : {});
    nativeTheme.themeSource = settings().theme;
    registerIpc();

    if (DEMO_FLAG && !account()) store.set('account', DEMO_ACCOUNT);
    client = buildClient();
    createWindow();
    scheduleAutoSync();
    setInterval(() => { try { checkReminders(); } catch { /* données absentes */ } }, 10 * 60 * 1000);

    // Synchro au démarrage (en arrière-plan) si on est déjà connecté
    if (client) mainWindow.webContents.once('did-finish-load', () => syncIfStale(60));
    // Au réveil de l'ordinateur : laisse le temps au Wi-Fi de revenir
    powerMonitor.on('resume', () => setTimeout(() => syncIfStale(10 * 60), 15000));

    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) createWindow();
    });
  });

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit();
  });
}
