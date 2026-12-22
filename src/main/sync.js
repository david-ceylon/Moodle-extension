'use strict';
/**
 * Synchronisation : récupère tout ce qui compte sur Moodle, le met en forme pour l'interface,
 * puis compare avec la synchronisation précédente pour produire le fil des nouveautés.
 *
 * Fonctions pures (pas d'Electron ici) → testables avec `npm test`.
 *
 * Règle d'or : une panne passagère (réseau, serveur surchargé…) ne doit JAMAIS faire croire qu'un contenu a
 * disparu, sinon tout le cours réapparaît comme « nouveau » à la synchronisation suivante.
 */

// Même fichier partout : `require` sur l'ordinateur et le serveur, variable globale ailleurs.
const ClientLib = typeof module !== 'undefined' && module.exports ? require('./moodle-client') : globalThis.MoodleClientLib;

const DAY = 86400;
const FIRST_SYNC_WINDOW = 14 * DAY; // à la 1re synchro, on considère « nouveau » ce qui date de moins de 14 jours
const TEXT_MAX = 5000; // description d'une activité, texte d'une section
const FEED_MAX = 500;
const GONE_KEPT = 200 * DAY; // durée pendant laquelle on se souvient de ce qui a disparu (activité cachée, cours absent de la liste…)
const REPUBLISHED = 2 * DAY; // activité cachée plus longtemps que ça : elle est annoncée de nouveau quand elle revient
const PARALLEL = 6; // requêtes simultanées vers Moodle
const MAX_FAILURES = 6; // pannes d'affilée avant d'abandonner la synchronisation (Moodle est en panne)
const NEWS_PER_FORUM = 15;
const EVENTS_PER_PAGE = 50; // maximum accepté par Moodle
const EVENTS_MAX = 200;
const NOTIFICATIONS_MAX = 40;
const SNAPSHOT_VERSION = 2;
const IGNORED_MODULES = new Set(['label', 'qbank', 'subsection']); // pas des activités (les textes « label » sont rangés à part, voir normalizeLabels)

async function mapLimit(items, limit, fn) {
  const out = new Array(items.length);
  let i = 0;
  let stopped = false;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (i < items.length && !stopped) {
      const idx = i++;
      try {
        out[idx] = await fn(items[idx], idx);
      } catch (e) {
        stopped = true; // inutile de continuer à interroger Moodle si l'ensemble a déjà échoué
        throw e;
      }
    }
  });
  await Promise.all(workers);
  return out;
}

// ---------------------------------------------------------------------------
// Textes : Moodle renvoie du HTML → texte lisible (sans DOM : ce code tourne aussi dans QuickJS)
// ---------------------------------------------------------------------------

const ENTITIES = (() => {
  const map = {
    amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", OElig: 'Œ', oelig: 'œ', Scaron: 'Š', scaron: 'š', Yuml: 'Ÿ', circ: 'ˆ', tilde: '˜',
    ensp: ' ', emsp: ' ', thinsp: ' ', zwnj: '\u200c', zwj: '\u200d', lrm: '\u200e', rlm: '\u200f', ndash: '–', mdash: '—', lsquo: '‘', rsquo: '’',
    sbquo: '‚', ldquo: '“', rdquo: '”', bdquo: '„', dagger: '†', Dagger: '‡', bull: '•', hellip: '…', permil: '‰', prime: '′', Prime: '″',
    lsaquo: '‹', rsaquo: '›', euro: '€', trade: '™', larr: '←', uarr: '↑', rarr: '→', darr: '↓', harr: '↔', lArr: '⇐', rArr: '⇒', hArr: '⇔',
    forall: '∀', part: '∂', exist: '∃', empty: '∅', nabla: '∇', isin: '∈', notin: '∉', ni: '∋', prod: '∏', sum: '∑', minus: '−', radic: '√',
    infin: '∞', and: '∧', or: '∨', cap: '∩', cup: '∪', int: '∫', asymp: '≈', ne: '≠', equiv: '≡', le: '≤', ge: '≥', sub: '⊂', sup: '⊃',
    sube: '⊆', supe: '⊇', oplus: '⊕', perp: '⊥', sdot: '⋅', check: '✓',
  };
  const range = (first, names) => names.split(' ').forEach((n, i) => { map[n] = String.fromCharCode(first + i); });
  range(160, 'nbsp iexcl cent pound curren yen brvbar sect uml copy ordf laquo not shy reg macr deg plusmn sup2 sup3 acute micro para middot cedil sup1 ordm raquo frac14 frac12 frac34 iquest Agrave Aacute Acirc Atilde Auml Aring AElig Ccedil Egrave Eacute Ecirc Euml Igrave Iacute Icirc Iuml ETH Ntilde Ograve Oacute Ocirc Otilde Ouml times Oslash Ugrave Uacute Ucirc Uuml Yacute THORN szlig agrave aacute acirc atilde auml aring aelig ccedil egrave eacute ecirc euml igrave iacute icirc iuml eth ntilde ograve oacute ocirc otilde ouml divide oslash ugrave uacute ucirc uuml yacute thorn yuml');
  range(913, 'Alpha Beta Gamma Delta Epsilon Zeta Eta Theta Iota Kappa Lambda Mu Nu Xi Omicron Pi Rho _ Sigma Tau Upsilon Phi Chi Psi Omega');
  range(945, 'alpha beta gamma delta epsilon zeta eta theta iota kappa lambda mu nu xi omicron pi rho sigmaf sigma tau upsilon phi chi psi omega');
  return map;
})();

/** Décode les entités HTML en UN seul passage : « &amp;lt; » donne « &lt; », pas « < ». */
function decodeEntities(text) {
  return String(text).replace(/&(?:#x([0-9a-f]{1,6})|#(\d{1,7})|([a-z][a-z0-9]{1,9}));/gi, (all, hex, dec, name) => {
    if (name) return Object.prototype.hasOwnProperty.call(ENTITIES, name) ? ENTITIES[name] : all;
    const code = hex ? parseInt(hex, 16) : parseInt(dec, 10);
    return code > 0 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff) ? String.fromCodePoint(code) : '';
  });
}

const SOFT = '\u0001'; // changement de ligne
const PARA = '\u0002'; // changement de paragraphe

/** Texte tel quel ; '' pour tout ce qui n'en est pas un. */
function plain(value) {
  return typeof value === 'string' || typeof value === 'number' ? String(value) : '';
}

/** HTML → texte lisible sur plusieurs lignes (paragraphes, listes, tableaux). Un texte sans balise garde ses retours à la ligne. */
function stripHtml(html) {
  let s = plain(html).replace(/\r\n?/g, '\n');
  if (/<\/?[a-z][^<>]*>|<!--/i.test(s)) {
    s = s
      .replace(/<!--[\s\S]*?-->/g, '')
      .replace(/<(style|script|head|title|noscript|template)\b[\s\S]*?<\/\1\s*>/gi, '')
      .replace(/<pre\b[^>]*>([\s\S]*?)<\/pre\s*>/gi, (_all, inner) => `<p>${inner.replace(/\n/g, '<br>')}</p>`)
      .replace(/\s+/g, ' ') // dans du HTML, les retours à la ligne du code source ne comptent pas
      // Tableaux : une ligne par rangée, cellules séparées par « | »
      .replace(/<(t[dh])\b[^>]*>([\s\S]*?)<\/\1\s*>/gi, (_all, _tag, inner) => `<td>${inner.replace(/<\/?(?:p|div|br|ul|ol|li)\b[^>]*>/gi, ' ')}</td>`)
      .replace(/<\/td> ?<td>/gi, ' | ')
      .replace(/<br\b[^>]*> ?/gi, '\n')
      .replace(/<li\b[^>]*> ?/gi, `${SOFT}• `)
      .replace(/<\/?(?:div|tr|li|dt|dd|section|article|header|footer|main|aside|figure|figcaption|address|fieldset|legend|center)\b[^>]*>/gi, SOFT)
      .replace(/<\/?(?:p|h[1-6]|ul|ol|dl|table|blockquote|hr)\b[^>]*>/gi, PARA)
      .replace(/<[^>]*>/g, '');
  }
  return decodeEntities(s)
    .replace(/[\u00ad\u200b\ufeff]/g, '')
    .replace(/[ \t\u00a0]+/g, ' ')
    .replace(/•[ \u0001\u0002]+(?=•)/g, '') // puce vide
    .replace(/•[ \u0001\u0002]+/g, '• ') // puce suivie d'un paragraphe
    .replace(/[ \t]*[\n\u0001\u0002][\s\u0001\u0002]*/g, (run) => {
      if (run.includes(PARA) || /\u0001[^\n]*\n/.test(run) || run.split('\n').length > 2) return '\n\n';
      return '\n';
    })
    .trim();
}

/** Texte sur une seule ligne : titres, noms, sujets. */
function oneLine(html) {
  return stripHtml(html).replace(/\s+/g, ' ');
}

/** Coupe un texte trop long (sans couper un emoji en deux) et le signale par « … ». */
function cut(text, max) {
  if (text.length <= max) return text;
  return text.slice(0, max).replace(/[\ud800-\udbff]$/, '').trimEnd() + '…';
}

/** Liens présents dans un texte HTML : [{ text, url }] (ils seraient perdus en passant au texte simple). */
function extractLinks(html, max = 30) {
  const out = [];
  const seen = new Set();
  const add = (raw, text) => {
    let url = decodeEntities(raw || '').trim();
    if (url.startsWith('//')) url = 'https:' + url;
    if (!/^(https?:\/\/|mailto:)\S+$/i.test(url) || seen.has(url) || out.length >= max) return;
    seen.add(url);
    out.push({ url: ClientLib.stripToken(url), text: cut(oneLine(text), 200) || url });
  };
  const s = String(html || '');
  s.replace(/<a\b[^>]*?\shref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))[^>]*>([\s\S]*?)<\/a\s*>/gi, (_all, a, b, c, text) => add(a || b || c, text));
  s.replace(/<iframe\b[^>]*?\ssrc\s*=\s*(?:"([^"]*)"|'([^']*)')[^>]*>/gi, (all, a, b) => add(a || b, (/\btitle\s*=\s*"([^"]*)"/i.exec(all) || [])[1] || ''));
  return out;
}

/** Images déposées dans un texte (affiches, captures…) → pièces jointes que l'on peut ouvrir. */
function extractImages(html, max = 10) {
  const out = [];
  String(html || '').replace(/<img\b[^>]*?\ssrc\s*=\s*(?:"([^"]*)"|'([^']*)')[^>]*>/gi, (_all, a, b) => {
    const url = ClientLib.stripToken(decodeEntities(a || b || '').trim());
    if (!/^https?:\/\/.*\/pluginfile\.php\//i.test(url) || out.length >= max || out.some((x) => x.url === url)) return;
    out.push({ name: fileNameFromUrl(url) || 'image', url, size: 0, mimetype: 'image/*' });
  });
  return out;
}

function fileNameFromUrl(url) {
  const last = plain(url).split(/[?#]/)[0].split('/').pop();
  try { return decodeURIComponent(last); } catch { return last; }
}

function cmidFromUrl(url) {
  const m = /\/mod\/\w+\/view\.php\?(?:[^#]*&)?id=(\d+)/.exec(url || '');
  return m ? Number(m[1]) : null;
}

/** Éléments valables d'une liste : un seul élément vide ou illisible ne doit pas faire échouer toute la synchronisation. */
function rows(list) {
  return Array.isArray(list) ? list.filter((x) => x && typeof x === 'object') : [];
}

/** Nombre (date, taille…) ; 0 s'il est absent ou illisible. */
function num(value) {
  return Number.isFinite(Number(value)) ? Number(value) : 0;
}

/** Plus grande date d'une liste (une liste vide donne 0 ; marche aussi avec des milliers d'éléments). */
function latest(times) {
  return times.reduce((max, t) => (t > max ? t : max), 0);
}

// ---------------------------------------------------------------------------
// Mise en forme
// ---------------------------------------------------------------------------

function normalizeFile(f) {
  const name = plain(f.filename) || fileNameFromUrl(f.fileurl) || '—';
  return {
    name,
    path: (plain(f.filepath) || '/') + name,
    type: f.type, // 'file' | 'url' | 'content'
    url: f.type === 'url' ? decodeEntities(f.fileurl || '') : ClientLib.stripToken(f.fileurl),
    size: num(f.filesize),
    mimetype: plain(f.mimetype),
    time: num(f.timemodified) || num(f.timecreated),
    created: num(f.timecreated) || num(f.timemodified),
  };
}

/** Ce qu'un texte simple perdrait : les liens et les images d'un texte de l'enseignant ({} s'il n'y en a pas). */
function extras(html) {
  const links = extractLinks(html, 10);
  const images = extractImages(html, 5);
  return { ...(links.length ? { links } : {}), ...(images.length ? { images } : {}) };
}

function normalizeModule(m) {
  const files = rows(m.contents)
    .filter((f) => f.type === 'file' || f.type === 'url')
    // Les pages (mod_page) et les livres ont un "index.html" interne qui n'intéresse personne.
    .filter((f) => !((m.modname === 'page' || m.modname === 'book') && f.filename === 'index.html'))
    .map((f) => normalizeFile(f));
  const name = oneLine(m.name) || m.modname || '—';
  // Lien : Moodle « nettoie » le nom (ponctuation retirée) → on affiche celui de l'activité (le chemin, lui, sert d'identifiant)
  for (const f of files) if (f.type === 'url') f.name = name;
  const out = {
    id: m.id,
    name,
    modname: m.modname,
    url: m.url || null,
    description: cut(stripHtml(m.description), TEXT_MAX),
    visible: m.uservisible !== false,
    availability: m.availabilityinfo ? oneLine(m.availabilityinfo) : null,
    completion: m.completiondata ? m.completiondata.state : null,
    // « Ouvert le : » → « Ouvert le » (l'interface ajoute sa propre ponctuation)
    dates: rows(m.dates).filter((d) => num(d.timestamp)).map((d) => ({ label: oneLine(d.label).replace(/\s*:$/, ''), time: num(d.timestamp) })),
    files,
    lastModified: num(m.contentsinfo && m.contentsinfo.lastmodified) || latest(files.map((f) => f.time)),
  };
  return Object.assign(out, extras(m.description));
}

const homeworkOf = (course) => course.sections.flatMap((s) => s.modules).filter((m) => m.modname === 'assign' && m.visible);

/** Devoir : ajoute l'énoncé joint et les consignes, que Moodle ne donne pas avec le contenu du cours (`a` : mod_assign_get_assignments). */
function completeAssignment(m, a) {
  const files = rows(a.introattachments).map((f) => normalizeFile({ ...f, type: 'file' })).filter((f) => !m.files.some((x) => x.path === f.path));
  m.files = m.files.concat(files);
  m.lastModified = latest([m.lastModified, ...files.map((f) => f.time)]);
  if (!m.description && !m.links && !m.images) Object.assign(m, { description: cut(stripHtml(a.intro), TEXT_MAX) }, extras(a.intro));
}

/** Moodle 4.5+ : une « sous-section » est renvoyée à part, à la fin → on la remet juste après sa section mère. */
function orderSections(list) {
  const children = new Map(list.filter((s) => s.component === 'mod_subsection').map((s) => [s.id, s]));
  if (!children.size) return list;
  const out = [];
  const done = new Set();
  const push = (s, parent) => {
    if (done.has(s.id)) return;
    done.add(s.id);
    out.push(parent && parent.name ? { ...s, name: `${parent.name} › ${s.name || ''}` } : s);
    for (const m of rows(s.modules)) {
      if (m.modname !== 'subsection') continue;
      let id = null;
      try { id = Number(JSON.parse(m.customdata).sectionid); } catch { /* format inconnu */ }
      if (children.has(id)) push(children.get(id), s);
    }
  };
  list.filter((s) => !children.has(s.id)).forEach((s) => push(s));
  list.forEach((s) => push(s));
  return out;
}

/**
 * Textes placés par l'enseignant entre les activités (« étiquettes » Moodle) : consignes, lien de visioconférence…
 * `after` : activité qui précède le texte (null : tout en haut de la section).
 */
function normalizeLabels(modules) {
  const out = [];
  let after = null;
  for (const m of modules) {
    if (!IGNORED_MODULES.has(m.modname)) after = m.id;
    if (m.modname !== 'label' || m.uservisible === false) continue;
    const text = cut(stripHtml(m.description), TEXT_MAX);
    const more = extras(m.description);
    if (text || more.links || more.images) out.push({ id: m.id, after, text, ...more });
  }
  return out;
}

function normalizeSections(contents) {
  return orderSections(rows(contents)).map((s) => {
    const modules = rows(s.modules);
    const out = {
      id: s.id,
      name: oneLine(s.name) || `Section ${num(s.section)}`,
      summary: cut(stripHtml(s.summary), TEXT_MAX),
      modules: modules.filter((m) => !IGNORED_MODULES.has(m.modname)).map((m) => normalizeModule(m)),
      ...extras(s.summary),
    };
    // Section verrouillée : Moodle ne donne que la raison (« Disponible à partir du 12 janvier »)
    const availability = oneLine(s.availabilityinfo);
    if (availability) out.availability = availability;
    const labels = normalizeLabels(modules);
    if (labels.length) out.labels = labels;
    return out;
  });
}

/** Fiche d'un cours (sans son contenu). */
function courseInfo(c) {
  return {
    id: c.id,
    fullname: oneLine(c.displayname || c.fullname) || oneLine(c.shortname) || `Moodle ${c.id}`,
    shortname: oneLine(c.shortname),
    summary: cut(stripHtml(c.summary), 500),
    progress: typeof c.progress === 'number' ? Math.round(c.progress) : null,
    lastaccess: num(c.lastaccess),
    favourite: !!c.isfavourite,
    hidden: !!c.hidden,
    startdate: num(c.startdate),
    enddate: num(c.enddate),
  };
}

function normalizeCourse(c, contents) {
  return { ...courseInfo(c), sections: normalizeSections(contents), announcements: [], grades: [], courseGrade: null };
}

/**
 * Noms lisibles. Beaucoup d'établissements mettent un code devant le nom (« 123456.7.8901 - Algèbre ») :
 *  - `title` : le nom sans ce code (le code reste ajouté si deux cours portent le même nom) ;
 *  - `tag`   : nom court pour les étiquettes et les notifications (« INF301 », sinon le nom sans code).
 */
function nameCourses(courses) {
  const parts = courses.map((c) => {
    const m = /^(\d[\d./_-]{4,})\s*[-–—:|]\s*(\S.*)$/.exec(c.fullname);
    return m ? { code: m[1].replace(/[-./_]+$/, ''), title: m[2] } : { code: '', title: c.fullname };
  });
  const seen = new Map();
  for (const p of parts) seen.set(p.title, (seen.get(p.title) || 0) + 1);
  courses.forEach((c, i) => {
    const { code, title } = parts[i];
    const twin = seen.get(title) > 1;
    c.title = twin && code ? `${title} (${code})` : title;
    // Un nom court fait seulement de chiffres (« 123456-7 ») ne dit pas de quel cours il s'agit
    c.tag = c.shortname && c.shortname.length <= 16 && /[^\d\s.,:/_-]/.test(c.shortname) ? c.shortname : c.title;
  });
  return courses;
}

function normalizeGrades(items) {
  // `gradeneedsupdate` : note en cours de recalcul, Moodle écrit « Erreur » à la place
  const known = rows(items).filter((g) => !num(g.gradeneedsupdate));
  const list = known
    .filter((g) => g.itemtype !== 'course' && g.itemtype !== 'category')
    .map((g) => {
      // Moodle y met parfois une icône (« ✓ Réussi »). '' : l'enseignant a laissé un commentaire, sans note
      const grade = g.graderaw !== null && g.graderaw !== undefined ? oneLine(g.gradeformatted) : '';
      const isNumber = /^-?\d+(?:[.,]\d+)?$/.test(grade);
      const percentage = oneLine(g.percentageformatted);
      return {
        id: g.id,
        name: oneLine(g.itemname) || '—',
        grade,
        // « / 100 » n'a pas de sens pour une lettre, une mention ou un pourcentage
        max: isNumber && Number(g.grademax) > 0 ? Number(g.grademax) : null,
        percentage: percentage && percentage !== '-' && percentage !== grade ? percentage : null,
        feedback: cut(stripHtml(g.feedback), 3000),
        time: num(g.gradedategraded) || num(g.gradedatesubmitted),
        moduleId: g.cmid || null,
      };
    })
    .filter((g) => g.grade || g.feedback);
  const total = known.find((g) => g.itemtype === 'course');
  const totalText = total ? oneLine(total.gradeformatted) : '';
  return { grades: list, courseGrade: totalText && totalText !== '-' ? totalText : null };
}

function normalizeAnnouncement(d, forum) {
  const attachments = rows(d.attachments).map((a) => ({ name: plain(a.filename) || fileNameFromUrl(a.fileurl) || '—', url: ClientLib.stripToken(a.fileurl), size: num(a.filesize), mimetype: plain(a.mimetype), time: num(a.timemodified) }));
  for (const img of extractImages(d.message)) if (!attachments.some((a) => a.url === img.url || a.name === img.name)) attachments.push(img);
  return {
    id: d.discussion || d.id,
    forumId: forum.id,
    moduleId: forum.cmid || null,
    subject: oneLine(d.subject || d.name) || '—',
    message: cut(stripHtml(d.message), 12000),
    links: extractLinks(d.message),
    author: oneLine(d.userfullname),
    authorPicture: ClientLib.stripToken(d.userpictureurl) || null,
    // Une annonce peut être programmée : elle compte à partir du moment où elle devient visible
    time: latest([num(d.created), num(d.timestart)]) || num(d.timemodified) || num(d.modified),
    ...(d.pinned ? { pinned: true } : {}),
    attachments,
  };
}

function normalizeDeadline(e, now) {
  const time = num(e.timesort) || num(e.timestart);
  return {
    id: e.id,
    name: oneLine(e.activityname || e.name) || '—',
    title: oneLine(e.name),
    courseId: (e.course && e.course.id) || e.courseid,
    courseName: e.course ? oneLine(e.course.fullname) : '',
    time,
    modname: e.modulename,
    url: (e.action && e.action.url) || e.url,
    actionName: e.action ? oneLine(e.action.name) || null : null,
    actionable: e.action ? !!e.action.actionable : false,
    overdue: time < now,
    cmid: cmidFromUrl(e.url),
  };
}

function normalizeNotification(n) {
  const subject = oneLine(n.subject);
  const small = stripHtml(n.smallmessage);
  // Souvent le « petit message » répète le titre : le message complet est alors plus utile
  const text = small && oneLine(small) !== subject ? small : stripHtml(n.fullmessage);
  return {
    id: n.id,
    subject: subject || cut(oneLine(text), 120) || 'Moodle',
    text: oneLine(text) === subject ? '' : cut(text, 500),
    url: n.contexturl ? decodeEntities(n.contexturl) : null,
    time: num(n.timecreated),
    component: n.component,
    read: !!n.read, // déjà lue sur le site de Moodle
  };
}

// ---------------------------------------------------------------------------
// Récupération
// ---------------------------------------------------------------------------

/**
 * Cours « en sommeil » : terminé depuis longtemps, sans rien de nouveau ni visite récente. Un étudiant en garde
 * vite des dizaines ; les revérifier tous à chaque fois prend du temps, de la batterie et du forfait.
 * On ne les revérifie donc que toutes les `maxAge` secondes.
 */
function isDormant(c, snapshot, now, maxAge) {
  if (!snapshot || !maxAge) return false;
  const checked = snapshot[`C:${c.id}`];
  if (!(checked > 1) || now - checked >= maxAge || !snapshot[`A:${c.id}`] || !snapshot[`G:${c.id}`]) return false;
  const ended = c.enddate ? c.enddate < now - 30 * DAY : c.startdate > 0 && c.startdate < now - 200 * DAY;
  return ended && (snapshot[`l:${c.id}`] || 0) < now - 60 * DAY && !(c.lastaccess > now - 14 * DAY);
}

/**
 * Récupère toutes les données Moodle.
 * @param {object} client  MoodleClient (ou le faux client de la démo)
 * @param {object} [o]
 * @param {(étape:string, ratio:number, détail?:{done,total})=>void} [o.onProgress]  barre de progression
 * @param {number} [o.now]
 * @param {object|null} [o.prev]      données précédentes : réutilisées pour ce qui n'a pas pu être vérifié
 * @param {object|null} [o.snapshot]  instantané précédent (pour repérer les cours en sommeil)
 * @param {number} [o.dormantMaxAge]  0 : tous les cours sont vérifiés à chaque fois
 * @returns données ; `failed` liste ce qui n'a pas pu être vérifié (panne passagère). Pour chaque cours, parmi
 *          'C' (contenu), 'A' (annonces), 'G' (notes) et 'D' (énoncés des devoirs) : `missing` = parties totalement inconnues,
 *          `reused` = parties reprises de `prev`, à afficher mais surtout pas à comparer : la tâche de fond
 *          d'Android a pu en voir une version plus récente depuis
 */
async function fetchEverything(client, { onProgress = () => {}, now = Math.floor(Date.now() / 1000), prev = null, snapshot = null, dormantMaxAge = 0 } = {}) {
  const failed = [];
  let streak = 0;

  /** Toutes les fonctions utilisées ici renvoient une liste ou un objet : le reste est une panne, pas un contenu vide. */
  const ask = async (fn, args) => {
    const value = await client.call(fn, args);
    if (!value || typeof value !== 'object') throw new ClientLib.MoodleError(`[serverError] Réponse vide (${fn})`, 'parse', fn);
    return value;
  };
  /** Appel tolérant : une panne passagère est retentée une fois, puis signalée. Jamais d'exception sauf session expirée ou Moodle en panne. */
  const attempt = async (fn, args, part) => {
    for (let tries = 1; ; tries++) {
      try {
        const value = await ask(fn, args);
        streak = 0;
        return { ok: true, value };
      } catch (e) {
        if (ClientLib.isAuthError(e)) throw e;
        if (!ClientLib.isTransientError(e)) return { ok: false };
        if (tries < 2 && e.code !== 'timeout') {
          const wait = client.retryDelay === undefined ? 700 : client.retryDelay;
          if (wait && typeof setTimeout === 'function') await new Promise((r) => { setTimeout(r, wait); });
          continue;
        }
        failed.push(part);
        if (++streak >= MAX_FAILURES) throw e; // rien n'est enregistré : l'affichage garde les données précédentes
        return { ok: false, transient: true };
      }
    }
  };
  /** Appel sans lequel rien n'est possible : second essai si la panne est passagère, puis exception. */
  const required = async (fn, args) => {
    try {
      return await ask(fn, args);
    } catch (e) {
      if (ClientLib.isAuthError(e) || !ClientLib.isTransientError(e) || e.code === 'timeout') throw e;
      return ask(fn, args);
    }
  };

  onProgress('profile', 0.02);
  const info = await required('core_webservice_get_site_info');
  const userid = info.userid;
  if (!userid) throw new ClientLib.MoodleError('[serverError] Réponse incomplète (core_webservice_get_site_info)', 'parse', 'core_webservice_get_site_info');
  const sameUser = prev && prev.site && prev.site.user && prev.site.user.id === userid;
  const known = new Map(sameUser ? prev.courses.map((c) => [c.id, c]) : []);
  /** Partie non reçue : on garde ce qu'on affichait si la panne est passagère, sinon elle est inconnue. */
  const unchecked = (course, part, transient, reuse) => {
    const before = transient && known.get(course.id);
    if (before) reuse(before);
    const list = before && !(before.missing || []).includes(part) ? 'reused' : 'missing';
    course[list] = [...(course[list] || []), part];
  };

  onProgress('courses', 0.05);
  // Depuis Moodle 3.7, on peut éviter que le serveur compte les inscrits de chaque cours (plusieurs secondes parfois)
  const light = num(info.version) >= 2019052000 ? { returnusercount: 0 } : {};
  const listCourses = (options) => required('core_enrol_get_users_courses', { userid, ...options });
  const rawCourses = rows(await listCourses(light).catch((e) => {
    if (e.code !== 'invalidparameter') throw e;
    return listCourses({});
  })).filter((c) => c.id);

  let doneCount = 0;
  const courses = await mapLimit(rawCourses, PARALLEL, async (c) => {
    const before = known.get(c.id) || null;
    let course;
    if (isDormant(c, snapshot, now, dormantMaxAge)) {
      course = before
        ? { ...before, ...courseInfo(c), dormant: true, reused: ['C', 'A', 'G'].filter((part) => !(before.missing || []).includes(part)) }
        : { ...normalizeCourse(c, []), dormant: true, missing: ['C', 'A', 'G'] };
    } else {
      course = normalizeCourse(c, []);
      const contents = await attempt('core_course_get_contents', { courseid: c.id }, `contents:${c.id}`);
      if (contents.ok) {
        course.sections = normalizeSections(contents.value);
        course.checkedAt = now;
      } else unchecked(course, 'C', contents.transient, (old) => { course.sections = old.sections; course.checkedAt = old.checkedAt; });

      const grades = await attempt('gradereport_user_get_grade_items', { courseid: c.id, userid }, `grades:${c.id}`);
      if (grades.ok) {
        const report = rows(grades.value.usergrades)[0];
        Object.assign(course, normalizeGrades(report && report.gradeitems));
      } else unchecked(course, 'G', grades.transient, (old) => { course.grades = old.grades; course.courseGrade = old.courseGrade; });
    }
    doneCount++;
    onProgress('courses', 0.08 + 0.7 * (doneCount / rawCourses.length), { done: doneCount, total: rawCourses.length });
    return course;
  });
  nameCourses(courses);

  // Annonces (forums de type « news » ; un cours peut en avoir plusieurs)
  onProgress('announcements', 0.8);
  const awake = courses.filter((c) => !c.dormant);
  const byId = new Map(awake.map((c) => [c.id, c]));
  const keepAnnouncements = (course, transient) => unchecked(course, 'A', transient, (old) => { course.announcements = old.announcements || []; });
  const forums = awake.length ? await attempt('mod_forum_get_forums_by_courses', { courseids: awake.map((c) => c.id) }, 'forums') : { ok: true, value: [] };
  if (!forums.ok) awake.forEach((c) => keepAnnouncements(c, forums.transient));
  else {
    const news = rows(forums.value).filter((f) => f.type === 'news' && f.numdiscussions !== 0 && byId.has(f.course));
    let legacyApi = false; // Moodle < 3.7 : ancienne fonction
    const results = await mapLimit(news, PARALLEL, async (f) => {
      if (!legacyApi) {
        const r = await attempt('mod_forum_get_forum_discussions', { forumid: f.id, sortorder: 3, page: 0, perpage: NEWS_PER_FORUM }, `forum:${f.id}`);
        if (r.ok || r.transient) return r;
      }
      const old = await attempt('mod_forum_get_forum_discussions_paginated', { forumid: f.id, sortby: 'timemodified', sortdirection: 'DESC', page: 0, perpage: NEWS_PER_FORUM }, `forum:${f.id}`);
      if (old.ok) legacyApi = true;
      return old;
    });
    const broken = new Map(); // cours dont au moins un forum n'a pas répondu
    news.forEach((f, i) => { if (!results[i].ok) broken.set(f.course, broken.get(f.course) || !!results[i].transient); });
    broken.forEach((transient, id) => keepAnnouncements(byId.get(id), transient));
    news.forEach((f, i) => {
      if (broken.has(f.course)) return;
      const course = byId.get(f.course);
      course.announcements = course.announcements.concat(rows(results[i].value.discussions).map((d) => normalizeAnnouncement(d, f)));
    });
    for (const c of awake) if (!broken.has(c.id)) c.announcements.sort((a, b) => b.time - a.time);
  }
  // Forums dont la liste est pleine : les annonces plus anciennes ne sont que sur Moodle
  for (const c of courses) {
    const counts = new Map();
    for (const a of c.announcements) counts.set(a.forumId, (counts.get(a.forumId) || 0) + 1);
    c.fullForums = [...counts].filter(([id, n]) => id && n >= NEWS_PER_FORUM).map(([id]) => id);
  }

  // Devoirs : énoncés joints et consignes
  onProgress('announcements', 0.86);
  const withHomework = awake.filter((c) => isFresh(c, 'C') && homeworkOf(c).length);
  const homework = withHomework.length ? await attempt('mod_assign_get_assignments', { courseids: withHomework.map((c) => c.id) }, 'assignments') : { ok: true, value: {} };
  const details = new Map(); // par numéro d'activité
  if (homework.ok) for (const c of rows(homework.value.courses)) for (const a of rows(c.assignments)) details.set(a.cmid, a);
  for (const c of withHomework) {
    if (homework.ok) for (const m of homeworkOf(c).filter((x) => details.has(x.id))) completeAssignment(m, details.get(m.id));
    else unchecked(c, 'D', homework.transient, (old) => {
      const before = new Map(homeworkOf(old).map((m) => [m.id, m]));
      for (const m of homeworkOf(c).filter((x) => before.has(x.id))) {
        const { files, description } = before.get(m.id);
        Object.assign(m, { ...before.get(m.id), ...m, files, description: m.description || description });
      }
    });
  }

  // Échéances (devoirs, quiz…) : Moodle les donne par paquets, les plus proches d'abord
  onProgress('deadlines', 0.88);
  const events = new Map();
  let page;
  let after = 0;
  do {
    page = await attempt('core_calendar_get_action_events_by_timesort', { timesortfrom: now - 7 * DAY, limitnum: EVENTS_PER_PAGE, ...(after ? { aftereventid: after } : {}) }, 'deadlines');
    const list = page.ok ? rows(page.value.events) : [];
    const count = events.size;
    for (const e of list) events.set(e.id, e);
    after = list.length === EVENTS_PER_PAGE && events.size > count && events.size < EVENTS_MAX ? list[list.length - 1].id : 0;
  } while (after);
  const deadlines = page.transient && sameUser && prev.deadlines
    ? prev.deadlines.map((d) => ({ ...d, overdue: d.time < now }))
    : [...events.values()].map((e) => normalizeDeadline(e, now)).filter((d) => d.time);

  // Notifications Moodle
  onProgress('notifications', 0.94);
  const popup = await attempt('message_popup_get_popup_notifications', { useridto: userid, limit: NOTIFICATIONS_MAX, offset: 0, newestfirst: 1 }, 'notifications');
  let notifications;
  let notificationTimes; // toutes les notifications reçues, y compris celles qui ne sont pas affichées
  if (popup.ok) {
    const all = rows(popup.value.notifications).map(normalizeNotification);
    notificationTimes = Object.fromEntries(all.map((n) => [n.id, n.time]));
    const announced = new Set();
    const courseOf = new Map();
    for (const c of courses) {
      for (const a of c.announcements) announced.add(String(a.id));
      for (const s of c.sections) for (const m of s.modules) courseOf.set(m.id, c.id);
    }
    notifications = all
      // Les messages d'un forum « Annonces » sont déjà dans les annonces ; ceux des autres forums, non.
      .filter((n) => !(n.component === 'mod_forum' && announced.has((/[?&]d=(\d+)/.exec(n.url || '') || [])[1])))
      .map((n) => ({ ...n, courseId: courseOf.get(cmidFromUrl(n.url)) || null }));
  } else {
    const keep = popup.transient && sameUser;
    notifications = (keep && prev.notifications) || [];
    notificationTimes = (keep && prev.notificationTimes) || {};
  }

  return {
    site: {
      name: oneLine(info.sitename),
      url: info.siteurl,
      release: info.release,
      user: { id: userid, fullname: oneLine(info.fullname), firstname: oneLine(info.firstname), picture: ClientLib.stripToken(info.userpictureurl) },
    },
    courses,
    deadlines,
    notifications,
    notificationTimes,
    notificationsKnown: popup.ok,
    failed,
  };
}

// ---------------------------------------------------------------------------
// Comparaison avec la synchronisation précédente
// ---------------------------------------------------------------------------

/** Partie d'un cours réellement reçue de Moodle cette fois-ci (voir `missing` et `reused` dans fetchEverything). */
function isFresh(course, part) {
  if (part === 'D' && !isFresh(course, 'C')) return false; // les devoirs font partie du contenu
  return !(course.missing || []).includes(part) && !(course.reused || []).includes(part);
}
/** Les fichiers d'une activité ont-ils été reçus ? Ceux des devoirs sont demandés à part. */
const hasFreshFiles = (course, m) => m.modname !== 'assign' || isFresh(course, 'D');

/**
 * Construit l'instantané (ce qui existe actuellement) utilisé pour la comparaison suivante.
 *   m:<activité> cours · f:<activité>:<chemin> date · d:<annonce> cours · g:<cours>:<note> valeur · n:<notification> date
 *   C: / A: / G: / D:<cours>  « contenu / annonces / notes / énoncés des devoirs déjà vus » (C: contient la date de vérification)
 *   l:<cours> date du dernier changement · o:<forum>, on : plus ancien élément visible quand la liste est pleine
 *   gone : ce qui a disparu, clé → [valeur, date]. Une activité cachée peut être republiée, un cours peut revenir dans la
 *          liste (inscriptions recalculées, raté de Moodle) : tout semblerait nouveau.
 * `prevSnap` : si une partie n'a pas pu être vérifiée, on garde ce qu'on savait d'elle.
 */
function buildSnapshot(data, prevSnap = null, now = Math.floor(Date.now() / 1000)) {
  const before = prevSnap || {};
  const legacy = !!prevSnap && !prevSnap.v; // instantané d'une ancienne version : tout est connu, sauf les énoncés des devoirs
  const snap = { v: SNAPSHOT_VERSION };
  const unchecked = { C: new Set(), A: new Set(), G: new Set(), D: new Set() }; // cours dont cette partie n'a pas été vérifiée
  const filesUnchecked = new Set(); // activités dont les fichiers n'ont pas été vérifiés

  for (const c of data.courses) {
    const times = [];
    for (const part of ['C', 'A', 'G', 'D']) {
      const key = `${part}:${c.id}`;
      if (isFresh(c, part)) snap[key] = part === 'C' ? c.checkedAt || 1 : 1;
      else {
        unchecked[part].add(c.id);
        if (key in before || (legacy && part !== 'D')) snap[key] = before[key] || 1;
      }
    }
    if (isFresh(c, 'C')) {
      for (const s of c.sections) {
        for (const m of s.modules) {
          times.push(m.lastModified || 0);
          if (!m.visible) continue; // verrouillée : elle sera annoncée quand elle s'ouvrira
          snap[`m:${m.id}`] = c.id;
          if (hasFreshFiles(c, m)) for (const f of m.files) snap[`f:${m.id}:${f.path}`] = f.time;
          else filesUnchecked.add(m.id);
        }
      }
    }
    if (isFresh(c, 'A')) {
      const forums = new Map();
      for (const a of c.announcements) {
        snap[`d:${a.id}`] = c.id;
        times.push(a.time || 0);
        if (a.forumId) forums.set(a.forumId, [...(forums.get(a.forumId) || []), a]);
      }
      // Une annonce épinglée reste en tête, si ancienne soit-elle : elle ne dit rien de ce que la liste laisse de côté
      forums.forEach((list, id) => {
        const times = list.filter((a) => !a.pinned).map((a) => a.time);
        snap[`o:${id}`] = list.length >= NEWS_PER_FORUM && times.length ? Math.min(...times) : 0;
      });
    }
    if (isFresh(c, 'G')) {
      for (const g of c.grades) {
        snap[`g:${c.id}:${g.id}`] = String(g.grade);
        times.push(g.time || 0);
      }
    }
    const last = `l:${c.id}`;
    if (['C', 'A', 'G'].every((part) => isFresh(c, part))) snap[last] = latest(times);
    else if (last in before) snap[last] = before[last];
  }

  const popup = data.notificationsKnown !== false;
  if (popup) {
    const times = { ...(data.notificationTimes || {}) };
    for (const n of data.notifications) times[n.id] = n.time;
    for (const [id, time] of Object.entries(times)) snap[`n:${id}`] = time;
    if (Object.keys(times).length >= NOTIFICATIONS_MAX) snap.on = Math.min(...Object.values(times));
  } else if (before.on) snap.on = before.on;
  if (popup || legacy || before.N) snap.N = 1;

  // Ce que l'ancien instantané contenait en plus : pas vérifié cette fois-ci, ou disparu
  const notChecked = (key) => {
    const [kind, id] = key.split(':');
    if (kind === 'f' && filesUnchecked.has(Number(id))) return true;
    if (kind === 'm' || kind === 'f') return unchecked.C.has(before[`m:${id}`]) || (before[`m:${id}`] === 1 && unchecked.C.size > 0); // 1 : ancienne version, cours inconnu
    if (kind === 'g') return unchecked.G.has(Number(id));
    if (kind === 'd') return unchecked.A.has(before[key]);
    if (kind === 'o') return unchecked.A.size > 0;
    return kind === 'n' && !popup;
  };
  const gone = {};
  for (const [key, entry] of Object.entries(before.gone || {})) if (!(key in snap) && now - entry[1] < GONE_KEPT) gone[key] = entry;
  for (const key of Object.keys(before)) {
    if (key in snap || !/^[mfdogCAGDn]:/.test(key)) continue;
    if (notChecked(key)) snap[key] = before[key];
    else if (key[0] !== 'n') gone[key] = [before[key], now];
  }
  if (Object.keys(gone).length) snap.gone = gone;
  return snap;
}

/** Même contenu → même identifiant, quel que soit l'endroit (page, tâche de fond) ou le moment de la détection. */
const fingerprint = (files) => notificationId(files.map((f) => `${f.path}@${f.time}`).join('|')).toString(36);

/**
 * Compare la nouvelle récupération avec l'instantané précédent et renvoie les nouveaux éléments du fil.
 * Un cours (ou une partie d'un cours) jamais vu est traité comme une 1re synchro : seul le contenu récent est « nouveau ».
 * @param {object} data      résultat de fetchEverything
 * @param {object|null} prevSnap  instantané précédent (null à la toute 1re synchro)
 * @param {number} prevSyncTime   date (s) de la synchro précédente
 */
function diff(data, prevSnap, prevSyncTime, now = Math.floor(Date.now() / 1000)) {
  const gone = (prevSnap && prevSnap.gone) || {};
  /** Dernière valeur connue d'un élément, même s'il avait disparu (undefined : jamais vu). */
  const known = (key) => (!prevSnap ? undefined : key in prevSnap ? prevSnap[key] : (gone[key] || [])[0]);
  const isFirst = (key) => !prevSnap || (!!prevSnap.v && known(key) === undefined); // instantané d'une ancienne version : tout est connu
  const recent = (t) => t && t >= now - FIRST_SYNC_WINDOW;
  // Date affichée : la vraie date si elle est postérieure à la dernière synchro, sinon la date de détection.
  const when = (t, first) => (first ? Math.min(t, now) : t && t > prevSyncTime ? Math.min(t, now) : now);
  const items = [];

  for (const c of data.courses) {
    const firstContents = isFirst(`C:${c.id}`);
    const wasAway = `C:${c.id}` in gone; // tout le cours avait disparu : ses activités n'ont pas été cachées une à une
    for (const s of isFresh(c, 'C') ? c.sections : []) {
      for (const m of s.modules) {
        if (!m.visible) continue;
        const base = { courseId: c.id, sectionId: s.id, sectionName: s.name, moduleId: m.id, modname: m.modname, title: m.name, url: m.url };
        const key = `m:${m.id}`;
        const hiddenSince = !wasAway && gone[key] ? gone[key][1] : now;
        const republished = now - hiddenSince >= REPUBLISHED;
        if (!firstContents && (republished || !known(key))) {
          items.push({ ...base, key: republished ? `${key}:${hiddenSince}` : key, type: 'new_module', files: m.files, time: when(m.lastModified) });
          continue;
        }
        if (!hasFreshFiles(c, m)) continue;
        const newFiles = [];
        const updatedFiles = [];
        for (const f of m.files) {
          const before = known(`f:${m.id}:${f.path}`);
          if (firstContents) {
            if (recent(f.time)) newFiles.push(f);
          } else if (before === undefined) {
            // Énoncé d'un devoir jamais regardé jusqu'ici (ancienne version de l'appli) : il n'est pas forcément nouveau
            if (m.modname !== 'assign' || known(`D:${c.id}`)) newFiles.push(f);
          } else if (f.time > before) updatedFiles.push(f);
        }
        if (newFiles.length) {
          // 1re synchro : un module dont TOUS les fichiers sont récents est présenté comme « ajouté »
          const type = firstContents && newFiles.length === m.files.length ? 'new_module' : 'new_files';
          items.push({ ...base, key: `nf:${m.id}:${fingerprint(newFiles)}`, type, files: newFiles, time: when(latest(newFiles.map((f) => f.time)), firstContents) });
        }
        if (updatedFiles.length) {
          items.push({ ...base, key: `uf:${m.id}:${fingerprint(updatedFiles)}`, type: 'updated_files', files: updatedFiles, time: when(latest(updatedFiles.map((f) => f.time))) });
        }
      }
    }

    const firstNews = isFirst(`A:${c.id}`);
    for (const a of isFresh(c, 'A') ? c.announcements : []) {
      // Plus ancienne que tout ce qu'on voyait : elle remonte juste parce qu'une autre a été supprimée
      const resurfaced = a.time < (known(`o:${a.forumId}`) || 0);
      const isNew = firstNews ? recent(a.time) : known(`d:${a.id}`) === undefined && !resurfaced;
      if (isNew) items.push({ key: `d:${a.id}`, type: 'announcement', courseId: c.id, announcementId: a.id, title: a.subject, text: cut(a.message, 400), author: a.author, time: when(a.time, firstNews) });
    }

    const firstGrades = isFirst(`G:${c.id}`);
    for (const g of isFresh(c, 'G') ? c.grades : []) {
      const key = `g:${c.id}:${g.id}`;
      const before = known(key);
      // oneLine : les anciens instantanés contenaient la note avec son HTML
      // Commentaire sans note : les anciennes versions de l'appli ne le montraient pas, il n'est donc pas forcément nouveau
      const isNew = firstGrades || (before === undefined && !g.grade) ? recent(g.time)
        : before === undefined || (!!g.grade && oneLine(before) !== String(g.grade));
      // La date : une note corrigée puis remise à sa première valeur est encore une nouveauté
      if (isNew) items.push({ key: `${key}:${g.grade}@${g.time}`, type: 'grade', courseId: c.id, moduleId: g.moduleId, title: g.name, grade: g.grade, max: g.max, ...(g.grade ? {} : { text: cut(g.feedback, 400) }), time: when(g.time, firstGrades) });
    }
  }

  const firstNotifications = isFirst('N');
  for (const n of data.notificationsKnown === false ? [] : data.notifications) {
    // Plus ancienne que ce qu'on voyait (ou ignorée par les anciennes versions de l'appli) : déjà passée
    const old = !firstNotifications && (prevSnap.on ? n.time < prevSnap.on : !prevSnap.v && n.time <= prevSyncTime);
    const isNew = firstNotifications ? recent(n.time) : !(`n:${n.id}` in prevSnap) && !old;
    if (isNew) items.push({ key: `n:${n.id}`, type: 'notification', courseId: n.courseId || undefined, title: n.subject, text: n.text, url: n.url, read: n.read, time: when(n.time, firstNotifications) });
  }

  return items.map((it) => ({ ...it, id: it.key, read: !!it.read, detectedAt: now }));
}

/** Fusionne les nouveaux éléments dans le fil existant (sans doublons, triés, limité en taille). */
function mergeFeed(feed, newItems) {
  const seen = new Set(feed.map((i) => i.id));
  const merged = [...newItems.filter((i) => !seen.has(i.id)), ...feed];
  merged.sort((a, b) => b.time - a.time);
  return merged.slice(0, FEED_MAX);
}

/** Élément du fil enregistré par une ancienne version : textes encore en HTML, jeton dans l'adresse des fichiers. */
function upgradeFeedItem(i) {
  const out = { ...i };
  for (const k of ['title', 'sectionName', 'author', 'grade']) if (typeof out[k] === 'string') out[k] = oneLine(out[k]);
  if (out.type === 'grade' && !/^-?\d+(?:[.,]\d+)?$/.test(out.grade || '')) out.max = null;
  if (Array.isArray(out.files)) out.files = out.files.map((f) => ({ ...f, url: ClientLib.stripToken(f.url) }));
  return out;
}

/**
 * Tout ce qu'il faut enregistrer après une récupération. Fonction pure, commune à toutes les versions de l'appli.
 * @param {object} data    résultat de fetchEverything
 * @param {{data?,snapshot?,feed?,lastSync?}} before  ce qui est enregistré actuellement
 */
function applySync(data, before, now = Math.floor(Date.now() / 1000)) {
  const old = before || {};
  const oldUser = old.data && old.data.site && old.data.site.user ? old.data.site.user.id : undefined;
  const otherUser = oldUser !== undefined && oldUser !== data.site.user.id; // un autre compte s'est connecté sur le même site
  const prevSnap = (!otherUser && old.snapshot) || null;
  let feed = (!otherUser && old.feed) || [];
  if (prevSnap && !prevSnap.v) feed = feed.map(upgradeFeedItem);
  const seen = new Set(feed.map((i) => i.id));
  const newItems = diff(data, prevSnap, prevSnap ? old.lastSync || 0 : 0, now).filter((i) => !seen.has(i.id));
  return { data, snapshot: buildSnapshot(data, prevSnap, now), feed: mergeFeed(feed, newItems), lastSync: now, newItems, first: !prevSnap, otherUser };
}

// ---------------------------------------------------------------------------
// Notifications et rappels (utilisés par l'ordinateur, la web-app et la tâche
// d'arrière-plan Android). Volontairement sans Intl ni URL : le moteur JavaScript
// d'arrière-plan d'Android (QuickJS) ne les fournit pas forcément.
// ---------------------------------------------------------------------------

const DEFAULT_NOTIFY = { notifyContent: true, notifyAnnouncements: true, notifyGrades: true, notifyReminders: true };

// Textes des notifications (français, anglais, hébreu)
const NT = {
  fr: {
    days: ['dimanche', 'lundi', 'mardi', 'mercredi', 'jeudi', 'vendredi', 'samedi'],
    months: ['janv.', 'févr.', 'mars', 'avr.', 'mai', 'juin', 'juil.', 'août', 'sept.', 'oct.', 'nov.', 'déc.'],
    today: (h) => `aujourd’hui à ${h}`, tomorrow: (h) => `demain à ${h}`, date: (day, d, m, h) => `${day} ${d} ${m} à ${h}`,
    hours: (h, m) => `${h} h${m ? ' ' + m : ''}`, minutes: (m) => `${m} min`,
    newFolder: 'Nouveau dossier', newFile: 'Nouveau fichier', newActivity: 'Nouvelle activité',
    newFiles: (n) => (n > 1 ? `${n} nouveaux fichiers` : 'Nouveau fichier'), updated: (n) => (n > 1 ? `${n} fichiers mis à jour` : 'Fichier mis à jour'),
    announcement: 'Annonce', grade: 'Nouvelle note', feedback: 'Nouveau commentaire', many: (c, n) => `${n} nouveautés · ${c}`, others: (n) => `Et ${n} autres cours mis à jour`,
    due: (left, when, course) => `À rendre dans ${left} (${when})${course ? ' · ' + course : ''}`,
  },
  en: {
    days: ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'],
    months: ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'],
    today: (h) => `today at ${h}`, tomorrow: (h) => `tomorrow at ${h}`, date: (day, d, m, h) => `${day} ${d} ${m} at ${h}`,
    hours: (h, m) => `${h} h${m ? ' ' + m : ''}`, minutes: (m) => `${m} min`,
    newFolder: 'New folder', newFile: 'New file', newActivity: 'New activity',
    newFiles: (n) => (n > 1 ? `${n} new files` : 'New file'), updated: (n) => (n > 1 ? `${n} files updated` : 'File updated'),
    announcement: 'Announcement', grade: 'New grade', feedback: 'New feedback', many: (c, n) => `${n} updates · ${c}`, others: (n) => `And ${n} more courses updated`,
    due: (left, when, course) => `Due in ${left} (${when})${course ? ' · ' + course : ''}`,
  },
  he: {
    days: ['יום ראשון', 'יום שני', 'יום שלישי', 'יום רביעי', 'יום חמישי', 'יום שישי', 'שבת'],
    months: ['בינו׳', 'בפבר׳', 'במרץ', 'באפר׳', 'במאי', 'ביוני', 'ביולי', 'באוג׳', 'בספט׳', 'באוק׳', 'בנוב׳', 'בדצמ׳'],
    today: (h) => `היום ב-${h}`, tomorrow: (h) => `מחר ב-${h}`, date: (day, d, m, h) => `${day}, ${d} ${m} ב-${h}`,
    hours: (h, m) => (m ? `${h}:${m} שע׳` : `${h} שע׳`), minutes: (m) => `${m} דק׳`,
    newFolder: 'תיקייה חדשה', newFile: 'קובץ חדש', newActivity: 'פעילות חדשה',
    newFiles: (n) => (n > 1 ? `${n} קבצים חדשים` : 'קובץ חדש'), updated: (n) => (n > 1 ? `${n} קבצים עודכנו` : 'קובץ עודכן'),
    announcement: 'הודעה', grade: 'ציון חדש', feedback: 'משוב חדש', many: (c, n) => `${n} עדכונים · ${c}`, others: (n) => `ועוד ${n} קורסים עודכנו`,
    due: (left, when, course) => `להגשה בעוד ${left} (${when})${course ? ' · ' + course : ''}`,
  },
};
const tx = (lang) => NT[lang] || NT.fr;

/**
 * Nouveautés ou échéances des cours suivis (celles sans cours sont gardées). On enregistre les cours NON suivis :
 * un cours qui vient de s'ouvrir est donc suivi sans rien faire.
 */
function followed(items, settings) {
  const off = new Set((settings && settings.unfollowed) || []);
  return (items || []).filter((i) => !off.has(i.courseId));
}

/** Réglages à garder en se connectant à `siteUrl` : les numéros de cours d'un autre Moodle y désigneraient d'autres cours. */
function settingsForSite(settings, siteUrl) {
  const { unfollowed, unfollowedSite, ...rest } = settings || {};
  return unfollowedSite === siteUrl ? { ...rest, unfollowed, unfollowedSite } : rest;
}

/** Garde uniquement les nouveautés dont l'utilisateur veut être prévenu. */
function filterForNotification(items, settings) {
  const s = { ...DEFAULT_NOTIFY, ...(settings || {}) };
  return followed(items, s).filter((i) => {
    if (i.read) return false; // notification déjà lue sur le site de Moodle
    if (i.type === 'announcement') return s.notifyAnnouncements;
    if (i.type === 'grade') return s.notifyGrades;
    return s.notifyContent; // fichiers, dossiers, activités, notifications Moodle
  });
}

function describeItem(i, lang) {
  const T = tx(lang);
  const files = i.files || [];
  const names = files.slice(0, 3).map((f) => f.name).join(', ') + (files.length > 3 ? '…' : '');
  const text = i.title + (i.text ? ` : ${cut(i.text.replace(/\s+/g, ' '), 140)}` : '');
  switch (i.type) {
    case 'new_module': return { label: i.modname === 'folder' ? T.newFolder : i.modname === 'resource' ? T.newFile : T.newActivity, text: i.title + (names && i.modname === 'folder' ? ` (${names})` : '') };
    case 'new_files': return { label: T.newFiles(files.length), text: `${names} — ${i.title}` };
    case 'updated_files': return { label: T.updated(files.length), text: `${names} — ${i.title}` };
    case 'announcement': return { label: T.announcement, text, short: true };
    case 'grade': return i.grade ? { label: T.grade, text: `${i.title} : ${i.grade}${i.max ? '/' + Number(i.max) : ''}`, short: true } : { label: T.feedback, text, short: true };
    default: return { label: 'Moodle', text: i.title };
  }
}

/** Nom court d'un cours pour une notification ('' si le cours est inconnu). */
function courseTag(data, courseId) {
  const c = courseId && ((data && data.courses) || []).find((x) => x.id === courseId);
  return c ? c.tag || c.shortname || c.fullname : '';
}

/** Regroupe les nouveautés par cours : une notification par cours (au plus `max`), plus un résumé si besoin. */
// Une notification suit le sens de lecture de son premier mot : le nom du cours, souvent en hébreu, vient donc après la phrase
// (« 3 nouveautés · Cours » : dans l'autre sens, on lirait « nouveautés 3 »). De même, « 85/100 » s'écrit sans espaces.
function buildNotifications(items, data, max = 4, lang = 'fr') {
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
    if (list.length === 1) {
      const d = describeItem(list[0], lang);
      out.push({ courseId, title: `${d.label} · ${name}`, body: d.text });
    } else {
      const descs = list.map((i) => describeItem(i, lang));
      const lines = descs.map((d) => `• ${d.label} : ${d.text}`);
      const short = list.map((i, k) => (descs[k].short ? `${descs[k].label} : ${i.title}` : i.title));
      out.push({ courseId, title: T.many(name, list.length), body: short.slice(0, 4).join(' · '), largeBody: lines.slice(0, 8).join('\n') });
    }
  }
  if (out.length > max) {
    const rest = names.slice(max - 1);
    out.splice(max - 1, rest.length, { courseId: 0, title: T.others(rest.length), body: rest.join(' · ') });
  }
  return out;
}

function pad2(n) { return (n < 10 ? '0' : '') + n; }

/** « aujourd'hui à 12:12 », « demain à 9:00 », « mercredi 25 nov. à 12:12 » (heure locale). */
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
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  if (h >= 1) return T.hours(h, m && h < 10 ? pad2(m) : '');
  return T.minutes(Math.max(1, m));
}

/**
 * Rappels d'échéances : un rappel quand il reste moins de 24 h, un autre quand il reste moins de 2 h.
 * Pensé pour être appelé régulièrement (toutes les 15-30 min) : on envoie le rappel dès qu'on entre
 * dans la fenêtre, et `sent` mémorise l'heure d'envoi. Un devoir déjà rendu disparaît de la liste des
 * échéances Moodle, donc il ne déclenche plus de rappel. Une échéance repoussée a droit à un nouveau rappel.
 * @returns {{ reminders: Array<{key,title,body}>, sent: object }}
 */
function dueReminders(deadlines, sent, now, data, lang = 'fr') {
  const T = tx(lang);
  const out = [];
  const next = {};
  // On garde les envois récents même si l'échéance n'est pas dans la liste (panne passagère, devoir rendu puis repris…)
  for (const [key, time] of Object.entries(sent || {})) if (time > now - 3 * DAY) next[key] = time;
  for (const d of deadlines || []) {
    if (d.actionable === false) continue;
    const left = d.time - now;
    if (left <= 0) continue;
    const k24 = `${d.id}:24`;
    const k2 = `${d.id}:2`;
    if (d.time - next[k24] > DAY) delete next[k24];
    if (d.time - next[k2] > 2 * 3600) delete next[k2];
    let which = null;
    if (left <= 2 * 3600 && !next[k2]) which = '2';
    else if (left <= DAY && !next[k24] && !next[k2]) which = '24';
    if (!which) continue;
    next[k24] = now;
    if (which === '2') next[k2] = now;
    out.push({
      key: which === '2' ? k2 : k24,
      title: `⏰ ${d.name}`,
      body: T.due(formatLeft(left, lang), formatDue(d.time, now, lang), courseTag(data, d.courseId) || d.courseName || ''),
    });
  }
  return { reminders: out, sent: next };
}

/** Identifiant numérique stable (32 bits) pour une notification Android. */
function notificationId(str) {
  let h = 0;
  for (let i = 0; i < str.length; i++) h = (Math.imul(31, h) + str.charCodeAt(i)) | 0;
  return Math.abs(h) % 2000000000 + 1;
}

const MoodleSync = {
  fetchEverything, buildSnapshot, diff, mergeFeed, applySync, mapLimit, isDormant,
  stripHtml, oneLine, decodeEntities, extractLinks, cut, nameCourses,
  followed, settingsForSite, filterForNotification, buildNotifications, dueReminders, formatDue, notificationId, DEFAULT_NOTIFY,
};
if (typeof module !== 'undefined' && module.exports) module.exports = MoodleSync;
else globalThis.MoodleSync = MoodleSync;
