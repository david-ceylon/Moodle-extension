'use strict';
/**
 * Large INVENTED campus (no real data) to try the app in the conditions of a real student:
 * 66 courses over 4 years, Hebrew names preceded by a code, endless "short" names, a course with 990 files,
 * grades holding HTML, announcements with tables and links or without text, deadlines overdue, today, tomorrow…
 * Names and texts mix Hebrew, French and English on purpose: accents and reading direction are part of what is tested.
 */
const SITE = 'https://moodle.demo-university.example';
const H = 3600;
const D = 86400;

const SUBJECTS = [
  'בוטניקה ימית', 'תולדות המפות', 'קולנוע ואדריכלות', 'Cartographie des fonds marins', 'מבוא לאסטרונומיה חובבנית', 'גידול דבורים',
  'Histoire du papier', 'אקוסטיקה של אולמות', 'Volcanologie pratique', 'סיפורי עם מהצפון', 'Restauration des vitraux', 'ניווט לפי כוכבים',
  'Glaciologie', 'אמנות הקיפול', 'Phonétique comparée', 'מטאורולוגיה של ההר',
];
const FILE_NAMES = [
  'סיכום  הרצאה', 'דף עבודה', 'Fiche de lecture', 'מצגת שיעור', 'Annexe', 'תרגיל בית', 'Corrigé', 'טבלת נתונים',
];
const LONG_NAME = 'הרצאה 3 - עולם הצמחים הימיים ומחזור החיים שלהם - חלק'; // these names only differ at the end
const TYPES = [['pdf', 'application/pdf'], ['pptx', 'application/vnd.openxmlformats-officedocument.presentationml.presentation'], ['docx', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'], ['pdf', 'application/pdf'], ['xlsx', 'application/vnd.ms-excel'], ['zip', 'application/zip']];

function createCampus({ now = Math.floor(Date.now() / 1000), courses: total = 66, bigCourse = 990 } = {}) {
  let seq = 5000;
  const id = () => ++seq;
  const file = (n, time, size = 40000 + (n * 7919) % 3000000) => {
    const [ext, mimetype] = TYPES[n % TYPES.length];
    const filename = `${FILE_NAMES[n % FILE_NAMES.length]} ${n + 1}.${ext}`;
    return { type: 'file', filename, filepath: '/', filesize: size, fileurl: `${SITE}/webservice/pluginfile.php/${7000 + n}/mod_resource/content/1/${encodeURIComponent(filename)}?forcedownload=1`, timecreated: time, timemodified: time, mimetype };
  };
  const mod = (modname, name, extra = {}) => {
    const cm = id();
    return { id: cm, name, modname, uservisible: true, url: modname === 'label' ? undefined : `${SITE}/mod/${modname}/view.php?id=${cm}`, ...extra };
  };

  const courses = [];
  const contents = {};
  const grades = {};
  const discussions = {};
  const forums = [];
  const changes = {}; // Moodle's change log (core_course_get_updates_since), by course
  for (let i = 0; i < total; i++) {
    const year = Math.floor(i / Math.ceil(total / 4)); // 0: this year, 3: three years ago
    const cid = 300 + i;
    const subject = SUBJECTS[i % SUBJECTS.length] + (i >= SUBJECTS.length ? ` ${1 + Math.floor(i / SUBJECTS.length)}` : '');
    const fullname = `${100001 + i * 37}.${1 + (i % 2)}.${2000 + i} - ${subject}`;
    const startdate = now - (year * 365 + 70) * D;
    courses.push({
      id: cid, fullname, displayname: fullname, shortname: `${fullname} - ${i % 2 ? 'סמסטר ב' : 'Semestre A'} - קמפוס צפון`,
      startdate, enddate: startdate + 150 * D, lastaccess: year ? startdate + 100 * D : now - (i + 1) * 5 * H, progress: i % 3 ? null : (i * 13) % 101, isfavourite: i === 2, summary: '',
    });
    const t = (days) => startdate + days * D;
    const recent = (days) => (year ? t(60) : now - days * D);
    const sections = [
      {
        id: id(), section: 0, name: i % 2 ? 'כללי' : 'Généralités', summary: '<p>ברוכים הבאים! פרטי הקורס <a href="https://exemple.test/syllabus">בסילבוס</a>.</p>',
        modules: [
          mod('forum', i % 2 ? 'לוח מודעות' : 'Annonces'),
          mod('url', i % 2 ? 'חדר זום' : 'Salle Zoom', { contents: [{ type: 'url', filename: 'zoom', filepath: null, fileurl: 'https://zoom.exemple.test/j/123456', timemodified: t(1), timecreated: null, filesize: 0 }] }),
          mod('label', 'Texte', { description: '<div><p>השיעורים מוקלטים. <a href="https://exemple.test/enregistrements">הקלטות</a></p><p><img src="https://moodle.demo-university.example/webservice/pluginfile.php/9001/mod_label/intro/horaires.png"></p></div>' }),
          mod('label', '', { description: '<hr>' }),
        ],
      },
      {
        id: id(), section: 1, name: 'שבוע 1 — Introduction', summary: '',
        modules: [
          mod('resource', 'מצגת פתיחה', { contents: [file(1, recent(20))] }),
          mod('folder', 'חומרי קריאה', { contents: [0, 1, 2, 3, 4, 5, 6, 7].map((k) => file(k, recent(k + 1))) }),
          mod('page', 'הנחיות  כלליות', { description: '<p>קראו לפני השיעור הראשון. <a href="https://exemple.test/guide">המדריך המלא</a></p><p><img src="https://moodle.demo-university.example/webservice/pluginfile.php/9002/mod_page/intro/plan.png" alt=""></p>' }),
        ],
      },
      {
        id: id(), section: 2, name: i % 2 ? 'מטלות' : 'Travaux à rendre', summary: '',
        modules: [
          mod('assign', 'מטלה 1: מפת החוף', { statement: i % 2 ? [] : [{ ...file(0, recent(40)), filename: 'נוסח המטלה — énoncé.pdf' }], dates: [{ label: 'נפתח:', timestamp: recent(9) }, { label: 'להגשה:', timestamp: year ? t(70) : now + (i + 1) * 5 * H }], completiondata: { state: 0 } }),
          mod('quiz', 'Quiz de mi-parcours', { completiondata: { state: 1 }, uservisible: i % 4 !== 1, availabilityinfo: i % 4 === 1 ? '<p>Disponible à partir du <strong>15 janvier</strong></p>' : null }),
        ],
      },
    ];
    // Locked section: Moodle only gives its name and the reason
    if (i % 2 === 0) sections.push({ id: id(), section: 3, name: 'שבוע 2 — Les marées', summary: '', uservisible: false, availabilityinfo: '<p>Disponible à partir du <strong>3 mars</strong></p>', modules: [] });
    if (i === 1) {
      sections.push({
        id: id(), section: 3, name: 'ארכיון', summary: '',
        modules: Array.from({ length: bigCourse / 10 }, (_, k) => mod('folder', `תיקייה ${k + 1}`, {
          contents: Array.from({ length: 10 }, (_x, j) => {
            const f = file(k * 10 + j, recent(30 + (k % 40)));
            return { ...f, filename: j === 3 ? `${LONG_NAME} ${k + 1}.pdf` : f.filename, filepath: j % 2 ? '/פתרונות/' : '/' };
          }),
        })),
      });
    }
    contents[cid] = sections;
    const quiz = sections[2].modules[1];
    grades[cid] = [
      { id: id(), itemname: 'Quiz de mi-parcours', itemtype: 'mod', cmid: quiz.id, graderaw: 71 + (i % 20), gradeformatted: `<i class="icon fa fa-check text-success fa-fw" title="Réussi" role="img" aria-label="Réussi"></i>${71 + (i % 20)}`, grademax: 100, percentageformatted: `${71 + (i % 20)}.00 %`, gradedategraded: recent(4), feedback: i % 3 ? '' : '<p>כל הכבוד!</p><p>Voir la question 3.</p>' },
      { id: id(), itemname: 'עבודת גמר', itemtype: 'mod', graderaw: i % 2 ? 83 : null, gradeformatted: 'B (83.5 %)', grademax: 100, percentageformatted: '83.5 %', gradedategraded: recent(2) },
      { id: id(), itemtype: 'course', gradeformatted: i % 3 === 2 ? '-' : `${70 + (i % 25)}.00` },
    ];
    const forum = { id: 900 + i, course: cid, type: 'news', numdiscussions: 4, cmid: sections[0].modules[0].id };
    forums.push(forum);
    const teacher = i % 2 ? 'ד״ר נעמה ברקוביץ׳' : 'Pr. Hélène Marchand';
    discussions[forum.id] = [
      { discussion: id(), subject: 'שינוי חדר — Changement de salle', userfullname: teacher, created: recent(0.2 + i / 10), message: '<p>שלום לכולם,</p><p>השיעור הבא יתקיים בחדר <b>204</b>.</p><ul><li>להביא מחשב נייד</li><li>לקרוא את פרק 2</li></ul><p><a href="https://exemple.test/plan">Plan du bâtiment</a></p>' },
      { discussion: id(), subject: 'לוח מבחנים', userfullname: teacher, created: recent(3 + i / 10), message: '<table><thead><tr><th>תאריך</th><th>שעה</th><th>חדר</th></tr></thead><tbody><tr><td>12/2</td><td>09:00</td><td>204</td></tr><tr><td>3/3</td><td>16:30</td><td>אולם ראשי</td></tr></tbody></table>' },
      { discussion: id(), subject: 'Enregistrement du cours', userfullname: teacher, created: recent(5 + i / 10), message: '<p></p>', attachments: [{ filename: 'הקלטה.mp4', fileurl: `${SITE}/webservice/pluginfile.php/8001/mod_forum/attachment/1/a.mp4`, filesize: 90000000, mimetype: 'video/mp4' }] },
      { discussion: id(), subject: 'Consignes pour le projet', userfullname: teacher, created: t(10), message: `<p>${'Merci de lire attentivement les consignes avant de commencer votre travail. '.repeat(14)}</p><p>${'קראו בעיון את ההנחיות לפני שמתחילים. '.repeat(10)}</p>` },
    ];
  }

  const deadline = (i, name, time, modname = 'assign') => ({
    id: 700 + i, name: `${name} is due`, activityname: name, modulename: modname, timesort: time, course: { id: courses[i].id, fullname: courses[i].fullname },
    url: `${SITE}/mod/${modname}/view.php?id=${contents[courses[i].id][2].modules[0].id}`, action: { name: 'הוספת הגשה', url: `${SITE}/mod/${modname}/view.php?id=${contents[courses[i].id][2].modules[0].id}`, actionable: true },
  });
  const midnight = new Date(now * 1000).setHours(24, 0, 0, 0) / 1000;
  const deadlines = [
    deadline(0, 'מטלה 1: מפת החוף', now - 30 * H), deadline(1, 'Fiche de lecture n° 1', Math.min(now + 90 * 60, midnight - 60)), deadline(2, 'בוחן פתיחה', midnight + 9 * H, 'quiz'),
    deadline(3, 'דוח סיור', midnight + 3 * D), deadline(4, 'Dossier final', midnight + 20 * D),
  ];

  const handlers = {
    core_webservice_get_site_info: () => ({ sitename: 'קמפוס  הצפון &amp; Cie', siteurl: SITE, release: '4.5.2', userid: 77, fullname: 'נועה Lefèvre', firstname: 'נועה', userpictureurl: `${SITE}/theme/image.php/boost/core/1/u/f1` }),
    core_enrol_get_users_courses: () => courses,
    core_course_get_contents: ({ courseid }) => contents[courseid] || [],
    // Attached files and instructions of assignments: given separately, as on the real Moodle
    mod_assign_get_assignments: ({ courseids }) => ({
      courses: courseids.map((cid) => ({
        id: cid, assignments: (contents[cid] || []).flatMap((s) => s.modules).filter((m) => m.statement).map((m) => ({ cmid: m.id, intro: '<p>להגיש קובץ PDF אחד. <a href="https://exemple.test/bareme">קריטריונים</a></p>', introattachments: m.statement })),
      })),
    }),
    core_course_get_updates_since: ({ courseid }) => ({ instances: changes[courseid] || [], warnings: [] }),
    gradereport_user_get_grade_items: ({ courseid }) => ({ usergrades: [{ gradeitems: grades[courseid] || [] }] }),
    mod_forum_get_forums_by_courses: ({ courseids }) => forums.filter((f) => courseids.includes(f.course)),
    mod_forum_get_forum_discussions: ({ forumid }) => ({ discussions: discussions[forumid] || [] }),
    core_calendar_get_action_events_by_timesort: () => ({ events: deadlines }),
    message_popup_get_popup_notifications: () => ({
      notifications: [
        { id: 1, subject: 'מטלה 1: מפת החוף — להגשה מחר', smallmessage: 'מטלה 1: מפת החוף — להגשה מחר', fullmessage: 'מטלה 1: מפת החוף — להגשה מחר', component: 'mod_assign', timecreated: now - 2 * H, contexturl: `${SITE}/mod/assign/view.php?id=${contents[300][2].modules[0].id}` },
      ],
    }),
  };

  return {
    demo: true, siteUrl: SITE, token: 'demo', courses, contents, grades, discussions, deadlines, changes,
    async call(fn, args) {
      if (!handlers[fn]) throw Object.assign(new Error('Fonction absente'), { code: 'invalidfunction' });
      return handlers[fn](args || {});
    },
    /** A teacher adds a file to the first course. */
    publishSomething() {
      contents[300][1].modules.push(mod('resource', 'דף חדש — Nouvelle fiche', { contents: [file(id(), Math.floor(Date.now() / 1000))] }));
    },
  };
}

module.exports = { createCampus };
