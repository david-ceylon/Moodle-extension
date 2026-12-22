'use strict';
/**
 * Background task of the Android app (Capacitor "Background Runner" plugin).
 *
 * Android runs it about every 30 minutes, EVEN WITH THE APP CLOSED, in a small separate
 * JavaScript engine (QuickJS): no page, no DOM, no IndexedDB, no URL / URLSearchParams.
 * It uses the same logic as the app (MoodleClientLib, MoodleSync and MoodleNotify, added before this file
 * by scripts/build-web.js):
 *   1. fetches your courses on Moodle;
 *   2. compares with the last known snapshot → "new folder / file / announcement / grade" notification,
 *      straight away or later (quiet hours, daily summary);
 *   3. sends the deadline reminders, even when Moodle cannot be reached.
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
var MN = globalThis.MoodleNotify;
var KV_STATE = 'mp.state'; // { account: { siteUrl, token }, settings, lastSync, courses, deadlines, expiredNotified }
var KV_SNAP = 'mp.snapshot';
var KV_SENT = 'mp.reminders';
var KV_HELD = 'mp.held'; // news waiting for the end of the quiet hours or for the daily summary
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

function lang(state) {
  return (state && state.settings && state.settings.lang) || 'fr';
}

function notify(state, list) {
  if (!list.length) return;
  CapacitorNotifications.schedule(list.map(function (n) {
    return {
      id: MN.notificationId(n.key),
      title: n.title,
      body: n.body,
      largeBody: n.largeBody || n.body,
      autoCancel: true,
      smallIcon: 'ic_stat_moodleplus', // res/drawable-*/ic_stat_moodleplus.png (white "M+" outline)
      actionTypeId: MN.encodeRoute(n.route), // given back to the app when the notification is touched
      // One Android channel per kind of notification (see scripts/patch-background-runner.js)
      channelId: n.channel,
      channelName: MN.channelName(n.channel, lang(state)),
    };
  }));
}

function notificationsOn(state) {
  return !state.settings || state.settings.notifications !== false;
}

/** Sends the news (`items`, plus those that were waiting) and the reminders that are due. To be called at each check, even without news. */
function announce(state, items, now) {
  var common = { settings: state.settings, data: { courses: state.courses || [] }, now: now, lang: lang(state) };
  var news = MN.planNews(Object.assign({ items: items, held: kvGet(KV_HELD) }, common));
  var due = MN.planReminders(Object.assign({ deadlines: state.deadlines || [], sent: kvGet(KV_SENT) }, common));
  kvSet(KV_HELD, news.held);
  kvSet(KV_SENT, due.sent);
  notify(state, news.notifications.concat(due.reminders));
  return { newItems: news.count, reminders: due.reminders.length };
}

/** What the reminders need to know about the deadlines. */
function compactDeadlines(list) {
  return (list || []).map(function (d) {
    return { id: d.id, name: d.name, time: d.time, courseId: d.courseId, courseName: d.courseName, actionable: d.actionable };
  });
}

async function checkMoodle() {
  var state = kvGet(KV_STATE);
  if (!state || !state.account || !state.account.token) return { skipped: 'not signed in' };
  if (!notificationsOn(state)) return { skipped: 'notifications off' }; // nothing to announce: spare the battery
  try {
    var net = CapacitorDevice.getNetworkStatus();
    if (net && net.connected === false) return Object.assign({ skipped: 'offline' }, announce(state, [], Math.floor(Date.now() / 1000)));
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
      notify(state, [MN.notice('expired', lang(state))]);
    }
    announce(state, [], now);
    throw error;
  }

  var items = prevSnap ? MS.diff(data, prevSnap, state.lastSync || 0, now) : [];
  state.courses = data.courses.map(function (c) { return { id: c.id, tag: c.tag, shortname: c.shortname, fullname: c.fullname }; });
  state.deadlines = compactDeadlines(data.deadlines);
  state.lastSync = now;
  state.expiredNotified = false;
  var result = announce(state, items, now);
  kvSet(KV_SNAP, MS.buildSnapshot(data, prevSnap, now));
  kvSet(KV_STATE, state);
  return result;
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
  // A more recent check may have taken place in the background: the app's snapshot must not replace it (news announced twice).
  // Nor when the sync ended with the app off screen: the user hasn't seen its news, which still deserve a notification.
  var unseen = args.seen === false && !!kvGet(KV_SNAP);
  if (args.snapshot && !(sameAccount && (state.lastSync > args.lastSync || unseen))) {
    kvSet(KV_SNAP, args.snapshot);
    CapacitorKV.remove(KV_HELD); // on screen in the app
    state.lastSync = args.lastSync || 0;
  }
  state.account = args.account;
  state.settings = args.settings || state.settings || {};
  state.courses = args.courses || state.courses || [];
  state.deadlines = compactDeadlines(args.deadlines);
  state.expiredNotified = false;
  kvSet(KV_STATE, state);
  return { stored: true, reminders: announce(state, [], Math.floor(Date.now() / 1000)).reminders };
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
  CapacitorKV.remove(KV_HELD);
  return { cleared: true };
}));

addEventListener('test', handler(function () {
  var state = kvGet(KV_STATE) || {};
  notify(state, [MN.notice('test', lang(state))]);
  return { sent: true };
}));
