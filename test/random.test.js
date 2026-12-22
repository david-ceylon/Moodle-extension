'use strict';
/**
 * Scénarios au hasard : un petit Moodle inventé change (fichiers, activités, annonces, notes, cours qui disparaissent puis
 * reviennent…), tombe en panne, refuse un accès. À la fin, chaque chose publiée doit avoir été signalée UNE fois :
 * ni oubliée, ni répétée, ni inventée. Les tirages sont toujours les mêmes ; pour en essayer d'autres :
 *   GRAINE=5000 SCENARIOS=3000 node --test test/random.test.js
 */
const test = require('node:test');
const assert = require('node:assert');
const { MoodleError } = require('../src/main/moodle-client');
const S = require('../src/main/sync');
const { createCampus } = require('./campus');

const HOUR = 3600;
const DAY = 86400;
const clone = (o) => JSON.parse(JSON.stringify(o));

/** Tirages reproductibles (mulberry32). */
function randomFrom(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** `lateData` : la photo peut être plus récente que les données affichées (autre page ou tâche de fond entre-temps). */
async function scenario(seed, { lateData }) {
  const random = randomFrom(seed);
  const int = (n) => Math.floor(random() * n);
  const pick = (list) => list[int(list.length)];
  const chance = (p) => random() < p;
  let now = 1_800_000_000;
  let last = 1000;
  const id = () => ++last;
  const long = () => now - 40 * DAY - int(100 * DAY); // publié depuis longtemps

  // ---------- Le Moodle ----------
  const contents = {};
  const grades = {};
  const posts = {}; // annonces, par forum
  const forums = [];
  const courses = [];
  const newFile = (time) => ({ type: 'file', filename: `f${id()}.pdf`, filepath: chance(0.3) ? '/sous-dossier/' : '/', filesize: 10, fileurl: `https://m.test/webservice/pluginfile.php/${last}/f.pdf`, timemodified: time });
  const newModule = (time) => {
    const m = { id: id(), modname: pick(['resource', 'folder', 'folder', 'assign', 'quiz', 'label']), uservisible: true };
    Object.assign(m, { name: `M${m.id}`, url: `https://m.test/mod/${m.modname}/view.php?id=${m.id}` });
    if (m.modname === 'resource') m.contents = [newFile(time)];
    if (m.modname === 'folder') m.contents = Array.from({ length: int(4) }, () => newFile(time));
    if (m.modname === 'assign') m.statement = Array.from({ length: int(3) }, () => newFile(time)); // énoncés joints : demandés à part (mod_assign_get_assignments)
    return m;
  };
  const newGrade = (time) => ({ id: id(), itemname: 'Note', itemtype: 'mod', graderaw: 1, gradeformatted: String(id()), gradedategraded: time });
  const newPost = (time) => ({ discussion: id(), subject: 'Annonce', message: 'x', created: time });
  const newNotification = (time) => ({ id: id(), subject: 'Notification', component: 'mod_quiz', timecreated: time });
  for (let i = 0; i <= int(4); i++) {
    const c = { id: id(), fullname: `Cours ${last}`, shortname: `C${last}`, startdate: now - 60 * DAY, enddate: now + (chance(0.3) ? -40 : 60) * DAY, lastaccess: now - (chance(0.5) ? 1 : 100) * DAY };
    courses.push(c);
    contents[c.id] = Array.from({ length: 1 + int(3) }, (_, k) => ({ id: id(), section: k, name: `S${k}`, modules: Array.from({ length: int(5) }, () => newModule(long())) }));
    grades[c.id] = Array.from({ length: int(3) }, () => newGrade(long()));
    forums.push({ id: id(), course: c.id, type: 'news' });
    posts[last] = Array.from({ length: int(20) }, () => newPost(long()));
  }
  const notifications = Array.from({ length: int(45) }, () => newNotification(long()));
  const newest = (list, date, max) => [...list].sort((a, b) => b[date] - a[date]).slice(0, max);
  const handlers = {
    core_webservice_get_site_info: () => ({ userid: 7, siteurl: 'https://m.test' }),
    core_enrol_get_users_courses: () => courses,
    core_course_get_contents: (a) => contents[a.courseid],
    mod_assign_get_assignments: (a) => ({ courses: a.courseids.map((id) => ({ id, assignments: contents[id].flatMap((s) => s.modules).filter((m) => m.statement && m.uservisible).map((m) => ({ cmid: m.id, intro: '', introattachments: m.statement })) })) }),
    gradereport_user_get_grade_items: (a) => ({ usergrades: [{ gradeitems: grades[a.courseid] }] }),
    mod_forum_get_forums_by_courses: (a) => forums.filter((f) => a.courseids.includes(f.course)),
    mod_forum_get_forum_discussions: (a) => ({ discussions: newest(posts[a.forumid], 'created', a.perpage) }),
    core_calendar_get_action_events_by_timesort: () => ({ events: [] }),
    message_popup_get_popup_notifications: (a) => ({ notifications: newest(notifications, 'timecreated', a.limit) }),
  };
  let failures = 0; // probabilité d'une panne passagère à chaque appel
  const refused = new Set(); // refus qui durent
  const client = {
    retryDelay: 0,
    async call(fn, args = {}) {
      if (random() < failures) throw new MoodleError('panne', pick(['network', 'timeout', 'http502']), fn);
      if (refused.has(`${fn}:${args.courseid || args.forumid}`)) throw new MoodleError('refus', 'nopermissions', fn);
      return clone(handlers[fn](args));
    },
  };

  // ---------- Ce qui doit être signalé : clé → { course, module } ; `maybe` : retiré ou remplacé entre-temps, a pu passer inaperçu ----------
  const expected = new Map();
  const forget = (which) => { for (const [k, v] of expected) if (which(k, v)) v.maybe = true; };
  const away = [];

  // ---------- L'appli ----------
  const store = { snapshot: null, feed: [], lastSync: 0, data: null };
  const lastOpen = new Map(); // activité → dernière synchronisation où l'appli l'a vue ouverte
  const sync = async (dormantMaxAge = 0) => {
    let data;
    try {
      data = await S.fetchEverything(client, { now, prev: store.data, snapshot: store.snapshot, dormantMaxAge });
    } catch (e) {
      if (e instanceof MoodleError) return []; // Moodle en panne : rien n'est enregistré
      throw e;
    }
    const r = S.applySync(data, store, now);
    Object.assign(store, { snapshot: r.snapshot, feed: r.feed, lastSync: now });
    if (!lateData || chance(0.5)) store.data = data;
    // Une activité déjà annoncée ne l'est de nouveau que si l'enseignant l'a cachée au moins deux jours
    for (const i of r.newItems) if (/^m:\d+:/.test(i.id)) assert.ok(hiddenOnce.has(i.moduleId) && now - lastOpen.get(i.moduleId) >= 2 * DAY, `annoncé de nouveau : ${i.id}`);
    for (const c of data.courses) if (c.checkedAt === now) for (const section of c.sections) for (const m of section.modules) if (m.visible) lastOpen.set(m.id, now);
    return r.newItems;
  };

  const hiddenOnce = new Set(); // activités que l'enseignant a verrouillées ou cachées
  const hidden = [];
  const filesOf = (m) => m.statement || (m.modname === 'folder' ? m.contents : null); // là où un enseignant ajoute des fichiers
  const late = new Set(); // énoncés d'un nouveau devoir : signalés avec lui, ou juste après si Moodle ne les a pas donnés tout de suite
  const change = (c, time) => {
    const modules = contents[c.id].flatMap((section) => section.modules.map((m) => ({ section, m })));
    const forum = forums.find((f) => f.course === c.id);
    const folder = pick(modules.filter(({ m }) => filesOf(m) && m.uservisible))?.m;
    const any = pick(modules);
    const remove = (list) => (list.length ? list.splice(int(list.length), 1)[0] : null);
    const changes = [
      () => { const m = newModule(time); pick(contents[c.id]).modules.push(m); if (m.modname !== 'label') expected.set(`m:${m.id}`, { course: c.id }); for (const f of m.statement || []) late.add(`f:${f.filename}@${f.timemodified}`); },
      () => { if (!folder) return; const f = newFile(time); filesOf(folder).push(f); expected.set(`f:${f.filename}@${time}`, { course: c.id, module: folder.id }); },
      () => { const f = folder && pick(filesOf(folder)); if (!f) return; forget((k) => k.startsWith(`f:${f.filename}@`)); f.timemodified = time; expected.set(`f:${f.filename}@${time}`, { course: c.id, module: folder.id }); },
      () => { const f = folder && remove(filesOf(folder)); if (f) forget((k) => k.startsWith(`f:${f.filename}@`)); },
      () => { if (!any) return; any.section.modules.splice(any.section.modules.indexOf(any.m), 1); forget((k, v) => k === `m:${any.m.id}` || v.module === any.m.id); },
      () => { if (!any) return; any.section.modules.splice(any.section.modules.indexOf(any.m), 1); pick(contents[c.id]).modules.push(any.m); }, // déplacé : pas une nouveauté
      () => { if (!any || any.m.modname === 'label') return; any.m.uservisible = !any.m.uservisible; hiddenOnce.add(any.m.id); forget((k, v) => k === `m:${any.m.id}` || v.module === any.m.id); },
      () => { const p = newPost(time); posts[forum.id].push(p); expected.set(`d:${p.discussion}`, { course: c.id }); },
      () => { const p = remove(posts[forum.id]); if (p) forget((k) => k === `d:${p.discussion}`); },
      () => { if (!any) return; any.section.modules.splice(any.section.modules.indexOf(any.m), 1); hidden.push({ ...any, course: c.id }); hiddenOnce.add(any.m.id); forget((k, v) => k === `m:${any.m.id}` || v.module === any.m.id); }, // caché…
      () => { const x = hidden.shift(); if (!x) return; x.section.modules.push(x.m); if (filesOf(x.m)) { const f = newFile(time); filesOf(x.m).push(f); expected.set(`f:${f.filename}@${time}`, { course: x.course, module: x.m.id }); } }, // … puis republié avec un fichier de plus
      () => { const g = newGrade(time); grades[c.id].push(g); expected.set(`g:${c.id}:${g.id}:${g.gradeformatted}@${time}`, { course: c.id }); },
      () => { const g = pick(grades[c.id]); const value = pick(['70', '80', '90']); if (!g || g.gradeformatted === value) return; forget((k) => k.startsWith(`g:${c.id}:${g.id}:`)); g.gradeformatted = value; g.gradedategraded = time; expected.set(`g:${c.id}:${g.id}:${value}@${time}`, { course: c.id, maybe: true }); },
      () => { const n = newNotification(time); notifications.push(n); expected.set(`n:${n.id}`, {}); },
      () => { const n = remove(notifications); if (n) forget((k) => k === `n:${n.id}`); },
      () => { const key = pick([`core_course_get_contents:${c.id}`, `gradereport_user_get_grade_items:${c.id}`, `mod_forum_get_forum_discussions:${forum.id}`, 'mod_assign_get_assignments:undefined']); if (!refused.delete(key)) refused.add(key); },
    ];
    pick(changes)();
  };

  await sync();
  assert.deepEqual(store.feed, [], 'du contenu ancien est signalé à la première synchronisation');
  for (let step = 0; step < 6 + int(14); step++) {
    now += pick([60, HOUR / 2, 3 * HOUR, 2 * DAY, 9 * DAY]) + int(500);
    for (let k = int(4); k > 0 && courses.length; k--) change(pick(courses), now - int(50));
    if (courses.length && chance(0.15)) away.push({ course: courses.splice(int(courses.length), 1)[0], since: now });
    else if (away.length && (chance(0.4) || now - away[0].since > 12 * DAY)) courses.push(away.shift().course);
    failures = pick([0, 0, 0.05, 0.3, 0.8]);
    await sync(pick([0, 0, 6 * HOUR]));
  }

  // ---------- Tout remarche : deux synchronisations, puis le bilan ----------
  failures = 0;
  refused.clear();
  now += 10 * DAY;
  courses.push(...away.map((x) => x.course));
  for (const c of courses) for (const s of contents[c.id]) for (const m of s.modules) m.uservisible = true;
  await sync();
  now += 60;
  assert.deepEqual((await sync()).map((i) => i.id), [], 'nouveautés alors que rien n’a changé');

  const seen = new Map();
  const normal = new Set(); // peut être signalé en plus : activité republiée, et tous les fichiers d'une activité annoncée
  const count = (key) => seen.set(key, (seen.get(key) || 0) + 1);
  for (const item of store.feed) {
    if (item.type === 'new_module') count(`m:${item.moduleId}`);
    else if (!item.files) count(item.id);
    if (/^m:\d+:/.test(item.id)) normal.add(`m:${item.moduleId}`);
    for (const f of item.files || []) {
      count(`f:${f.name}@${f.time}`);
      if (item.type === 'new_module') normal.add(`f:${f.name}@${f.time}`);
    }
  }
  for (const [key, { maybe }] of expected) if (!maybe) assert.ok(seen.has(key), `oublié : ${key}`);
  for (const [key, times] of seen) {
    assert.ok(expected.has(key) || normal.has(key) || late.has(key), `inventé : ${key}`);
    assert.ok(times === 1 || normal.has(key), `répété ${times} fois : ${key}`);
  }
  return expected.size;
}

for (const lateData of [false, true]) {
  test(`scénarios au hasard${lateData ? ', données affichées en retard sur la photo' : ''} : rien d'oublié, de répété ni d'inventé`, async () => {
    const first = Number(process.env.GRAINE || 1);
    const total = Number(process.env.SCENARIOS || 300);
    let checked = 0;
    for (let seed = first; seed < first + total; seed++) {
      checked += await scenario(seed, { lateData }).catch((e) => { throw new Error(`GRAINE=${seed} SCENARIOS=1 : ${e.message}`, { cause: e }); });
    }
    assert.ok(checked > total * 3, `${checked} nouveautés`);
  });
}

/** Copie où quelques valeurs, au hasard, sont vides, absentes ou d'un type inattendu. */
function damage(value, random, p) {
  if (random() < p) return [null, undefined, '', 0, -1, 'x', true, [], {}, [null]][Math.floor(random() * 10)];
  if (Array.isArray(value)) return value.map((v) => damage(v, random, p));
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, damage(v, random, p)]));
}

test('données abîmées : un élément vide ou illisible ne fait jamais échouer la synchronisation', async () => {
  const now = 1_800_000_000;
  for (let seed = 1; seed <= 120; seed++) {
    const random = randomFrom(seed);
    const campus = createCampus({ now, courses: 6, bigCourse: 20 });
    const client = {
      retryDelay: 0,
      async call(fn, args) {
        const answer = clone(await campus.call(fn, args));
        return fn === 'core_webservice_get_site_info' ? answer : clone({ x: damage(answer, random, [0.002, 0.01, 0.04][seed % 3]) }).x;
      },
    };
    const store = { data: null, snapshot: null, feed: [], lastSync: 0 };
    for (let k = 0; k < 2; k++) {
      const at = now + k * HOUR;
      let data;
      try {
        data = await S.fetchEverything(client, { now: at, prev: store.data, snapshot: store.snapshot });
      } catch (e) {
        if (e instanceof MoodleError) continue; // la réponse entière est illisible : les données précédentes restent affichées
        throw new Error(`graine ${seed} : ${e.message}`, { cause: e });
      }
      const r = S.applySync(data, store, at);
      Object.assign(store, clone({ data, snapshot: r.snapshot, feed: r.feed, lastSync: at }));
      const notes = [...S.buildNotifications(r.newItems, data), ...S.dueReminders(data.deadlines, {}, at, data).reminders];
      for (const n of notes) assert.doesNotMatch(`${n.title} ${n.body}`, /undefined|\[object|NaN|null/, `graine ${seed}`);
    }
  }
});
