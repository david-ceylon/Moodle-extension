'use strict';
/**
 * Background task of the Android app (Capacitor "Background Runner" plugin).
 *
 * Android runs it about every 30 minutes, EVEN WITH THE APP CLOSED, in a small separate
 * JavaScript engine (QuickJS): no page, no DOM, no IndexedDB, no URL / URLSearchParams.
 * It uses the same logic as the app (MoodleClientLib + MoodleSync, added before this file
 * by scripts/build-web.js):
 *   1. fetches your courses on Moodle;
 *   2. compares with the last known snapshot → "new folder / file / announcement / grade" notification;
 *   3. sends the deadline reminders (less than 24 h, then less than 2 h).
 *
 * Events:
 *   checkMoodle  → run by Android at regular intervals (see capacitor.config.json)
 *   syncState    → sent by the app after each sync (account, snapshot, settings, deadlines)
 *   settings     → settings changed in the app
 *   logout       → signed out: everything is erased
 *   test         → test notification (button in the settings)
 */

var MC = globalThis.MoodleClientLib;
var MS = globalThis.MoodleSync;
var KV_STATE = 'mp.state'; // { account: { siteUrl, token }, settings, lastSync, courses, expiredNotified }
var KV_SNAP = 'mp.snapshot';
var KV_SENT = 'mp.reminders';
var DAY = 86400;
var HEADERS = { 'User-Agent': 'Mozilla/5.0 (Linux; Android) MoodleMobile Moodle+' };

function kvGet(key) {
  try {
    var r = CapacitorKV.get(key);
    var v = r && typeof r === 'object' ? r.value : r;
    return v ? JSON.parse(v) : null;
  } catch (e) {
    return null;
  }
}
function kvSet(key, value) {
  CapacitorKV.set(key, JSON.stringify(value));
}

/** fetch of the background engine → object that MoodleClient understands ({ ok, status, text() }). */
async function runnerFetch(url, opts) {
  var res = await fetch(url, { method: opts.method, headers: opts.headers, body: opts.body });
  var status = res.status;
  var text = typeof res.text === 'function' ? await res.text() : JSON.stringify(await res.json());
  return {
    ok: res.ok !== undefined ? res.ok : status >= 200 && status < 300,
    status: status,
    text: async function () { return text; },
    json: async function () { return JSON.parse(text); },
  };
}

function notify(list) {
  if (!list || !list.length) return;
  CapacitorNotifications.schedule(list.map(function (n) {
    return {
      id: MS.notificationId(n.key || n.title),
      title: n.title,
      body: n.body,
      largeBody: n.largeBody || n.body,
      autoCancel: true,
      smallIcon: 'ic_stat_moodleplus', // res/drawable-*/ic_stat_moodleplus.png (white "M+" outline)
    };
  }));
}

function lang(state) {
  return (state && state.settings && state.settings.lang) || 'fr';
}

var SMALL = {
  fr: { expiredTitle: 'Moodle+ : reconnexion nécessaire', expiredBody: 'Votre session Moodle a expiré. Ouvrez l’appli pour vous reconnecter.', testTitle: 'Moodle+ : notifications activées ✓', testBody: 'Vous serez prévenu des nouveaux fichiers, annonces, notes et échéances.' },
  en: { expiredTitle: 'Moodle+: please sign in again', expiredBody: 'Your Moodle session expired. Open the app to sign in again.', testTitle: 'Moodle+: notifications enabled ✓', testBody: 'You’ll be told about new files, announcements, grades and deadlines.' },
  he: { expiredTitle: 'Moodle+: נדרשת התחברות מחדש', expiredBody: 'תוקף ההתחברות ל-Moodle פג. פתחו את האפליקציה כדי להתחבר שוב.', testTitle: 'Moodle+: ההתראות פעילות ✓', testBody: 'תקבלו התראה על קבצים, הודעות, ציונים ומועדי הגשה חדשים.' },
};
function say(state, k) { return (SMALL[lang(state)] || SMALL.fr)[k]; }

function notificationsOn(state) {
  return !state.settings || state.settings.notifications !== false;
}

function sendReminders(state, deadlines, courses, now) {
  if (!notificationsOn(state) || (state.settings && state.settings.notifyReminders === false)) return 0;
  var r = MS.dueReminders(MS.followed(deadlines, state.settings), kvGet(KV_SENT) || {}, now, { courses: courses || [] }, lang(state));
  kvSet(KV_SENT, r.sent);
  notify(r.reminders);
  return r.reminders.length;
}

async function checkMoodle() {
  var state = kvGet(KV_STATE);
  if (!state || !state.account || !state.account.token) return { skipped: 'not signed in' };
  if (!notificationsOn(state)) return { skipped: 'notifications off' }; // nothing to announce: spare the battery
  try {
    var net = CapacitorDevice.getNetworkStatus();
    if (net && net.connected === false) return { skipped: 'hors ligne' };
  } catch (e) { /* unknown: try anyway */ }

  var client = new MC.MoodleClient(state.account.siteUrl, state.account.token, runnerFetch);
  client.extraHeaders = HEADERS;
  // In this engine, fetch blocks everything and a pending timer holds the task: no time limit and no pause
  client.timeout = 0;
  client.retryDelay = 0;
  var now = Math.floor(Date.now() / 1000);
  var prevSnap = kvGet(KV_SNAP);

  var data;
  var error = null;
  try {
    data = await MS.fetchEverything(client, { now: now, snapshot: prevSnap, dormantMaxAge: DAY });
  } catch (e) {
    error = e;
  }

  // Meanwhile, the app may have changed account, signed out or changed the settings
  var token = state.account.token;
  state = kvGet(KV_STATE);
  if (!state || !state.account || state.account.token !== token) return { skipped: 'account changed' };

  if (error) {
    if (MC.isAuthError(error) && !state.expiredNotified) {
      state.expiredNotified = true;
      kvSet(KV_STATE, state);
      notify([{ key: 'expired', title: say(state, 'expiredTitle'), body: say(state, 'expiredBody') }]);
    }
    throw error;
  }

  var sentNew = 0;
  if (prevSnap) {
    var items = MS.filterForNotification(MS.diff(data, prevSnap, state.lastSync || 0, now), state.settings);
    var notes = MS.buildNotifications(items, data, 4, lang(state)).map(function (n, i) { return Object.assign({ key: 'new:' + now + ':' + i }, n); });
    notify(notes);
    sentNew = items.length;
  }
  kvSet(KV_SNAP, MS.buildSnapshot(data, prevSnap, now));
  state.lastSync = now;
  state.expiredNotified = false;
  state.courses = data.courses.map(function (c) { return { id: c.id, tag: c.tag, shortname: c.shortname, fullname: c.fullname }; });
  kvSet(KV_STATE, state);
  var reminders = sendReminders(state, data.deadlines, state.courses, now);
  return { newItems: sentNew, reminders: reminders };
}

function handler(fn) {
  return function (resolve, reject, args) {
    Promise.resolve()
      .then(function () { return fn(args || {}); })
      .then(function (r) { resolve(r || {}); })
      .catch(function (e) {
        console.error('Moodle+ background task: ' + (e && e.message ? e.message : e));
        resolve({ error: String(e && e.message ? e.message : e) }); // always finish, otherwise Android kills the task
      });
  };
}

addEventListener('checkMoodle', handler(checkMoodle));

addEventListener('syncState', handler(function (args) {
  var state = kvGet(KV_STATE) || {};
  var sameAccount = !!state.account && !!args.account && state.account.siteUrl === args.account.siteUrl && state.account.token === args.account.token;
  // A more recent check may have taken place in the background: the app's snapshot must not replace it (news announced twice)
  if (args.snapshot && !(sameAccount && state.lastSync > args.lastSync)) {
    kvSet(KV_SNAP, args.snapshot);
    state.lastSync = args.lastSync || 0;
  }
  state.account = args.account;
  state.settings = args.settings || state.settings || {};
  state.courses = args.courses || state.courses || [];
  state.expiredNotified = false;
  kvSet(KV_STATE, state);
  var reminders = sendReminders(state, args.deadlines || [], state.courses, Math.floor(Date.now() / 1000));
  return { stored: true, reminders: reminders };
}));

addEventListener('settings', handler(function (args) {
  var state = kvGet(KV_STATE) || {};
  state.settings = Object.assign({}, state.settings || {}, args.settings || {});
  kvSet(KV_STATE, state);
  return { stored: true };
}));

addEventListener('logout', handler(function () {
  CapacitorKV.remove(KV_STATE);
  CapacitorKV.remove(KV_SNAP);
  CapacitorKV.remove(KV_SENT);
  return { cleared: true };
}));

addEventListener('test', handler(function () {
  var state = kvGet(KV_STATE) || {};
  notify([{ key: 'test', title: say(state, 'testTitle'), body: say(state, 'testBody') }]);
  return { sent: true };
}));
