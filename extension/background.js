'use strict';
/**
 * Background task of the Moodle+ Chrome extension (service worker).
 *  - Click on the icon → opens (or brings back) the Moodle+ tab.
 *  - Every 30 min (adjustable), even with the tab closed as long as Chrome runs: syncs Moodle,
 *    updates the counter on the icon and sends the notifications (news + deadline reminders).
 * Same logic and same storage (IndexedDB) as the page: moodle-client.js, sync.js, notify.js, web-core.js.
 */
importScripts('shared/moodle-client.js', 'shared/sync.js', 'shared/notify.js', 'shared/web-core.js');

const { MoodleClient, isAuthError } = self.MoodleClientLib;
const N = self.MoodleNotify;
const { openKV, syncOnce, announce } = self.MoodleWebCore;
const db = openKV();
const ALARM = 'moodle-check';
const APP = chrome.runtime.getURL('app.html');
const DAY = 86400;

async function settings() {
  const saved = (await db.get('settings')) || {};
  return { ...N.completeSettings(saved), lang: saved.lang || N.defaultLang(self.navigator.language) };
}

/** Creates the notifications and waits until they exist (Chrome may put the service worker to sleep right after). */
function notify(list) {
  return Promise.all(list.map((n) => chrome.notifications.create(`mp-${n.key}|${N.encodeRoute(n.route) || ''}`, {
    type: 'basic',
    iconUrl: 'icons/icon-128.png',
    title: n.title,
    message: n.largeBody || n.body || '',
    priority: 1,
  }).catch((e) => console.warn('Notification :', e && e.message))));
}

async function setBadge(feed) {
  const n = N.followed(feed, await settings()).filter((i) => !i.read).length;
  chrome.action.setBadgeBackgroundColor({ color: '#5b5bf0' });
  chrome.action.setBadgeText({ text: n ? (n > 99 ? '99+' : String(n)) : '' });
}

/** (Re)schedules the regular check according to the account and the settings. */
async function schedule() {
  await chrome.alarms.clear(ALARM);
  const acc = await db.get('account');
  await setBadge(acc ? await db.get('feed') : []);
  if (!acc || acc.demo) return;
  const s = await settings();
  // Even with automatic sync turned off, a check every 30 min is kept for the deadline reminders
  chrome.alarms.create(ALARM, { delayInMinutes: 1, periodInMinutes: Math.max(15, s.autoSyncMinutes || 30) });
}

/** Expired session: a single warning, until the next successful sync. */
async function warnExpired(s) {
  let already = false;
  await db.update(['expiredNotified'], (cur) => { already = !!cur.expiredNotified; return { expiredNotified: true }; });
  if (!already && s.notifications) await notify([N.notice('expired', s.lang)]);
}

/** Checks Moodle. `minAge`: doesn't ask the site again if the last sync is less than `minAge` seconds old. */
async function checkNow(minAge) {
  const acc = await db.get('account');
  if (!acc || acc.demo) return { skipped: true };
  const s = await settings();
  let data = await db.get('data');
  let items = [];
  const age = Date.now() / 1000 - ((await db.get('lastSync')) || 0);
  if (s.autoSyncMinutes && age >= minAge) {
    try {
      const r = await syncOnce({ db, client: new MoodleClient(acc.siteUrl, acc.token), dormantMaxAge: DAY });
      data = r.data;
      if (!r.first) items = r.newItems;
      await setBadge(r.feed);
      chrome.runtime.sendMessage({ type: 'synced' }).catch(() => {}); // open tab → it refreshes itself
    } catch (e) {
      if (isAuthError(e)) await warnExpired(s);
    }
  }
  // Without news too: some may have been waiting for the end of the quiet hours or for the daily summary
  const { notifications, newItems, reminders } = await announce({ db, items, data, settings: s });
  await notify(notifications);
  return { newItems, reminders };
}

let checking = null;
function check(minAge = 0) {
  if (checking) return checking;
  // Chrome stops this task after 30 s without activity, and waiting for an answer from Moodle doesn't count: show a sign of life
  const keepAwake = setInterval(() => { chrome.runtime.getPlatformInfo().catch(() => {}); }, 20000);
  checking = checkNow(minAge).finally(() => { clearInterval(keepAwake); checking = null; });
  return checking;
}

/** Opens the Moodle+ tab (or brings back the one already open), on the screen `route` if there is one. */
async function openApp(route) {
  try {
    const tabs = await chrome.runtime.getContexts({ contextTypes: ['TAB'], documentUrls: [APP] });
    if (tabs.length && tabs[0].tabId >= 0) {
      const tab = await chrome.tabs.update(tabs[0].tabId, { active: true });
      await chrome.windows.update(tab.windowId, { focused: true });
      if (route) chrome.runtime.sendMessage({ type: 'navigate', route }).catch(() => {});
      return;
    }
  } catch { /* open a new tab */ }
  if (route) await db.set('route', route); // read by the page when it opens
  chrome.tabs.create({ url: APP });
}

/** Screen of a notification, written in its identifier (see notify). */
const routeFor = (id) => N.decodeRoute(id.slice(id.indexOf('|') + 1));

chrome.runtime.onInstalled.addListener((details) => {
  schedule();
  if (details.reason === 'install') chrome.tabs.create({ url: APP });
});
chrome.runtime.onStartup.addListener(schedule);
chrome.alarms.onAlarm.addListener((alarm) => { if (alarm.name === ALARM) check(120).catch(() => {}); });
chrome.action.onClicked.addListener(() => openApp());
chrome.notifications.onClicked.addListener((id) => { openApp(routeFor(id)); chrome.notifications.clear(id); });
chrome.runtime.onMessage.addListener((msg, _sender, reply) => {
  if (!msg) return false;
  if (msg.type === 'schedule') schedule();
  if (msg.type === 'test') settings().then((s) => notify([N.notice('test', s.lang)]));
  if (msg.type === 'notify') notify(msg.list); // the page has synced
  if (msg.type === 'check') { check().then(reply, () => reply(null)); return true; }
  return false;
});
