'use strict';
/**
 * SSO sign-in + two-factor authentication.
 *
 * How it works (same as the official Moodle mobile app):
 *  1. A window is opened, INSIDE the application, on  <site>/admin/tool/mobile/launch.php
 *  2. Moodle redirects to the real sign-in page (CAS, Shibboleth, Microsoft, Google…),
 *     the user types their password and completes two-factor authentication (code, app, SMS…)
 *     directly in that window.
 *  3. Once signed in, Moodle redirects to  moodlemobile://token=<base64>
 *     That address is caught, the token is decoded and the window is closed.
 *
 * The identity provider's cookies are kept (persistent partition), so if the school
 * offers "remember this device", 2FA won't be asked for every time.
 */
const crypto = require('crypto');
const { BrowserWindow, session } = require('electron');

const PARTITION = 'persist:moodle';
const URL_SCHEME = 'moodlemobile';
// True if the page shown is a Moodle error (spotted by its structure or, failing that, by its English or French text)
const LAUNCH_ERROR = `(() => !document.getElementById('launchapp') && (!!document.querySelector('[data-rel="fatalerror"], .errorbox, .errorcode')
  || /pluginnotenabledorconfigured|enablewsdescription|n'est pas activ|not enabled/i.test(document.body ? document.body.innerText.slice(0, 2000) : '')))()`;

function decodeTokenUrl(url) {
  // moodlemobile://token=BASE64  (sometimes with a final "/" or a fragment)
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
 * Forgets the current Moodle session, to start from a real sign-in (Moodle requires it to give the token).
 * Nothing else is touched: neither the school's cookies, nor those that avoid going through 2FA again.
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
 * Opens the sign-in window and resolves with { token, privateToken } once the user is signed in.
 * @param {object} opts
 * @param {string} opts.siteUrl
 * @param {string} [opts.launchUrl]  launch URL returned by the public configuration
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
      title: 'Sign in to Moodle',
      autoHideMenuBar: true,
      backgroundColor: '#ffffff',
      webPreferences: { partition: PARTITION, contextIsolation: true, nodeIntegration: false, sandbox: true },
    });

    const finish = (err, result) => {
      if (done) return;
      done = true;
      try { ses.protocol.unhandle(URL_SCHEME); } catch { /* already removed */ }
      if (!win.isDestroyed()) win.close();
      if (err) reject(err);
      else resolve(result);
    };

    const tryCapture = (event, target) => {
      if (typeof target !== 'string' || !target.startsWith(URL_SCHEME + '://')) return false;
      if (event && event.preventDefault) event.preventDefault();
      const decoded = decodeTokenUrl(target);
      if (!decoded) {
        finish(new Error('[invalidToken] Invalid sign-in token received from Moodle.'));
      } else {
        const expected = crypto.createHash('md5').update(siteUrl + passport).digest('hex');
        decoded.signatureValid = decoded.signature === expected;
        finish(null, decoded);
      }
      return true;
    };

    // Safety net: if Chromium really tries to open moodlemobile://, the request is caught.
    try {
      ses.protocol.handle(URL_SCHEME, (request) => {
        tryCapture(null, request.url);
        return new Response('<html><body>Signed in. You can close this window.</body></html>', {
          headers: { 'content-type': 'text/html; charset=utf-8' },
        });
      });
    } catch { /* already registered */ }

    const wc = win.webContents;
    wc.on('will-redirect', (e, target) => tryCapture(e, target));
    wc.on('will-navigate', (e, target) => tryCapture(e, target));
    wc.on('will-frame-navigate', (e) => tryCapture(e, e.url));
    wc.on('did-fail-load', (_e, _code, _desc, validatedURL) => tryCapture(null, validatedURL));
    wc.setWindowOpenHandler(({ url: target }) => {
      if (tryCapture(null, target)) return { action: 'deny' };
      // Some SSO open a popup (e.g. Microsoft): it is allowed, in the same session.
      return { action: 'allow', overrideBrowserWindowOptions: { parent: win, autoHideMenuBar: true, webPreferences: { partition: PARTITION } } };
    });

    // Error page of launch.php (mobile app not allowed): clear message, whatever the language of the site.
    wc.on('did-finish-load', async () => {
      try {
        if (!wc.getURL().includes('/admin/tool/mobile/launch.php')) return;
        const error = await wc.executeJavaScript(LAUNCH_ERROR);
        if (error) finish(new Error('[wsDisabled] This Moodle does not allow signing in through the mobile app (web services disabled).'));
      } catch { /* page still loading */ }
    });

    win.on('closed', () => finish(new Error('[cancelled] Sign-in cancelled.')));
    win.once('ready-to-show', () => win.show());
    win.loadURL(url.toString()).catch((e) => {
      if (!done && !String(e.message).includes('ERR_ABORTED') && !String(e.message).includes('ERR_UNKNOWN_URL_SCHEME')) {
        finish(new Error('[unreachable] Impossible de joindre Moodle : ' + e.message));
      }
    });
  });
}

/**
 * Opens a Moodle page (activity, course…) in a window of the app, with the signed-in session.
 * Links to other sites open in the usual browser (`openExternal`).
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
    // Back / forward: mouse buttons and Alt + arrows (the window has no navigation bar)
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
  win.loadURL(url).catch(() => { /* the window shows the loading error itself */ });
  return win;
}

async function clearAllSessionData() {
  await moodleSession().clearStorageData();
}

module.exports = { loginWithBrowser, openMoodlePage, decodeTokenUrl, clearAllSessionData, moodleSession, PARTITION };
