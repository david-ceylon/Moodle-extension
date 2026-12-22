'use strict';
/**
 * MoodleService with a large INVENTED campus (66 courses over 4 years, Hebrew names, a course with 990 files):
 * finding a course, what counts as news, size of the answers, outages, dates and links.
 */
const test = require('node:test');
const assert = require('node:assert');
const { MoodleService, UserError, MAX_CHARS } = require('../src/moodle');
const { MoodleError } = require('../../src/main/moodle-client');
const { createCampus } = require('../../test/campus');

const DAY = 86400;
const NOW = Math.floor(Date.now() / 1000);

function setup(options = {}) {
  const campus = createCampus();
  const calls = [];
  const down = { all: false, match: () => false };
  const client = {
    retryDelay: 0,
    async call(fn, args) {
      calls.push(fn);
      if (down.all || down.match(fn, args || {})) throw new MoodleError('[unreachable] offline', 'network', fn);
      return JSON.parse(JSON.stringify(await campus.call(fn, args)));
    },
  };
  const service = new MoodleService({ siteUrl: campus.siteUrl, token: 'SECRET', client, ...options });
  return { campus, service, calls, down };
}
const size = (answer) => JSON.stringify(answer).length;

test('finding a course: id, exact name, words, Hebrew punctuation', async () => {
  const { service, campus } = setup();
  const data = await service.getData();
  const find = (ref) => service.findCourse(data, ref)?.id;
  assert.strictEqual(find(302), 302);
  assert.strictEqual(find('302'), 302);
  assert.strictEqual(find(undefined), undefined);
  assert.strictEqual(find('  '), undefined);
  // "Glaciologie" is also the start of "Glaciologie 2", "Glaciologie 3"…: the exact name wins
  assert.strictEqual(find('glaciologie'), campus.courses.find((c) => /- Glaciologie$/.test(c.fullname)).id);
  assert.strictEqual(find('marins 2 cartographie'), campus.courses.find((c) => /Cartographie des fonds marins 2$/.test(c.fullname)).id);
  assert.throws(() => find('cartographie'), (e) => e instanceof UserError && /matches 4 courses: .*id 303, started \d{4}-\d\d-\d\d/.test(e.message));
  assert.throws(() => find('zzz'), /No course matches/);
  data.courses[0].title = 'תולדות ההר ב׳ — ״מורחב״';
  assert.strictEqual(find('תולדות ההר ב\' - "מורחב"'), 300);
  assert.strictEqual(find('תּוֹלְדוֹת הָהָר'), 300);
});

test('what is new: not what the student did, no duplicates, no invented dates', async () => {
  const { service, campus, calls } = setup();
  const [general, , work] = campus.contents[300];
  const [assign, quiz] = work.modules;
  const zoom = general.modules[1];
  campus.changes[300] = [
    { contextlevel: 'module', id: assign.id, updates: [{ name: 'submissions', itemids: [1] }, { name: 'gradeitems' }, { name: 'grades' }] },
    { contextlevel: 'module', id: quiz.id, updates: [{ name: 'questions', itemids: [4] }, { name: 'attempts' }] },
    { contextlevel: 'module', id: zoom.id, updates: [{ name: 'configuration', timeupdated: NOW - 3600 }, { name: 'completion' }] },
    { contextlevel: 'module', id: general.modules[0].id, updates: [{ name: 'discussions', itemids: [9] }] },
  ];
  const activities = await service.whatsNew({ since: NOW - 7 * DAY, types: ['activities'] });
  assert.deepStrictEqual(activities.items.map((i) => i.activity.id), [zoom.id, general.modules[0].id, quiz.id]);
  assert.deepStrictEqual(activities.items[2].changes, ['questions changed']);
  assert.strictEqual(activities.items[2].date, undefined);

  const all = await service.whatsNew({ since: NOW - 6.5 * DAY, course: 300 });
  assert.ok(!all.items.some((i) => i.activity?.type === 'forum'), 'forum posts are listed as announcements');
  assert.strictEqual(all.items.filter((i) => i.type === 'announcement').length, 3);
  assert.strictEqual(all.items.filter((i) => i.type === 'notification').length, 1, 'notifications of this course');
  const folder = all.items.find((i) => i.type === 'files_added');
  assert.strictEqual(folder.new_files.length, 6);
  assert.ok(all.items.every((i, k) => k === 0 || !i.date || all.items[k - 1].date.iso >= i.date.iso), 'newest first');

  // Past courses are not asked for their change log (17 courses this year out of 66)
  assert.strictEqual(calls.filter((c) => c === 'core_course_get_updates_since').length, 17 + 1);
});

test('answers stay below the maximum size, and say what is missing', async () => {
  const { service } = setup();
  const big = await service.course(301);
  assert.ok(size(big) <= MAX_CHARS, `${size(big)} characters`);
  assert.match(big.note, /section/);
  assert.strictEqual(big.sections.find((s) => s.name === 'ארכיון').activities.length, 99);
  const section = await service.course(301, { section: 'שבוע 1' });
  assert.deepStrictEqual(section.sections.map((s) => s.name), ['שבוע 1 — Introduction']);
  assert.ok(section.sections[0].activities[1].files.every((f) => f.url.includes('/pluginfile.php/')));
  assert.strictEqual(section.note, undefined);
  await assert.rejects(service.course(301, { section: 'nope' }), /No section .* Sections: כללי; שבוע 1/);

  for (const answer of [
    await service.overview({ days: 60 }), await service.whatsNew({ since: NOW - 120 * DAY }), await service.announcements({ limit: 50 }),
    await service.grades(), await service.search('תרגיל', { limit: 100 }), await service.listCourses(),
  ]) assert.ok(size(answer) <= MAX_CHARS * 1.1, `${size(answer)} characters`);
  const news = await service.whatsNew({ since: NOW - 120 * DAY });
  assert.ok(news.items.length < news.count);
  assert.match(news.not_shown, /^\d+ older items/);
});

test('overview: current courses only, the others are counted', async () => {
  const { service } = setup();
  const o = await service.overview();
  assert.strictEqual(o.courses.length, 17);
  assert.match(o.past_courses, /^49 more/);
  assert.deepStrictEqual(o.courses[0], { id: 300, name: 'בוטניקה ימית', short_name: undefined });
  assert.strictEqual(Object.values(o.new_in_last_days.counts).reduce((a, b) => a + b), o.new_in_last_days.total);
  const { courses } = await service.listCourses();
  assert.strictEqual(courses.length, 66);
  assert.deepStrictEqual([courses[0].past, courses[65].past], [undefined, true]);
});

test('texts and links written by the teachers are available', async () => {
  const { service, campus } = setup();
  campus.contents[300][0].modules[1].contents[0].fileurl = 'https://visio.test/j/1?token=OTHER';
  campus.contents[300][1].modules[0].contents[0].fileurl += '&token=SECRET';
  campus.discussions[900][0].created = 0; // announcement without a date
  const c = await service.course('בוטניקה ימית');
  assert.deepStrictEqual(c.sections[0].texts[0].links, [{ text: 'הקלטות', url: 'https://exemple.test/enregistrements' }]);
  assert.strictEqual(c.sections[0].links[0].url, 'https://exemple.test/syllabus');
  assert.strictEqual(c.sections[0].activities[1].files[0].url, 'https://visio.test/j/1?token=OTHER', 'a link to another site is left as it is');
  assert.match(c.sections[1].activities[0].files[0].url, /^https:\/\/moodle\.demo-university\.example\/pluginfile\.php\/.*דף%20עבודה%202\.pptx\?forcedownload=1$/);
  const a = await service.announcements({ course: 300 });
  assert.strictEqual(a.count, 4);
  assert.deepStrictEqual(a.announcements[3].links, [{ text: 'Plan du bâtiment', url: 'https://exemple.test/plan' }]);
  const found = await service.search('הקלטות בוטניקה');
  assert.ok(found.results.some((r) => r.kind === 'text' && r.course.id === 300));
  // … including the introduction of a section, pictures, and why a section is locked
  const intro = await service.search('סילבוס בוטניקה');
  assert.ok(intro.results.some((r) => r.kind === 'text' && r.links.some((l) => l.url === 'https://exemple.test/syllabus')));
  const sections = (await service.course(300)).sections;
  assert.strictEqual(sections.at(-1).availability, 'Disponible à partir du 3 mars');
  assert.deepStrictEqual(sections[1].activities[2].images, ['https://moodle.demo-university.example/pluginfile.php/9002/mod_page/intro/plan.png']);
  assert.ok(!JSON.stringify([c, a, found]).includes('SECRET'));
});

test('assignments: files and instructions given by the teacher', async () => {
  const { service, campus, down } = setup({ cacheSeconds: 0 });
  const homework = async () => (await service.course(300)).sections[2].activities[0];
  const before = await homework();
  assert.strictEqual(before.description, 'להגיש קובץ PDF אחד. קריטריונים');
  assert.deepStrictEqual(before.links, [{ text: 'קריטריונים', url: 'https://exemple.test/bareme' }]);
  assert.deepStrictEqual(before.files.map((f) => f.name), ['נוסח המטלה — énoncé.pdf']);
  assert.ok((await service.search('נוסח המטלה בוטניקה')).results.some((r) => r.kind === 'file'));

  const [first] = campus.contents[300][2].modules[0].statement;
  campus.contents[300][2].modules[0].statement.push({ ...first, filename: 'annexe.pdf', timecreated: undefined, timemodified: NOW - 60 }); // Moodle gives no creation date here
  const news = await service.whatsNew({ since: NOW - DAY, course: 300, types: ['files'] });
  assert.deepStrictEqual([news.items[0].type, news.items[0].activity.type, news.items[0].new_files.map((f) => f.name)], ['files_added', 'assign', ['annexe.pdf']]);

  // All its files are new: Moodle doesn't say whether the assignment itself existed before
  const other = campus.contents[301][2].modules[0];
  other.statement = [{ ...first, filename: 'consignes.pdf', timecreated: undefined, timemodified: NOW - 60 }];
  const added = (await service.whatsNew({ since: NOW - DAY, course: 301, types: ['files'] })).items.find((i) => i.activity.id === other.id);
  assert.deepStrictEqual([added.type, added.new_files.map((f) => f.name)], ['activity_added_or_edited', ['consignes.pdf']]);

  down.match = (fn) => fn === 'mod_assign_get_assignments';
  assert.strictEqual((await homework()).files.length, 2, 'kept while Moodle does not answer');
  assert.match(service.warning(), /did not answer for: files attached to assignments\./);
});

test('search: the name of the course may be part of the query', async () => {
  const { service } = setup();
  const r = await service.search('volcanologie "corrigé" 7');
  assert.strictEqual(r.results[0].kind, 'file');
  assert.strictEqual(r.results[0].file.name, 'Corrigé 7.pdf');
  assert.strictEqual(r.results[0].course.name, 'Volcanologie pratique');
  await assert.rejects(service.search(' - '), /at least one search word/);
});

test('Moodle down: the previous data is used, with a warning', async () => {
  const { service, down } = setup({ cacheSeconds: 0 });
  await service.listCourses();
  assert.strictEqual(service.warning(), null);
  down.match = (fn, a) => (fn === 'core_course_get_contents' && a.courseid === 300) || fn === 'message_popup_get_popup_notifications';
  const partial = await service.course(300);
  assert.ok(partial.sections.length > 2, 'what could not be checked keeps its previous value');
  assert.match(service.warning(), /did not answer for: course contents of "בוטניקה ימית", notifications\./);
  down.all = true;
  assert.strictEqual((await service.listCourses()).courses.length, 66);
  assert.match(service.warning(), /not answering right now: this answer uses the data fetched on/);
  down.all = false;
  down.match = () => false;
  await service.overview({ refresh: true });
  assert.strictEqual(service.warning(), null);

  const first = setup();
  first.down.all = true;
  await assert.rejects(first.service.listCourses(), (e) => e.code === 'network');
});

test('dates are understood in the student\'s time zone', () => {
  const { service } = setup();
  const iso = (since) => new Date(service.since({ since }) * 1000).toISOString();
  assert.strictEqual(iso('2026-12-01'), '2026-11-30T22:00:00.000Z');
  assert.strictEqual(iso('2026-07-01'), '2026-06-30T21:00:00.000Z');
  assert.strictEqual(iso('2026-12-01T08:00'), '2026-12-01T06:00:00.000Z');
  assert.strictEqual(iso('2026-12-01T08:00:00Z'), '2026-12-01T08:00:00.000Z');
  assert.throws(() => iso('next week'), UserError);
  assert.throws(() => iso('2026-13-45'), UserError);
  const at = (text) => Date.parse(text) / 1000;
  const now = at('2026-12-01T21:00:00Z'); // 23:00 in Jerusalem
  assert.strictEqual(service.dueStatus(at('2026-12-01T21:30:00Z'), now), 'due today');
  assert.strictEqual(service.dueStatus(at('2026-12-01T22:30:00Z'), now), 'due tomorrow');
  assert.strictEqual(service.dueStatus(at('2026-12-04T10:00:00Z'), now), 'due in 3 days');
  assert.strictEqual(service.dueStatus(now - 60, now), 'overdue');
});
