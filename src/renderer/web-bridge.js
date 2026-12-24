'use strict';
/**
 * "Browser" version of the `window.moodle` bridge: Chrome extension, Android app and web app (iPhone).
 *
 * On the computer, `window.moodle` is provided by Electron (preload.js) and talks to the main process.
 * Here, this file provides the same API, but:
 *  - the data is stored in the browser (IndexedDB);
 *  - calls to Moodle leave straight from the device (Moodle's Web Services API allows CORS).
 *
 * Signing in:
 *  - WEB APP: by PAIRING. The computer (already signed in with 2FA) shows a QR code holding the address
 *    of the site and the token; the phone scans it (or the link is pasted there) and that's it.
 *  - ANDROID (Capacitor): as on the computer. A built-in browser opens the Moodle page (password
 *    + 2FA) and catches the final redirect  moodlemobile://token=…
 *  - EXTENSION: the same thing, in a Chrome window.
 */
(function () {
  if (window.moodle) return; // Electron: nothing to do

  const { MoodleClient, isAuthError, findSite, normalizeSiteUrl, safeName, planFiles } = window.MoodleClientLib;
  const Sync = window.MoodleSync;
  const Notify = window.MoodleNotify;
  const IS_NATIVE = !!(window.Capacitor && window.Capacitor.isNativePlatform && window.Capacitor.isNativePlatform());
  // Chrome extension: page of the extension (chrome-extension://…) with access to the chrome.* APIs
  const IS_EXT = !!(window.chrome && chrome.runtime && chrome.runtime.id && location.protocol === 'chrome-extension:');
  const IS_WEB = !IS_NATIVE && !IS_EXT;
  const VERSION = '__VERSION__'; // replaced by scripts/build-web.js
  const URL_SCHEME = 'moodlemobile';
  // Moodle only gives "automatic login" to apps that introduce themselves as the Moodle app.
  const NATIVE_HEADERS = { 'User-Agent': 'Mozilla/5.0 (Linux; Android) MoodleMobile Moodle+' };
  const DAY = 86400;
  const RUNNER_LABEL = 'fr.moodleplus.check'; // = plugins.BackgroundRunner.label in capacitor.config.json
  // EXACT native names of the plugins (those their official libraries give to registerPlugin).
  // ⚠️ The background task is called "CapacitorBackgroundRunner", not "BackgroundRunner".
  const PLUGIN_RUNNER = 'CapacitorBackgroundRunner';
  const PLUGIN_APP = 'App';
  const PLUGIN_DOWNLOADS = 'Downloads'; // ours: DownloadsPlugin.java

  const SMALL = {
    fr: { demoFile: 'Mode démonstration : les fichiers ne sont pas réels.', cancel: 'Annuler', close: 'Fermer', badLink: 'Ce lien de connexion n’est pas valide. Affichez-en un nouveau sur l’ordinateur.', replace: (from, to) => `Remplacer le compte actuel (${from}) par celui de ${to} ?` },
    en: { demoFile: 'Demo mode: files aren’t real.', cancel: 'Cancel', close: 'Close', badLink: 'This connection link isn’t valid. Show a new one on the computer.', replace: (from, to) => `Replace the current account (${from}) with the one from ${to}?` },
    he: { demoFile: 'מצב הדגמה: הקבצים אינם אמיתיים.', cancel: 'ביטול', close: 'סגירה', badLink: 'קישור החיבור אינו תקין. הציגו קישור חדש במחשב.', replace: (from, to) => `להחליף את החשבון הנוכחי (${from}) בחשבון של ${to}?` },
  };
  let currentLang = Notify.defaultLang(navigator.language);
  const say = (k) => (SMALL[currentLang] || SMALL.fr)[k];
  const onScreen = () => document.visibilityState === 'visible';
  const within = (ms, promise) => Promise.race([promise, new Promise((r) => { setTimeout(r, ms, null); })]);

  // ---------- Key/value storage on IndexedDB (see web-core.js) ----------
  const db = window.MoodleWebCore.openKV();

  // ---------- Events (same interface as the Electron preload) ----------
  const listeners = {};
  const emit = (ch, p) => (listeners[ch] || []).slice().forEach((cb) => cb(p));

  // Account and client kept in memory: opening a file must be immediate, otherwise the iPhone blocks the new tab
  let account = null;
  let client = null;
  let current = null; // sync in progress: { client, promise }
  let syncError = null; // message of the last failed sync
  let expiredShown = false; // the "session expired" screen has already been shown
  let timer = null;
  let pushLater = false; // Android: a sync ended while the app was off screen

  function buildClient(acc) {
    if (acc.demo) return window.MoodleDemo.createDemoClient();
    const c = new MoodleClient(acc.siteUrl, acc.token);
    if (IS_NATIVE) c.extraHeaders = NATIVE_HEADERS;
    return c;
  }

  /** Reads the saved account again: it may have changed in another tab. */
  async function loadAccount() {
    const acc = (await db.get('account')) || null;
    const same = !!acc && !!account && acc.siteUrl === account.siteUrl && acc.token === account.token && !!acc.demo === !!account.demo;
    if (!same) client = acc ? buildClient(acc) : null;
    account = acc;
    return acc;
  }

  /** Complete settings from the saved ones, with the language of the device if none was chosen. */
  function readable(saved) {
    const s = Notify.completeSettings(saved);
    currentLang = s.lang || Notify.defaultLang(navigator.language);
    return { ...s, lang: currentLang };
  }

  async function settings() {
    return readable(await db.get('settings'));
  }

  async function publicState() {
    const acc = await loadAccount();
    let data = (acc && (await db.get('data'))) || null;
    const user = data && data.site && data.site.user;
    // The token isn't saved with the data: it is only added to show the picture
    if (user && user.picture && client) data = { ...data, site: { ...data.site, user: { ...user, picture: client.fileUrl(user.picture) } } };
    return {
      platform: 'web',
      loggedIn: !!acc,
      demo: !!(acc && acc.demo),
      account: acc ? { siteUrl: acc.siteUrl, siteName: acc.siteName } : null,
      data,
      feed: (await db.get('feed')) || [],
      lastSync: (await db.get('lastSync')) || 0,
      settings: await settings(),
      syncing: !!current,
      syncError,
      notifPermission: webNotifications(),
      version: IS_EXT ? chrome.runtime.getManifest().version : VERSION,
    };
  }

  // ---------- Android app: background task (checks Moodle even when the app is closed) ----------

  function nativePlugin(name) {
    const C = window.Capacitor;
    if (!C) return null;
    return (C.Plugins && C.Plugins[name]) || (C.registerPlugin ? C.registerPlugin(name) : null);
  }

  /** Android: the plugin that downloads many files at once. */
  let downloadsPlugin = null;
  function downloads() {
    if (!downloadsPlugin) {
      downloadsPlugin = nativePlugin(PLUGIN_DOWNLOADS);
      downloadsPlugin.addListener('progress', (p) => emit('files:progress', p));
    }
    return downloadsPlugin;
  }

  /** Sends an event to the background task. `strict`: throws the error instead of ignoring it. */
  async function runner(event, details = {}, strict = false) {
    if (!IS_NATIVE) return null;
    try {
      const BR = nativePlugin(PLUGIN_RUNNER);
      if (!BR) throw new Error('background plugin not found');
      return await BR.dispatchEvent({ label: RUNNER_LABEL, event, details });
    } catch (e) {
      console.warn('Background task:', e && e.message);
      if (strict) throw new Error('[background] ' + (e && e.message ? e.message : e));
      return null;
    }
  }

  async function askNotificationPermission() {
    if (!IS_NATIVE) return null;
    try {
      const BR = nativePlugin(PLUGIN_RUNNER);
      return BR ? await BR.requestPermissions({ apis: ['notifications'] }) : null;
    } catch (e) {
      console.warn('Notification permission:', e && e.message);
      return null;
    }
  }

  /** Gives the background task what it needs to check Moodle on its own (and to send the reminders that are due). */
  async function pushStateToRunner() {
    if (!IS_NATIVE) return;
    const acc = await db.get('account');
    const data = await db.get('data');
    if (!acc || acc.demo || !data) return;
    const seen = onScreen();
    pushLater = !seen; // news the user hasn't seen: the background task must still announce them
    await runner('syncState', {
      seen,
      account: { siteUrl: acc.siteUrl, token: acc.token },
      snapshot: await db.get('snapshot'),
      lastSync: await db.get('lastSync'),
      settings: await settings(),
      deadlines: data.deadlines,
      courses: data.courses.map((c) => ({ id: c.id, tag: c.tag, shortname: c.shortname, fullname: c.fullname })),
    });
  }

  // ---------- Sync ----------

  /**
   * Starts a sync (or joins the one in progress). Rejects on failure.
   * `manual`: asked for by the user → all courses are checked, even those that ended long ago.
   */
  function runSync({ manual = false } = {}) {
    if (!client) return Promise.reject(new Error('[notLoggedIn] Not signed in'));
    if (current && current.client === client) return current.promise;
    const mine = { client };
    current = mine;
    mine.promise = syncWith(mine.client, manual).then(
      (r) => { syncError = null; expiredShown = false; return r; },
      (e) => {
        if (mine.client !== client || e.code === 'cancelled') throw Object.assign(new Error('[cancelled] Account changed during the sync'), { code: 'cancelled' });
        syncError = e.message;
        if (isAuthError(e) && (manual || !expiredShown)) {
          expiredShown = true;
          emit('auth:expired', {});
        }
        throw e;
      },
    ).finally(async () => {
      if (current !== mine) return; // another sync (another account) has taken over
      current = null;
      emit('sync:progress', null);
      emit('state', await publicState());
    });
    return mine.promise;
  }
  /** Automatic sync: a failure isn't reported (the previous data stays on screen). */
  const autoSync = () => runSync().catch(() => {});

  async function syncWith(c, manual) {
    emit('sync:progress', { step: 'start', ratio: 0 });
    const now = Math.floor(Date.now() / 1000);
    if (c.demo && (await db.get('lastSync'))) c.publishSomething();
    const r = await window.MoodleWebCore.syncOnce({
      db, client: c, now,
      dormantMaxAge: manual ? 3600 : DAY,
      onProgress: (step, ratio, detail) => { if (c === client) emit('sync:progress', { step, ratio, detail }); },
    });
    announce(r).catch(() => {});
    if (IS_EXT) { updateBadge(r.feed); toBackground({ type: 'synced' }); } // the other Moodle+ tabs refresh
    pushStateToRunner();
    return { newItems: r.newItems.length };
  }

  /** Syncs if the data is old (unless the user turned automatic sync off). */
  async function syncIfStale(maxAgeSeconds) {
    if (!(await loadAccount())) return;
    const last = (await db.get('lastSync')) || 0;
    if (last && !(await settings()).autoSyncMinutes) return;
    if (Date.now() / 1000 - last >= maxAgeSeconds) autoSync();
  }

  async function scheduleAutoSync() {
    clearInterval(timer);
    if (IS_EXT) return; // the background task checks regularly, tab open or not
    const minutes = (await settings()).autoSyncMinutes;
    clearInterval(timer);
    if (minutes && account) timer = setInterval(() => { if (!IS_NATIVE || onScreen()) autoSync(); }, minutes * 60000); // Android off screen: its background task checks
  }

  // ---------- Notifications ----------

  /** Web app: 'granted', 'denied', 'default' (never asked) or 'unsupported' (iPhone: only from the home screen). */
  function webNotifications() {
    if (!IS_WEB) return null;
    return 'Notification' in window ? Notification.permission : 'unsupported';
  }
  const canNotify = () => IS_EXT || webNotifications() === 'granted';

  /** Shows notifications: by the background task (extension), otherwise as browser notifications. */
  async function showNotifications(list) {
    if (!list.length) return;
    if (IS_EXT) { await toBackground({ type: 'notify', list }); return; }
    try {
      const reg = await navigator.serviceWorker?.getRegistration();
      for (const n of list) {
        const options = { body: n.largeBody || n.body, icon: 'icon-192.png', tag: n.key, data: { route: n.route } };
        if (reg) await reg.showNotification(n.title, options);
        else new Notification(n.title, options);
      }
    } catch { /* notifications unavailable */ }
  }

  /** News and reminders after a sync (Android: its background task takes care of them). */
  async function announce(r) {
    if (IS_NATIVE || !canNotify()) return;
    const { notifications } = await window.MoodleWebCore.announce({ db, items: r.first ? [] : r.newItems, data: r.data, settings: await settings(), seen: onScreen() });
    await showNotifications(notifications);
  }

  // ---------- Account: sign-in, pairing, demo, sign-out ----------

  /**
   * Saves the account. Data already there is only kept if the same person signs in again.
   * `fromLink`: pairing link opened. It may come from someone else, or be out of date: a working account
   * isn't replaced without asking. Returns false if nothing changed.
   */
  async function connect(acc, { fromLink = false } = {}) {
    const next = buildClient(acc);
    const prev = await loadAccount();
    let keep = !!prev && !prev.demo && !acc.demo && prev.siteUrl === acc.siteUrl;
    const data = keep ? await db.get('data') : null;
    const user = data && data.site && data.site.user;
    if (user) {
      const info = await next.call('core_webservice_get_site_info').catch((e) => {
        if (fromLink && isAuthError(e)) throw new Error('[badPairing] Connection link out of date');
        return null;
      });
      keep = !info || info.userid === user.id;
      if (!keep && fromLink && !confirm(say('replace')(user.fullname, Sync.oneLine(info.fullname)))) return false;
    }
    if (keep) await db.set('account', acc);
    else await db.reset([], { account: acc, settings: Notify.settingsForSite(await db.get('settings'), acc.siteUrl) });
    account = acc;
    client = next;
    syncError = null;
    expiredShown = false;
    if (!IS_EXT && navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {}); // keeps the browser from deleting the data
    return true;
  }

  /** The interface shows up at once; the first sync goes on and shows its progress. */
  async function afterConnect() {
    runSync({ manual: true }).catch(() => {});
    await scheduleAutoSync();
    if (IS_EXT) toBackground({ type: 'schedule' });
    askNotificationPermission();
    return publicState();
  }

  // Pairing link:  https://…/#pair=<base64url(JSON { s: site, n: name, t: token })>
  function encodePairing(acc) {
    const bytes = new TextEncoder().encode(JSON.stringify({ s: acc.siteUrl, n: acc.siteName, t: acc.token }));
    return btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  }

  function decodePairing(text) {
    try {
      const code = /#pair=([A-Za-z0-9_-]+)/.exec(String(text || ''))[1];
      const json = JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(code.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0))));
      const u = new URL(json.s);
      if (!isSecure(u) || typeof json.t !== 'string' || !json.t) throw new Error('incomplete link');
      return { siteUrl: String(json.s).replace(/\/+$/, ''), siteName: String(json.n || u.hostname), token: json.t };
    } catch {
      throw new Error('[badPairing] Invalid connection link');
    }
  }

  const isSecure = (u) => u.protocol === 'https:' || /^(localhost|127\.0\.0\.1)$/.test(u.hostname);

  async function consumePairingLink() {
    if (!IS_WEB || !location.hash.startsWith('#pair=')) return false;
    const { hash } = location;
    history.replaceState(null, '', location.pathname + location.search); // the token disappears from the address bar
    await settings(); // language of the messages
    try {
      const acc = decodePairing(hash);
      const prev = await loadAccount();
      if (prev && !prev.demo && prev.siteUrl !== acc.siteUrl && !confirm(say('replace')(new URL(prev.siteUrl).hostname, new URL(acc.siteUrl).hostname))) return false;
      return await connect(acc, { fromLink: true });
    } catch (e) {
      if (!/^\[badPairing\]/.test(e.message)) throw e;
      alert(say('badLink'));
      return false;
    }
  }

  function decodeTokenUrl(url) {
    const m = /token=([A-Za-z0-9+/=_-]+)/.exec(String(url));
    if (!m) return null;
    try {
      const [signature, token, privateToken] = atob(m[1].replace(/-/g, '+').replace(/_/g, '/')).split(':::');
      return token ? { signature, token, privateToken: privateToken || null } : null;
    } catch {
      return null;
    }
  }

  /** Address asking Moodle for an app token (the school's usual sign-in, 2FA included). */
  function launchAddress({ siteUrl, launchUrl }) {
    const url = new URL(launchUrl || `${siteUrl}/admin/tool/mobile/launch.php`);
    url.searchParams.set('service', 'moodle_mobile_app');
    url.searchParams.set('passport', Math.random().toString(36).slice(2, 12));
    url.searchParams.set('urlscheme', URL_SCHEME);
    return url.toString();
  }

  /** Runs INSIDE the launch.php page: link back to the app, or Moodle error page (whatever its language). */
  function inspectLaunchPage() {
    const a = document.getElementById('launchapp');
    const text = document.body ? document.body.innerText.slice(0, 2000) : '';
    return {
      link: a ? a.getAttribute('href') : null,
      error: !a && (!!document.querySelector('[data-rel="fatalerror"], .errorbox, .errorcode') || /pluginnotenabledorconfigured|enablewsdescription|n'est pas activ|not enabled/i.test(text)),
    };
  }
  const refused = () => new Error('[wsDisabled] This Moodle does not allow signing in through the mobile app.');
  const cancelled = () => new Error('[cancelled] Sign-in cancelled.');

  // ---------- Chrome extension ----------
  const toBackground = (msg) => { try { return chrome.runtime.sendMessage(msg).catch(() => null); } catch { return Promise.resolve(null); } };

  async function updateBadge(feed) {
    if (!IS_EXT) return;
    const n = Notify.followed(feed, await settings()).filter((i) => !i.read).length;
    try {
      chrome.action.setBadgeBackgroundColor({ color: '#5b5bf0' });
      chrome.action.setBadgeText({ text: n ? (n > 99 ? '99+' : String(n)) : '' });
    } catch { /* no icon */ }
  }

  /** Chrome asks the user once to let the extension read THEIR Moodle (already granted for the default site). */
  async function ensureHostPermission(siteUrl) {
    const origins = [new URL(siteUrl).origin + '/*'];
    if (await chrome.permissions.contains({ origins })) return;
    if (!(await chrome.permissions.request({ origins }).catch(() => false))) throw new Error('[permission] Permission denied for this site.');
  }

  /** Forgets the Moodle session (and nothing else: neither the school's, nor "remember this device"). */
  async function clearMoodleSession(siteUrl) {
    const { hostname } = new URL(siteUrl);
    const cookies = await chrome.cookies.getAll({ domain: hostname });
    await Promise.all(cookies
      .filter((c) => c.name.startsWith('MoodleSession') && c.domain.replace(/^\./, '') === hostname)
      .map((c) => chrome.cookies.remove({ url: `http${c.secure ? 's' : ''}://${hostname}${c.path}`, name: c.name, storeId: c.storeId }).catch(() => {})));
  }

  /**
   * Sign-in in a Chrome window: the school's page (password + 2FA) opens normally,
   * and the extension spots the final redirect  moodlemobile://token=…  (Location header of launch.php,
   * or "launchapp" link of the confirmation page) thanks to the webRequest API.
   */
  async function extLogin(site) {
    const { siteUrl } = site;
    await ensureHostPermission(siteUrl); // the official address of the site may differ from the one that was typed
    const address = launchAddress(site);
    const urls = [new URL(siteUrl).origin + '/*'];
    let winId = null;
    let tabId = null; // tab of the sign-in window (network events only give the tab)
    let done = false;
    let retried = false;
    return new Promise((resolve, reject) => {
      const finish = (err, res) => {
        if (done) return;
        done = true;
        chrome.webRequest.onHeadersReceived.removeListener(onHeaders);
        chrome.webRequest.onBeforeRedirect.removeListener(onRedirect);
        chrome.tabs.onUpdated.removeListener(onUpdated);
        chrome.windows.onRemoved.removeListener(onRemoved);
        if (winId !== null) chrome.windows.remove(winId).catch(() => {});
        if (err) reject(err); else resolve(res);
      };
      const capture = (u) => {
        if (!u || !String(u).startsWith(URL_SCHEME + '://')) return false;
        const decoded = decodeTokenUrl(u);
        if (decoded) finish(null, decoded);
        else finish(new Error('[invalidToken] Invalid sign-in token received from Moodle.'));
        return true;
      };
      const mine = (d) => tabId === null || d.tabId === tabId;
      const onHeaders = (d) => {
        if (!mine(d)) return;
        const loc = (d.responseHeaders || []).find((h) => h.name.toLowerCase() === 'location');
        if (loc) capture(loc.value);
      };
      const onRedirect = (d) => { if (mine(d)) capture(d.redirectUrl); };
      const onUpdated = async (id, info, tab) => {
        if (tab.windowId !== winId || info.status !== 'complete' || !tab.url || !tab.url.includes('/admin/tool/mobile/launch.php')) return;
        try {
          const [res] = await chrome.scripting.executeScript({ target: { tabId: id }, func: inspectLaunchPage });
          const page = (res && res.result) || {};
          if (capture(page.link) || !page.error) return;
          // Moodle refuses when already signed in (it wants a real sign-in): forget its session and start again
          if (retried) return finish(refused());
          retried = true;
          await clearMoodleSession(siteUrl);
          chrome.tabs.update(id, { url: address });
        } catch { /* page still loading */ }
      };
      const onRemoved = (id) => { if (id === winId) finish(cancelled()); };
      chrome.webRequest.onHeadersReceived.addListener(onHeaders, { urls, types: ['main_frame'] }, ['responseHeaders']);
      chrome.webRequest.onBeforeRedirect.addListener(onRedirect, { urls, types: ['main_frame'] });
      chrome.tabs.onUpdated.addListener(onUpdated);
      chrome.windows.onRemoved.addListener(onRemoved);
      chrome.windows.create({ url: address, type: 'popup', width: 520, height: 740, focused: true })
        .then((w) => {
          winId = w.id;
          tabId = w.tabs && w.tabs[0] ? w.tabs[0].id : null;
          if (done) chrome.windows.remove(winId).catch(() => {}); // already signed in: the token came before the window
        })
        .catch((e) => finish(new Error('[unreachable] ' + e.message)));
    });
  }

  // ---------- Android app: built-in browser (cordova-plugin-inappbrowser) ----------
  const IAB_STYLE = 'location=yes,zoom=no,hardwareback=yes,footer=no,toolbarcolor=#5b5bf0,closebuttoncolor=#ffffff,navigationbuttoncolor=#ffffff';

  function waitForIAB() {
    return new Promise((resolve, reject) => {
      const t0 = Date.now();
      (function check() {
        if (window.cordova && window.cordova.InAppBrowser) return resolve(window.cordova.InAppBrowser);
        if (Date.now() - t0 > 10000) return reject(new Error('[iab] The built-in browser did not start.'));
        setTimeout(check, 100);
      })();
    });
  }

  async function nativeLogin(site) {
    const IAB = await waitForIAB();
    const address = launchAddress(site);
    return new Promise((resolve, reject) => {
      let done = false;
      // clearsessioncache: starts from a fresh Moodle session (the "remember this device" 2FA cookies are kept)
      const ref = IAB.open(address, '_blank', `${IAB_STYLE},clearsessioncache=yes,clearcache=no,hidenavigationbuttons=no,closebuttoncaption=${say('cancel')}`);
      const finish = (err, res) => {
        if (done) return;
        done = true;
        try { ref.close(); } catch { /* already closed */ }
        if (err) reject(err); else resolve(res);
      };
      const capture = (u) => {
        if (!u || !u.startsWith(URL_SCHEME + '://')) return false;
        const decoded = decodeTokenUrl(u);
        if (decoded) finish(null, decoded);
        else finish(new Error('[invalidToken] Invalid sign-in token received from Moodle.'));
        return true;
      };
      ref.addEventListener('customscheme', (e) => capture(e && e.url));
      ref.addEventListener('loadstart', (e) => capture(e && e.url));
      ref.addEventListener('loaderror', (e) => {
        if (!e || capture(e.url)) return;
        // Server not found (-2), cannot connect (-6), no answer (-8): Android would show an error page with no way out
        if ([-2, -6, -8].includes(e.code)) finish(new Error('[unreachable] ' + (e.message || 'Cannot connect')));
      });
      ref.addEventListener('loadstop', (e) => {
        if (!/launch\.php/.test((e && e.url) || '')) return;
        ref.executeScript({ code: `(${inspectLaunchPage})()` }, (r) => {
          const page = (r && r[0]) || {};
          if (!capture(page.link) && page.error) finish(refused());
        });
      });
      ref.addEventListener('exit', () => finish(cancelled()));
    });
  }

  let lastAutologin = 0;
  async function nativeOpenInMoodle(url) {
    const IAB = await waitForIAB();
    let target = url;
    // Automatic login (like the official app), limited by Moodle to once every 6 min
    if (account.privateToken && Date.now() - lastAutologin > 6 * 60 * 1000) {
      try {
        const r = await within(8000, client.call('tool_mobile_get_autologin_key', { privatetoken: account.privateToken }));
        const data = await db.get('data');
        if (r && r.key && data) {
          const u = new URL(r.autologinurl);
          u.searchParams.set('userid', data.site.user.id);
          u.searchParams.set('key', r.key);
          u.searchParams.set('urltogo', url);
          target = u.toString();
          lastAutologin = Date.now();
        }
      } catch { /* simply open the page */ }
    }
    IAB.open(target, '_blank', `${IAB_STYLE},closebuttoncaption=${say('close')}`);
  }

  // ---------- Opening links and files ----------

  /**
   * Opens an address in the browser. Only accepts web pages and e-mail addresses.
   * ⚠️ No `await` before window.open: the iPhone only opens a tab during the user's tap.
   */
  function openUrl(url) {
    let u;
    try { u = new URL(url); } catch { throw new Error('[badLink] Invalid link'); }
    if (!['http:', 'https:', 'mailto:'].includes(u.protocol)) throw new Error('[badLink] Link not supported');
    if (IS_NATIVE) return waitForIAB().then((IAB) => { IAB.open(u.toString(), '_system'); });
    if (u.protocol === 'mailto:') location.href = u.toString();
    else if (IS_EXT) chrome.tabs.create({ url: u.toString() }); // normal tab: Chrome's Moodle session is used
    else window.open(u.toString(), '_blank', 'noopener');
  }

  const sameSite = (url) => { try { return new URL(url).host === new URL(account.siteUrl).host; } catch { return false; } };
  const isDemo = () => !!(account && account.demo);
  const demoNotice = () => { alert(say('demoFile')); };
  const fileAddress = (url, opts) => (client ? client.fileUrl(url, opts) : url);

  // ---------- Start ----------

  /** The news waiting for the end of the quiet hours or for the daily summary are on screen: no notification for them later. */
  const newsSeen = () => db.del('heldNews').catch(() => {});

  /** Opens the screen of a notification that was touched: right away, or as soon as the interface has started. */
  let uiReady = false;
  let pendingRoute = null;
  function openRoute(text) {
    const route = Notify.decodeRoute(text);
    if (!route) return;
    if (!uiReady) { pendingRoute = route; return; }
    emit('navigate', route);
    syncIfStale(60).catch(() => {}); // the background task may know more than this page
  }

  const ready = (async () => {
    if (IS_WEB && location.hash.startsWith('#open=')) { // started by touching a notification (see sw.js)
      const text = new URLSearchParams(location.hash.slice(1)).get('open');
      history.replaceState(null, '', location.pathname + location.search);
      openRoute(text);
    }
    const paired = await consumePairingLink();
    await loadAccount();
    await scheduleAutoSync();
    if (!account) return;
    if (!IS_NATIVE && onScreen()) newsSeen();
    if (paired) autoSync(); // right away: the screen shows the progress
    else setTimeout(() => syncIfStale(60).catch(() => {}), 500);
    if ((await settings()).notifications) askNotificationPermission();
  })();
  ready.catch(() => {}); // the interface gets the error from getState()

  // Pairing link opened while the app was already on screen
  window.addEventListener('hashchange', async () => {
    if (await consumePairingLink()) location.reload();
  });

  // Sync again when coming back to the app (phone out of the pocket, tab shown again)
  const onReturn = () => syncIfStale(5 * 60).catch(() => {});
  document.addEventListener('visibilitychange', () => {
    if (!onScreen()) return;
    onReturn();
    if (pushLater) pushStateToRunner(); else if (!IS_NATIVE) newsSeen();
  });

  if (IS_WEB && 'serviceWorker' in navigator) {
    navigator.serviceWorker.register('sw.js').catch(() => {});
    // Notification touched: show the matching screen
    navigator.serviceWorker.addEventListener('message', (e) => { if (e.data && e.data.type === 'navigate') openRoute(JSON.stringify(e.data.route)); });
  }

  if (IS_EXT) {
    chrome.runtime.onMessage.addListener((msg) => {
      if (msg && msg.type === 'navigate' && msg.route) emit('navigate', msg.route);
      if (!msg || msg.type !== 'synced') return;
      // The background task (or another tab) has synced: refresh the display
      syncError = null;
      publicState().then((st) => { emit('state', st); updateBadge(st.feed); });
    });
  }

  if (IS_NATIVE) {
    const AppPlugin = nativePlugin(PLUGIN_APP);
    if (AppPlugin) {
      AppPlugin.addListener('backButton', () => emit('back'));
      AppPlugin.addListener('resume', onReturn);
    }
    // Notification touched, even when that is what started the app (the plugin keeps the event until someone listens)
    const BR = nativePlugin(PLUGIN_RUNNER);
    if (BR && BR.addListener) BR.addListener('backgroundRunnerNotificationReceived', (e) => {
      // Android gives the same event again when it restarts an app it had stopped: a notification is only opened once
      if (!e || localStorage.getItem('touched') === String(e.notificationId)) return;
      localStorage.setItem('touched', String(e.notificationId));
      openRoute(e.actionTypeId);
    });
  }

  const updateFeed = async (fn) => {
    const { feed } = await db.update(['feed'], (cur) => ({ feed: (cur.feed || []).map(fn) }));
    updateBadge(feed);
    return feed;
  };

  window.moodle = {
    platform: 'web',
    native: IS_NATIVE,
    extension: IS_EXT,
    canLogin: IS_NATIVE || IS_EXT,
    getState: async () => {
      await ready;
      let route = null; // screen asked for by touching a notification
      if (IS_EXT) await db.update(['route'], (cur) => { route = cur.route || null; return { route: undefined }; });
      const state = await publicState();
      route = route || pendingRoute;
      pendingRoute = null;
      uiReady = true;
      return { ...state, route };
    },

    checkSite: async (input) => {
      if (IS_WEB) throw new Error('[pairingOnly] On a phone, sign in by pairing with the computer.');
      if (!IS_EXT) return findSite(input);
      let siteUrl = normalizeSiteUrl(input);
      if (!isSecure(new URL(siteUrl))) siteUrl = siteUrl.replace(/^http:/, 'https:'); // Chrome only allows the extension on https
      await ensureHostPermission(siteUrl);
      return findSite(siteUrl);
    },
    login: async ({ siteUrl, siteName, launchUrl }) => {
      if (IS_WEB) throw new Error('[pairingOnly] On a phone, sign in by pairing with the computer.');
      const result = await (IS_EXT ? extLogin : nativeLogin)({ siteUrl, launchUrl });
      await connect({ siteUrl, siteName, launchUrl, token: result.token, privateToken: result.privateToken });
      return afterConnect();
    },
    /** Web app: connection link pasted by hand (iPhone: the home screen app doesn't share its data with Safari). */
    pairWithLink: async (text) => {
      await connect(decodePairing(text));
      return afterConnect();
    },
    /** Link to connect another device (or the home screen app) with the current account. */
    pairingLink: async () => {
      if (!account || isDemo()) throw new Error('[pairingFirst] Sign in to your Moodle first.');
      return `${location.origin}${location.pathname}#pair=${encodePairing(account)}`;
    },
    startDemo: async () => {
      await connect(window.MoodleDemo.DEMO_ACCOUNT);
      await scheduleAutoSync();
      await runSync();
      return publicState();
    },
    logout: async () => {
      account = null;
      client = null; // a sync in progress will be ignored
      current = null;
      syncError = null;
      clearInterval(timer);
      await db.reset(['settings'], {});
      emit('sync:progress', null);
      if (IS_NATIVE) await within(4000, runner('logout')); // also deletes the account of the background task
      if (IS_EXT) { updateBadge([]); toBackground({ type: 'schedule' }); }
      return publicState();
    },
    exitApp: () => { const A = nativePlugin(PLUGIN_APP); if (A) (A.minimizeApp ? A.minimizeApp() : A.exitApp()); },

    sync: async () => { const r = await runSync({ manual: true }); return { ...r, state: await publicState() }; },
    markRead: (ids) => {
      const all = ids === 'all';
      const set = new Set(all ? [] : ids);
      return updateFeed((i) => (all || set.has(i.id) ? { ...i, read: true } : i));
    },
    markUnread: (id) => updateFeed((i) => (i.id === id ? { ...i, read: false } : i)),

    openFile: async ({ url }) => (isDemo() ? demoNotice() : openUrl(fileAddress(url, { download: false }))),
    saveFile: async ({ url, name }) => {
      if (isDemo()) return demoNotice();
      if (!IS_EXT) return openUrl(fileAddress(url, { download: true }));
      try {
        return await chrome.downloads.download({ url: fileAddress(url, { download: true }), filename: safeName(name), saveAs: true });
      } catch (e) {
        if (/cancel/i.test(e.message)) return null; // "Save as" window closed
        throw e;
      }
    },
    /**
     * Extension and Android: everything goes to Downloads/Moodle+/<course or folder>/. A file that fails doesn't stop the others.
     * Android also sends 'files:progress' events { id, done, total }.
     */
    saveMany: async ({ files, folderName, id }) => {
      if (IS_WEB) throw new Error('[bulkDesktop] Downloading everything at once is not available here.');
      if (isDemo()) return demoNotice();
      await client.call('core_webservice_get_site_info'); // expired session: a clear error rather than unreadable files
      const list = planFiles(files.filter((f) => client.isSiteFile(f.url)));
      const folder = `Moodle+/${safeName(folderName, 'Moodle')}`;
      if (IS_NATIVE) {
        const r = await downloads().save({ id, folder, files: list.map((f) => ({ url: fileAddress(f.url, { download: true }), path: f.path, size: f.size || 0 })) });
        return { ...r, folder };
      }
      let failed = 0;
      let lastError = null;
      for (const f of list) {
        try {
          await chrome.downloads.download({ url: fileAddress(f.url, { download: true }), filename: `${folder}/${f.path}`, conflictAction: 'uniquify' });
        } catch (e) {
          failed++;
          lastError = e;
        }
      }
      if (failed && failed === list.length) throw lastError;
      return { saved: list.length - failed, failed };
    },

    copy: async (text) => {
      try {
        await navigator.clipboard.writeText(text);
      } catch (e) {
        // Clipboard refused (page without focus, old browser…): the classic way
        const area = document.createElement('textarea');
        area.value = text;
        area.style.cssText = 'position:fixed;opacity:0';
        document.body.append(area);
        area.select();
        const ok = document.execCommand('copy');
        area.remove();
        if (!ok) throw e;
      }
    },
    /** Moodle token, for the owner's own MCP server (fly secrets set MOODLE_TOKEN=…). */
    exportToken: async () => {
      if (!account || isDemo() || !account.token) throw new Error('[notLoggedIn] Not signed in');
      return { siteUrl: account.siteUrl, token: account.token };
    },
    openInMoodle: async (url) => {
      if (!url) return null;
      if (isDemo()) return demoNotice();
      return IS_NATIVE && sameSite(url) ? nativeOpenInMoodle(url) : openUrl(url);
    },
    openExternal: async (url) => openUrl(url),
    phonePairing: async () => null,

    setSettings: async (patch) => {
      const { settings: saved } = await db.update(['settings'], (cur) => ({ settings: Notify.changeSettings(cur.settings, patch) }));
      const s = readable(saved);
      if ('autoSyncMinutes' in patch) {
        await scheduleAutoSync();
        if (IS_EXT) toBackground({ type: 'schedule' });
      }
      if ('unfollowed' in patch) updateBadge(await db.get('feed'));
      if (IS_NATIVE) {
        if (patch.notifications) await askNotificationPermission();
        await runner('settings', { settings: s });
      }
      return s;
    },
    /** Web app: asks for permission (to be called straight from a tap, otherwise the iPhone refuses). */
    requestNotifications: async () => {
      if (webNotifications() === 'default') await Notification.requestPermission();
      return webNotifications();
    },
    testNotification: async () => {
      if (IS_EXT) return toBackground({ type: 'test' });
      if (IS_WEB) {
        if (!canNotify()) throw new Error('[notifDenied] Notifications are not allowed.');
        return showNotifications([Notify.notice('testOpen', currentLang)]);
      }
      const perm = await askNotificationPermission();
      if (!perm) throw new Error('[background] could not ask for permission');
      if (perm.notifications !== 'granted') throw new Error('[notifDenied] Notifications refused: allow them in the settings of Moodle+.');
      await runner('test', {}, true);
      await pushStateToRunner(); // by the way: makes sure the background task knows the account
    },
    checkInBackgroundNow: async () => runner('checkMoodle'),
    on: (channel, cb) => {
      (listeners[channel] = listeners[channel] || []).push(cb);
      return () => { listeners[channel] = listeners[channel].filter((x) => x !== cb); };
    },
  };
})();
