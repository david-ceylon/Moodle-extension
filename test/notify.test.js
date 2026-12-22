'use strict';
/** Notifications: what deserves one, when it leaves, what it says, which screen it opens. */
process.env.TZ = 'Asia/Jerusalem'; // summer time in the night of 26 to 27 March 2026 (02:00 → 03:00)
const test = require('node:test');
const assert = require('node:assert');
const N = require('../src/main/notify');

const HOUR = 3600;
const DAY = 86400;
const at = (text) => Math.floor(new Date(text) / 1000);
const NOW = at('2026-05-05T12:00:00');
const minutes = (text) => { const [h, m] = text.split(':').map(Number); return h * 60 + m; };
const quiet = (from, to) => ({ on: true, from: minutes(from), to: minutes(to) });
const data = { courses: [{ id: 1, tag: 'Algebra' }, { id: 2, tag: 'Physics' }] };
let nextId = 0;
const item = (type, more) => ({ id: `i${++nextId}`, type, courseId: 1, title: 'Sheet 1', ...(type === 'grade' && !more?.text ? { grade: '90' } : {}), ...more });

/** Checks one after another, as the background task does: [time, new items] → titles of what is sent each time. */
function checks(settings, steps) {
  let held;
  return steps.map(([time, items = [], other = settings]) => {
    const r = N.planNews({ items, held, settings: other, data, now: at(time), lang: 'en' });
    held = JSON.parse(JSON.stringify(r.held)); // stored as text on Android
    return r.notifications.map((n) => n.title);
  });
}

// ---------------------------------------------------------------------------
// Settings
// ---------------------------------------------------------------------------

test('settings: complete, whatever an older version saved', () => {
  const s = N.completeSettings();
  assert.deepStrictEqual([s.notifications, s.notifyUpdates, s.notifyMoodle, s.quietHours.on, s.digest.on, s.reminderHours], [true, true, true, false, false, [24, 2]]);
  // Version 1.2: a single choice for new files, updated files and Moodle's notifications
  const old = N.completeSettings({ notifyContent: false, theme: 'dark' });
  assert.deepStrictEqual([old.notifyContent, old.notifyUpdates, old.notifyMoodle, old.theme], [false, false, false, 'dark']);
  // Unusable values fall back to the default ones
  const odd = N.completeSettings({ quietHours: { on: 1, from: 5000, to: 'x' }, digest: null, reminderHours: [2, 5, 168] });
  assert.deepStrictEqual(odd.quietHours, { on: true, from: 1320, to: 420 });
  assert.deepStrictEqual([odd.digest, odd.reminderHours], [{ on: false, at: 1080 }, [168, 2]]);
});

test('settings: turning off new files leaves the choices that used to depend on it as they were', () => {
  const saved = N.changeSettings({ theme: 'dark' }, { notifyContent: false });
  assert.deepStrictEqual(saved, { theme: 'dark', notifyContent: false, notifyUpdates: true, notifyMoodle: true });
  assert.deepStrictEqual(N.changeSettings(saved, { notifyUpdates: false }).notifyUpdates, false);
  assert.deepStrictEqual(N.changeSettings(undefined, { theme: 'light' }), { theme: 'light' }, 'only what was chosen is saved');
});

test('settings: the choices about courses don’t carry over to another Moodle', () => {
  const saved = { theme: 'dark', unfollowed: [2], courseLevels: { 1: 'none' }, unfollowedSite: 'https://a.test' };
  assert.deepStrictEqual(N.settingsForSite(saved, 'https://a.test'), saved);
  assert.deepStrictEqual(N.settingsForSite(saved, 'https://b.test'), { theme: 'dark' });
  assert.deepStrictEqual(N.settingsForSite(undefined, 'https://b.test'), {});
});

test('the interface offers the same reminder delays', () => {
  const env = require('node:fs').readFileSync(require('node:path').join(__dirname, '../src/renderer/env.js'), 'utf8');
  assert.deepStrictEqual(JSON.parse(/REMINDER_HOURS = (\[.*?\])/.exec(env)[1]), N.REMINDER_HOURS);
});

// ---------------------------------------------------------------------------
// What deserves a notification
// ---------------------------------------------------------------------------

test('choice by kind and by course', () => {
  const items = [
    item('new_files', { title: 'files' }), item('updated_files', { title: 'updated' }), item('announcement', { title: 'announcement' }),
    item('grade', { title: 'grade' }), item('notification', { title: 'moodle' }), item('notification', { title: 'read', read: true }),
    item('grade', { title: 'other course', courseId: 2 }), item('notification', { title: 'no course', courseId: undefined }),
  ];
  const kept = (s) => N.filterForNotification(items, s).map((i) => i.title).join(', ');
  assert.strictEqual(kept(), 'files, updated, announcement, grade, moodle, other course, no course');
  assert.strictEqual(kept({ notifyUpdates: false, notifyMoodle: false }), 'files, announcement, grade, other course');
  assert.strictEqual(kept({ notifyContent: false }), 'announcement, grade, other course');
  assert.strictEqual(kept({ courseLevels: { 1: 'important' } }), 'announcement, grade, other course, no course');
  assert.strictEqual(kept({ courseLevels: { 1: 'none' } }), 'other course, no course');
  assert.strictEqual(kept({ unfollowed: [1] }), 'other course, no course');
  assert.strictEqual(kept({ courseLevels: { 1: 'important' }, notifyGrades: false }), 'announcement, no course', 'both choices count');
});

// ---------------------------------------------------------------------------
// What it says, what it opens
// ---------------------------------------------------------------------------

test('notifications: short course name, short text that can be understood on its own', () => {
  const grade = item('grade', { title: 'TP 1', grade: 'A', max: null });
  const files = item('updated_files', { title: 'TD', files: [{ name: 'a.pdf' }, { name: 'b.pdf' }] });
  const build = (items, o) => N.buildNotifications(items, data, { lang: 'fr', ...o });
  assert.deepStrictEqual(build([grade]), [{ courseId: 1, route: { view: 'course', courseId: 1, tab: 'grades' }, channel: 'grades', title: 'Nouvelle note · Algebra', body: 'TP 1 : A' }]);
  assert.strictEqual(build([files])[0].title, '2 fichiers mis à jour · Algebra');
  const [grouped] = build([grade, files]);
  assert.strictEqual(grouped.title, '2 nouveautés · Algebra'); // the sentence first: a course in Hebrew would put the words out of order
  assert.ok(grouped.body.includes('TP 1') && grouped.body.includes('TD'));
  // Too many courses at once: the last ones are grouped
  const five = [1, 2, 3, 4, 5];
  const many = N.buildNotifications(five.map((id) => item('grade', { courseId: id, title: 'Quiz', grade: '85', max: 100 })), { courses: five.map((id) => ({ id, shortname: `C${id}` })) }, { lang: 'fr' });
  assert.strictEqual(many[0].body, 'Quiz : 85/100');
  assert.strictEqual(many.length, 4);
  assert.deepStrictEqual([many[3].title, many[3].body, many[3].route], ['Et 2 autres cours mis à jour', 'C4 · C5', { view: 'feed' }]);
});

test('hidden grades: the value appears nowhere, comment included', () => {
  const items = [item('grade', { title: 'Quiz', grade: '85', max: 100 }), item('grade', { title: 'Essay', text: 'Only 40 points this time' })];
  for (const list of [items, [items[0]], [items[1]]]) {
    const text = JSON.stringify(N.buildNotifications(list, data, { lang: 'en', hideGrades: true }));
    assert.ok(/Quiz|Essay/.test(text) && !/85|40/.test(text), text);
  }
});

test('each notification opens the right screen', () => {
  const route = (...items) => N.buildNotifications(items, data, { lang: 'en' })[0].route;
  const news = item('announcement', { announcementId: 9 });
  const file = item('new_files', { moduleId: 70, files: [{ name: 'a.pdf' }] });
  assert.deepStrictEqual(route(news), { view: 'course', courseId: 1, tab: 'announcements', open: 9 });
  assert.deepStrictEqual(route(news, item('announcement', { announcementId: 10 })), { view: 'course', courseId: 1, tab: 'announcements' });
  assert.deepStrictEqual(route(file), { view: 'course', courseId: 1, highlight: 70 });
  assert.deepStrictEqual(route(file, item('updated_files', { moduleId: 70 })), { view: 'course', courseId: 1, highlight: 70 });
  assert.deepStrictEqual(route(file, item('new_module', { moduleId: 71 })), { view: 'course', courseId: 1 });
  assert.deepStrictEqual(route(item('grade'), item('grade')), { view: 'course', courseId: 1, tab: 'grades' });
  assert.deepStrictEqual(route(item('grade'), news), { view: 'course', courseId: 1 });
  assert.deepStrictEqual(route(item('notification', { courseId: undefined })), { view: 'feed' });
  for (const r of [route(news), route(file), route(item('grade')), { view: 'deadlines' }]) assert.deepStrictEqual(N.decodeRoute(N.encodeRoute(r)), r);
});

test('a screen that makes no sense is refused', () => {
  for (const text of ['', null, undefined, 'null', '12', '{', '{"view":"settings"}', '{"view":"course"}', '{"view":"course","courseId":"1"}']) assert.strictEqual(N.decodeRoute(text), null, String(text));
  assert.deepStrictEqual(N.decodeRoute('{"view":"course","courseId":1,"tab":"x","open":"<b>","fresh":{}}'), { view: 'course', courseId: 1 });
});

test('Android channels: one per kind, the most important one for a group, named in the three languages', () => {
  const channel = (...types) => N.buildNotifications(types.map((t) => item(t)), data, { lang: 'en' })[0].channel;
  assert.deepStrictEqual([channel('new_files'), channel('grade'), channel('announcement'), channel('notification')], ['files', 'grades', 'announcements', 'general']);
  assert.deepStrictEqual([channel('new_files', 'grade'), channel('grade', 'announcement'), channel('notification', 'new_module')], ['grades', 'announcements', 'files']);
  const kinds = ['files', 'announcements', 'grades', 'deadlines', 'general'];
  for (const lang of ['fr', 'en', 'he']) assert.strictEqual(new Set(kinds.map((k) => N.channelName(k, lang))).size, kinds.length);
  for (const kind of ['expired', 'test', 'testOpen']) for (const lang of ['fr', 'en', 'he']) assert.ok(N.notice(kind, lang).title && N.notice(kind, lang).body);
});

// ---------------------------------------------------------------------------
// When it leaves
// ---------------------------------------------------------------------------

test('quiet hours: across midnight or not, start included, end excluded', () => {
  const end = (from, to, now) => { const t = N.quietUntil(quiet(from, to), at(now)); return t && t - at(now); };
  assert.strictEqual(end('22:00', '07:00', '2026-05-05T21:59:59'), 0);
  assert.strictEqual(end('22:00', '07:00', '2026-05-05T22:00:00'), 9 * HOUR);
  assert.strictEqual(end('22:00', '07:00', '2026-05-06T06:59:00'), 60);
  assert.strictEqual(end('22:00', '07:00', '2026-05-06T07:00:00'), 0);
  assert.strictEqual(end('13:00', '14:30', '2026-05-05T13:30:00'), HOUR);
  assert.strictEqual(end('13:00', '14:30', '2026-05-05T14:30:00'), 0);
  assert.strictEqual(end('08:00', '08:00', '2026-05-05T08:00:00'), 0, 'same start and end: none');
  assert.strictEqual(N.quietUntil({ ...quiet('00:00', '23:59'), on: false }, NOW), 0);
  // The night when the clocks go forward is one hour shorter
  assert.strictEqual(end('22:00', '07:00', '2026-03-26T22:00:00'), 8 * HOUR);
});

test('quiet hours: the news wait, then leave together at the first check afterwards', () => {
  const settings = { quietHours: quiet('22:00', '07:00') };
  assert.deepStrictEqual(checks(settings, [
    ['2026-05-05T21:30:00', [item('grade')]],
    ['2026-05-05T22:30:00', [item('grade')]],
    ['2026-05-06T02:00:00', [item('announcement'), item('grade', { courseId: 2 })]],
    ['2026-05-06T06:50:00'],
    ['2026-05-06T07:20:00'],
    ['2026-05-06T07:50:00'],
  ]), [['New grade · Algebra'], [], [], [], ['2 updates · Algebra', 'New grade · Physics'], []]);
});

test('daily summary: everything together at the chosen time, once, even if the phone was off at that time', () => {
  const settings = { digest: { on: true, at: minutes('18:00') } };
  assert.deepStrictEqual(checks(settings, [
    ['2026-05-05T17:00:00', [item('grade')]],
    ['2026-05-05T17:30:00', [item('new_files', { files: [{ name: 'a' }] })]],
    ['2026-05-05T18:10:00'],
    ['2026-05-05T18:40:00', [item('grade')]], // after the summary: tomorrow
    ['2026-05-05T19:10:00'],
    ['2026-05-07T09:00:00', [item('grade', { courseId: 2 })]], // off since the day before yesterday
    ['2026-05-07T09:30:00'],
  ]), [[], [], ['2 updates · Algebra'], [], [], ['New grade · Algebra', 'New grade · Physics'], []]);
});

test('daily summary during the quiet hours: leaves when they end', () => {
  const settings = { digest: { on: true, at: minutes('23:00') }, quietHours: quiet('22:00', '07:00') };
  assert.deepStrictEqual(checks(settings, [
    ['2026-05-05T20:00:00', [item('grade')]], ['2026-05-05T23:10:00'], ['2026-05-06T07:10:00'], ['2026-05-06T12:00:00', [item('grade')]],
  ]), [[], [], ['New grade · Algebra'], []]);
});

test('what waits follows the settings of the moment: summary turned off, course muted, notifications off', () => {
  const digest = { digest: { on: true, at: minutes('18:00') } };
  const first = ['2026-05-05T12:00:00', [item('grade'), item('grade', { courseId: 2 })]];
  assert.deepStrictEqual(checks(digest, [first, ['2026-05-05T12:30:00', [], {}]])[1], ['New grade · Algebra', 'New grade · Physics']);
  assert.deepStrictEqual(checks(digest, [first, ['2026-05-05T18:30:00', [], { ...digest, courseLevels: { 1: 'none' } }]])[1], ['New grade · Physics']);
  const off = { notifications: false };
  assert.deepStrictEqual(checks(digest, [first, ['2026-05-05T12:30:00', [], off], ['2026-05-05T18:30:00']]).slice(1), [[], []], 'turned off: forgotten, not sent later');
});

test('what waits: little to store, no duplicates, still complete when it leaves', () => {
  const settings = { digest: { on: true, at: minutes('18:00') } };
  const big = item('new_files', { moduleId: 5, files: Array.from({ length: 40 }, (_, i) => ({ name: `f${i}.pdf`, url: 'https://moodle.test/x', path: `f${i}` })), text: 'x'.repeat(5000), url: 'https://moodle.test' });
  let r = N.planNews({ items: [big], settings, data, now: NOW, lang: 'en' });
  assert.strictEqual(r.count, 1);
  assert.ok(JSON.stringify(r.held).length < 600);
  r = N.planNews({ items: [big], held: r.held, settings, data, now: NOW + 60, lang: 'en' });
  assert.strictEqual(r.held.items.length, 1, 'the same item twice');
  r = N.planNews({ held: r.held, settings, data, now: NOW + 7 * HOUR, lang: 'en' });
  assert.deepStrictEqual([r.notifications[0].title, r.notifications[0].route], ['40 new files · Algebra', { view: 'course', courseId: 1, highlight: 5 }]);
  assert.match(r.notifications[0].body, /f0\.pdf, f1\.pdf, f2\.pdf…/);
  const flood = N.planNews({ items: Array.from({ length: 500 }, () => item('grade')), settings, data, now: NOW });
  assert.strictEqual(flood.held.items.length, 100);
});

// ---------------------------------------------------------------------------
// Deadline reminders
// ---------------------------------------------------------------------------

const deadline = (time, more) => ({ id: 1, name: 'TP', time, actionable: true, courseId: 1, courseName: 'Algo', ...more });
const remind = (list, sent, now, settings) => N.planReminders({ deadlines: list, sent, now, settings, data, lang: 'fr' });
const keys = (r) => r.reminders.map((x) => x.key);

test('reminders: 24 h then 2 h, only once, and again if the deadline is postponed', () => {
  const d = deadline(NOW + 20 * HOUR);
  let r = remind([d], {}, NOW);
  assert.deepStrictEqual(keys(r), ['1:24']);
  assert.deepStrictEqual([r.reminders[0].route, r.reminders[0].channel], [{ view: 'deadlines' }, 'deadlines']);
  r = remind([d], r.sent, NOW + HOUR);
  assert.deepStrictEqual(keys(r), []);
  r = remind([], r.sent, NOW + 2 * HOUR); // empty list because of a failure: don't forget
  r = remind([d], r.sent, NOW + 3 * HOUR);
  assert.deepStrictEqual(keys(r), []);
  r = remind([d], r.sent, NOW + 18.5 * HOUR);
  assert.deepStrictEqual(keys(r), ['1:2']);
  const moved = { ...d, time: NOW + 5 * DAY };
  r = remind([moved], r.sent, NOW + 19 * HOUR);
  assert.deepStrictEqual(keys(r), []);
  r = remind([moved], r.sent, NOW + 5 * DAY - 10 * HOUR);
  assert.deepStrictEqual(keys(r), ['1:24'], 'new date → new reminder');
  assert.deepStrictEqual(keys(remind([{ ...d, actionable: false }], {}, NOW)), []);
});

test('reminders: chosen delays, from 7 days to 2 hours, each one once', () => {
  const settings = { reminderHours: [168, 72, 24, 2] };
  const d = deadline(NOW + 10 * DAY);
  let sent = {};
  const seen = [];
  for (let t = NOW; t < d.time + DAY; t += HOUR / 2) { // a check every 30 min
    const r = remind([d], sent, t, settings);
    sent = JSON.parse(JSON.stringify(r.sent));
    for (const k of keys(r)) seen.push([k, (d.time - t) / HOUR]);
  }
  assert.deepStrictEqual(seen, [['1:168', 168], ['1:72', 72], ['1:24', 24], ['1:2', 2]]);
  assert.deepStrictEqual(keys(remind([deadline(NOW + HOUR)], {}, NOW, settings)), ['1:2'], 'several delays already past: a single reminder');
  assert.deepStrictEqual(keys(remind([d], {}, d.time - 20 * HOUR, { reminderHours: [2] })), []);
  // A delay added afterwards doesn't bring back a reminder for a longer one
  const two = remind([d], {}, d.time - HOUR, { reminderHours: [2] });
  assert.deepStrictEqual(keys(remind([d], two.sent, d.time - HOUR + 60, settings)), []);
});

test('reminders: neither turned off, nor for a course that is muted or not followed', () => {
  const list = [deadline(NOW + HOUR)];
  for (const settings of [{ notifications: false }, { notifyReminders: false }, { unfollowed: [1] }, { courseLevels: { 1: 'none' } }]) assert.deepStrictEqual(keys(remind(list, {}, NOW, settings)), [], JSON.stringify(settings));
  for (const settings of [undefined, { unfollowed: [2] }, { courseLevels: { 1: 'important' } }]) assert.strictEqual(keys(remind(list, {}, NOW, settings)).length, 1);
});

test('reminders during the quiet hours: wait until the morning, unless it would be too late', () => {
  const settings = { quietHours: quiet('22:00', '07:00') };
  const night = at('2026-05-05T23:00:00');
  const evening = deadline(at('2026-05-06T20:00:00'));
  let r = remind([evening], {}, night, settings);
  assert.deepStrictEqual(keys(r), []);
  r = remind([evening], r.sent, at('2026-05-06T07:10:00'), settings);
  assert.deepStrictEqual(keys(r), ['1:24']);
  assert.deepStrictEqual(keys(remind([deadline(at('2026-05-06T07:30:00'))], {}, night, settings)), ['1:24'], 'half an hour after waking up: told during the night');
  assert.deepStrictEqual(keys(remind([deadline(at('2026-05-05T23:59:00'))], {}, night, settings)), ['1:2']);
});
