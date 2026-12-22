'use strict';
/**
 * Background task of the Moodle+ Chrome extension (service worker).
 *  - Click on the icon → opens (or brings back) the Moodle+ tab.
 *  - Every 30 min (adjustable), even with the tab closed as long as Chrome runs: syncs Moodle,
 *    updates the counter on the icon and sends the notifications (news + deadline reminders).
 * Same logic and same storage (IndexedDB) as the page: moodle-client.js, sync.js, web-core.js.
 */
importScripts('shared/moodle-client.js', 'shared/sync.js', 'shared/web-core.js');

const { MoodleClient, isAuthError } = self.MoodleClientLib;
const S = self.MoodleSync;
const db = self.MoodleWebCore.openKV();
const ALARM = 'moodle-check';
const APP = chrome.runtime.getURL('app.html');
const DAY = 86400;
const DEFAULTS = { autoSyncMinutes: 30, notifications: true, ...S.DEFAULT_NOTIFY };
const SMALL = {
  fr: { expiredTitle: 'Moodle+ : reconnexion nécessaire', expiredBody: 'Votre session Moodle a expiré. Ouvrez Moodle+ pour vous reconnecter.', testTitle: 'Moodle+ : notifications activées ✓', testBody: 'Vous serez prévenu des nouveaux fichiers, annonces, notes et échéances.' },
  en: { expiredTitle: 'Moodle+: please sign in again', expiredBody: 'Your Moodle session expired. Open Moodle+ to sign in again.', testTitle: 'Moodle+: notifications enabled ✓', testBody: 'You’ll be told about new files, announcements, grades and deadlines.' },
  he: { expiredTitle: 'Moodle+: נדרשת התחברות מחדש', expiredBody: 'תוקף ההתחברות ל-Moodle פג. פתחו את Moodle+ כדי להתחבר שוב.', testTitle: 'Moodle+: ההתראות פעילות ✓', testBody: 'תקבלו התראה על קבצים, הודעות, ציונים ומועדי הגשה חדשים.' },
};

async function settings() {
  return { ...DEFAULTS, ...((await db.get('settings')) || {}) };
}
const lang = (s) => s.lang || (/^(he|iw)/.test(self.navigator.language || '') ? 'he' : 'fr');
const say = (s, k) => (SMALL[lang(s)] || SMALL.fr)[k];

/** Creates the notifications and waits until they exist (Chrome may put the service worker to sleep right after). */
function notify(list) {
  return Promise.all((list || []).map((n) => chrome.notifications.create('mp-' + n.key, {
    type: 'basic',
    iconUrl: 'icons/icon-128.png',
    title: n.title,
    message: n.largeBody || n.body || '',
    priority: 1,
  }).catch((e) => console.warn('Notification :', e && e.message))));
}

async function setBadge(feed) {
  const n = S.followed(feed, await settings()).filter((i) => !i.read).length;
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

async function reminders(data, s) {
  if (!s.notifications || !s.notifyReminders || !data) return 0;
  let due = [];
  await db.update(['sentReminders'], (cur) => {
    const r = S.dueReminders(S.followed(data.deadlines, s), cur.sentReminders || {}, Math.floor(Date.now() / 1000), data, lang(s));
    due = r.reminders;
    return { sentReminders: r.sent };
  });
  await notify(due);
  return due.length;
}

/** Expired session: a single warning, until the next successful sync. */
async function warnExpired(s) {
  let already = false;
  await db.update(['expiredNotified'], (cur) => { already = !!cur.expiredNotified; return { expiredNotified: true }; });
  if (!already && s.notifications) await notify([{ key: 'expired', title: say(s, 'expiredTitle'), body: say(s, 'expiredBody') }]);
}

/** Checks Moodle. `minAge`: doesn't ask the site again if the last sync is less than `minAge` seconds old. */
async function checkNow(minAge) {
  const acc = await db.get('account');
  if (!acc || acc.demo) return { skipped: true };
  const s = await settings();
  let data = await db.get('data');
  let newItems = 0;
  const age = Date.now() / 1000 - ((await db.get('lastSync')) || 0);
  if (s.autoSyncMinutes && age >= minAge) {
    try {
      const r = await self.MoodleWebCore.syncOnce({ db, client: new MoodleClient(acc.siteUrl, acc.token), dormantMaxAge: DAY });
      data = r.data;
      if (!r.first && s.notifications) {
        const items = S.filterForNotification(r.newItems, s);
        newItems = items.length;
        await notify(S.buildNotifications(items, data, 4, lang(s)).map((n, i) => ({ key: `new:${Date.now()}:${i}`, ...n })));
      }
      await setBadge(r.feed);
      chrome.runtime.sendMessage({ type: 'synced' }).catch(() => {}); // open tab → it refreshes itself
    } catch (e) {
      if (isAuthError(e)) await warnExpired(s);
    }
  }
  return { newItems, reminders: await reminders(data, s) };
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

/** Screen matching a notification, from its identifier. */
function routeFor(id) {
  if (id.startsWith('mp-new:')) return { view: 'feed' };
  return /^mp-\d+:(24|2)$/.test(id) ? { view: 'deadlines' } : null;
}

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
  if (msg.type === 'test') settings().then((s) => notify([{ key: 'test', title: say(s, 'testTitle'), body: say(s, 'testBody') }]));
  if (msg.type === 'check') { check().then(reply, () => reply(null)); return true; }
  return false;
});
