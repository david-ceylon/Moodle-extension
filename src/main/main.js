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
const { createDemoClient, DEMO_ACCOUNT } = require('./demo');
const QRCode = require('qrcode');

const DEMO_FLAG = process.argv.includes('--demo');
// Keeps the data apart (tests, several accounts): MOODLEPLUS_USER_DATA=/path npm start
if (process.env.MOODLEPLUS_USER_DATA) app.setPath('userData', process.env.MOODLEPLUS_USER_DATA);
// Address of the phone web app (published by GitHub Pages, see .github/workflows/web.yml)
const DEFAULT_WEB_APP_URL = 'https://david-ceylon.github.io/Moodle-extension/';
const DEFAULT_SETTINGS = { autoSyncMinutes: 30, notifications: true, theme: 'system', webAppUrl: DEFAULT_WEB_APP_URL, ...DEFAULT_NOTIFY };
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
let current = null; // sync in progress: { client, promise }
let syncError = null; // message of the last failed sync
let expiredShown = false; // the "session expired" screen has already been shown
let pendingRoute = null; // screen to show as soon as the window is ready (click on a notification)
let autoSyncTimer = null;
let lastAutologin = 0;

/** Chromium's network (not Node's): it follows the proxy and certificates installed on the computer, like the sign-in window. */
const netFetch = (url, opts) => net.fetch(url, { credentials: 'omit', cache: 'no-store', ...opts });

// ---------------------------------------------------------------------------
// State
// ---------------------------------------------------------------------------

function account() {
  return store.get('account', null);
}

function settings() {
  return { ...DEFAULT_SETTINGS, ...store.get('settings', {}) };
}

/** Language chosen in the settings, otherwise the system's (Hebrew, otherwise French). */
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
    // The token isn't saved with the data: it is only added to show the picture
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
  // Unreadable token (system keychain reset…): a client without a token will lead to the "sign in again" screen
  return new MoodleClient(acc.siteUrl, token || '', netFetch);
}

// ---------------------------------------------------------------------------
// Sync
// ---------------------------------------------------------------------------

/**
 * Starts a sync (or joins the one in progress). Rejects on failure.
 * `manual`: asked for by the user → all courses are checked, even those that ended long ago.
 */
function runSync({ manual = false } = {}) {
  if (!client) client = buildClient();
  if (!client) return Promise.reject(new Error('[notLoggedIn] Not signed in'));
  if (current && current.client === client) return current.promise;
  const mine = { client };
  current = mine;
  mine.promise = syncWith(mine.client, manual).then(
    (r) => { syncError = null; expiredShown = false; return r; },
    (e) => {
      if (mine.client !== client) throw Object.assign(new Error('[cancelled] Account changed during the sync'), { code: 'cancelled' });
      syncError = e.message;
      if (isAuthError(e) && (manual || !expiredShown)) {
        expiredShown = true;
        send('auth:expired', {});
      }
      throw e;
    },
  ).finally(() => {
    if (current !== mine) return; // another sync (another account) has taken over
    current = null;
    send('sync:progress', null);
    send('state', publicState());
  });
  return mine.promise;
}
/** Automatic sync: a failure isn't reported (the previous data stays on screen). */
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
  if (c !== client) throw new Error('[cancelled]'); // signed out or account changed in the meantime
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

// Without a reference, a notification can be destroyed before it is clicked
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

/** Deadline reminders — checked after each sync and every 10 min. */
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

/** When the computer starts or wakes up: syncs if the data is old (unless the user turned automatic sync off). */
function syncIfStale(maxAgeSeconds) {
  if (!account()) return;
  if (store.get('data', null) && !settings().autoSyncMinutes) return;
  if (Date.now() / 1000 - store.get('lastSync', 0) >= maxAgeSeconds) autoSync();
}

// ---------------------------------------------------------------------------
// Files
// ---------------------------------------------------------------------------

const downloads = new Map(); // downloads in progress: a double click doesn't download twice

function download(url, dest) {
  if (!downloads.has(dest)) downloads.set(dest, downloadTo(url, dest).finally(() => downloads.delete(dest)));
  return downloads.get(dest);
}

async function downloadTo(url, dest) {
  const c = client;
  const ctrl = new AbortController();
  let timer;
  const alive = () => { clearTimeout(timer); timer = setTimeout(() => ctrl.abort(), 60000); }; // 60 s without receiving anything → give up
  const part = `${dest}.${process.pid}.part`; // never a half-written file under the real name
  try {
    alive();
    let res;
    try {
      res = await netFetch(c && !c.demo ? c.fileUrl(url, { download: true }) : url, { signal: ctrl.signal });
    } catch (e) {
      throw new Error(ctrl.signal.aborted ? '[timeout] No answer' : `[unreachable] ${e.message}`);
    }
    const isJson = /json/i.test(res.headers.get('content-type') || '');
    if (!res.ok || (isJson && Number(res.headers.get('content-length') || 0) < 5000)) {
      const body = Buffer.from(await res.arrayBuffer());
      // Token refused, file deleted…: Moodle returns a JSON error instead of the file
      let j = null;
      try { j = JSON.parse(body.toString('utf8')); } catch { /* not a Moodle error */ }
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
    throw ctrl.signal.aborted ? new Error('[timeout] No answer') : e;
  } finally {
    clearTimeout(timer);
  }
}

/** Files opened from the app. The folder keeps its historical name: "Forget this device" must also delete the files of older versions. */
const openedDir = () => path.join(app.getPath('userData'), 'fichiers');

/**
 * Location of an opened file: changes when the teacher replaces the file, otherwise the old version would be opened again.
 * Unknown date (link found in a text): one copy per day.
 */
function cachePathFor(url, name, time) {
  const version = time || `day ${Math.floor(Date.now() / 1000 / DAY)}`;
  const hash = crypto.createHash('sha1').update(`${stripToken(url)}@${version}`).digest('hex').slice(0, 12);
  return path.join(openedDir(), hash, safeName(name));
}

/**
 * Never replaces a file that is already there (an assignment sheet may have been filled in on the spot):
 * same size → already downloaded (returns null), otherwise "name (2).pdf".
 */
function freePath(dest, size, taken) {
  const { dir, name, ext } = path.parse(dest);
  for (let n = 1; ; n++) {
    const p = n === 1 ? dest : path.join(dir, `${name} (${n})${ext}`);
    let found = null;
    try { found = fs.statSync(p); } catch { /* free */ }
    if (found && size && found.size === size) return null;
    if (!found && !taken.has(p)) { taken.add(p); return p; }
  }
}

// Files the system would RUN instead of showing them: show where they are, without launching them
const RUNNABLE = /\.(exe|msi|msix|appx|bat|cmd|com|scr|pif|ps1|vbs|vbe|js|jse|wsf|wsh|hta|lnk|url|reg|jar|app|command|sh|bash|zsh|desktop|run|appimage|deb|rpm|dmg|pkg|py|pyw|pl|rb)$/i;

function demoFileNotice() {
  dialog.showMessageBox(mainWindow, { type: 'info', message: say('demoTitle'), detail: say('demoText') });
}

/** Only opens web pages and e-mail addresses: a course link must never be able to launch a program (file:, smb:…). */
async function openExternal(url) {
  let u;
  try { u = new URL(url); } catch { throw new Error('[badLink] Invalid link'); }
  if (!['http:', 'https:', 'mailto:'].includes(u.protocol)) throw new Error('[badLink] Link not supported');
  await shell.openExternal(u.toString());
}

// ---------------------------------------------------------------------------
// IPC (called from the interface)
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
      // Signing in again: if it is someone else, don't show them the previous account's data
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
    runSync({ manual: true }).catch(() => {}); // the interface shows up at once and follows the progress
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
    client = null; // a sync in progress will be ignored
    current = null;
    syncError = null;
    clearInterval(autoSyncTimer);
    store.delete(...SYNC_KEYS, 'token', 'privateToken', 'account');
    send('sync:progress', null);
    if (forgetDevice) {
      await fs.promises.rm(openedDir(), { recursive: true, force: true }).catch(() => {}); // a file that is still open may be locked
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
    if (await shell.openPath(dest)) shell.showItemInFolder(dest); // no application for this kind of file
  });

  ipcMain.handle('file:save', async (_e, { url, name }) => {
    if (account()?.demo) return demoFileNotice();
    const { canceled, filePath } = await dialog.showSaveDialog(mainWindow, { defaultPath: path.join(app.getPath('downloads'), safeName(name)) });
    if (canceled || !filePath) return null;
    await download(url, filePath);
    shell.showItemInFolder(filePath);
    return filePath;
  });

  /** Saves several files in a folder. A file that fails doesn't stop the others. */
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
    // Automatic login (like the official app), limited by Moodle to once every 6 min.
    if (privateToken && client && Date.now() - lastAutologin > 6 * 60 * 1000) {
      try {
        // Slow Moodle: don't wait more than 8 s, the page will open without automatic login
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
      } catch { /* simply open the URL */ }
    }
    openMoodlePage(target, openExternal);
  });

  ipcMain.handle('clipboard:write', (_e, text) => clipboard.writeText(String(text)));
  // Moodle token for the owner's own MCP server (Claude connector)
  ipcMain.handle('token:export', () => {
    const acc = account();
    const token = store.getSecret('token');
    if (!acc || acc.demo || !token) throw new Error('[notLoggedIn] Not signed in');
    return { siteUrl: acc.siteUrl, token };
  });
  ipcMain.handle('external:open', (_e, url) => openExternal(url));

  // Phone pairing: link (and QR code) holding the address of the site and the token.
  // The token comes after the "#": it is never sent to the server hosting the web app.
  ipcMain.handle('phone:pairing', async () => {
    const acc = account();
    if (!acc || acc.demo) throw new Error('[pairingFirst] Sign in to your Moodle first (pairing is not available in the demo).');
    const token = store.getSecret('token');
    if (!token) throw new Error('[notLoggedIn] Token not found, sign in again.');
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
// Main window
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
  // A file or link dropped on the window must not replace the interface
  mainWindow.webContents.on('will-navigate', (e) => e.preventDefault());
  mainWindow.on('closed', () => (mainWindow = null));
}

/** Brings the window to the front (creating it again if needed) and shows a screen in it. */
function showWindow(route) {
  if (!mainWindow) {
    pendingRoute = route || null; // read by the interface when it loads (state:get)
    return createWindow();
  }
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
  if (route) send('navigate', route);
}

// One instance at a time: two open apps would overwrite each other's data
if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => { if (app.isReady()) showWindow(); });

  app.whenReady().then(() => {
    if (process.platform === 'win32') app.setAppUserModelId('fr.moodleplus.app'); // needed for Windows notifications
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
    setInterval(() => { try { checkReminders(); } catch { /* no data */ } }, 10 * 60 * 1000);

    // Sync at startup (in the background) if already signed in
    if (client) mainWindow.webContents.once('did-finish-load', () => syncIfStale(60));
    // When the computer wakes up: gives the Wi-Fi time to come back
    powerMonitor.on('resume', () => setTimeout(() => syncIfStale(10 * 60), 15000));

    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) createWindow();
    });
  });

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit();
  });
}
