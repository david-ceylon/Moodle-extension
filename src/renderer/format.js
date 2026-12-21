// Moodle+ — mise en forme : noms de cours, dates, durées, tailles, sens d'écriture, recherche, liens dans les textes.
// Fonctions pures (aucun accès à la page) → testées par `npm test`.
import { t, locale } from './i18n.js';

const DAY = 86400;
export const nowS = () => Math.floor(Date.now() / 1000);

/** Une valeur par langue, créée à la première utilisation (les objets Intl sont lents à construire). */
function perLocale(make) {
  const cache = {};
  return () => (cache[locale()] ||= make(locale()));
}

// ---------------------------------------------------------------------------
// Cours
// ---------------------------------------------------------------------------

/** Nom affiché : sans le code que beaucoup d'établissements mettent devant (« 123456.7.8901 - Algèbre »). */
export const courseName = (c) => (c && (c.title || c.fullname || c.shortname)) || '';
/** Nom court, pour les étiquettes. */
export const courseTag = (c) => (c && (c.tag || c.shortname || c.fullname)) || '';
/** Petit code affiché sur la couverture : le nom abrégé s'il est vraiment court, sinon le numéro placé devant le nom. */
export function courseCode(c) {
  if (c.shortname && c.shortname.length <= 20 && c.shortname !== courseName(c)) return c.shortname;
  const m = /^\d[\d./_-]{4,}/.exec(c.fullname || '');
  return m ? m[0].replace(/[-./_]+$/, '') : '';
}

/** Dernière fois qu'il s'est passé quelque chose dans un cours (visite, début du cours, fichier, annonce, note). */
export function courseActivity(c, now = nowS()) {
  let last = Math.max(c.lastaccess || 0, c.startdate || 0);
  const see = (time) => { if (time > last && time <= now) last = time; };
  for (const s of c.sections || []) for (const m of s.modules) see(m.lastModified);
  for (const a of c.announcements || []) see(a.time);
  for (const g of c.grades || []) see(g.time);
  return last;
}

// ---------------------------------------------------------------------------
// Fichiers
// ---------------------------------------------------------------------------

export function extOf(name) {
  const m = /\.([a-z0-9]{1,5})$/i.exec(name || '');
  return m ? m[1].toLowerCase() : '';
}

/** Sous-dossier d'un fichier (« /Corrigés/TD1.pdf » → « Corrigés »). */
export const subfolder = (f) => String(f.path || '').split('/').slice(0, -1).filter(Boolean).join('/');

const decimal = perLocale((l) => new Intl.NumberFormat(l, { maximumFractionDigits: 1 }));
const integer = perLocale((l) => new Intl.NumberFormat(l, { maximumFractionDigits: 0 }));
export function fmtSize(b) {
  if (!b) return '';
  const [B, K, M] = t('size.units');
  if (b < 1024) return b + ' ' + B;
  if (b < 1048576) return Math.round(b / 1024) + ' ' + K;
  return (b < 10485760 ? decimal() : integer()).format(b / 1048576) + ' ' + M;
}

const percentFormat = perLocale((l) => new Intl.NumberFormat(l, { style: 'percent', maximumFractionDigits: 0 }));
/** « 39 % » en français, « 39% » en anglais et en hébreu. */
export const fmtPercent = (n) => percentFormat().format(n / 100);

const collator = perLocale((l) => new Intl.Collator(l, { numeric: true, sensitivity: 'base' }));
/** Ordre alphabétique naturel : « TD 2 » avant « TD 10 ». */
export const compareText = (a, b) => collator().compare(a || '', b || '');

// ---------------------------------------------------------------------------
// Dates
// ---------------------------------------------------------------------------

const dateFormats = new Map();
/** Un format par langue, gardé : en créer un par date rendait les longues listes très lentes. */
function dateFormat(opts) {
  // Le décalage horaire fait partie de la clé : on peut changer de fuseau sans fermer l'appli
  const key = `${locale()} ${new Date().getTimezoneOffset()} ${JSON.stringify(opts)}`;
  let f = dateFormats.get(key);
  if (!f) dateFormats.set(key, f = new Intl.DateTimeFormat(locale(), opts));
  return f;
}
/** '' si la date est impossible : Intl s'arrêterait sur une erreur, et tout l'écran avec. */
export const fmtDate = (ts, opts = { day: 'numeric', month: 'short', year: 'numeric' }) => (Math.abs(ts) <= 8.64e12 ? dateFormat(opts).format(ts * 1000) : '');
export const fmtTime = (ts) => fmtDate(ts, { hour: '2-digit', minute: '2-digit' });

function startOfDay(ts) {
  const d = new Date(ts * 1000);
  d.setHours(0, 0, 0, 0);
  return d.getTime() / 1000;
}
/** Nombre de jours du calendrier entre aujourd'hui et une date (-1 : hier). Arrondi : certains jours durent 23 ou 25 h. */
export const dayDiff = (ts, now = nowS()) => Math.round((startOfDay(ts) - startOfDay(now)) / DAY);

const relativeFormat = perLocale((l) => new Intl.RelativeTimeFormat(l, { numeric: 'auto' }));
// En hébreu, le navigateur écrit « לפני שעתיים (2) » : on retire le chiffre répété
const relative = (n, unit) => relativeFormat().format(n, unit).replace(/\s*\(\d+\)/, '');

/** « il y a 5 minutes », « hier », « 12 nov. 2026 »… */
export function fmtRelative(ts, now = nowS()) {
  if (!(ts > 0)) return '';
  const d = ts - now;
  const a = Math.abs(d);
  if (a < 60) return t('time.now');
  if (a < 3600) return relative(Math.trunc(d / 60), 'minute');
  const days = dayDiff(ts, now);
  if (!days || a < 6 * 3600) return relative(Math.trunc(d / 3600), 'hour');
  if (Math.abs(days) < 7) return relative(days, 'day');
  return fmtDate(ts);
}

/** « Aujourd'hui », « Hier », « lundi 12 janvier » (avec l'année si ce n'est pas celle en cours). */
export function dayLabel(ts, now = nowS()) {
  const diff = dayDiff(ts, now);
  if (diff === 0) return t('time.today');
  if (diff === -1) return t('time.yesterday');
  if (diff === 1) return t('time.tomorrow');
  const year = new Date(ts * 1000).getFullYear() !== new Date(now * 1000).getFullYear() ? { year: 'numeric' } : {};
  return fmtDate(ts, { weekday: 'long', day: 'numeric', month: 'long', ...year });
}
export const at = (ts, now) => t('time.at', dayLabel(ts, now), fmtTime(ts));

export function humanDuration(s) {
  return t('dur', Math.floor(s / DAY), Math.floor((s % DAY) / 3600), Math.floor((s % 3600) / 60));
}
/** Temps restant avant une échéance, et sa couleur. */
export function countdown(ts, now = nowS()) {
  const d = ts - now;
  if (d < 0) return { text: t('time.late', humanDuration(-d)), cls: 'urg-high' };
  return { text: t('time.in', humanDuration(d)), cls: d < DAY ? 'urg-high' : d < 3 * DAY ? 'urg-mid' : 'urg-low' };
}

// ---------------------------------------------------------------------------
// Textes
// ---------------------------------------------------------------------------

export function initials(name) {
  return String(name || '?').trim().split(/\s+/).map((p) => [...p][0] || '').slice(0, 2).join('').toUpperCase();
}

/** Isole un nom dans une phrase : un nom en hébreu ne doit pas déplacer la ponctuation d'une phrase en français (et inversement). */
export const isolate = (s) => (s ? `\u2068${s}\u2069` : '');

/**
 * Forme simplifiée pour la recherche : sans accents, sans voyelles hébraïques (nikoud), sans marques de direction ;
 * ״ et ׳ (guillemets hébreux) valent " et '.
 */
export function normalize(s) {
  return String(s || '').toLowerCase().normalize('NFD')
    .replace(/[\u0300-\u036f\u0591-\u05bd\u05bf-\u05c7\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff]/g, '')
    .replace(/œ/g, 'oe').replace(/æ/g, 'ae')
    .replace(/[\u05f3\u2018\u2019\u201b`´]/g, "'").replace(/[\u05f4\u201c-\u201f«»]/g, '"')
    .replace(/[\u05be\u2010-\u2015]/g, '-')
    .replace(/\s+/g, ' ').trim();
}

const RTL_LETTERS = /[\u05d0-\u05f2\u0620-\u064a\u066e-\u06d3\u06fa-\u07ea\ufb1d-\ufdfb\ufe70-\ufefc]/g;
const LTR_LETTERS = /[A-Za-z\u00c0-\u00d6\u00d8-\u00f6\u00f8-\u02b8\u0370-\u03ff\u0400-\u052f]/g;
const ADDRESSES = /(?:https?:\/\/|www\.)\S+|\S+@\S+\.\S+/gi;
/** Sens de lecture d'un texte ('rtl', 'ltr', ou null s'il ne contient aucune lettre) : celui de la majorité des lettres. */
export function textDir(text) {
  const s = String(text || '').replace(ADDRESSES, ' ');
  const rtl = (s.match(RTL_LETTERS) || []).length;
  const ltr = (s.match(LTR_LETTERS) || []).length;
  if (!rtl && !ltr) return null;
  return rtl >= ltr ? 'rtl' : 'ltr';
}

/** Adresse lisible : « docs.google.com/document/… » (sans https:// ni %D7%90…). */
export function prettyUrl(url) {
  try {
    const u = new URL(url);
    if (u.protocol === 'mailto:') return decodeURIComponent(u.pathname);
    const text = u.host.replace(/^www\./, '') + (u.pathname === '/' ? '' : u.pathname) + u.search;
    try { return decodeURIComponent(text); } catch { return text; }
  } catch {
    return String(url || '');
  }
}

/** Nom d'un fichier d'après son adresse : « …/pluginfile.php/1/a/TD%201.pdf?forcedownload=1 » → « TD 1.pdf ». */
export function fileNameOf(url) {
  const last = new URL(url).pathname.split('/').pop();
  try { return decodeURIComponent(last); } catch { return last; }
}

const isWord = (ch) => !!ch && /[\p{L}\p{N}]/u.test(ch);
/** Position d'une expression entière : « ici » ne doit pas être trouvé dans « voici ». */
function findPhrase(text, phrase, from) {
  for (let i = text.indexOf(phrase, from); i >= 0; i = text.indexOf(phrase, i + 1)) {
    if (!(isWord(phrase[0]) && isWord(text[i - 1])) && !(isWord(phrase[phrase.length - 1]) && isWord(text[i + phrase.length]))) return i;
  }
  return -1;
}

/**
 * Remet les liens à leur place dans un texte simple.
 * @param {string} text
 * @param {Array<{url,text}>} links  liens du texte d'origine, dans l'ordre (voir extractLinks dans sync.js)
 * @returns {{ parts: Array<string|{url,text}>, rest: Array<{url,text}> }} `rest` : liens dont le texte n'apparaît pas
 */
export function linkify(text, links = []) {
  const source = String(text || '');
  const spots = [];
  const free = (start, end) => !spots.some((s) => start < s.end && end > s.start);
  const rest = [];
  let cursor = 0;
  for (const l of links || []) {
    let i = l.text ? findPhrase(source, l.text, cursor) : -1;
    if (i < 0 && l.text) i = findPhrase(source, l.text, 0);
    if (i < 0 || !free(i, i + l.text.length)) { rest.push(l); continue; }
    spots.push({ start: i, end: i + l.text.length, url: l.url });
    cursor = Math.max(cursor, i + l.text.length);
  }
  // Adresses écrites en toutes lettres
  for (const m of source.matchAll(/https?:\/\/[^\s<>"«»“”]+/gi)) {
    let url = m[0].replace(/[.,;:!?'’…]+$/, '');
    // « (voir https://…) » : la parenthèse fermante n'appartient à l'adresse que si elle y est aussi ouverte
    while (/[)\]]$/.test(url) && url.match(/[)\]]/g).length > (url.match(/[([]/g) || []).length) url = url.slice(0, -1);
    if (free(m.index, m.index + url.length)) spots.push({ start: m.index, end: m.index + url.length, url });
  }
  spots.sort((a, b) => a.start - b.start);
  const parts = [];
  let pos = 0;
  for (const s of spots) {
    if (s.start > pos) parts.push(source.slice(pos, s.start));
    parts.push({ url: s.url, text: source.slice(s.start, s.end) });
    pos = s.end;
  }
  if (pos < source.length) parts.push(source.slice(pos));
  return { parts, rest };
}

/** Texte long → paragraphes, chacun avec son sens de lecture (une annonce mélange souvent l'hébreu et une autre langue). */
export function richText(text, links) {
  const { parts, rest } = linkify(text, links);
  const paragraphs = [[]];
  const last = () => paragraphs[paragraphs.length - 1];
  for (const p of parts) {
    if (typeof p !== 'string') { last().push(p); continue; }
    p.split(/\n{2,}/).forEach((chunk, i) => {
      if (i) paragraphs.push([]);
      if (chunk) last().push(chunk);
    });
  }
  const words = (list) => list.map((p) => (typeof p === 'string' ? p : p.text)).join('');
  const main = textDir(text);
  return {
    rest,
    paragraphs: paragraphs.filter((p) => words(p).trim()).map((list) => ({ parts: list, dir: textDir(words(list)) || main || undefined })),
  };
}

/** Aperçu sur quelques lignes : sans lignes vides. */
export const preview = (text) => String(text || '').replace(/\s*\n\s*/g, '\n').trim();
