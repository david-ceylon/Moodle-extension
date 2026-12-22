'use strict';
/**
 * Fake Moodle for the demo mode (`npm run demo`): shows the interface without an account.
 * Each new sync "publishes" new content, to show how the feed works.
 */

const H = 3600;
const D = 86400;
const SITE = 'https://moodle.demo-university.example';
const SITE_NAME = 'Moodle — Demo University';
const DEMO_ACCOUNT = { demo: true, siteUrl: SITE, siteName: SITE_NAME };

const COURSES = [
  { id: 101, fullname: 'Algorithms and data structures', shortname: 'CS301', progress: 62, fav: true },
  { id: 102, fullname: 'Relational databases', shortname: 'CS305', progress: 48 },
  { id: 103, fullname: 'Networks and protocols', shortname: 'CS310', progress: 35 },
  { id: 104, fullname: 'Discrete mathematics', shortname: 'MATH220', progress: 71 },
  { id: 105, fullname: 'Scientific English', shortname: 'ENG201', progress: 80 },
  { id: 106, fullname: 'Agile project management', shortname: 'PM200', progress: 20 },
];

const TOPICS = {
  101: ['Complexity', 'Sorting', 'Linked lists', 'Binary trees', 'Graphs', 'Dynamic programming'],
  102: ['Relational model', 'Basic SQL', 'Joins', 'Normalisation', 'Transactions'],
  103: ['OSI model', 'Data link layer', 'IP and routing', 'TCP / UDP', 'Network security'],
  104: ['Logic', 'Sets', 'Induction', 'Combinatorics', 'Graphs'],
  105: ['Writing an abstract', 'Presentations', 'Scientific vocabulary'],
  106: ['Introduction to Scrum', 'User stories', 'Sprints', 'Retrospectives'],
};

let cmSeq = Date.now(); // ids that are never used twice, even after restarting the demo
let extraRound = 0;
const extras = []; // content added by the demo syncs

function pdf(name, t, size = 350000) {
  return { type: 'file', filename: name, filepath: '/', filesize: size, fileurl: `${SITE}/webservice/pluginfile.php/1/mod_resource/content/0/${encodeURIComponent(name)}`, timecreated: t, timemodified: t, mimetype: 'application/pdf' };
}
function file(name, mimetype, t, size = 120000) {
  return { ...pdf(name, t, size), mimetype };
}

function buildContents(course, now) {
  const topics = TOPICS[course.id];
  const sections = [
    {
      id: course.id * 100,
      section: 0,
      name: 'General',
      summary: `<p>Welcome to the course <b>${course.fullname}</b>. All the practical information is here.</p>`,
      modules: [
        { id: course.id * 10, name: 'Announcements', modname: 'forum', url: `${SITE}/mod/forum/view.php?id=${course.id * 10}` },
        { id: course.id * 10 + 1, name: 'Course outline and assessment', modname: 'resource', url: `${SITE}/mod/resource/view.php?id=${course.id * 10 + 1}`, contents: [pdf(`Syllabus_${course.shortname}.pdf`, now - 60 * D)] },
      ],
    },
  ];
  topics.forEach((topic, i) => {
    const age = (topics.length - i) * 6 * D; // the last chapters are recent
    const t = now - age;
    const base = course.id * 1000 + i * 10;
    const mods = [
      { id: base + 1, name: `Lecture ${i + 1} — ${topic}`, modname: 'resource', url: `${SITE}/mod/resource/view.php?id=${base + 1}`, contents: [pdf(`Lecture${i + 1}_${topic.replace(/[^\p{L}\p{N}]+/gu, '_')}.pdf`, t, 900000 + i * 40000)] },
      {
        id: base + 2,
        name: `Tutorial ${i + 1} — Exercises`,
        modname: 'folder',
        url: `${SITE}/mod/folder/view.php?id=${base + 2}`,
        description: 'Exercises and solutions (solutions are published after the session).',
        contents: [pdf(`Tutorial${i + 1}_exercises.pdf`, t + 2 * H), ...(i < topics.length - 1 ? [pdf(`Tutorial${i + 1}_solutions.pdf`, t + 5 * D)] : [])],
      },
    ];
    if (i % 2 === 1) {
      mods.push({ id: base + 3, name: `Lab ${Math.ceil(i / 2)} — Practice`, modname: 'assign', url: `${SITE}/mod/assign/view.php?id=${base + 3}`, description: 'Hand in a .zip archive with your code and a short PDF report.', dates: [{ label: 'Due', timestamp: t + 14 * D }], statement: [pdf(`Lab${Math.ceil(i / 2)}_instructions.pdf`, t, 180000)] });
    }
    if (i === 2) mods.push({ id: base + 4, name: `Practice quiz: ${topic}`, modname: 'quiz', url: `${SITE}/mod/quiz/view.php?id=${base + 4}`, contents: [] });
    if (i === 0) mods.push({ id: base + 5, name: 'Video of the session (recording)', modname: 'url', url: `${SITE}/mod/url/view.php?id=${base + 5}`, contents: [{ type: 'url', filename: 'Video', fileurl: 'https://example.org/video', timecreated: t, timemodified: t }] });
    sections.push({ id: course.id * 100 + i + 1, section: i + 1, name: `Chapter ${i + 1}: ${topic}`, summary: '', modules: mods });
  });
  for (const e of extras.filter((x) => x.course === course.id)) {
    sections[sections.length - 1].modules.push(e.module);
  }
  return sections;
}

function createDemoClient() {
  const start = Math.floor(Date.now() / 1000);
  const now = () => Math.floor(Date.now() / 1000);
  const announcements = {
    101: [
      { subject: 'Midterm: room and time', message: 'The midterm takes place on 15 December at 9:00 in lecture hall B. No documents, no calculator.', created: start - 1 * D, author: 'Claire Martin' },
      { subject: 'Solutions of tutorial 4 available', message: 'The solutions are online in the folder of tutorial 4. Remember to read them before the lab.', created: start - 6 * D, author: 'Claire Martin' },
    ],
    102: [{ subject: 'Thursday class cancelled', message: 'The Thursday class is cancelled (transport strike). It will take place the following Monday from 14:00 to 16:00.', created: start - 2 * D, author: 'Karim Benali' }],
    103: [{ subject: 'Network project: groups', message: 'Project groups (3 or 4 students) must be formed before Friday. Sign up with the poll.', created: start - 3 * D, author: 'Julie Robert' }],
    106: [{ subject: 'Welcome!', message: 'Welcome to the project management course. The first sprint starts next week.', created: start - 20 * D, author: 'Marc Petit' }],
  };
  const due = (id, name, course, timesort, modulename, cmid, verb) => ({
    id, name: `${name} ${verb}`, activityname: name, course: { id: course.id, fullname: course.fullname }, timesort, modulename,
    url: `${SITE}/mod/${modulename}/view.php?id=${cmid}`, action: { name: modulename === 'quiz' ? 'Attempt quiz' : 'Add submission', actionable: true },
  });

  const handlers = {
    core_webservice_get_site_info: () => ({ sitename: SITE_NAME, siteurl: SITE, userid: 7, fullname: 'Demo Student', firstname: 'Demo', userpictureurl: '', release: '4.3 (demo)' }),
    core_enrol_get_users_courses: () => COURSES.map((c) => ({ id: c.id, fullname: c.fullname, displayname: c.fullname, shortname: c.shortname, progress: c.progress, isfavourite: !!c.fav, lastaccess: start - c.id * 3600, summary: '' })),
    core_course_get_contents: ({ courseid }) => buildContents(COURSES.find((c) => c.id === courseid), start),
    // Files attached to assignments: as on a real Moodle, they aren't part of the course contents
    mod_assign_get_assignments: ({ courseids }) => ({
      courses: courseids.map((id) => ({
        id: Number(id),
        assignments: buildContents(COURSES.find((c) => c.id === Number(id)), start).flatMap((s) => s.modules).filter((m) => m.statement).map((m) => ({ cmid: m.id, introattachments: m.statement })),
      })),
    }),
    // Modules whose files changed since `since` (same shape as the Moodle API)
    core_course_get_updates_since: ({ courseid, since }) => ({
      instances: buildContents(COURSES.find((c) => c.id === courseid), start)
        .flatMap((s) => s.modules)
        .map((m) => ({ m, t: Math.max(0, ...(m.contents || []).map((f) => f.timemodified || 0)) }))
        .filter(({ t }) => t >= since)
        .map(({ m, t }) => ({ contextlevel: 'module', id: m.id, updates: [{ name: 'fileareas', timeupdated: t }] })),
      warnings: [],
    }),
    gradereport_user_get_grade_items: ({ courseid }) => {
      const items = [];
      if (courseid === 101) items.push({ id: 1, itemname: 'Lab 1 — Practice', itemtype: 'mod', cmid: 101013, graderaw: 15.5, gradeformatted: '15.50', grademax: 20, percentageformatted: '77.50 %', gradedategraded: start - 2 * D, feedback: 'Very good work. Mind the complexity of your sorting function.' });
      if (courseid === 104) items.push({ id: 2, itemname: 'Test 1', itemtype: 'manual', graderaw: 12, gradeformatted: '12.00', grademax: 20, percentageformatted: '60.00 %', gradedategraded: start - 4 * D });
      if (courseid === 105) items.push({ id: 3, itemname: 'Oral presentation', itemtype: 'manual', graderaw: 17, gradeformatted: '17.00', grademax: 20, percentageformatted: '85.00 %', gradedategraded: start - 25 * D });
      items.push({ id: 99, itemtype: 'course', gradeformatted: items.length ? items[0].gradeformatted : '-' });
      return { usergrades: [{ gradeitems: items }] };
    },
    mod_forum_get_forums_by_courses: () => COURSES.map((c) => ({ id: c.id * 10, course: c.id, type: 'news', name: 'Announcements' })),
    mod_forum_get_forum_discussions: ({ forumid }) => ({
      discussions: (announcements[forumid / 10] || []).map((a, i) => ({ id: forumid * 100 + i, discussion: forumid * 100 + i, subject: a.subject, message: `<p>${a.message}</p>`, created: a.created, timemodified: a.created, userfullname: a.author })),
    }),
    core_calendar_get_action_events_by_timesort: () => ({
      events: [
        due(1, 'Lab 2 — Practice', COURSES[0], start + 2 * D + 5 * H, 'assign', 101033, 'is due'),
        due(2, 'Practice quiz: Joins', COURSES[1], start + 18 * H, 'quiz', 102024, 'closes'),
        due(3, 'Lab 1 — Practice', COURSES[2], start + 6 * D, 'assign', 103013, 'is due'),
        due(4, 'Sprint report', COURSES[5], start - 1 * D, 'assign', 106013, 'is due'),
        due(5, 'Homework 3', COURSES[3], start + 12 * D, 'assign', 104033, 'is due'),
      ],
    }),
    message_popup_get_popup_notifications: () => ({
      notifications: [
        { id: 1, subject: 'Your work "Lab 1 — Practice" has been graded', smallmessage: 'Claire Martin left feedback on your submission.', component: 'mod_assign', timecreated: start - 2 * D, contexturl: `${SITE}/mod/assign/view.php?id=101013` },
      ],
    }),
  };

  return {
    demo: true,
    siteUrl: SITE,
    token: 'demo',
    async call(fn, args) {
      await new Promise((r) => setTimeout(r, 40));
      if (!handlers[fn]) throw Object.assign(new Error('Function missing in the demo'), { code: 'invalidfunction' });
      return handlers[fn](args || {});
    },
    async tryCall(fn, args, fallback = null) {
      try { return await this.call(fn, args); } catch { return fallback; }
    },
    fileUrl: (u) => u,
    /** Simulates a teacher publishing new content. */
    publishSomething() {
      extraRound++;
      const t = now();
      const course = COURSES[extraRound % COURSES.length];
      const id = ++cmSeq;
      const kinds = [
        { name: `Past exams ${2020 + extraRound}`, modname: 'folder', contents: [pdf(`Exam_${2020 + extraRound}.pdf`, t), pdf(`Exam_${2020 + extraRound}_solutions.pdf`, t)] },
        { name: 'Slides — revision session', modname: 'resource', contents: [file('Revision.pptx', 'application/vnd.openxmlformats-officedocument.presentationml.presentation', t, 4200000)] },
        { name: 'Data set for the lab', modname: 'resource', contents: [file('dataset.csv', 'text/csv', t, 80000)] },
      ];
      const k = kinds[extraRound % kinds.length];
      extras.push({ course: course.id, module: { id, url: `${SITE}/mod/${k.modname}/view.php?id=${id}`, ...k } });
    },
  };
}

if (typeof module !== 'undefined' && module.exports) module.exports = { createDemoClient, DEMO_ACCOUNT };
else globalThis.MoodleDemo = { createDemoClient, DEMO_ACCOUNT };
