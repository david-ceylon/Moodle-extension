'use strict';
/**
 * Connexion SSO + double authentification.
 *
 * Principe (identique à l'application mobile Moodle officielle) :
 *  1. On ouvre, DANS l'application, une fenêtre sur  <site>/admin/tool/mobile/launch.php
 *  2. Moodle redirige vers la vraie page de connexion (CAS, Shibboleth, Microsoft, Google…),
 *     l'utilisateur tape son mot de passe et valide la double authentification (code, appli, SMS…)
 *     directement dans cette fenêtre.
 *  3. Une fois connecté, Moodle redirige vers  moodlemobile://token=<base64>
 *     On intercepte cette adresse, on décode le jeton et on ferme la fenêtre.
 *
 * Les cookies du fournisseur d'identité sont conservés (partition persistante), donc si
 * votre établissement propose « se souvenir de cet appareil », la 2FA ne sera pas redemandée à chaque fois.
 */
const crypto = require('crypto');
const { BrowserWindow, session } = require('electron');

const PARTITION = 'persist:moodle';
const URL_SCHEME = 'moodlemobile';
// Vrai si la page affichée est une erreur de Moodle (repérée par sa structure ou, à défaut, par son texte)
const LAUNCH_ERROR = `(() => !document.getElementById('launchapp') && (!!document.querySelector('[data-rel="fatalerror"], .errorbox, .errorcode')
  || /pluginnotenabledorconfigured|enablewsdescription|n'est pas activ|not enabled/i.test(document.body ? document.body.innerText.slice(0, 2000) : '')))()`;

function decodeTokenUrl(url) {
  // moodlemobile://token=BASE64  (parfois avec un "/" final ou un fragment)
  const m = String(url).match(/token=([A-Za-z0-9+/=_-]+)/);
  if (!m) return null;
  const decoded = Buffer.from(m[1].replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8');
  const [signature, token, privateToken] = decoded.split(':::');
  if (!token) return null;
  return { signature, token, privateToken: privateToken || null };
}

function moodleSession() {
  return session.fromPartition(PARTITION);
}

/**
 * Oublie la session Moodle en cours, pour repartir d'une vraie connexion (Moodle l'exige pour délivrer le jeton).
 * On ne touche à rien d'autre : ni aux cookies de l'établissement, ni à ceux qui évitent de refaire la 2FA.
 */
async function clearMoodleSession(siteUrl) {
  const ses = moodleSession();
  const host = new URL(siteUrl).hostname;
  const cookies = await ses.cookies.get({});
  await Promise.all(
    cookies
      .filter((c) => c.name.startsWith('MoodleSession') && c.domain.replace(/^\./, '') === host)
      .map((c) => ses.cookies.remove(`http${c.secure ? 's' : ''}://${host}${c.path}`, c.name).catch(() => {}))
  );
}

/**
 * Ouvre la fenêtre de connexion et résout avec { token, privateToken } quand l'utilisateur est connecté.
 * @param {object} opts
 * @param {string} opts.siteUrl
 * @param {string} [opts.launchUrl]  URL de lancement renvoyée par la config publique
 * @param {BrowserWindow} [opts.parent]
 */
async function loginWithBrowser({ siteUrl, launchUrl, parent }) {
  await clearMoodleSession(siteUrl);
  const ses = moodleSession();
  const passport = crypto.randomBytes(8).toString('hex');
  const base = launchUrl || `${siteUrl}/admin/tool/mobile/launch.php`;
  const url = new URL(base);
  url.searchParams.set('service', 'moodle_mobile_app');
  url.searchParams.set('passport', passport);
  url.searchParams.set('urlscheme', URL_SCHEME);

  return new Promise((resolve, reject) => {
    let done = false;
    const win = new BrowserWindow({
      width: 520,
      height: 720,
      parent,
      modal: !!parent,
      show: false,
      title: 'Connexion à Moodle',
      autoHideMenuBar: true,
      backgroundColor: '#ffffff',
      webPreferences: { partition: PARTITION, contextIsolation: true, nodeIntegration: false, sandbox: true },
    });

    const finish = (err, result) => {
      if (done) return;
      done = true;
      try { ses.protocol.unhandle(URL_SCHEME); } catch { /* déjà retiré */ }
      if (!win.isDestroyed()) win.close();
      if (err) reject(err);
      else resolve(result);
    };

    const tryCapture = (event, target) => {
      if (typeof target !== 'string' || !target.startsWith(URL_SCHEME + '://')) return false;
      if (event && event.preventDefault) event.preventDefault();
      const decoded = decodeTokenUrl(target);
      if (!decoded) {
        finish(new Error('[invalidToken] Jeton de connexion invalide reçu de Moodle.'));
      } else {
        const expected = crypto.createHash('md5').update(siteUrl + passport).digest('hex');
        decoded.signatureValid = decoded.signature === expected;
        finish(null, decoded);
      }
      return true;
    };

    // Filet de sécurité : si Chromium essaie vraiment d'ouvrir moodlemobile://, on capte la requête.
    try {
      ses.protocol.handle(URL_SCHEME, (request) => {
        tryCapture(null, request.url);
        return new Response('<html><body>Connexion réussie, vous pouvez fermer cette fenêtre.</body></html>', {
          headers: { 'content-type': 'text/html; charset=utf-8' },
        });
      });
    } catch { /* déjà enregistré */ }

    const wc = win.webContents;
    wc.on('will-redirect', (e, target) => tryCapture(e, target));
    wc.on('will-navigate', (e, target) => tryCapture(e, target));
    wc.on('will-frame-navigate', (e) => tryCapture(e, e.url));
    wc.on('did-fail-load', (_e, _code, _desc, validatedURL) => tryCapture(null, validatedURL));
    wc.setWindowOpenHandler(({ url: target }) => {
      if (tryCapture(null, target)) return { action: 'deny' };
      // Certains SSO ouvrent une popup (ex. Microsoft) : on l'autorise dans la même session.
      return { action: 'allow', overrideBrowserWindowOptions: { parent: win, autoHideMenuBar: true, webPreferences: { partition: PARTITION } } };
    });

    // Page d'erreur de launch.php (application mobile non autorisée) : message clair, quelle que soit la langue du site.
    wc.on('did-finish-load', async () => {
      try {
        if (!wc.getURL().includes('/admin/tool/mobile/launch.php')) return;
        const error = await wc.executeJavaScript(LAUNCH_ERROR);
        if (error) finish(new Error('[wsDisabled] Ce Moodle n\'autorise pas la connexion par l\'application mobile (services web désactivés).'));
      } catch { /* page en cours de navigation */ }
    });

    win.on('closed', () => finish(new Error('[cancelled] Connexion annulée.')));
    win.once('ready-to-show', () => win.show());
    win.loadURL(url.toString()).catch((e) => {
      if (!done && !String(e.message).includes('ERR_ABORTED') && !String(e.message).includes('ERR_UNKNOWN_URL_SCHEME')) {
        finish(new Error('[unreachable] Impossible de joindre Moodle : ' + e.message));
      }
    });
  });
}

/**
 * Ouvre une page Moodle (activité, cours…) dans une fenêtre de l'app, avec la session connectée.
 * Les liens vers d'autres sites s'ouvrent dans le navigateur habituel (`openExternal`).
 */
function openMoodlePage(url, openExternal) {
  const prefs = { partition: PARTITION, contextIsolation: true, nodeIntegration: false, sandbox: true };
  const host = new URL(url).host;
  const win = new BrowserWindow({ width: 1200, height: 850, autoHideMenuBar: true, title: 'Moodle', webPreferences: prefs });
  const setup = (wc) => {
    wc.setWindowOpenHandler(({ url: target }) => {
      let sameSite = false;
      try { sameSite = new URL(target).host === host; } catch { /* about:blank… */ }
      if (sameSite || target === 'about:blank' || !target) return { action: 'allow', overrideBrowserWindowOptions: { autoHideMenuBar: true, webPreferences: prefs } };
      openExternal(target).catch(() => {});
      return { action: 'deny' };
    });
    wc.on('did-create-window', (child) => setup(child.webContents));
    // Retour / avancer : boutons de la souris et Alt + flèches (la fenêtre n'a pas de barre de navigation)
    const back = () => { if (wc.navigationHistory.canGoBack()) wc.navigationHistory.goBack(); };
    const forward = () => { if (wc.navigationHistory.canGoForward()) wc.navigationHistory.goForward(); };
    wc.on('before-input-event', (e, input) => {
      const combo = process.platform === 'darwin' ? input.meta : input.alt;
      if (input.type !== 'keyDown' || !combo) return;
      if (input.key === 'ArrowLeft') { e.preventDefault(); back(); }
      if (input.key === 'ArrowRight') { e.preventDefault(); forward(); }
    });
    const owner = BrowserWindow.fromWebContents(wc);
    if (owner) owner.on('app-command', (_e, cmd) => { if (cmd === 'browser-backward') back(); if (cmd === 'browser-forward') forward(); });
  };
  setup(win.webContents);
  win.loadURL(url).catch(() => { /* la fenêtre affiche elle-même l'erreur de chargement */ });
  return win;
}

async function clearAllSessionData() {
  await moodleSession().clearStorageData();
}

module.exports = { loginWithBrowser, openMoodlePage, decodeTokenUrl, clearAllSessionData, moodleSession, PARTITION };
