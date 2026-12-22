'use strict';
// Non-régression : pannes passagères, fausses nouveautés, textes HTML, jetons, rappels…
// Toutes les données sont inventées.
const test = require('node:test');
const assert = require('node:assert');
const { MoodleClient, MoodleError, normalizeSiteUrl, findSite, stripToken, isAuthError, isTransientError } = require('../src/main/moodle-client');
const S = require('../src/main/sync');

const HOUR = 3600;
const DAY = 86400;
const NOW = 1_800_000_000; // date fixe : les tests ne dépendent pas de l'heure
const clone = (o) => JSON.parse(JSON.stringify(o));

/** Petit Moodle inventé, entièrement modifiable pendant le test. */
function fakeMoodle() {
  const m = {
    user: { userid: 7, sitename: 'Moodle &amp; Cie', siteurl: 'https://m.test', fullname: 'Dana L&eacute;vy', firstname: 'Dana', userpictureurl: 'https://m.test/pluginfile.php/5/user/icon/boost/f1' },
    courses: [
      { id: 1, fullname: 'Algorithmique &amp; preuves', shortname: 'INF1', startdate: NOW - 60 * DAY, enddate: NOW + 60 * DAY, lastaccess: NOW - DAY },
      { id: 2, fullname: '123456.7.8901 - Alg&egrave;bre', shortname: '123456.7.8901 - Algèbre - Semestre A - Campus central', startdate: NOW - 60 * DAY, enddate: NOW + 60 * DAY, lastaccess: NOW - DAY },
    ],
    contents: {},
    forums: [{ id: 10, course: 1, type: 'news' }, { id: 11, course: 1, type: 'general' }, { id: 20, course: 2, type: 'news' }],
    discussions: { 10: [], 20: [] },
    grades: { 1: [], 2: [] },
    assignments: {}, // énoncés des devoirs, par cours
    events: [],
    notifications: [],
    fail: () => null, // (fonction, arguments) => code d'erreur, ou null
    calls: [],
  };
  for (const c of [1, 2]) m.contents[c] = [{ id: c * 100, section: 1, name: 'S&eacute;ance 1', modules: Array.from({ length: 5 }, (_, i) => resource(c * 1000 + i, `Cours ${i}`, NOW - 40 * DAY)) }];
  const handlers = {
    core_webservice_get_site_info: () => m.user,
    core_enrol_get_users_courses: () => m.courses,
    core_course_get_contents: (a) => m.contents[a.courseid],
    gradereport_user_get_grade_items: (a) => ({ usergrades: [{ gradeitems: m.grades[a.courseid] || [] }] }),
    mod_forum_get_forums_by_courses: (a) => m.forums.filter((f) => a.courseids.includes(f.course)),
    mod_forum_get_forum_discussions: (a) => ({ discussions: (m.discussions[a.forumid] || []).slice(0, a.perpage) }),
    mod_assign_get_assignments: (a) => ({ courses: a.courseids.map((id) => ({ id, assignments: m.assignments[id] || [] })) }),
    core_calendar_get_action_events_by_timesort: (a) => ({ events: m.events.slice(m.events.findIndex((e) => e.id === a.aftereventid) + 1).slice(0, a.limitnum) }),
    message_popup_get_popup_notifications: (a) => ({ notifications: m.notifications.slice(0, a.limit) }),
  };
  m.client = {
    token: 'JETON',
    retryDelay: 0,
    async call(fn, args) {
      m.calls.push(args && args.courseid ? `${fn}:${args.courseid}` : fn);
      const code = m.fail(fn, args || {});
      if (code) throw new MoodleError(`panne ${code}`, code, fn);
      return clone(handlers[fn](args || {}));
    },
  };
  return m;
}
function file(name, time, extra = {}) {
  return { type: 'file', filename: name, filepath: '/', filesize: 1000, fileurl: `https://m.test/webservice/pluginfile.php/9/mod_resource/content/1/${encodeURIComponent(name)}?forcedownload=1`, timemodified: time, mimetype: 'application/pdf', ...extra };
}
function resource(id, name, time, extra = {}) {
  return { id, name, modname: 'resource', url: `https://m.test/mod/resource/view.php?id=${id}`, contents: [file(`${name}.pdf`, time)], ...extra };
}
/** Une synchronisation complète, comme le fait chaque version de l'appli. `keepData: false` = tâche de fond Android. */
async function sync(m, store, now, { keepData = true, dormantMaxAge = 0 } = {}) {
  const data = await S.fetchEverything(m.client, { now, prev: keepData ? store.data : null, snapshot: store.snapshot, dormantMaxAge });
  const r = S.applySync(data, keepData ? store : { ...store, data: undefined }, now);
  Object.assign(store, { snapshot: r.snapshot, feed: r.feed, lastSync: now, data });
  return r;
}
const titles = (r) => r.newItems.map((i) => `${i.type}:${i.title}`).sort();

// ---------------------------------------------------------------------------
// Pannes passagères
// ---------------------------------------------------------------------------

for (const keepData of [true, false]) {
  test(`panne passagère d'un cours : rien ne disparaît et aucune fausse nouveauté ensuite (${keepData ? 'appli' : 'tâche de fond'})`, async () => {
    const m = fakeMoodle();
    const store = {};
    await sync(m, store, NOW, { keepData });
    m.fail = (fn, a) => (fn === 'core_course_get_contents' && a.courseid === 1 ? 'http' : null);
    const during = await sync(m, store, NOW + HOUR, { keepData });
    assert.deepStrictEqual(titles(during), []);
    assert.deepStrictEqual(during.data.failed, ['contents:1']);
    if (keepData) assert.strictEqual(during.data.courses[0].sections[0].modules.length, 5, 'le cours garde son contenu');
    m.fail = () => null;
    m.contents[1][0].modules.push(resource(1500, 'Vraie nouveauté', NOW + HOUR));
    const after = await sync(m, store, NOW + 2 * HOUR, { keepData });
    assert.deepStrictEqual(titles(after), ['new_module:Vraie nouveauté']);
    assert.deepStrictEqual(after.data.failed, []);
  });
}

test('panne passagère : un second essai suffit (rien n\'est signalé)', async () => {
  const m = fakeMoodle();
  let left = 1;
  m.fail = (fn) => (fn === 'core_course_get_contents' && left-- > 0 ? 'network' : null);
  const r = await sync(m, {}, NOW);
  assert.deepStrictEqual(r.data.failed, []);
  assert.ok(r.data.courses.every((c) => c.sections[0].modules.length === 5));
});

test('panne des annonces, notes, échéances et notifications : on garde l\'affichage précédent', async () => {
  const m = fakeMoodle();
  m.discussions[10] = [{ id: 501, discussion: 501, subject: 'Partiel', message: '<p>Lundi</p>', created: NOW - DAY, userfullname: 'Prof' }];
  m.grades[1] = [{ id: 1, itemname: 'TP', itemtype: 'mod', graderaw: 15, gradeformatted: '15,00', grademax: 20, gradedategraded: NOW - DAY }];
  m.events = [{ id: 1, name: 'TP est à remettre', activityname: 'TP', course: { id: 1, fullname: 'Algo' }, timesort: NOW + 3 * DAY, modulename: 'assign', url: 'https://m.test/mod/assign/view.php?id=9', action: { name: 'Remettre', actionable: true } }];
  m.notifications = [{ id: 1, subject: 'Note publiée', smallmessage: 'Votre TP est noté', timecreated: NOW - DAY, component: 'mod_assign' }];
  const store = {};
  const first = await sync(m, store, NOW);
  assert.strictEqual(first.newItems.length, 3);
  m.fail = (fn) => (/forum|grade|calendar|popup/.test(fn) ? 'timeout' : null);
  const during = await sync(m, store, NOW + HOUR);
  assert.deepStrictEqual(titles(during), []);
  assert.strictEqual(during.data.courses[0].announcements.length, 1);
  assert.strictEqual(during.data.courses[0].grades.length, 1);
  assert.strictEqual(during.data.deadlines.length, 1);
  assert.strictEqual(during.data.notifications.length, 1);
  m.fail = () => null;
  assert.deepStrictEqual(titles(await sync(m, store, NOW + 2 * HOUR)), []);
});

test('Moodle complètement en panne : la synchro échoue et rien n\'est enregistré', async () => {
  const m = fakeMoodle();
  m.courses = Array.from({ length: 20 }, (_, i) => ({ id: i + 1, fullname: `Cours ${i}`, shortname: `C${i}` }));
  m.fail = (fn) => (fn === 'core_course_get_contents' ? 'http' : null);
  await assert.rejects(() => sync(m, {}, NOW), (e) => e.code === 'http');
  assert.ok(m.calls.length < 40, `on n'insiste pas (${m.calls.length} appels)`);
});

test('« accessexception » sur une fonction n\'est pas une session expirée', async () => {
  const m = fakeMoodle();
  m.fail = (fn) => (fn.startsWith('gradereport') ? 'accessexception' : null);
  const r = await sync(m, {}, NOW);
  assert.strictEqual(r.data.courses.length, 2);
  assert.deepStrictEqual(r.data.courses[0].missing, ['G']);
  assert.strictEqual(isAuthError(new MoodleError('x', 'accessexception', 'gradereport_user_get_grade_items')), false);
  assert.strictEqual(isAuthError(new MoodleError('x', 'accessexception', 'core_webservice_get_site_info')), true);
  assert.strictEqual(isAuthError(new MoodleError('x', 'invalidtoken', 'core_course_get_contents')), true);
  assert.strictEqual(isTransientError(new MoodleError('x', 'invalidfunction')), false);
  m.fail = (fn) => (fn.startsWith('core_course') ? 'invalidtoken' : null);
  await assert.rejects(() => sync(m, {}, NOW), isAuthError);
});

test('notes refusées puis autorisées : seules les notes récentes sont annoncées', async () => {
  const m = fakeMoodle();
  m.grades[1] = [
    { id: 1, itemname: 'Vieille note', itemtype: 'manual', graderaw: 1, gradeformatted: '10', grademax: 20, gradedategraded: NOW - 90 * DAY },
    { id: 2, itemname: 'Note récente', itemtype: 'manual', graderaw: 1, gradeformatted: '12', grademax: 20, gradedategraded: NOW - DAY },
  ];
  const store = {};
  m.fail = (fn) => (fn.startsWith('gradereport') ? 'nopermissions' : null);
  await sync(m, store, NOW);
  m.fail = () => null;
  assert.deepStrictEqual(titles(await sync(m, store, NOW + HOUR)), ['grade:Note récente']);
});

// ---------------------------------------------------------------------------
// Fausses nouveautés / nouveautés manquées
// ---------------------------------------------------------------------------

test('nouveau cours en cours de semestre : seul son contenu récent est annoncé', async () => {
  const m = fakeMoodle();
  const store = {};
  await sync(m, store, NOW);
  m.courses.push({ id: 3, fullname: 'Physique', shortname: 'PHY', startdate: NOW - 60 * DAY });
  m.contents[3] = [{ id: 300, section: 1, name: 'S1', modules: [resource(3001, 'Vieux 1', NOW - 50 * DAY), resource(3002, 'Vieux 2', NOW - 40 * DAY), resource(3003, 'Récent', NOW - 2 * DAY)] }];
  m.forums.push({ id: 30, course: 3, type: 'news' });
  m.discussions[30] = [{ discussion: 901, subject: 'Récente', message: '', created: NOW - DAY }, { discussion: 900, subject: 'Vieille', message: '', created: NOW - 50 * DAY }];
  assert.deepStrictEqual(titles(await sync(m, store, NOW + HOUR)), ['announcement:Récente', 'new_module:Récent']);
});

test('activité verrouillée : annoncée le jour où elle s\'ouvre, avec ses fichiers', async () => {
  const m = fakeMoodle();
  const locked = { ...resource(1600, 'Corrigé', NOW - 30 * DAY), uservisible: false, availabilityinfo: 'Disponible &agrave; partir du <b>3 mai</b>', contents: undefined };
  m.contents[1][0].modules.push(locked);
  const store = {};
  const first = await sync(m, store, NOW);
  assert.deepStrictEqual(titles(first), []);
  assert.strictEqual(first.data.courses[0].sections[0].modules[5].availability, 'Disponible à partir du 3 mai');
  m.contents[1][0].modules[5] = resource(1600, 'Corrigé', NOW - 30 * DAY);
  const r = await sync(m, store, NOW + HOUR);
  assert.deepStrictEqual(titles(r), ['new_module:Corrigé']);
  assert.strictEqual(r.newItems[0].files.length, 1);
  assert.deepStrictEqual(titles(await sync(m, store, NOW + 2 * HOUR)), []);
});

// Le carnet de notes est souvent fermé aux étudiants : la vérification n'est alors jamais « complète »
for (const gradesRefused of [false, true]) {
  test(`activité cachée puis republiée par l'enseignant${gradesRefused ? ' (notes refusées)' : ''}`, async () => {
    const m = fakeMoodle();
    if (gradesRefused) m.fail = (fn) => (fn.startsWith('gradereport') ? 'nopermissions' : null);
    const store = {};
    await sync(m, store, NOW);
    const list = m.contents[1][0].modules;
    const folder = { id: 1700, name: 'TD', modname: 'folder', contents: [file('td1.pdf', NOW + 60)] };
    list.push(folder);
    assert.deepStrictEqual(titles(await sync(m, store, NOW + HOUR)), ['new_module:TD']);

    // Simple retouche : toute la section disparaît une heure, puis revient avec un fichier de plus
    m.contents[1][0].modules = [];
    assert.deepStrictEqual(titles(await sync(m, store, NOW + 2 * HOUR)), []);
    m.contents[1][0].modules = list;
    folder.contents.push(file('td2.pdf', NOW + 3 * HOUR));
    const r = await sync(m, store, NOW + 3 * HOUR);
    assert.deepStrictEqual(titles(r), ['new_files:TD']);
    assert.deepStrictEqual(r.newItems[0].files.map((f) => f.name), ['td2.pdf']);

    // Publiée trop tôt, cachée, puis republiée une semaine après : c'est de nouveau une nouveauté
    folder.uservisible = false;
    assert.deepStrictEqual(titles(await sync(m, store, NOW + 4 * HOUR)), []);
    assert.deepStrictEqual(titles(await sync(m, store, NOW + 5 * DAY)), []);
    folder.uservisible = true;
    assert.deepStrictEqual(titles(await sync(m, store, NOW + 8 * DAY)), ['new_module:TD']);
    assert.strictEqual(store.feed[0].title, 'TD', 'en haut du fil');
    assert.strictEqual(store.feed[0].read, false);
    assert.deepStrictEqual(titles(await sync(m, store, NOW + 9 * DAY)), []);
  });
}

test('cours, forum ou note qui disparaît puis revient : seul ce qui a changé entre-temps est annoncé', async () => {
  const m = fakeMoodle();
  m.discussions[10] = [{ discussion: 1, subject: 'Ancienne', message: '', created: NOW - 50 * DAY }];
  m.grades[1] = [{ id: 1, itemname: 'TP', itemtype: 'mod', graderaw: 15, gradeformatted: '15', grademax: 20, gradedategraded: NOW - 50 * DAY }];
  const store = {};
  assert.deepStrictEqual(titles(await sync(m, store, NOW)), []);
  const { courses, forums, grades } = m;
  m.courses = courses.slice(1);
  assert.deepStrictEqual(titles(await sync(m, store, NOW + DAY)), []);
  m.contents[1][0].modules.push(resource(1800, 'Publié pendant l’absence', NOW + 5 * DAY));
  m.courses = courses;
  m.fail = (fn, a) => (fn === 'core_course_get_contents' && a.courseid === 1 ? 'network' : null);
  assert.deepStrictEqual(titles(await sync(m, store, NOW + 60 * DAY)), [], 'le cours revient, mais son contenu n’a pas pu être lu');
  m.fail = () => null;
  assert.deepStrictEqual(titles(await sync(m, store, NOW + 63 * DAY)), ['new_module:Publié pendant l’absence']);

  m.forums = [];
  m.grades = { 1: [], 2: [] };
  assert.deepStrictEqual(titles(await sync(m, store, NOW + 64 * DAY)), []);
  m.forums = forums;
  m.grades = grades;
  assert.deepStrictEqual(titles(await sync(m, store, NOW + 90 * DAY)), []);
  grades[1][0].gradeformatted = '17';
  assert.deepStrictEqual(titles(await sync(m, store, NOW + 91 * DAY)), ['grade:TP']);
  grades[1][0] = { ...grades[1][0], gradeformatted: '15', gradedategraded: NOW + 92 * DAY };
  assert.deepStrictEqual(titles(await sync(m, store, NOW + 92 * DAY)), ['grade:TP']);
  grades[1][0] = { ...grades[1][0], gradeformatted: '17', gradedategraded: NOW + 93 * DAY };
  assert.deepStrictEqual(titles(await sync(m, store, NOW + 93 * DAY)), ['grade:TP'], 'corrigée, puis remise à sa première valeur');
});

test('mise à jour de l\'appli : l\'ancien instantané ne déclenche aucune avalanche', async () => {
  const m = fakeMoodle();
  m.grades[1] = [{ id: 1, itemname: 'TP', itemtype: 'mod', graderaw: 92, gradeformatted: '<i class="icon fa fa-check" title="Réussi"></i>92', grademax: 100, gradedategraded: NOW - 90 * DAY }];
  m.notifications = [{ id: 5, subject: 'Réponse dans le forum', smallmessage: '…', timecreated: NOW - 5 * DAY, component: 'mod_forum', contexturl: 'https://m.test/mod/forum/discuss.php?d=77#p1' }];
  // Instantané tel que l'enregistrait la version 1.0
  const legacy = { 'g:1:1': '<i class="icon fa fa-check" title="Réussi"></i>92' };
  for (const c of [1, 2]) for (const mod of m.contents[c][0].modules) { legacy[`m:${mod.id}`] = 1; legacy[`f:${mod.id}:/${mod.name}.pdf`] = NOW - 40 * DAY; }
  const store = { snapshot: legacy, lastSync: NOW - HOUR, feed: [{ id: 'm:1000', type: 'new_module', title: 'R&amp;D', time: 1, files: [{ name: 'a.pdf', url: 'https://m.test/webservice/pluginfile.php/1/a.pdf?forcedownload=1&token=JETON' }] }] };
  const r = await sync(m, store, NOW);
  assert.deepStrictEqual(titles(r), []);
  assert.strictEqual(store.feed[0].title, 'R&D');
  assert.ok(!JSON.stringify(store).includes('JETON'), 'le jeton est retiré des anciens éléments');
  assert.strictEqual(store.snapshot.v, 2);
});

test('même nouveauté vue par la page et par la tâche de fond : un seul élément', async () => {
  const m = fakeMoodle();
  const store = {};
  await sync(m, store, NOW);
  const background = clone(store);
  m.contents[1][0].modules[0].contents.push(file('corrigé.pdf', NOW + 60));
  m.contents[1][0].modules[1].contents[0].timemodified = NOW + 60;
  const a = await sync(m, store, NOW + HOUR);
  const b = await sync(m, background, NOW + 2 * HOUR, { keepData: false });
  assert.deepStrictEqual(a.newItems.map((i) => i.id), b.newItems.map((i) => i.id));
  assert.deepStrictEqual(a.newItems.map((i) => i.type), ['new_files', 'updated_files']);
  assert.strictEqual(S.mergeFeed(a.feed, b.newItems).length, a.feed.length);
});

test('annonce supprimée : une ancienne annonce qui remonte dans la liste n\'est pas nouvelle', async () => {
  const m = fakeMoodle();
  m.discussions[10] = Array.from({ length: 20 }, (_, i) => ({ discussion: 100 - i, subject: `Annonce ${100 - i}`, message: 'x', created: NOW - (i + 1) * DAY }));
  const store = {};
  await sync(m, store, NOW);
  assert.strictEqual(store.data.courses[0].announcements.length, 15);
  m.discussions[10].shift();
  assert.deepStrictEqual(titles(await sync(m, store, NOW + HOUR)), []);
  m.discussions[10].unshift({ discussion: 200, subject: 'Vraie', message: 'x', created: NOW + HOUR });
  assert.deepStrictEqual(titles(await sync(m, store, NOW + 2 * HOUR)), ['announcement:Vraie']);
});

test('notifications de forum : pas de doublon avec les annonces, réponses aux autres forums conservées', async () => {
  const m = fakeMoodle();
  m.discussions[10] = [{ discussion: 501, subject: 'Partiel', message: 'x', created: NOW - DAY }];
  m.notifications = [
    { id: 1, subject: 'Prof a publié « Partiel »', smallmessage: 'x', timecreated: NOW - DAY, component: 'mod_forum', contexturl: 'https://m.test/mod/forum/discuss.php?d=501#p9' },
    { id: 2, subject: 'Réponse à votre question', smallmessage: 'x', timecreated: NOW - DAY, component: 'mod_forum', contexturl: 'https://m.test/mod/forum/discuss.php?d=777#p12' },
  ];
  const store = {};
  assert.deepStrictEqual(titles(await sync(m, store, NOW)), ['announcement:Partiel', 'notification:Réponse à votre question']);
  // L'annonce sort de la liste : sa notification ne doit pas réapparaître
  m.discussions[10] = [];
  assert.deepStrictEqual(titles(await sync(m, store, NOW + HOUR)), []);
  assert.deepStrictEqual(titles(await sync(m, store, NOW + 2 * HOUR)), []);
});

test('autre compte sur le même Moodle : on repart de zéro', async () => {
  const m = fakeMoodle();
  const store = {};
  await sync(m, store, NOW);
  store.feed.push({ id: 'x', time: NOW });
  m.user = { ...m.user, userid: 8 };
  m.contents[1][0].modules.push(resource(1700, 'Récent', NOW - DAY));
  const r = await sync(m, store, NOW + HOUR);
  assert.strictEqual(r.first, true);
  assert.strictEqual(r.otherUser, true);
  assert.deepStrictEqual(r.feed.map((i) => i.title), ['Récent']);
});

// ---------------------------------------------------------------------------
// Vieux cours : vérifiés moins souvent
// ---------------------------------------------------------------------------

for (const keepData of [true, false]) {
  test(`cours terminés depuis longtemps : vérifiés une fois par jour, sans rien perdre (${keepData ? 'appli' : 'tâche de fond'})`, async () => {
    const m = fakeMoodle();
    m.courses[1] = { ...m.courses[1], startdate: NOW - 700 * DAY, enddate: NOW - 500 * DAY, lastaccess: NOW - 400 * DAY };
    m.contents[2][0].modules.forEach((x) => { x.contents[0].timemodified = NOW - 600 * DAY; });
    m.notifications = [{ id: 1, subject: 'Vieille annonce', smallmessage: 'x', timecreated: NOW - 550 * DAY, component: 'mod_forum', contexturl: 'https://m.test/mod/forum/discuss.php?d=601' }];
    m.discussions[20] = [{ discussion: 601, subject: 'Fin du cours', message: 'x', created: NOW - 550 * DAY }];
    const store = {};
    await sync(m, store, NOW); // première synchro : dans l'appli
    const quick = { keepData, dormantMaxAge: DAY };
    m.calls.length = 0;
    m.contents[2][0].modules.push(resource(2900, 'Ajout tardif', NOW));
    const soon = await sync(m, store, NOW + HOUR, quick);
    assert.ok(m.calls.includes('core_course_get_contents:1'));
    assert.ok(!m.calls.includes('core_course_get_contents:2'), 'le vieux cours n\'est pas revérifié');
    assert.deepStrictEqual(titles(soon), []);
    if (keepData) assert.strictEqual(soon.data.courses[1].sections[0].modules.length, 5);
    const later = await sync(m, store, NOW + 25 * HOUR, quick);
    assert.deepStrictEqual(titles(later), ['new_module:Ajout tardif']);
    // Il vient de bouger : il est de nouveau suivi à chaque fois
    m.calls.length = 0;
    await sync(m, store, NOW + 26 * HOUR, quick);
    assert.ok(m.calls.includes('core_course_get_contents:2'));
  });
}

// ---------------------------------------------------------------------------
// Textes
// ---------------------------------------------------------------------------

test('textes HTML → texte lisible', () => {
  const x = S.stripHtml;
  assert.strictEqual(x('<p>Bonjour,</p>\r\n<p>Cours <b>annulé</b>.</p>\n\n<p>&nbsp;</p><p>Merci</p>'), 'Bonjour,\n\nCours annulé.\n\nMerci');
  assert.strictEqual(x('Ligne 1<br>\nLigne 2'), 'Ligne 1\nLigne 2');
  assert.strictEqual(x('<p>À lire :</p><ul>\n<li>Un</li>\n<li><p>Deux</p></li></ul>'), 'À lire :\n\n• Un\n• Deux');
  assert.strictEqual(x('<table>\n<tr>\n<td><p>Groupe</p></td>\n<td>Salle</td></tr><tr><td>A</td><td>12</td></tr></table>'), 'Groupe | Salle\nA | 12');
  assert.strictEqual(x('R&amp;D &#8211; &#x5D0; &eacute;t&eacute; &alpha; A&B'), 'R&D – א été α A&B');
  assert.strictEqual(x('&amp;lt;b&amp;gt;'), '&lt;b&gt;', 'un seul décodage');
  assert.strictEqual(x('Texte simple\r\nsur deux lignes\n\n\n\nfin'), 'Texte simple\nsur deux lignes\n\nfin');
  assert.strictEqual(x('si x < y et y > z'), 'si x < y et y > z');
  assert.strictEqual(x('<style>p{}</style><p>Vu</p><script>alert(1)</script><!-- non -->'), 'Vu');
  assert.strictEqual(x(null), '');
  const start = Date.now();
  x(' '.repeat(200000) + 'x');
  x('<div>'.repeat(20000));
  assert.ok(Date.now() - start < 1500, 'pas de lenteur sur un texte bizarre');
});

test('noms, notes et annonces nettoyés, liens et images conservés', async () => {
  const m = fakeMoodle();
  m.grades[1] = [
    { id: 1, itemname: 'Quiz &quot;1&quot;', itemtype: 'mod', graderaw: 71, gradeformatted: '<i class="icon fa fa-check text-success" title="Réussi" role="img" aria-label="Réussi"></i>71', grademax: 100, percentageformatted: '71.00 %', gradedategraded: NOW - DAY, feedback: '<p>Bien</p><p>a &lt; b</p>' },
    { id: 2, itemname: 'Projet', itemtype: 'manual', graderaw: 83, gradeformatted: 'B (83.5 %)', grademax: 100, percentageformatted: '83.5 %', gradedategraded: NOW - DAY },
    { id: 9, itemtype: 'course', gradeformatted: '<i class="icon"></i>88.50' },
  ];
  m.discussions[10] = [{
    discussion: 501, subject: 'Zoom &amp; salle', userfullname: 'Pr. O&#039;Neil', created: NOW - 3 * DAY, timestart: NOW - DAY,
    message: '<p><a href="https://zoom.test/j/1?a=1&amp;b=2">Rejoindre</a></p><p><img src="https://m.test/webservice/pluginfile.php/3/mod_forum/post/1/affiche%20A.png?token=JETON" alt=""></p>',
    attachments: [{ filename: 'plan.pdf', fileurl: 'https://m.test/webservice/pluginfile.php/3/mod_forum/attachment/1/plan.pdf?token=JETON', filesize: 5, mimetype: 'application/pdf' }],
  }];
  const { data, newItems } = await sync(m, {}, NOW);
  const [c1, c2] = data.courses;
  assert.strictEqual(data.site.name, 'Moodle & Cie');
  assert.strictEqual(data.site.user.fullname, 'Dana Lévy');
  assert.strictEqual(c1.fullname, 'Algorithmique & preuves');
  assert.strictEqual(c1.sections[0].name, 'Séance 1');
  assert.deepStrictEqual([c1.title, c1.tag], ['Algorithmique & preuves', 'INF1']);
  assert.deepStrictEqual([c2.title, c2.tag], ['Algèbre', 'Algèbre'], 'le code et le long « nom abrégé » ne servent pas d\'étiquette');
  assert.deepStrictEqual(c1.grades.map((g) => [g.name, g.grade, g.max]), [['Quiz "1"', '71', 100], ['Projet', 'B (83.5 %)', null]]);
  assert.strictEqual(c1.grades[0].feedback, 'Bien\n\na < b');
  assert.strictEqual(c1.courseGrade, '88.50');
  const a = c1.announcements[0];
  assert.deepStrictEqual([a.subject, a.author, a.time], ['Zoom & salle', "Pr. O'Neil", NOW - DAY]);
  assert.deepStrictEqual(a.links, [{ url: 'https://zoom.test/j/1?a=1&b=2', text: 'Rejoindre' }]);
  assert.deepStrictEqual(a.attachments.map((f) => f.name), ['plan.pdf', 'affiche A.png']);
  assert.ok(!JSON.stringify([data, newItems]).includes('JETON'), 'le jeton n\'est jamais enregistré avec les données');
});

test('textes placés entre les activités : conservés à leur place, avec leurs liens', async () => {
  const m = fakeMoodle();
  const label = (id, description, extra = {}) => ({ id, name: 'Texte…', modname: 'label', description, ...extra });
  const [a, b] = m.contents[1][0].modules;
  m.contents[1][0].modules = [
    label(1, '<p>Visio : <a href="https://visio.test/j?token=9">rejoindre</a></p>'), a, label(2, '<hr><p>&nbsp;</p>'), label(3, '<p>À lire avant&nbsp;:</p>'), b,
    label(4, '<img src="https://m.test/webservice/pluginfile.php/3/mod_label/intro/horaires.png">'), label(5, '<p>caché</p>', { uservisible: false }),
  ];
  const { data, newItems } = await sync(m, {}, NOW);
  const s = data.courses[0].sections[0];
  assert.deepStrictEqual(s.modules.map((x) => x.id), [a.id, b.id], 'ce ne sont pas des activités');
  assert.deepStrictEqual(s.labels.map((l) => [l.id, l.after, l.text]), [[1, null, 'Visio : rejoindre'], [3, a.id, 'À lire avant :'], [4, b.id, '']]);
  assert.deepStrictEqual(s.labels[0].links, [{ url: 'https://visio.test/j?token=9', text: 'rejoindre' }]);
  assert.deepStrictEqual(s.labels[2].images.map((f) => f.name), ['horaires.png']);
  assert.ok(!('labels' in data.courses[1].sections[0]));
  assert.ok(!newItems.some((i) => [1, 3, 4].includes(i.moduleId)));
});

test('rien ne se perd en silence : images des textes, raison d’une section verrouillée, longues consignes entières', async () => {
  const m = fakeMoodle();
  const picture = (name) => `<img alt="" src="https://m.test/webservice/pluginfile.php/3/x/intro/${name}?token=JETON">`;
  const long = 'Lire attentivement les consignes. '.repeat(100).trim();
  m.contents[1][0].summary = `<p>Plan du semestre</p>${picture('plan.png')}`;
  m.contents[1][0].modules[0].description = `<p>${long}</p>${picture('schema%20A.png')}`;
  m.contents[1].push({ id: 777, section: 9, name: 'Chapitre 9', summary: '', uservisible: false, availabilityinfo: '<p>Disponible <b>à partir du 3 mars</b></p>', modules: [] });
  const { data, newItems } = await sync(m, {}, NOW);
  const [first, ...others] = data.courses[0].sections;
  const locked = others.pop();
  assert.deepStrictEqual(first.images.map((f) => [f.name, f.url]), [['plan.png', 'https://m.test/webservice/pluginfile.php/3/x/intro/plan.png']]);
  assert.strictEqual(first.modules[0].description, long);
  assert.deepStrictEqual(first.modules[0].images.map((f) => f.name), ['schema A.png']);
  assert.ok(!('images' in first.modules[1]) && !('availability' in first));
  assert.deepStrictEqual([locked.name, locked.availability, locked.modules], ['Chapitre 9', 'Disponible à partir du 3 mars', []]);
  assert.ok(!JSON.stringify([data, newItems]).includes('JETON'));
});

test('noms de cours : code retiré, sauf si deux cours portent le même nom', () => {
  const names = S.nameCourses([
    { fullname: '123456.7.8901 - Analyse', shortname: 'x'.repeat(40) },
    { fullname: '999999.7.8901 - Analyse', shortname: '' },
    { fullname: '2024 - Projet', shortname: 'PRJ' },
    { fullname: 'Algorithmique', shortname: 'INF301' },
    { fullname: 'Botanique', shortname: '654321-2' }, // un numéro ne dit pas de quel cours il s'agit
  ]);
  assert.deepStrictEqual(names.map((c) => c.title), ['Analyse (123456.7.8901)', 'Analyse (999999.7.8901)', '2024 - Projet', 'Algorithmique', 'Botanique']);
  assert.deepStrictEqual(names.map((c) => c.tag), ['Analyse (123456.7.8901)', 'Analyse (999999.7.8901)', 'PRJ', 'INF301', 'Botanique']);
});

test('sous-sections (Moodle 4.5) : affichées sous leur section, pas à la fin', async () => {
  const m = fakeMoodle();
  m.contents[1] = [
    { id: 100, section: 1, name: 'Chapitre 1', modules: [{ id: 5, name: 'Partie A', modname: 'subsection', customdata: '{"sectionid":"900"}' }] },
    { id: 101, section: 2, name: 'Chapitre 2', modules: [] },
    { id: 900, section: 3, name: 'Partie A', component: 'mod_subsection', itemid: 5, modules: [resource(6, 'Polycopié', NOW - DAY)] },
  ];
  const { data } = await sync(m, {}, NOW);
  assert.deepStrictEqual(data.courses[0].sections.map((s) => s.name), ['Chapitre 1', 'Chapitre 1 › Partie A', 'Chapitre 2']);
  assert.strictEqual(data.courses[0].sections[1].modules.length, 1);
});

// ---------------------------------------------------------------------------
// Notifications et rappels
// ---------------------------------------------------------------------------

test('rappels : 24 h puis 2 h, une seule fois, et de nouveau si l\'échéance est repoussée', () => {
  const d = { id: 1, name: 'TP', time: NOW + 20 * HOUR, actionable: true, courseName: 'Algo' };
  const run = (list, sent, now) => S.dueReminders(list, sent, now, null, 'fr');
  let r = run([d], {}, NOW);
  assert.deepStrictEqual(r.reminders.map((x) => x.key), ['1:24']);
  r = run([d], r.sent, NOW + HOUR);
  assert.deepStrictEqual(r.reminders, []);
  r = run([], r.sent, NOW + 2 * HOUR); // liste vide à cause d'une panne : on n'oublie pas
  r = run([d], r.sent, NOW + 3 * HOUR);
  assert.deepStrictEqual(r.reminders, []);
  r = run([d], r.sent, NOW + 18.5 * HOUR);
  assert.deepStrictEqual(r.reminders.map((x) => x.key), ['1:2']);
  const moved = { ...d, time: NOW + 5 * DAY };
  r = run([moved], r.sent, NOW + 19 * HOUR);
  assert.deepStrictEqual(r.reminders, []);
  r = run([moved], r.sent, NOW + 5 * DAY - 10 * HOUR);
  assert.deepStrictEqual(r.reminders.map((x) => x.key), ['1:24'], 'nouvelle date → nouveau rappel');
  assert.deepStrictEqual(run([{ ...d, actionable: false }], {}, NOW).reminders, []);
});

test('notifications : nom court du cours, texte court compréhensible seul', () => {
  const data = { courses: S.nameCourses([{ id: 1, fullname: '123456.7.8901 - Algèbre', shortname: '123456.7.8901 - Algèbre - Semestre A' }]) };
  const items = [
    { type: 'grade', courseId: 1, title: 'TP 1', grade: 'A', max: null },
    { type: 'updated_files', courseId: 1, title: 'TD', files: [{ name: 'a.pdf' }, { name: 'b.pdf' }] },
  ];
  assert.deepStrictEqual(S.buildNotifications([items[0]], data, 4, 'fr'), [{ courseId: 1, title: 'Nouvelle note · Algèbre', body: 'TP 1 : A' }]);
  assert.strictEqual(S.buildNotifications([items[1]], data, 4, 'fr')[0].title, '2 fichiers mis à jour · Algèbre');
  const grouped = S.buildNotifications(items, data, 4, 'fr')[0];
  assert.strictEqual(grouped.title, '2 nouveautés · Algèbre'); // la phrase d'abord : un cours en hébreu mettrait les mots dans le désordre
  assert.ok(grouped.body.includes('TP 1') && grouped.body.includes('TD'));
  // Trop de cours d'un coup : les derniers sont regroupés
  const five = [1, 2, 3, 4, 5];
  const many = S.buildNotifications(five.map((id) => ({ type: 'grade', courseId: id, title: 'Quiz', grade: '85', max: 100 })), { courses: five.map((id) => ({ id, shortname: `C${id}` })) }, 4, 'fr');
  assert.strictEqual(many[0].body, 'Quiz : 85/100');
  assert.deepStrictEqual([many.length, many[3]], [4, { courseId: 0, title: 'Et 2 autres cours mis à jour', body: 'C4 · C5' }]);
});

// ---------------------------------------------------------------------------
// Client
// ---------------------------------------------------------------------------

const answer = (status, body) => ({ ok: status < 400, status, text: async () => (typeof body === 'string' ? body : JSON.stringify(body)) });

test('serveur qui ne répond pas : la requête est abandonnée au lieu de bloquer l\'appli', async () => {
  let aborted = false;
  const c = new MoodleClient('https://m.test', 'T', (_u, o) => new Promise(() => { o.signal.addEventListener('abort', () => { aborted = true; }); }));
  c.timeout = 30;
  await assert.rejects(() => c.call('x'), (e) => e.code === 'timeout' && /^\[timeout\]/.test(e.message));
  assert.ok(aborted);
});

// ---------------------------------------------------------------------------
// Ce que Moodle donne à part ou par morceaux
// ---------------------------------------------------------------------------

/** Fichier joint à un devoir, tel que Moodle le décrit (sans `type`). */
function joined(name, time) {
  const { type, ...f } = file(name, time);
  return f;
}
const assignment = (id, extra = {}) => ({ id, name: `Devoir ${id}`, modname: 'assign', url: `https://m.test/mod/assign/view.php?id=${id}`, ...extra });

test('devoirs : énoncés joints et consignes affichés, chaque nouveau fichier signalé une fois', async () => {
  const m = fakeMoodle();
  m.contents[1][0].modules.push(assignment(50), assignment(51, { description: '<p>Consignes affichées sur la page</p>' }));
  m.assignments[1] = [
    { cmid: 50, intro: '<p>Rendre un PDF. <a href="https://exemple.test/bareme">Barème</a></p>', introattachments: [joined('sujet.pdf', NOW - 30 * DAY)] },
    { cmid: 51, intro: '<p>Autres consignes</p>', introattachments: [] },
  ];
  const store = {};
  assert.deepStrictEqual(titles(await sync(m, store, NOW)), []);
  const homework = () => store.data.courses[0].sections[0].modules.filter((x) => x.modname === 'assign');
  assert.deepStrictEqual(homework().map((x) => x.files.map((f) => `${f.path} ${f.type}`)), [['/sujet.pdf file'], []]);
  assert.deepStrictEqual(homework().map((x) => x.description), ['Rendre un PDF. Barème', 'Consignes affichées sur la page']);
  assert.deepStrictEqual(homework()[0].links, [{ url: 'https://exemple.test/bareme', text: 'Barème' }]);

  m.assignments[1][0].introattachments.push(joined('annexe.pdf', NOW + HOUR));
  assert.deepStrictEqual(titles(await sync(m, store, NOW + 2 * HOUR)), ['new_files:Devoir 50']);

  // Panne, puis fonction refusée : les énoncés déjà connus ne redeviennent pas « nouveaux »
  for (const [code, kept] of [['http', 2], ['accessexception', 0]]) {
    m.fail = (fn) => (fn === 'mod_assign_get_assignments' ? code : null);
    assert.deepStrictEqual(titles(await sync(m, store, NOW + 3 * HOUR)), []);
    assert.strictEqual(homework()[0].files.length, kept);
    m.fail = () => null;
    assert.deepStrictEqual(titles(await sync(m, store, NOW + 4 * HOUR)), []);
    assert.strictEqual(homework()[0].files.length, 2);
  }
  m.contents[2][0].modules.push(assignment(60));
  m.assignments[2] = [{ cmid: 60, introattachments: [joined('td.pdf', NOW)] }];
  const r = await sync(m, store, NOW + 5 * HOUR);
  assert.deepStrictEqual(r.newItems.map((i) => [i.type, i.files.length]), [['new_module', 1]]);
});

test('devoirs : à la mise à jour de l’appli, les énoncés qu’elle ne montrait pas encore ne sont pas tous « nouveaux »', async () => {
  const m = fakeMoodle();
  m.contents[1][0].modules.push(assignment(50));
  m.assignments[1] = [{ cmid: 50, introattachments: [joined('sujet.pdf', NOW - DAY)] }];
  const old = { 'm:50': 1, on: 0 };
  for (const c of [1, 2]) for (const x of m.contents[c][0].modules) { old[`m:${x.id}`] = 1; for (const f of x.contents || []) old[`f:${x.id}:/${f.filename}`] = f.timemodified; }
  const store = { snapshot: old, feed: [], lastSync: NOW - DAY };
  m.fail = (fn) => (fn === 'mod_assign_get_assignments' ? 'http' : null); // la première fois, Moodle ne répond pas
  assert.deepStrictEqual(titles(await sync(m, store, NOW)), []);
  m.fail = () => null;
  assert.deepStrictEqual(titles(await sync(m, store, NOW + HOUR)), []);
  m.assignments[1][0].introattachments.push(joined('annexe.pdf', NOW + HOUR));
  assert.deepStrictEqual(titles(await sync(m, store, NOW + 2 * HOUR)), ['new_files:Devoir 50']);
});

test('commentaire de l’enseignant sans note : affiché et signalé, puis la note quand elle arrive', async () => {
  const m = fakeMoodle();
  const item = (id, extra) => ({ id, itemname: `Devoir ${id}`, itemtype: 'mod', graderaw: null, gradeformatted: '-', percentageformatted: '-', gradedategraded: NOW - 100 * DAY, feedback: '', ...extra });
  const total = (extra) => ({ id: 9, itemtype: 'course', gradeformatted: '80,00', ...extra });
  m.grades[1] = [item(1), item(2, { feedback: '<p>Ancien commentaire</p>' }), item(3), total()];
  // Ancienne version de l'appli : elle ne connaissait pas ces commentaires
  const old = { on: 0 };
  for (const c of [1, 2]) for (const x of m.contents[c][0].modules) { old[`m:${x.id}`] = 1; for (const f of x.contents) old[`f:${x.id}:/${f.filename}`] = f.timemodified; }
  const store = { snapshot: old, feed: [], lastSync: NOW - DAY };
  assert.deepStrictEqual(titles(await sync(m, store, NOW)), []);
  const grades = () => store.data.courses[0].grades.map((g) => [g.name, g.grade, g.feedback]);
  assert.deepStrictEqual(grades(), [['Devoir 2', '', 'Ancien commentaire']]);

  m.grades[1][0] = item(1, { feedback: '<p>Bon début,<br>à compléter.</p>', gradedategraded: NOW + HOUR });
  let r = await sync(m, store, NOW + 2 * HOUR);
  assert.deepStrictEqual(r.newItems.map((i) => [i.type, i.title, i.grade, i.text]), [['grade', 'Devoir 1', '', 'Bon début,\nà compléter.']]);
  assert.deepStrictEqual(S.buildNotifications(r.newItems, store.data).map((n) => [n.title, n.body]), [['Nouveau commentaire · INF1', 'Devoir 1 : Bon début, à compléter.']]);

  // La note est recalculée par Moodle (« Erreur » pendant ce temps), puis arrive
  Object.assign(m.grades[1][0], { gradeneedsupdate: 1, gradeformatted: 'Erreur' });
  m.grades[1][3] = total({ gradeneedsupdate: 1, gradeformatted: 'Erreur' });
  assert.deepStrictEqual(titles(await sync(m, store, NOW + 3 * HOUR)), []);
  assert.deepStrictEqual([grades().length, store.data.courses[0].courseGrade], [1, null]);
  Object.assign(m.grades[1][0], { gradeneedsupdate: 0, graderaw: 85, gradeformatted: '85,00', grademax: 100 });
  r = await sync(m, store, NOW + 4 * HOUR);
  assert.deepStrictEqual(r.newItems.map((i) => [i.type, i.title, i.grade, i.text]), [['grade', 'Devoir 1', '85,00', undefined]]);
  // Note retirée, commentaire gardé : ce n'est pas une nouveauté
  Object.assign(m.grades[1][0], { graderaw: null, gradeformatted: '-' });
  assert.deepStrictEqual(titles(await sync(m, store, NOW + 5 * HOUR)), []);
});

test('échéances : toutes celles du semestre, même si Moodle les donne 50 par 50', async () => {
  const m = fakeMoodle();
  m.events = Array.from({ length: 120 }, (_, i) => ({ id: 900 + i, name: `Devoir ${i}`, timesort: NOW + i * HOUR, course: m.courses[0], url: 'https://m.test/mod/assign/view.php?id=5' }));
  const store = {};
  await sync(m, store, NOW);
  assert.strictEqual(store.data.deadlines.length, 120);
  assert.strictEqual(m.calls.filter((c) => c.startsWith('core_calendar')).length, 3);
  let calls = 0;
  m.fail = (fn) => (fn.startsWith('core_calendar') && ++calls > 1 ? 'http' : null); // panne au milieu de la liste
  await sync(m, store, NOW + HOUR);
  assert.strictEqual(store.data.deadlines.length, 120);
});

test('liste des cours : demandée sans compter les inscrits, si ce Moodle le permet', async () => {
  const m = fakeMoodle();
  const asked = [];
  const { call } = m.client;
  m.client.call = (fn, args) => { if (fn === 'core_enrol_get_users_courses') asked.push(args); return call(fn, args); };
  await sync(m, {}, NOW);
  m.user.version = '2024100704.00';
  await sync(m, {}, NOW);
  assert.deepStrictEqual(asked, [{ userid: 7 }, { userid: 7, returnusercount: 0 }]);
  m.fail = (fn, a) => ('returnusercount' in a ? 'invalidparameter' : null);
  const store = {};
  await sync(m, store, NOW);
  assert.strictEqual(store.data.courses.length, 2);
});

test('notification déjà lue sur le site de Moodle : dans le fil, mais lue et sans alerte', async () => {
  const m = fakeMoodle();
  const store = {};
  await sync(m, store, NOW);
  m.notifications = [{ id: 2, subject: 'Lue', timecreated: NOW + HOUR, read: true }, { id: 1, subject: 'Pas lue', timecreated: NOW + HOUR, read: false }];
  const r = await sync(m, store, NOW + 2 * HOUR);
  assert.deepStrictEqual(r.newItems.map((i) => [i.title, i.read]), [['Lue', true], ['Pas lue', false]]);
  assert.deepStrictEqual(S.filterForNotification(r.newItems).map((i) => i.title), ['Pas lue']);
});

test('annonce épinglée, plus vieille que les autres : une annonce oubliée ne remonte pas comme nouvelle', async () => {
  const m = fakeMoodle();
  const list = Array.from({ length: 30 }, (_, i) => ({ discussion: 500 + i, subject: `A${i}`, message: 'x', created: NOW - (30 + i) * DAY }));
  const pinned = { discussion: 400, subject: 'Épinglée', message: 'x', created: NOW - 300 * DAY, pinned: true };
  m.discussions[10] = [pinned, ...list];
  const store = {};
  await sync(m, store, NOW);
  assert.deepStrictEqual(store.data.courses.map((c) => c.fullForums), [[10], []], 'il y en a de plus anciennes sur Moodle');
  m.discussions[10] = [pinned, ...list.slice(1)]; // une annonce supprimée : la suivante entre dans la liste
  assert.deepStrictEqual(titles(await sync(m, store, NOW + HOUR)), []);
});

test('erreurs du serveur : codes clairs', async () => {
  const run = (r) => new MoodleClient('https://m.test', 'T', r).call('f');
  await assert.rejects(() => run(async () => { throw new TypeError('fetch failed'); }), (e) => e.code === 'network' && isTransientError(e));
  await assert.rejects(() => run(async () => answer(503, 'x')), (e) => e.code === 'http' && isTransientError(e));
  await assert.rejects(() => run(async () => answer(200, '<html>panne</html>')), (e) => e.code === 'parse' && isTransientError(e));
  await assert.rejects(() => run(async () => answer(200, { exception: 'x', errorcode: 'sitemaintenance', message: 'Maintenance' })), (e) => isTransientError(e) && /^\[maintenance\]/.test(e.message));
});

test('adresse des fichiers : jeton ajouté seulement pour ce Moodle, jamais enregistré', () => {
  const c = new MoodleClient('https://m.test/moodle', 'T');
  assert.strictEqual(c.fileUrl('https://m.test/moodle/pluginfile.php/1/a.pdf?forcedownload=1', { download: false }), 'https://m.test/moodle/webservice/pluginfile.php/1/a.pdf?token=T');
  assert.strictEqual(c.fileUrl('https://m.test/moodle/pluginfile.php/1/a.pdf', { download: true }), 'https://m.test/moodle/webservice/pluginfile.php/1/a.pdf?forcedownload=1&token=T');
  assert.strictEqual(c.fileUrl('https://pirate.test/pluginfile.php/1/a.pdf'), 'https://pirate.test/pluginfile.php/1/a.pdf');
  const doc = 'https://m.test/webservice/pluginfile.php/9/x.pdf';
  assert.strictEqual(stripToken(`${doc}?forcedownload=1&token=abc`), `${doc}?forcedownload=1`);
  assert.strictEqual(stripToken(`${doc}?token=abc&a=1#p`), `${doc}?a=1#p`);
  assert.strictEqual(stripToken(`${doc}?token=abc`), doc);
  assert.strictEqual(stripToken('https://visio.test/salle?token=abc'), 'https://visio.test/salle?token=abc', 'le « token » d\'un autre site fait partie du lien');
  assert.strictEqual(stripToken(null), null);
});

test('adresse tapée par l\'utilisateur', () => {
  for (const bad of ['', '   ', 'jct', 'mon moodle', 'https://']) assert.throws(() => normalizeSiteUrl(bad), /\[badUrl\]/, JSON.stringify(bad));
  assert.strictEqual(normalizeSiteUrl(' https://M.Test/mod/forum/view.php?id=3 '), 'https://m.test');
  assert.strictEqual(normalizeSiteUrl('http://localhost:8099/'), 'http://localhost:8099');
});

test('recherche du site : racine, https, et messages d\'erreur précis', async () => {
  const cfg = (extra = {}) => answer(200, [{ error: false, data: { sitename: 'École', wwwroot: 'https://m.test', httpswwwroot: 'https://m.test', typeoflogin: 1, launchurl: 'https://m.test/l', enablemobilewebservice: 1, ...extra } }]);
  const seen = [];
  const at = (rules) => async (u) => { const b = u.replace('/lib/ajax/service-nologin.php?info=tool_mobile_get_public_config', ''); seen.push(b); const r = rules[b]; if (!r) throw new TypeError('introuvable'); return r; };
  assert.strictEqual((await findSite('m.test/accueil', at({ 'https://m.test/accueil': answer(404, ''), 'https://m.test': cfg() }))).siteName, 'École');
  assert.strictEqual((await findSite('http://m.test', at({ 'https://m.test': cfg() }))).siteUrl, 'https://m.test');
  await assert.rejects(() => findSite('m.test', at({ 'https://m.test': answer(200, '<html>site vitrine</html>') })), /^Error: \[notMoodle\]/);
  await assert.rejects(() => findSite('m.test', at({ 'https://m.test': cfg({ maintenanceenabled: 1 }) })), /\[maintenance\]/);
  await assert.rejects(() => findSite('m.test', at({ 'https://m.test': cfg({ enablemobilewebservice: 0 }) })), /\[wsDisabled\]/);
  seen.length = 0;
  await assert.rejects(() => findSite('m.test/a', at({})), /\[unreachable\]/);
  assert.deepStrictEqual(seen, ['https://m.test/a'], 'serveur injoignable : on n\'insiste pas');
});

test('démo : les contenus publiés restent nouveaux après un redémarrage', async () => {
  const store = {};
  const once = async () => {
    delete require.cache[require.resolve('../src/main/demo')]; // comme si on relançait l'appli
    const c = require('../src/main/demo').createDemoClient();
    c.publishSomething();
    const now = Math.floor(Date.now() / 1000);
    const data = await S.fetchEverything(c, { now, prev: store.data, snapshot: store.snapshot });
    const r = S.applySync(data, store, now);
    Object.assign(store, r);
    return r;
  };
  await once();
  await new Promise((r) => { setTimeout(r, 5); });
  const again = await once();
  assert.ok(again.newItems.some((i) => i.type === 'new_module' || i.type === 'new_files'));
});

test('cours non suivis : ni notification ni rappel, et le choix ne passe pas à un autre Moodle', () => {
  const items = [{ courseId: 1, type: 'announcement', title: 'A' }, { courseId: 2, type: 'grade', title: 'B' }, { type: 'notification', title: 'Sans cours' }];
  assert.deepStrictEqual(S.filterForNotification(items, { unfollowed: [2] }).map((i) => i.title), ['A', 'Sans cours']);
  assert.deepStrictEqual(S.filterForNotification(items).map((i) => i.title), ['A', 'B', 'Sans cours'], 'tout est suivi par défaut');
  const deadlines = [{ id: 7, courseId: 2, name: 'Devoir', time: NOW + 3600 }];
  assert.strictEqual(S.dueReminders(S.followed(deadlines, { unfollowed: [2] }), {}, NOW).reminders.length, 0);
  assert.strictEqual(S.dueReminders(S.followed(deadlines, { unfollowed: [3] }), {}, NOW).reminders.length, 1);
  const saved = { theme: 'dark', unfollowed: [2], unfollowedSite: 'https://a.test' };
  assert.deepStrictEqual(S.settingsForSite(saved, 'https://a.test'), saved);
  assert.deepStrictEqual(S.settingsForSite(saved, 'https://b.test'), { theme: 'dark' });
  assert.deepStrictEqual(S.settingsForSite(undefined, 'https://b.test'), {});
});
