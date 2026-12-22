// Moodle+ — formatting: course names, dates, durations, sizes, reading direction, search, links inside texts.
// Pure functions (no access to the page) → tested by `npm test`.
import { t, locale } from './i18n.js';

const DAY = 86400;
export const nowS = () => Math.floor(Date.now() / 1000);

/** One value per language, created on first use (Intl objects are slow to build). */
function perLocale(make) {
  const cache = {};
  return () => (cache[locale()] ||= make(locale()));
}

// ---------------------------------------------------------------------------
// Courses
// ---------------------------------------------------------------------------

/** Displayed name: without the code many schools put in front ("123456.7.8901 - Algebra"). */
export const courseName = (c) => (c && (c.title || c.fullname || c.shortname)) || '';
/** Short name, for labels. */
export const courseTag = (c) => (c && (c.tag || c.shortname || c.fullname)) || '';
/** Small code shown on the cover: the short name if it is really short, otherwise the number placed before the name. */
export function courseCode(c) {
  if (c.shortname && c.shortname.length <= 20 && c.shortname !== courseName(c)) return c.shortname;
  const m = /^\d[\d./_-]{4,}/.exec(c.fullname || '');
  return m ? m[0].replace(/[-./_]+$/, '') : '';
}

/** Last time something happened in a course (visit, start of the course, file, announcement, grade). */
export function courseActivity(c, now = nowS()) {
  let last = Math.max(c.lastaccess || 0, c.startdate || 0);
  const see = (time) => { if (time > last && time <= now) last = time; };
  for (const s of c.sections || []) for (const m of s.modules) see(m.lastModified);
  for (const a of c.announcements || []) see(a.time);
  for (const g of c.grades || []) see(g.time);
  return last;
}

// ---------------------------------------------------------------------------
// Files
// ---------------------------------------------------------------------------

export function extOf(name) {
  const m = /\.([a-z0-9]{1,5})$/i.exec(name || '');
  return m ? m[1].toLowerCase() : '';
}

/** Subfolder of a file ("/Solutions/TD1.pdf" → "Solutions"). */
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
/** "39 %" in French, "39%" in English and Hebrew. */
export const fmtPercent = (n) => percentFormat().format(n / 100);

const collator = perLocale((l) => new Intl.Collator(l, { numeric: true, sensitivity: 'base' }));
/** Natural alphabetical order: "Lab 2" before "Lab 10". */
export const compareText = (a, b) => collator().compare(a || '', b || '');

// ---------------------------------------------------------------------------
// Dates
// ---------------------------------------------------------------------------

const dateFormats = new Map();
/** One format per language, kept: creating one per date made long lists very slow. */
function dateFormat(opts) {
  // The time offset is part of the key: the time zone can change without closing the app
  const key = `${locale()} ${new Date().getTimezoneOffset()} ${JSON.stringify(opts)}`;
  let f = dateFormats.get(key);
  if (!f) dateFormats.set(key, f = new Intl.DateTimeFormat(locale(), opts));
  return f;
}
/** '' if the date is impossible: Intl would stop on an error, and the whole screen with it. */
export const fmtDate = (ts, opts = { day: 'numeric', month: 'short', year: 'numeric' }) => (Math.abs(ts) <= 8.64e12 ? dateFormat(opts).format(ts * 1000) : '');
export const fmtTime = (ts) => fmtDate(ts, { hour: '2-digit', minute: '2-digit' });

function startOfDay(ts) {
  const d = new Date(ts * 1000);
  d.setHours(0, 0, 0, 0);
  return d.getTime() / 1000;
}
/** Number of calendar days between today and a date (-1: yesterday). Rounded: some days last 23 or 25 h. */
export const dayDiff = (ts, now = nowS()) => Math.round((startOfDay(ts) - startOfDay(now)) / DAY);

const relativeFormat = perLocale((l) => new Intl.RelativeTimeFormat(l, { numeric: 'auto' }));
// In Hebrew, the browser writes "לפני שעתיים (2)": the repeated figure is removed
const relative = (n, unit) => relativeFormat().format(n, unit).replace(/\s*\(\d+\)/, '');

/** "5 minutes ago", "yesterday", "12 Nov 2026"… */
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

/** "Today", "Yesterday", "Monday 12 January" (with the year if it isn't the current one). */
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
/** Time left before a deadline, and its colour. */
export function countdown(ts, now = nowS()) {
  const d = ts - now;
  if (d < 0) return { text: t('time.late', humanDuration(-d)), cls: 'urg-high' };
  return { text: t('time.in', humanDuration(d)), cls: d < DAY ? 'urg-high' : d < 3 * DAY ? 'urg-mid' : 'urg-low' };
}

// ---------------------------------------------------------------------------
// Texts
// ---------------------------------------------------------------------------

export function initials(name) {
  return String(name || '?').trim().split(/\s+/).map((p) => [...p][0] || '').slice(0, 2).join('').toUpperCase();
}

/** Isolates a name inside a sentence: a Hebrew name must not move the punctuation of an English sentence (and vice versa). */
export const isolate = (s) => (s ? `\u2068${s}\u2069` : '');

/**
 * Simplified form for searching: no accents, no Hebrew vowels (nikud), no direction marks;
 * ״ and ׳ (Hebrew quotes) are the same as " and '.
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
/** Reading direction of a text ('rtl', 'ltr', or null if it holds no letter): that of most of its letters. */
export function textDir(text) {
  const s = String(text || '').replace(ADDRESSES, ' ');
  const rtl = (s.match(RTL_LETTERS) || []).length;
  const ltr = (s.match(LTR_LETTERS) || []).length;
  if (!rtl && !ltr) return null;
  return rtl >= ltr ? 'rtl' : 'ltr';
}

/** Readable address: "docs.google.com/document/…" (no https:// nor %D7%90…). */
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

/** Name of a file from its address: "…/pluginfile.php/1/a/TD%201.pdf?forcedownload=1" → "TD 1.pdf". */
export function fileNameOf(url) {
  const last = new URL(url).pathname.split('/').pop();
  try { return decodeURIComponent(last); } catch { return last; }
}

const isWord = (ch) => !!ch && /[\p{L}\p{N}]/u.test(ch);
/** Position of a whole expression: "here" must not be found inside "there". */
function findPhrase(text, phrase, from) {
  for (let i = text.indexOf(phrase, from); i >= 0; i = text.indexOf(phrase, i + 1)) {
    if (!(isWord(phrase[0]) && isWord(text[i - 1])) && !(isWord(phrase[phrase.length - 1]) && isWord(text[i + phrase.length]))) return i;
  }
  return -1;
}

/**
 * Puts the links back in their place in a plain text.
 * @param {string} text
 * @param {Array<{url,text}>} links  links of the original text, in order (see extractLinks in sync.js)
 * @returns {{ parts: Array<string|{url,text}>, rest: Array<{url,text}> }} `rest`: links whose text isn't there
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
  // Addresses written in full
  for (const m of source.matchAll(/https?:\/\/[^\s<>"«»“”]+/gi)) {
    let url = m[0].replace(/[.,;:!?'’…]+$/, '');
    // "(see https://…)": the closing bracket only belongs to the address if it is opened there too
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

/** Long text → paragraphs, each with its reading direction (an announcement often mixes Hebrew and another language). */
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

/** Preview on a few lines: no empty lines. */
export const preview = (text) => String(text || '').replace(/\s*\n\s*/g, '\n').trim();
