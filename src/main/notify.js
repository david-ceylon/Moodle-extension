'use strict';
/**
 * Notifications: what deserves one, when it is sent, what it says and which screen it opens.
 * Used by every version of the app, including the Android background task. On purpose without Intl or URL:
 * the JavaScript engine of that task (QuickJS) doesn't necessarily provide them.
 *
 * Pure functions: each version of the app only stores what they return and shows the notifications.
 */

// Same file everywhere: `require` on the computer, global variable elsewhere.
const Sync = typeof module !== 'undefined' && module.exports ? require('./sync') : globalThis.MoodleSync;
const { cut, stableId } = Sync;

const HOUR = 3600;
const DAY = 86400;
const REMINDER_HOURS = [168, 72, 24, 2]; // possible reminders, in hours before a deadline
const SENT_KEPT = 9 * DAY; // how long a reminder already sent is remembered: longer than the longest one
const HELD_MAX = 100; // items kept while waiting for the end of the quiet hours or for the daily summary
const LAST_CALL = HOUR; // quiet hours: a reminder doesn't wait if less than this would be left when they end

// ---------------------------------------------------------------------------
// Settings
// ---------------------------------------------------------------------------

const DEFAULT_SETTINGS = {
  autoSyncMinutes: 30,
  theme: 'system',
  notifications: true,
  notifyContent: true, // new files, folders and activities
  notifyAnnouncements: true,
  notifyGrades: true,
  notifyReminders: true,
  hideGrades: false, // "New grade" without the grade itself
  reminderHours: [24, 2],
  quietHours: { on: false, from: 22 * 60, to: 7 * 60 }, // minutes since midnight
  digest: { on: false, at: 18 * 60 }, // once a day instead of straight away
};
const minuteOfDay = (value, fallback) => (Number.isInteger(value) && value >= 0 && value < 1440 ? value : fallback);

/** Complete settings from what is saved (perhaps by an older version, which had fewer of them). */
function completeSettings(saved) {
  const s = { ...DEFAULT_SETTINGS, ...(saved || {}) };
  const quiet = s.quietHours || {};
  const digest = s.digest || {};
  return {
    ...s,
    // Older versions had a single choice for new files, updated files and Moodle's own notifications
    notifyUpdates: s.notifyUpdates === undefined ? s.notifyContent : s.notifyUpdates,
    notifyMoodle: s.notifyMoodle === undefined ? s.notifyContent : s.notifyMoodle,
    reminderHours: Array.isArray(s.reminderHours) ? REMINDER_HOURS.filter((h) => s.reminderHours.includes(h)) : DEFAULT_SETTINGS.reminderHours,
    quietHours: { on: !!quiet.on, from: minuteOfDay(quiet.from, DEFAULT_SETTINGS.quietHours.from), to: minuteOfDay(quiet.to, DEFAULT_SETTINGS.quietHours.to) },
    digest: { on: !!digest.on, at: minuteOfDay(digest.at, DEFAULT_SETTINGS.digest.at) },
  };
}

/** Settings to save after a change. Turning off new files must not also turn off what used to follow that choice. */
function changeSettings(saved, patch) {
  const { notifyUpdates, notifyMoodle } = completeSettings(saved);
  return { ...(saved || {}), ...('notifyContent' in patch ? { notifyUpdates, notifyMoodle } : {}), ...patch };
}

/** Settings to keep when signing in to `siteUrl`: the course ids of another Moodle would mean other courses there. */
function settingsForSite(settings, siteUrl) {
  const { unfollowed, courseLevels, unfollowedSite, ...rest } = settings || {};
  if (unfollowedSite !== siteUrl) return rest;
  return { ...rest, ...(unfollowed ? { unfollowed } : {}), ...(courseLevels ? { courseLevels } : {}), unfollowedSite };
}

/** Language on first launch: Hebrew if the device is in Hebrew, otherwise French (English is chosen in the settings). */
const defaultLang = (deviceLang) => (/^(he|iw)/.test(deviceLang || '') ? 'he' : 'fr');

// ---------------------------------------------------------------------------
// Texts (French, English, Hebrew)
// ---------------------------------------------------------------------------

const TEXTS = {
  fr: {
    days: ['dimanche', 'lundi', 'mardi', 'mercredi', 'jeudi', 'vendredi', 'samedi'],
    months: ['janv.', 'févr.', 'mars', 'avr.', 'mai', 'juin', 'juil.', 'août', 'sept.', 'oct.', 'nov.', 'déc.'],
    today: (h) => `aujourd’hui à ${h}`, tomorrow: (h) => `demain à ${h}`, date: (day, d, m, h) => `${day} ${d} ${m} à ${h}`,
    daysLeft: (n) => `${n} jours`, hours: (h, m) => `${h} h${m ? ' ' + m : ''}`, minutes: (m) => `${m} min`,
    newFolder: 'Nouveau dossier', newFile: 'Nouveau fichier', newActivity: 'Nouvelle activité',
    newFiles: (n) => (n > 1 ? `${n} nouveaux fichiers` : 'Nouveau fichier'), updated: (n) => (n > 1 ? `${n} fichiers mis à jour` : 'Fichier mis à jour'),
    announcement: 'Annonce', grade: 'Nouvelle note', feedback: 'Nouveau commentaire', many: (c, n) => `${n} nouveautés · ${c}`, others: (n) => `Et ${n} autres cours mis à jour`,
    due: (left, when, course) => `À rendre dans ${left} (${when})${course ? ' · ' + course : ''}`,
    notices: {
      expired: ['Moodle+ : reconnexion nécessaire', 'Votre session Moodle a expiré. Ouvrez Moodle+ pour vous reconnecter.'],
      test: ['Moodle+ : notifications activées ✓', 'Vous serez prévenu des nouveaux fichiers, annonces, notes et échéances.'],
      testOpen: ['Moodle+ : notifications activées ✓', 'Vous serez prévenu des nouveautés quand Moodle+ est ouvert.'],
    },
    channels: { files: 'Fichiers et activités', announcements: 'Annonces', grades: 'Notes', deadlines: 'Échéances', general: 'Autres' },
  },
  en: {
    days: ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'],
    months: ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'],
    today: (h) => `today at ${h}`, tomorrow: (h) => `tomorrow at ${h}`, date: (day, d, m, h) => `${day} ${d} ${m} at ${h}`,
    daysLeft: (n) => `${n} days`, hours: (h, m) => `${h} h${m ? ' ' + m : ''}`, minutes: (m) => `${m} min`,
    newFolder: 'New folder', newFile: 'New file', newActivity: 'New activity',
    newFiles: (n) => (n > 1 ? `${n} new files` : 'New file'), updated: (n) => (n > 1 ? `${n} files updated` : 'File updated'),
    announcement: 'Announcement', grade: 'New grade', feedback: 'New feedback', many: (c, n) => `${n} updates · ${c}`, others: (n) => `And ${n} more courses updated`,
    due: (left, when, course) => `Due in ${left} (${when})${course ? ' · ' + course : ''}`,
    notices: {
      expired: ['Moodle+: please sign in again', 'Your Moodle session expired. Open Moodle+ to sign in again.'],
      test: ['Moodle+: notifications enabled ✓', 'You’ll be told about new files, announcements, grades and deadlines.'],
      testOpen: ['Moodle+: notifications enabled ✓', 'You’ll be told what’s new while Moodle+ is open.'],
    },
    channels: { files: 'Files and activities', announcements: 'Announcements', grades: 'Grades', deadlines: 'Deadlines', general: 'Other' },
  },
  he: {
    days: ['יום ראשון', 'יום שני', 'יום שלישי', 'יום רביעי', 'יום חמישי', 'יום שישי', 'שבת'],
    months: ['בינו׳', 'בפבר׳', 'במרץ', 'באפר׳', 'במאי', 'ביוני', 'ביולי', 'באוג׳', 'בספט׳', 'באוק׳', 'בנוב׳', 'בדצמ׳'],
    today: (h) => `היום ב-${h}`, tomorrow: (h) => `מחר ב-${h}`, date: (day, d, m, h) => `${day}, ${d} ${m} ב-${h}`,
    daysLeft: (n) => (n === 2 ? 'יומיים' : `${n} ימים`), hours: (h, m) => (m ? `${h}:${m} שע׳` : `${h} שע׳`), minutes: (m) => `${m} דק׳`,
    newFolder: 'תיקייה חדשה', newFile: 'קובץ חדש', newActivity: 'פעילות חדשה',
    newFiles: (n) => (n > 1 ? `${n} קבצים חדשים` : 'קובץ חדש'), updated: (n) => (n > 1 ? `${n} קבצים עודכנו` : 'קובץ עודכן'),
    announcement: 'הודעה', grade: 'ציון חדש', feedback: 'משוב חדש', many: (c, n) => `${n} עדכונים · ${c}`, others: (n) => `ועוד ${n} קורסים עודכנו`,
    due: (left, when, course) => `להגשה בעוד ${left} (${when})${course ? ' · ' + course : ''}`,
    notices: {
      expired: ['Moodle+: נדרשת התחברות מחדש', 'תוקף ההתחברות ל-Moodle פג. פתחו את Moodle+ כדי להתחבר שוב.'],
      test: ['Moodle+: ההתראות פעילות ✓', 'תקבלו התראה על קבצים, הודעות, ציונים ומועדי הגשה חדשים.'],
      testOpen: ['Moodle+: ההתראות פעילות ✓', 'תקבלו התראה על חידושים כש-Moodle+ פתוח.'],
    },
    channels: { files: 'קבצים ופעילויות', announcements: 'הודעות', grades: 'ציונים', deadlines: 'מועדי הגשה', general: 'אחר' },
  },
};
/** Texts of `lang` (French for an unknown language). */
const tx = (lang) => TEXTS[lang] || TEXTS.fr;

/** Notifications that aren't about a course: 'expired' (sign in again), 'test', 'testOpen' (test, where notifications need the app to be open). */
function notice(kind, lang) {
  const [title, body] = tx(lang).notices[kind];
  return { key: kind === 'expired' ? kind : 'test', title, body, channel: 'general' };
}

/** Name of a kind of notification, as shown in the Android settings. */
const channelName = (channel, lang) => tx(lang).channels[channel] || tx(lang).channels.general;

// ---------------------------------------------------------------------------
// What deserves a notification
// ---------------------------------------------------------------------------

/**
 * News or deadlines of the followed courses (those without a course are kept). The courses that are NOT followed are
 * saved: a course that has just opened is therefore followed without doing anything.
 */
function followed(items, settings) {
  const off = new Set((settings && settings.unfollowed) || []);
  return (items || []).filter((i) => !off.has(i.courseId));
}

/** Level chosen for a course: 'all' (default), 'important' (announcements, grades, deadlines) or 'none' (only in the feed). */
const courseLevel = (settings, courseId) => (settings && settings.courseLevels && settings.courseLevels[courseId]) || 'all';

/** Keeps only the news the user wants to be told about. */
function filterForNotification(items, settings) {
  const s = completeSettings(settings);
  return followed(items, s).filter((i) => {
    if (i.read) return false; // notification already read on the Moodle site
    const level = courseLevel(s, i.courseId);
    if (level === 'none') return false;
    if (i.type === 'announcement') return s.notifyAnnouncements;
    if (i.type === 'grade') return s.notifyGrades;
    if (level === 'important') return false;
    if (i.type === 'updated_files') return s.notifyUpdates;
    if (i.type === 'notification') return s.notifyMoodle;
    return s.notifyContent; // files, folders, activities
  });
}

// ---------------------------------------------------------------------------
// Which screen a notification opens
// ---------------------------------------------------------------------------

const VIEWS = ['feed', 'deadlines', 'course'];
const TABS = ['announcements', 'grades'];

/**
 * Screen for the news of one course: { view: 'course', courseId, tab?, open? (announcement), highlight? (activity) },
 * as precise as possible; the feed for what belongs to no course.
 */
function routeOf(items) {
  const [first] = items;
  if (!first || !first.courseId) return { view: 'feed' };
  const route = { view: 'course', courseId: first.courseId };
  const all = (test) => items.every(test);
  if (all((i) => i.type === 'announcement')) return { ...route, tab: 'announcements', ...(items.length === 1 && first.announcementId ? { open: first.announcementId } : {}) };
  if (all((i) => i.type === 'grade')) return { ...route, tab: 'grades' };
  if (all((i) => i.type === 'notification')) return { view: 'feed' };
  if (first.moduleId && all((i) => i.moduleId === first.moduleId)) return { ...route, highlight: first.moduleId };
  return route;
}

/** A notification only carries a text: the screen is written in it… */
const encodeRoute = (route) => (route ? JSON.stringify(route) : undefined);

/** … and read again when it is touched. null if the text isn't a screen. */
function decodeRoute(text) {
  let r;
  try { r = JSON.parse(text); } catch { return null; }
  if (!r || !VIEWS.includes(r.view)) return null;
  if (r.view !== 'course') return { view: r.view };
  if (!Number.isInteger(r.courseId)) return null;
  const route = { view: 'course', courseId: r.courseId };
  if (TABS.includes(r.tab)) route.tab = r.tab;
  if (Number.isInteger(r.open)) route.open = r.open;
  if (Number.isInteger(r.highlight)) route.highlight = r.highlight;
  return route;
}

// ---------------------------------------------------------------------------
// What it says
// ---------------------------------------------------------------------------

function describeItem(i, lang, hideGrades) {
  const T = tx(lang);
  const files = i.files || [];
  const count = i.fileCount || files.length;
  const names = files.slice(0, 3).map((f) => f.name).join(', ') + (count > 3 ? '…' : '');
  const text = i.title + (i.text ? ` : ${cut(i.text.replace(/\s+/g, ' '), 140)}` : '');
  switch (i.type) {
    case 'new_module': return { label: i.modname === 'folder' ? T.newFolder : i.modname === 'resource' ? T.newFile : T.newActivity, text: i.title + (names && i.modname === 'folder' ? ` (${names})` : '') };
    case 'new_files': return { label: T.newFiles(count), text: `${names} — ${i.title}` };
    case 'updated_files': return { label: T.updated(count), text: `${names} — ${i.title}` };
    case 'announcement': return { label: T.announcement, text, short: true };
    case 'grade': return {
      label: i.grade ? T.grade : T.feedback,
      text: hideGrades ? i.title : i.grade ? `${i.title} : ${i.grade}${i.max ? '/' + Number(i.max) : ''}` : text,
      short: true,
    };
    default: return { label: 'Moodle', text: i.title };
  }
}

/** Short name of a course for a notification ('' if the course is unknown). */
function courseTag(data, courseId) {
  const c = courseId && ((data && data.courses) || []).find((x) => x.id === courseId);
  return c ? c.tag || c.shortname || c.fullname : '';
}

/** Kind of notification (Android lets the user choose a sound for each one). For several kinds at once: the most important. */
function channelOf(items) {
  const has = (type) => items.some((i) => i.type === type);
  if (has('announcement')) return 'announcements';
  if (has('grade')) return 'grades';
  return items.every((i) => i.type === 'notification') ? 'general' : 'files';
}

/**
 * Groups the news by course: one notification per course (at most `max`), plus a summary if needed.
 * A notification follows the reading direction of its first word: the course name, often in Hebrew, therefore comes after
 * the sentence ("3 updates · Course": the other way round, it would read "updates 3"). Likewise, "85/100" has no spaces.
 */
function buildNotifications(items, data, { max = 4, lang = 'fr', hideGrades = false } = {}) {
  const T = tx(lang);
  const groups = new Map();
  for (const i of items) {
    const k = i.courseId || 0;
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(i);
  }
  const out = [];
  const names = [];
  for (const [courseId, list] of groups) {
    const name = courseTag(data, courseId) || 'Moodle';
    names.push(name);
    const common = { courseId, route: routeOf(list), channel: channelOf(list) };
    const descs = list.map((i) => describeItem(i, lang, hideGrades));
    if (list.length === 1) {
      out.push({ ...common, title: `${descs[0].label} · ${name}`, body: descs[0].text });
    } else {
      const lines = descs.map((d) => `• ${d.label} : ${d.text}`);
      const short = list.map((i, k) => (descs[k].short ? `${descs[k].label} : ${i.title}` : i.title));
      out.push({ ...common, title: T.many(name, list.length), body: short.slice(0, 4).join(' · '), largeBody: lines.slice(0, 8).join('\n') });
    }
  }
  if (out.length > max) {
    const rest = names.slice(max - 1);
    out.splice(max - 1, rest.length, { courseId: 0, title: T.others(rest.length), body: rest.join(' · '), route: { view: 'feed' }, channel: 'files' });
  }
  return out;
}

// ---------------------------------------------------------------------------
// When it is sent
// ---------------------------------------------------------------------------

/** Moment (s) when the clock last showed `minute` (minutes since midnight, local time), at `now` or before. */
function lastTime(minute, now) {
  const d = new Date(now * 1000);
  d.setHours(0, minute, 0, 0);
  if (d.getTime() / 1000 > now) d.setDate(d.getDate() - 1);
  return Math.floor(d.getTime() / 1000);
}

/** End (s) of the quiet hours in progress at `now`, or 0 outside them. Same start and end: no quiet hours. */
function quietUntil(quiet, now) {
  if (!quiet || !quiet.on || quiet.from === quiet.to) return 0;
  const start = lastTime(quiet.from, now);
  if (lastTime(quiet.to, now) > start) return 0; // they have ended since
  const end = new Date(start * 1000);
  if (quiet.to < quiet.from) end.setDate(end.getDate() + 1); // across midnight
  end.setHours(0, quiet.to, 0, 0);
  return Math.floor(end.getTime() / 1000);
}

/** What has to be kept of an item to announce it later. */
const compact = (i) => ({
  id: i.id, type: i.type, courseId: i.courseId, moduleId: i.moduleId, announcementId: i.announcementId, modname: i.modname,
  title: cut(i.title || '', 160), grade: i.grade, max: i.max,
  ...(i.text ? { text: cut(i.text, 200) } : {}),
  ...(i.files ? { files: i.files.slice(0, 3).map((f) => ({ name: f.name })), fileCount: i.fileCount || i.files.length } : {}),
});

/**
 * News to announce now, and news to keep for later (quiet hours, daily summary).
 * To be called at each check, even when there is nothing new: what was kept may have to leave.
 * @param {object[]} o.items  new feed items
 * @param {{since,items}|null} o.held  what the previous call returned (null: first call, or everything was seen in the app)
 * @returns {{ notifications, count, held }}  `count`: new items the user wants to be told about
 */
function planNews({ items = [], held, settings, data, now, lang = 'fr', max = 4 }) {
  const s = completeSettings(settings);
  if (!s.notifications) return { notifications: [], count: 0, held: { since: now, items: [] } };
  const waiting = (held && held.items) || [];
  const since = held ? held.since : now; // the daily summary leaves if its time came since then
  const fresh = filterForNotification(items, s);
  const ids = new Set(fresh.map((i) => i.id));
  // The settings may have changed in the meantime: what was kept is filtered again
  const all = [...filterForNotification(waiting, s).filter((i) => !ids.has(i.id)), ...fresh];
  if (!all.length) return { notifications: [], count: 0, held: { since: now, items: [] } };
  const wait = quietUntil(s.quietHours, now) || (s.digest.on && lastTime(s.digest.at, now) <= since);
  if (wait) return { notifications: [], count: fresh.length, held: { since, items: all.slice(-HELD_MAX).map(compact) } };
  const notifications = buildNotifications(all, data, { max, lang, hideGrades: s.hideGrades })
    .map((n, i) => ({ key: `new:${now}:${i}`, ...n }));
  return { notifications, count: fresh.length, held: { since: now, items: [] } };
}

function pad2(n) { return (n < 10 ? '0' : '') + n; }

/** "today at 12:12", "tomorrow at 09:00", "Wednesday 25 Nov at 12:12" (local time). */
function formatDue(ts, now = Math.floor(Date.now() / 1000), lang = 'fr') {
  const T = tx(lang);
  const d = new Date(ts * 1000);
  const dayStart = (t) => { const x = new Date(t * 1000); x.setHours(0, 0, 0, 0); return x.getTime(); };
  const diffDays = Math.round((dayStart(ts) - dayStart(now)) / 86400000);
  const hour = `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
  if (diffDays === 0) return T.today(hour);
  if (diffDays === 1) return T.tomorrow(hour);
  return T.date(T.days[d.getDay()], d.getDate(), T.months[d.getMonth()], hour);
}

function formatLeft(seconds, lang) {
  const T = tx(lang);
  const h = Math.floor(seconds / HOUR);
  const m = Math.floor((seconds % HOUR) / 60);
  if (h >= 47) return T.daysLeft(Math.round(seconds / DAY));
  if (h >= 1) return T.hours(h, m && h < 10 ? pad2(m) : '');
  return T.minutes(Math.max(1, m));
}

/**
 * Deadline reminders: one for each chosen delay (by default when less than 24 h are left, then less than 2 h).
 * Meant to be called regularly (every 15-30 min): the reminder leaves as soon as the delay is reached, and `sent`
 * remembers when. Work already handed in leaves Moodle's list of deadlines, so it triggers no more reminders.
 * A deadline that is postponed is entitled to new reminders.
 * @returns {{ reminders: Array<{key,title,body,route,channel}>, sent: object }}
 */
function planReminders({ deadlines, sent, settings, data, now, lang = 'fr' }) {
  const s = completeSettings(settings);
  const T = tx(lang);
  const reminders = [];
  const next = {};
  // Recent ones are kept even if the deadline isn't in the list (temporary failure, work handed in then taken back…)
  for (const [key, time] of Object.entries(sent || {})) if (time > now - SENT_KEPT) next[key] = time;
  if (!s.notifications || !s.notifyReminders) return { reminders, sent: next };
  const quietEnd = quietUntil(s.quietHours, now);
  for (const d of followed(deadlines, s)) {
    const left = d.time - now;
    if (d.actionable === false || left <= 0 || courseLevel(s, d.courseId) === 'none') continue;
    const key = (h) => `${d.id}:${h}`;
    for (const h of REMINDER_HOURS) if (d.time - next[key(h)] > h * HOUR) delete next[key(h)]; // sent for an earlier date
    const reached = s.reminderHours.filter((h) => left <= h * HOUR);
    if (!reached.length) continue;
    const shortest = Math.min(...reached);
    if (REMINDER_HOURS.some((h) => h <= shortest && next[key(h)])) continue;
    if (quietEnd && d.time > quietEnd + LAST_CALL) continue; // it can wait until the end of the quiet hours
    for (const h of REMINDER_HOURS) if (h >= shortest) next[key(h)] = now;
    reminders.push({
      key: key(shortest),
      title: `⏰ ${d.name}`,
      body: T.due(formatLeft(left, lang), formatDue(d.time, now, lang), courseTag(data, d.courseId) || d.courseName || ''),
      route: { view: 'deadlines' },
      channel: 'deadlines',
    });
  }
  return { reminders, sent: next };
}

const MoodleNotify = {
  DEFAULT_SETTINGS, REMINDER_HOURS, completeSettings, changeSettings, settingsForSite, defaultLang,
  followed, courseLevel, filterForNotification, buildNotifications, planNews, planReminders, quietUntil, formatDue,
  encodeRoute, decodeRoute, notice, channelName, notificationId: stableId,
};
if (typeof module !== 'undefined' && module.exports) module.exports = MoodleNotify;
else globalThis.MoodleNotify = MoodleNotify;
