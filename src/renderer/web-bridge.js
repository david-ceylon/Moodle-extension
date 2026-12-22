'use strict';
/**
 * Version « navigateur » du pont `window.moodle` : extension Chrome, appli Android et web-app (iPhone).
 *
 * Sur l'ordinateur, `window.moodle` est fourni par Electron (preload.js) et parle au processus principal.
 * Ici, ce fichier fournit la même API, mais :
 *  - les données sont stockées dans le navigateur (IndexedDB) ;
 *  - les appels à Moodle partent directement de l'appareil (l'API Web Services de Moodle autorise le CORS).
 *
 * Connexion :
 *  - WEB-APP : par JUMELAGE. L'ordinateur (déjà connecté avec la 2FA) affiche un QR code contenant l'adresse
 *    du site et le jeton ; le téléphone le scanne (ou on y colle le lien) et c'est tout.
 *  - ANDROID (Capacitor) : comme sur l'ordinateur. Un navigateur intégré ouvre la page Moodle (mot de passe
 *    + 2FA) et intercepte la redirection finale  moodlemobile://token=…
 *  - EXTENSION : la même chose, dans une fenêtre de Chrome.
 */
(function () {
  if (window.moodle) return; // Electron : rien à faire

  const { MoodleClient, isAuthError, findSite, normalizeSiteUrl, safeName, planFiles } = window.MoodleClientLib;
  const Sync = window.MoodleSync;
  const IS_NATIVE = !!(window.Capacitor && window.Capacitor.isNativePlatform && window.Capacitor.isNativePlatform());
  // Extension Chrome : page de l'extension (chrome-extension://…) avec accès aux API chrome.*
  const IS_EXT = !!(window.chrome && chrome.runtime && chrome.runtime.id && location.protocol === 'chrome-extension:');
  const IS_WEB = !IS_NATIVE && !IS_EXT;
  const VERSION = '__VERSION__'; // remplacé par scripts/build-web.js
  const URL_SCHEME = 'moodlemobile';
  // Moodle ne délivre la « connexion automatique » qu'aux applis qui s'annoncent comme l'appli Moodle.
  const NATIVE_HEADERS = { 'User-Agent': 'Mozilla/5.0 (Linux; Android) MoodleMobile Moodle+' };
  const DEFAULT_SETTINGS = { autoSyncMinutes: 30, notifications: true, theme: 'system', ...Sync.DEFAULT_NOTIFY };
  const DEMO_ACCOUNT = { demo: true, siteUrl: 'https://moodle.demo-universite.fr', siteName: 'Moodle — Université de Démonstration' };
  const DAY = 86400;
  const RUNNER_LABEL = 'fr.moodleplus.check'; // = plugins.BackgroundRunner.label dans capacitor.config.json
  // Noms natifs EXACTS des plugins (ceux passés à registerPlugin par leurs bibliothèques officielles).
  // ⚠️ La tâche d'arrière-plan s'appelle « CapacitorBackgroundRunner », pas « BackgroundRunner ».
  const PLUGIN_RUNNER = 'CapacitorBackgroundRunner';
  const PLUGIN_APP = 'App';

  // Langue : réglage choisi, sinon celle du navigateur (hébreu) ou le français
  const navLang = () => (/^(he|iw)/.test(navigator.language || '') ? 'he' : 'fr');
  const SMALL = {
    fr: { demoFile: 'Mode démonstration : les fichiers ne sont pas réels.', cancel: 'Annuler', close: 'Fermer', badLink: 'Ce lien de connexion n’est pas valide. Affichez-en un nouveau sur l’ordinateur.', replace: (from, to) => `Remplacer le compte actuel (${from}) par celui de ${to} ?`, testTitle: 'Moodle+ : notifications activées ✓', testBody: 'Vous serez prévenu des nouveautés quand Moodle+ est ouvert.' },
    en: { demoFile: 'Demo mode: files aren’t real.', cancel: 'Cancel', close: 'Close', badLink: 'This connection link isn’t valid. Show a new one on the computer.', replace: (from, to) => `Replace the current account (${from}) with the one from ${to}?`, testTitle: 'Moodle+: notifications enabled ✓', testBody: 'You’ll be told what’s new while Moodle+ is open.' },
    he: { demoFile: 'מצב הדגמה: הקבצים אינם אמיתיים.', cancel: 'ביטול', close: 'סגירה', badLink: 'קישור החיבור אינו תקין. הציגו קישור חדש במחשב.', replace: (from, to) => `להחליף את החשבון הנוכחי (${from}) בחשבון של ${to}?`, testTitle: 'Moodle+: ההתראות פעילות ✓', testBody: 'תקבלו התראה על חידושים כש-Moodle+ פתוח.' },
  };
  let currentLang = navLang();
  const say = (k) => (SMALL[currentLang] || SMALL.fr)[k];
  const within = (ms, promise) => Promise.race([promise, new Promise((r) => { setTimeout(r, ms, null); })]);

  // ---------- Stockage clé/valeur sur IndexedDB (voir web-core.js) ----------
  const db = window.MoodleWebCore.openKV();

  // ---------- Événements (même interface que le preload Electron) ----------
  const listeners = {};
  const emit = (ch, p) => (listeners[ch] || []).slice().forEach((cb) => cb(p));

  // Compte et client gardés en mémoire : ouvrir un fichier doit être immédiat, sinon l'iPhone bloque le nouvel onglet
  let account = null;
  let client = null;
  let current = null; // synchronisation en cours : { client, promise }
  let syncError = null; // message de la dernière synchronisation ratée
  let expiredShown = false; // l'écran « session expirée » a déjà été montré
  let timer = null;

  function buildClient(acc) {
    if (acc.demo) return window.MoodleDemo.createDemoClient();
    const c = new MoodleClient(acc.siteUrl, acc.token);
    if (IS_NATIVE) c.extraHeaders = NATIVE_HEADERS;
    return c;
  }

  /** Relit le compte enregistré : il a pu changer dans un autre onglet. */
  async function loadAccount() {
    const acc = (await db.get('account')) || null;
    const same = !!acc && !!account && acc.siteUrl === account.siteUrl && acc.token === account.token && !!acc.demo === !!account.demo;
    if (!same) client = acc ? buildClient(acc) : null;
    account = acc;
    return acc;
  }

  async function settings() {
    const s = { ...DEFAULT_SETTINGS, ...((await db.get('settings')) || {}) };
    currentLang = s.lang || navLang();
    return s;
  }

  async function publicState() {
    const acc = await loadAccount();
    let data = (acc && (await db.get('data'))) || null;
    const user = data && data.site && data.site.user;
    // Le jeton n'est pas enregistré avec les données : on ne l'ajoute que pour afficher la photo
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

  // ---------- Appli Android : tâche d'arrière-plan (vérifie Moodle même appli fermée) ----------

  function nativePlugin(name) {
    const C = window.Capacitor;
    if (!C) return null;
    return (C.Plugins && C.Plugins[name]) || (C.registerPlugin ? C.registerPlugin(name) : null);
  }

  /** Envoie un événement à la tâche d'arrière-plan. `strict` : remonte l'erreur au lieu de l'ignorer. */
  async function runner(event, details = {}, strict = false) {
    if (!IS_NATIVE) return null;
    try {
      const BR = nativePlugin(PLUGIN_RUNNER);
      if (!BR) throw new Error('plugin d’arrière-plan introuvable');
      return await BR.dispatchEvent({ label: RUNNER_LABEL, event, details });
    } catch (e) {
      console.warn('Tâche d’arrière-plan :', e && e.message);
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
      console.warn('Autorisation des notifications :', e && e.message);
      return null;
    }
  }

  /** Transmet à la tâche d'arrière-plan ce qu'il faut pour vérifier Moodle seule (et envoie les rappels dus). */
  async function pushStateToRunner() {
    if (!IS_NATIVE) return;
    const acc = await db.get('account');
    const data = await db.get('data');
    if (!acc || acc.demo || !data) return;
    await runner('syncState', {
      account: { siteUrl: acc.siteUrl, token: acc.token },
      snapshot: await db.get('snapshot'),
      lastSync: await db.get('lastSync'),
      settings: { ...(await settings()), lang: currentLang },
      deadlines: data.deadlines,
      courses: data.courses.map((c) => ({ id: c.id, tag: c.tag, shortname: c.shortname, fullname: c.fullname })),
    });
  }

  // ---------- Synchronisation ----------

  /**
   * Lance une synchronisation (ou rejoint celle qui est en cours). Rejette en cas d'échec.
   * `manual` : demandée par l'utilisateur → tous les cours sont vérifiés, même ceux terminés depuis longtemps.
   */
  function runSync({ manual = false } = {}) {
    if (!client) return Promise.reject(new Error('[notLoggedIn] Non connecté'));
    if (current && current.client === client) return current.promise;
    const mine = { client };
    current = mine;
    mine.promise = syncWith(mine.client, manual).then(
      (r) => { syncError = null; expiredShown = false; return r; },
      (e) => {
        if (mine.client !== client || e.code === 'cancelled') throw Object.assign(new Error('[cancelled] Compte modifié pendant la synchronisation'), { code: 'cancelled' });
        syncError = e.message;
        if (isAuthError(e) && (manual || !expiredShown)) {
          expiredShown = true;
          emit('auth:expired', {});
        }
        throw e;
      },
    ).finally(async () => {
      if (current !== mine) return; // une autre synchronisation (autre compte) a pris le relais
      current = null;
      emit('sync:progress', null);
      emit('state', await publicState());
    });
    return mine.promise;
  }
  /** Synchronisation automatique : un échec n'est pas signalé (l'affichage garde les données précédentes). */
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
    if (!r.first && r.newItems.length) notifyNewItems(r.newItems, r.data).catch(() => {});
    if (IS_WEB) webReminders(r.data, now).catch(() => {});
    if (IS_EXT) { updateBadge(r.feed); toBackground({ type: 'synced' }); } // les autres onglets Moodle+ se rafraîchissent
    pushStateToRunner();
    return { newItems: r.newItems.length };
  }

  /** Synchronise si les données datent (sauf si l'utilisateur a désactivé la synchro automatique). */
  async function syncIfStale(maxAgeSeconds) {
    if (!(await loadAccount())) return;
    const last = (await db.get('lastSync')) || 0;
    if (last && !(await settings()).autoSyncMinutes) return;
    if (Date.now() / 1000 - last >= maxAgeSeconds) autoSync();
  }

  async function scheduleAutoSync() {
    clearInterval(timer);
    if (IS_EXT) return; // c'est la tâche de fond qui vérifie régulièrement, onglet ouvert ou non
    const minutes = (await settings()).autoSyncMinutes;
    clearInterval(timer);
    if (minutes && account) timer = setInterval(autoSync, minutes * 60000);
  }

  // ---------- Notifications ----------

  /** Web-app : 'granted', 'denied', 'default' (jamais demandé) ou 'unsupported' (iPhone : seulement depuis l'écran d'accueil). */
  function webNotifications() {
    if (!IS_WEB) return null;
    return 'Notification' in window ? Notification.permission : 'unsupported';
  }
  const canNotify = () => IS_EXT || webNotifications() === 'granted';

  /** Affiche une notification : chrome.notifications (extension), sinon notification du navigateur. `route` : écran ouvert quand on la touche. */
  async function showNotif(n, route) {
    try {
      if (IS_EXT) {
        chrome.notifications.create('mp-' + (n.key || Date.now()), { type: 'basic', iconUrl: chrome.runtime.getURL('icons/icon-128.png'), title: n.title, message: n.largeBody || n.body || '', priority: 1 });
        return;
      }
      const reg = await navigator.serviceWorker?.getRegistration();
      if (reg) await reg.showNotification(n.title, { body: n.largeBody || n.body, icon: 'icon-192.png', tag: n.key, data: { route } });
      else new Notification(n.title, { body: n.largeBody || n.body });
    } catch { /* notifications indisponibles */ }
  }

  async function notifyNewItems(items, data) {
    const s = await settings();
    if (IS_NATIVE || !s.notifications || !canNotify()) return;
    const wanted = Sync.filterForNotification(items, s);
    Sync.buildNotifications(wanted, data, 3, currentLang).forEach((n, i) => showNotif({ key: `new:${Date.now()}:${i}`, ...n }, { view: 'feed' }));
  }

  // Web-app (iPhone…) : rappels d'échéance quand elle est ouverte (pas d'arrière-plan possible pour un site web)
  async function webReminders(data, now) {
    const s = await settings();
    if (!s.notifications || !s.notifyReminders || !canNotify()) return;
    let due = [];
    await db.update(['sentReminders'], (cur) => {
      const r = Sync.dueReminders(Sync.followed(data.deadlines, s), cur.sentReminders || {}, now, data, currentLang);
      due = r.reminders;
      return { sentReminders: r.sent };
    });
    due.forEach((n) => showNotif(n, { view: 'deadlines' }));
  }

  // ---------- Compte : connexion, jumelage, démo, déconnexion ----------

  /**
   * Enregistre le compte. Les données déjà présentes ne sont gardées que si c'est la même personne qui se reconnecte.
   * `fromLink` : lien de jumelage ouvert. Il peut venir de quelqu'un d'autre, ou être périmé : on ne remplace pas un compte
   * qui marche sans demander. Renvoie false si rien n'a changé.
   */
  async function connect(acc, { fromLink = false } = {}) {
    const next = buildClient(acc);
    const prev = await loadAccount();
    let keep = !!prev && !prev.demo && !acc.demo && prev.siteUrl === acc.siteUrl;
    const data = keep ? await db.get('data') : null;
    const user = data && data.site && data.site.user;
    if (user) {
      const info = await next.call('core_webservice_get_site_info').catch((e) => {
        if (fromLink && isAuthError(e)) throw new Error('[badPairing] Lien de connexion périmé');
        return null;
      });
      keep = !info || info.userid === user.id;
      if (!keep && fromLink && !confirm(say('replace')(user.fullname, Sync.oneLine(info.fullname)))) return false;
    }
    if (keep) await db.set('account', acc);
    else await db.reset([], { account: acc, settings: Sync.settingsForSite(await db.get('settings'), acc.siteUrl) });
    account = acc;
    client = next;
    syncError = null;
    expiredShown = false;
    if (!IS_EXT && navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {}); // évite que le navigateur efface les données
    return true;
  }

  /** L'interface s'affiche tout de suite ; la première synchronisation continue et montre sa progression. */
  async function afterConnect() {
    runSync({ manual: true }).catch(() => {});
    await scheduleAutoSync();
    if (IS_EXT) toBackground({ type: 'schedule' });
    askNotificationPermission();
    return publicState();
  }

  // Lien de jumelage :  https://…/#pair=<base64url(JSON { s: site, n: nom, t: jeton })>
  function encodePairing(acc) {
    const bytes = new TextEncoder().encode(JSON.stringify({ s: acc.siteUrl, n: acc.siteName, t: acc.token }));
    return btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  }

  function decodePairing(text) {
    try {
      const code = /#pair=([A-Za-z0-9_-]+)/.exec(String(text || ''))[1];
      const json = JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(code.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0))));
      const u = new URL(json.s);
      if (!isSecure(u) || typeof json.t !== 'string' || !json.t) throw new Error('lien incomplet');
      return { siteUrl: String(json.s).replace(/\/+$/, ''), siteName: String(json.n || u.hostname), token: json.t };
    } catch {
      throw new Error('[badPairing] Lien de connexion invalide');
    }
  }

  const isSecure = (u) => u.protocol === 'https:' || /^(localhost|127\.0\.0\.1)$/.test(u.hostname);

  async function consumePairingLink() {
    if (!IS_WEB || !location.hash.startsWith('#pair=')) return false;
    const { hash } = location;
    history.replaceState(null, '', location.pathname + location.search); // le jeton disparaît de la barre d'adresse
    await settings(); // langue des messages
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

  /** Adresse qui demande à Moodle un jeton pour l'appli (connexion habituelle de l'établissement, 2FA comprise). */
  function launchAddress({ siteUrl, launchUrl }) {
    const url = new URL(launchUrl || `${siteUrl}/admin/tool/mobile/launch.php`);
    url.searchParams.set('service', 'moodle_mobile_app');
    url.searchParams.set('passport', Math.random().toString(36).slice(2, 12));
    url.searchParams.set('urlscheme', URL_SCHEME);
    return url.toString();
  }

  /** S'exécute DANS la page launch.php : lien de retour vers l'appli, ou page d'erreur de Moodle (quelle que soit sa langue). */
  function inspectLaunchPage() {
    const a = document.getElementById('launchapp');
    const text = document.body ? document.body.innerText.slice(0, 2000) : '';
    return {
      link: a ? a.getAttribute('href') : null,
      error: !a && (!!document.querySelector('[data-rel="fatalerror"], .errorbox, .errorcode') || /pluginnotenabledorconfigured|enablewsdescription|n'est pas activ|not enabled/i.test(text)),
    };
  }
  const refused = () => new Error('[wsDisabled] Ce Moodle n’autorise pas la connexion par l’application mobile.');
  const cancelled = () => new Error('[cancelled] Connexion annulée.');

  // ---------- Extension Chrome ----------
  const toBackground = (msg) => { try { return chrome.runtime.sendMessage(msg).catch(() => null); } catch { return Promise.resolve(null); } };

  async function updateBadge(feed) {
    if (!IS_EXT) return;
    const n = Sync.followed(feed, await settings()).filter((i) => !i.read).length;
    try {
      chrome.action.setBadgeBackgroundColor({ color: '#5b5bf0' });
      chrome.action.setBadgeText({ text: n ? (n > 99 ? '99+' : String(n)) : '' });
    } catch { /* pas d'icône */ }
  }

  /** Chrome demande une fois à l'utilisateur d'autoriser l'extension à lire SON Moodle (déjà accordé pour le site par défaut). */
  async function ensureHostPermission(siteUrl) {
    const origins = [new URL(siteUrl).origin + '/*'];
    if (await chrome.permissions.contains({ origins })) return;
    if (!(await chrome.permissions.request({ origins }).catch(() => false))) throw new Error('[permission] Autorisation refusée pour ce site.');
  }

  /** Oublie la session Moodle (et rien d'autre : ni l'établissement, ni « se souvenir de cet appareil »). */
  async function clearMoodleSession(siteUrl) {
    const { hostname } = new URL(siteUrl);
    const cookies = await chrome.cookies.getAll({ domain: hostname });
    await Promise.all(cookies
      .filter((c) => c.name.startsWith('MoodleSession') && c.domain.replace(/^\./, '') === hostname)
      .map((c) => chrome.cookies.remove({ url: `http${c.secure ? 's' : ''}://${hostname}${c.path}`, name: c.name, storeId: c.storeId }).catch(() => {})));
  }

  /**
   * Connexion dans une fenêtre Chrome : la page de l'établissement (mot de passe + 2FA) s'ouvre normalement,
   * et l'extension repère la redirection finale  moodlemobile://token=…  (en-tête Location de launch.php,
   * ou lien « launchapp » de la page de confirmation) grâce à l'API webRequest.
   */
  async function extLogin(site) {
    const { siteUrl } = site;
    await ensureHostPermission(siteUrl); // l'adresse officielle du site peut différer de celle qui a été tapée
    const address = launchAddress(site);
    const urls = [new URL(siteUrl).origin + '/*'];
    let winId = null;
    let tabId = null; // onglet de la fenêtre de connexion (les événements réseau ne donnent que l'onglet)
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
        else finish(new Error('[invalidToken] Jeton de connexion invalide reçu de Moodle.'));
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
          // Moodle refuse si l'on était déjà connecté (il exige une vraie connexion) : on oublie sa session et on recommence
          if (retried) return finish(refused());
          retried = true;
          await clearMoodleSession(siteUrl);
          chrome.tabs.update(id, { url: address });
        } catch { /* page en cours de chargement */ }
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
          if (done) chrome.windows.remove(winId).catch(() => {}); // déjà connecté : le jeton est arrivé avant la fenêtre
        })
        .catch((e) => finish(new Error('[unreachable] ' + e.message)));
    });
  }

  // ---------- Appli Android : navigateur intégré (cordova-plugin-inappbrowser) ----------
  const IAB_STYLE = 'location=yes,zoom=no,hardwareback=yes,footer=no,toolbarcolor=#5b5bf0,closebuttoncolor=#ffffff,navigationbuttoncolor=#ffffff';

  function waitForIAB() {
    return new Promise((resolve, reject) => {
      const t0 = Date.now();
      (function check() {
        if (window.cordova && window.cordova.InAppBrowser) return resolve(window.cordova.InAppBrowser);
        if (Date.now() - t0 > 10000) return reject(new Error('[iab] Le navigateur intégré n’a pas démarré.'));
        setTimeout(check, 100);
      })();
    });
  }

  async function nativeLogin(site) {
    const IAB = await waitForIAB();
    const address = launchAddress(site);
    return new Promise((resolve, reject) => {
      let done = false;
      // clearsessioncache : repart d'une session Moodle neuve (les cookies « se souvenir de cet appareil » de la 2FA sont conservés)
      const ref = IAB.open(address, '_blank', `${IAB_STYLE},clearsessioncache=yes,clearcache=no,hidenavigationbuttons=no,closebuttoncaption=${say('cancel')}`);
      const finish = (err, res) => {
        if (done) return;
        done = true;
        try { ref.close(); } catch { /* déjà fermé */ }
        if (err) reject(err); else resolve(res);
      };
      const capture = (u) => {
        if (!u || !u.startsWith(URL_SCHEME + '://')) return false;
        const decoded = decodeTokenUrl(u);
        if (decoded) finish(null, decoded);
        else finish(new Error('[invalidToken] Jeton de connexion invalide reçu de Moodle.'));
        return true;
      };
      ref.addEventListener('customscheme', (e) => capture(e && e.url));
      ref.addEventListener('loadstart', (e) => capture(e && e.url));
      ref.addEventListener('loaderror', (e) => {
        if (!e || capture(e.url)) return;
        // Serveur introuvable (-2), connexion impossible (-6), pas de réponse (-8) : Android afficherait une page d'erreur sans issue
        if ([-2, -6, -8].includes(e.code)) finish(new Error('[unreachable] ' + (e.message || 'Connexion impossible')));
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
    // Connexion automatique (comme l'appli officielle), limitée par Moodle à 1 fois / 6 min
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
      } catch { /* on ouvre simplement la page */ }
    }
    IAB.open(target, '_blank', `${IAB_STYLE},closebuttoncaption=${say('close')}`);
  }

  // ---------- Ouverture des liens et des fichiers ----------

  /**
   * Ouvre une adresse dans le navigateur. N'accepte que des pages web et des adresses e-mail.
   * ⚠️ Pas de `await` avant window.open : l'iPhone n'ouvre un onglet que pendant l'appui de l'utilisateur.
   */
  function openUrl(url) {
    let u;
    try { u = new URL(url); } catch { throw new Error('[badLink] Lien invalide'); }
    if (!['http:', 'https:', 'mailto:'].includes(u.protocol)) throw new Error('[badLink] Lien non pris en charge');
    if (IS_NATIVE) return waitForIAB().then((IAB) => { IAB.open(u.toString(), '_system'); });
    if (u.protocol === 'mailto:') location.href = u.toString();
    else if (IS_EXT) chrome.tabs.create({ url: u.toString() }); // onglet normal : la session Moodle de Chrome est utilisée
    else window.open(u.toString(), '_blank', 'noopener');
  }

  const sameSite = (url) => { try { return new URL(url).host === new URL(account.siteUrl).host; } catch { return false; } };
  const isDemo = () => !!(account && account.demo);
  const demoNotice = () => { alert(say('demoFile')); };
  const fileAddress = (url, opts) => (client ? client.fileUrl(url, opts) : url);

  // ---------- Démarrage ----------

  const ready = (async () => {
    const paired = await consumePairingLink();
    await loadAccount();
    await scheduleAutoSync();
    if (!account) return;
    if (paired) autoSync(); // tout de suite : l'écran montre la progression
    else setTimeout(() => syncIfStale(60).catch(() => {}), 500);
    if ((await settings()).notifications) askNotificationPermission();
  })();
  ready.catch(() => {}); // l'erreur est donnée à l'interface par getState()

  // Lien de jumelage ouvert alors que l'appli était déjà affichée
  window.addEventListener('hashchange', async () => {
    if (await consumePairingLink()) location.reload();
  });

  // Resynchroniser quand on revient sur l'appli (téléphone sorti de la poche, onglet réaffiché)
  const onReturn = () => syncIfStale(5 * 60).catch(() => {});
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') onReturn(); });

  if (IS_WEB && 'serviceWorker' in navigator) {
    navigator.serviceWorker.register('sw.js').catch(() => {});
    // Notification touchée : on affiche l'écran correspondant
    navigator.serviceWorker.addEventListener('message', (e) => { if (e.data && e.data.type === 'navigate' && e.data.route) emit('navigate', e.data.route); });
  }

  if (IS_EXT) {
    chrome.runtime.onMessage.addListener((msg) => {
      if (msg && msg.type === 'navigate' && msg.route) emit('navigate', msg.route);
      if (!msg || msg.type !== 'synced') return;
      // La tâche de fond (ou un autre onglet) a synchronisé : on recharge l'affichage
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
      let route = null; // écran demandé en touchant une notification (extension)
      if (IS_EXT) await db.update(['route'], (cur) => { route = cur.route || null; return { route: undefined }; });
      return { ...(await publicState()), route };
    },

    checkSite: async (input) => {
      if (IS_WEB) throw new Error('[pairingOnly] Sur téléphone, la connexion se fait par jumelage avec l’ordinateur.');
      if (!IS_EXT) return findSite(input);
      let siteUrl = normalizeSiteUrl(input);
      if (!isSecure(new URL(siteUrl))) siteUrl = siteUrl.replace(/^http:/, 'https:'); // Chrome n'autorise l'extension que sur https
      await ensureHostPermission(siteUrl);
      return findSite(siteUrl);
    },
    login: async ({ siteUrl, siteName, launchUrl }) => {
      if (IS_WEB) throw new Error('[pairingOnly] Sur téléphone, la connexion se fait par jumelage avec l’ordinateur.');
      const result = await (IS_EXT ? extLogin : nativeLogin)({ siteUrl, launchUrl });
      await connect({ siteUrl, siteName, launchUrl, token: result.token, privateToken: result.privateToken });
      return afterConnect();
    },
    /** Web-app : lien de connexion collé à la main (iPhone : l'appli de l'écran d'accueil ne partage pas ses données avec Safari). */
    pairWithLink: async (text) => {
      await connect(decodePairing(text));
      return afterConnect();
    },
    /** Lien pour connecter un autre appareil (ou l'appli de l'écran d'accueil) avec le compte actuel. */
    pairingLink: async () => {
      if (!account || isDemo()) throw new Error('[pairingFirst] Connectez-vous d’abord à votre Moodle.');
      return `${location.origin}${location.pathname}#pair=${encodePairing(account)}`;
    },
    startDemo: async () => {
      await connect(DEMO_ACCOUNT);
      await scheduleAutoSync();
      await runSync();
      return publicState();
    },
    logout: async () => {
      account = null;
      client = null; // une synchronisation en cours sera ignorée
      current = null;
      syncError = null;
      clearInterval(timer);
      await db.reset(['settings'], {});
      emit('sync:progress', null);
      if (IS_NATIVE) await within(4000, runner('logout')); // efface aussi le compte de la tâche d'arrière-plan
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
        if (/cancel/i.test(e.message)) return null; // fenêtre « Enregistrer sous » fermée
        throw e;
      }
    },
    /** Extension : tout arrive dans Téléchargements/Moodle+/<cours ou dossier>/. Un fichier en échec n'arrête pas les autres. */
    saveMany: async ({ files, folderName }) => {
      if (!IS_EXT) throw new Error('[bulkDesktop] Le téléchargement groupé n’est pas disponible ici.');
      if (isDemo()) return demoNotice();
      await client.call('core_webservice_get_site_info'); // session expirée : une erreur claire plutôt que des fichiers illisibles
      const list = planFiles(files.filter((f) => client.isSiteFile(f.url)));
      let failed = 0;
      let lastError = null;
      for (const f of list) {
        try {
          await chrome.downloads.download({ url: fileAddress(f.url, { download: true }), filename: `Moodle+/${safeName(folderName, 'Moodle')}/${f.path}`, conflictAction: 'uniquify' });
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
        // Presse-papiers refusé (page sans le focus, vieux navigateur…) : méthode classique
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
      if (!account || isDemo() || !account.token) throw new Error('[notLoggedIn] Non connecté');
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
      const { settings: saved } = await db.update(['settings'], (cur) => ({ settings: { ...(cur.settings || {}), ...patch } }));
      const s = { ...DEFAULT_SETTINGS, ...saved };
      currentLang = s.lang || navLang();
      if ('autoSyncMinutes' in patch) {
        await scheduleAutoSync();
        if (IS_EXT) toBackground({ type: 'schedule' });
      }
      if ('unfollowed' in patch) updateBadge(await db.get('feed'));
      if (IS_NATIVE) {
        if (patch.notifications) await askNotificationPermission();
        await runner('settings', { settings: { ...s, lang: currentLang } });
      }
      return s;
    },
    /** Web-app : demande l'autorisation (à appeler directement depuis un appui, sinon l'iPhone refuse). */
    requestNotifications: async () => {
      if (webNotifications() === 'default') await Notification.requestPermission();
      return webNotifications();
    },
    testNotification: async () => {
      if (IS_EXT) return toBackground({ type: 'test' });
      if (IS_WEB) {
        if (!canNotify()) throw new Error('[notifDenied] Notifications non autorisées.');
        return showNotif({ key: 'test', title: say('testTitle'), body: say('testBody') });
      }
      const perm = await askNotificationPermission();
      if (!perm) throw new Error('[background] autorisation impossible à demander');
      if (perm.notifications !== 'granted') throw new Error('[notifDenied] Notifications refusées : autorisez-les dans les paramètres de Moodle+.');
      await runner('test', {}, true);
      await pushStateToRunner(); // au passage : s'assure que la tâche d'arrière-plan connaît le compte
    },
    checkInBackgroundNow: async () => runner('checkMoodle'),
    on: (channel, cb) => {
      (listeners[channel] = listeners[channel] || []).push(cb);
      return () => { listeners[channel] = listeners[channel].filter((x) => x !== cb); };
    },
  };
})();
