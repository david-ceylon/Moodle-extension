// Moodle+ — interface (Preact + htm, sans étape de compilation)
import { html, render, useState, useEffect, useLayoutEffect, useMemo, useRef, useCallback, useErrorBoundary } from '../../node_modules/htm/preact/standalone.module.js';
import { t, setLang, getLang, langInfo, LANGS } from './i18n.js';
import {
  nowS, courseName, courseTag, courseCode, courseActivity, extOf, subfolder, fmtSize, fmtPercent, compareText, fmtDate, fmtTime, dayDiff,
  fmtRelative, dayLabel, at, countdown, initials, isolate, normalize, textDir, prettyUrl, fileNameOf, richText, preview,
} from './format.js';

const api = window.moodle;
const IS_NATIVE = !!api.native; // appli Android (Capacitor)
const IS_EXT = !!api.extension; // extension Chrome
const IS_DESKTOP = api.platform !== 'web'; // application de bureau (Electron)
const IS_WEB = !IS_DESKTOP && !IS_NATIVE && !IS_EXT; // web-app (iPhone…)
const IS_IOS = /iphone|ipad|ipod/i.test(navigator.userAgent) || (/^Mac/.test(navigator.platform) && navigator.maxTouchPoints > 1);
const IS_STANDALONE = matchMedia('(display-mode: standalone)').matches || !!navigator.standalone; // ouverte depuis l'écran d'accueil
const CAN_BULK = IS_DESKTOP || IS_EXT; // « Tout télécharger » : ordinateur et extension Chrome
const ANDROID_APK_URL = 'https://github.com/david-ceylon/Moodle-extension/releases/download/android/Moodle-Plus.apk';
const DEFAULT_SITE = 'moodle.jct.ac.il';
const DAY = 86400;
document.documentElement.dataset.os = api.os || ''; // macOS : les boutons de la fenêtre sont posés sur l'interface

// ===========================================================================
// Icônes (style « lucide », dessinées en SVG)
// ===========================================================================
const ICONS = {
  home: '<path d="m3 9 9-7 9 7v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/><polyline points="9 22 9 12 15 12 15 22"/>',
  sparkles: '<path d="M12 3l1.8 5.4L19 10l-5.2 1.6L12 17l-1.8-5.4L5 10l5.2-1.6z"/><path d="M19 15l.8 2.2L22 18l-2.2.8L19 21l-.8-2.2L16 18l2.2-.8z"/>',
  calendar: '<rect x="3" y="4" width="18" height="18" rx="2"/><line x1="16" y1="2" x2="16" y2="6"/><line x1="8" y1="2" x2="8" y2="6"/><line x1="3" y1="10" x2="21" y2="10"/>',
  book: '<path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20"/><path d="M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2z"/>',
  folder: '<path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"/>',
  file: '<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/>',
  fileText: '<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/><line x1="16" y1="13" x2="8" y2="13"/><line x1="16" y1="17" x2="8" y2="17"/>',
  files: '<path d="M15 2H8a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V7z"/><path d="M15 2v5h5"/><path d="M4 7v13a2 2 0 0 0 2 2h10"/>',
  download: '<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/>',
  external: '<path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/><polyline points="15 3 21 3 21 9"/><line x1="10" y1="14" x2="21" y2="3"/>',
  refresh: '<polyline points="23 4 23 10 17 10"/><polyline points="1 20 1 14 7 14"/><path d="M3.51 9a9 9 0 0 1 14.85-3.36L23 10M1 14l4.64 4.36A9 9 0 0 0 20.49 15"/>',
  search: '<circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/>',
  settings: '<line x1="4" y1="21" x2="4" y2="14"/><line x1="4" y1="10" x2="4" y2="3"/><line x1="12" y1="21" x2="12" y2="12"/><line x1="12" y1="8" x2="12" y2="3"/><line x1="20" y1="21" x2="20" y2="16"/><line x1="20" y1="12" x2="20" y2="3"/><line x1="1" y1="14" x2="7" y2="14"/><line x1="9" y1="8" x2="15" y2="8"/><line x1="17" y1="16" x2="23" y2="16"/>',
  chevron: '<polyline points="9 18 15 12 9 6"/>',
  back: '<polyline points="15 18 9 12 15 6"/>',
  check: '<polyline points="20 6 9 17 4 12"/>',
  checkAll: '<path d="M18 6 7 17l-5-5"/><path d="m22 10-7.5 7.5L13 16"/>',
  megaphone: '<path d="m3 11 18-5v12L3 14v-3z"/><path d="M11.6 16.8a3 3 0 1 1-5.8-1.6"/>',
  award: '<circle cx="12" cy="8" r="6"/><path d="M15.477 12.89 17 22l-5-3-5 3 1.523-9.11"/>',
  clipboard: '<path d="M16 4h2a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h2"/><rect x="8" y="2" width="8" height="4" rx="1"/>',
  quiz: '<circle cx="12" cy="12" r="10"/><path d="M9.09 9a3 3 0 0 1 5.83 1c0 2-3 3-3 3"/><line x1="12" y1="17" x2="12.01" y2="17"/>',
  link: '<path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"/><path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"/>',
  message: '<path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/>',
  x: '<line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/>',
  clock: '<circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/>',
  grid: '<rect x="3" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="14" width="7" height="7" rx="1.5"/><rect x="3" y="14" width="7" height="7" rx="1.5"/>',
  bell: '<path d="M18 8A6 6 0 0 0 6 8c0 7-3 9-3 9h18s-3-2-3-9"/><path d="M13.73 21a2 2 0 0 1-3.46 0"/>',
  star: '<polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"/>',
  alert: '<circle cx="12" cy="12" r="10"/><line x1="12" y1="8" x2="12" y2="12"/><line x1="12" y1="16" x2="12.01" y2="16"/>',
  logout: '<path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"/><polyline points="16 17 21 12 16 7"/><line x1="21" y1="12" x2="9" y2="12"/>',
  shield: '<path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/><polyline points="9 12 11 14 15 10"/>',
  lock: '<rect x="3" y="11" width="18" height="11" rx="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/>',
  video: '<polygon points="23 7 16 12 23 17 23 7"/><rect x="1" y="5" width="15" height="14" rx="2"/>',
  layers: '<polygon points="12 2 2 7 12 12 22 7 12 2"/><polyline points="2 17 12 22 22 17"/><polyline points="2 12 12 17 22 12"/>',
  users: '<path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M23 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/>',
  edit: '<path d="M12 20h9"/><path d="M16.5 3.5a2.121 2.121 0 0 1 3 3L7 19l-4 1 1-4L16.5 3.5z"/>',
  eye: '<path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"/><circle cx="12" cy="12" r="3"/>',
  inbox: '<polyline points="22 12 16 12 14 15 10 15 8 12 2 12"/><path d="M5.45 5.11 2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.45-6.89A2 2 0 0 0 16.76 4H7.24a2 2 0 0 0-1.79 1.11z"/>',
};

function Icon({ name, cls = '' }) {
  return html`<svg class=${'icon ' + cls} viewBox="0 0 24 24" aria-hidden="true" dangerouslySetInnerHTML=${{ __html: ICONS[name] || ICONS.file }}></svg>`;
}

// ===========================================================================
// Types d'activités et de fichiers
// ===========================================================================
const PALETTE = ['#5b5bf0', '#e5484d', '#12a594', '#e2711d', '#8e4ec6', '#2f6fe4', '#d6409f', '#1d9a57', '#c28a00', '#0891b2', '#6e56cf', '#e54666'];

const MODS = {
  resource: { icon: 'file', color: '#2f6fe4' },
  folder: { icon: 'folder', color: '#d99100' },
  assign: { icon: 'clipboard', color: '#e2711d' },
  quiz: { icon: 'quiz', color: '#d6409f' },
  url: { icon: 'link', color: '#12a594' },
  forum: { icon: 'message', color: '#8e4ec6' },
  page: { icon: 'fileText', color: '#64748b' },
  book: { icon: 'book', color: '#0891b2' },
  lesson: { icon: 'book', color: '#0891b2' },
  glossary: { icon: 'book', color: '#0891b2' },
  wiki: { icon: 'edit', color: '#0891b2' },
  choice: { icon: 'check', color: '#1d9a57' },
  feedback: { icon: 'check', color: '#1d9a57' },
  workshop: { icon: 'users', color: '#6e56cf' },
  h5pactivity: { icon: 'sparkles', color: '#2f6fe4' },
  scorm: { icon: 'layers', color: '#2f6fe4' },
  bigbluebuttonbn: { icon: 'video', color: '#e5484d' },
  zoom: { icon: 'video', color: '#2f6fe4' },
  lti: { icon: 'external', color: '#64748b' },
};
const modInfo = (m) => ({ ...(MODS[m] || { icon: 'layers', color: '#64748b' }), label: MODS[m] ? t('mod.' + m) : t('mod.other') });
const newLabel = (m) => (MODS[m] && t('new.' + m) !== 'new.' + m ? t('new.' + m) : t('new.other'));

const FILE_KINDS = [
  ['pdf', '#e5484d', /^pdf$/],
  ['office', '#2f6fe4', /^(doc[xm]?|dotx|odt|rtf)$/],
  ['office', '#1d9a57', /^(xls[xmb]?|csv|ods)$/],
  ['office', '#e2711d', /^(ppt[xm]?|pps[xm]?|odp)$/],
  ['archive', '#8e4ec6', /^(zip|rar|7z|tar|gz|tgz)$/],
  ['media', '#12a594', /^(png|jpe?g|gif|svg|webp|bmp|tiff?|heic)$/],
  ['media', '#d6409f', /^(mp4|m4v|mov|avi|mkv|webm|mp3|m4a|wav|ogg)$/],
  ['code', '#475569', /^(py|java|c|cc|cpp|h|hpp|cs|js|ts|jsx|tsx|sql|ipynb|r|m|asm|s|v|vhd|html?|css|json|xml|ya?ml|sh|txt|md|tex)$/],
];
const fileKind = (ext) => FILE_KINDS.find(([, , re]) => re.test(ext)) || ['', '#8a91a3'];
const isLink = (f) => f.type === 'url';

// ===========================================================================
// Outils
// ===========================================================================
const sum = (list, f) => list.reduce((n, x) => n + f(x), 0);
// Textes traduits contenant un peu de HTML (<b>…</b>) : uniquement nos propres chaînes, jamais du contenu Moodle
const tHtml = (key, ...a) => html`<span dangerouslySetInnerHTML=${{ __html: t(key, ...a) }}></span>`;
const cover = (c) => `linear-gradient(135deg, ${c} 0%, color-mix(in srgb, ${c} 55%, #1a1040) 100%)`;
const uid = () => Math.random().toString(36).slice(2);

/** Message d'erreur lisible : « [code] texte » → traduction du code si elle existe. */
function cleanErr(err) {
  const msg = String((err && err.message) || err).replace(/^Error invoking remote method '[^']+': /, '').replace(/^\w*Error: /, '');
  const m = /^\[(\w+)\]\s*(.*)$/s.exec(msg);
  if (!m) return msg;
  const tr = t('err.' + m[1]);
  return tr === 'err.' + m[1] ? m[2] : tr;
}
const isCancelled = (err) => (err && err.code === 'cancelled') || /\[cancelled\]/.test(String(err && err.message));

/** Rend un élément quelconque utilisable à la souris, au doigt et au clavier. */
const press = (fn) => ({
  role: 'button',
  tabIndex: 0,
  onClick: fn,
  onKeyDown: (e) => {
    if ((e.key !== 'Enter' && e.key !== ' ') || e.target !== e.currentTarget) return;
    e.preventDefault();
    fn(e);
  },
});

/** Toute la ligne ouvre l'élément (plus facile à toucher du doigt), sauf ses boutons et ses liens. */
const pressRow = (open) => (e) => { if (!e.target.closest('button, a, [role="button"]') && !String(getSelection())) open(); };

/** Progression de la synchronisation : suivie à part, pour ne pas redessiner tout l'écran à chaque étape. */
let progress = null;
const progressViews = new Set();
api.on('sync:progress', (p) => { progress = p; progressViews.forEach((set) => set(p)); });
function useProgress() {
  const [p, set] = useState(progress);
  useEffect(() => { set(progress); progressViews.add(set); return () => progressViews.delete(set); }, []);
  return p;
}

/** Filtres et listes dépliées : retrouvés quand on revient à l'écran par « retour ». Sans nom, rien n'est gardé. */
const kept = new Map();
const forget = (prefix) => { for (const k of [...kept.keys()]) if (k.startsWith(prefix)) kept.delete(k); };
function useKept(key, initial) {
  const [value, set] = useState(kept.has(key) ? kept.get(key) : initial);
  return [value, (v) => { if (key) kept.set(key, v); set(v); }];
}

// ===========================================================================
// Petits composants réutilisables
//   dir="auto" : chaque nom venant de Moodle garde son sens de lecture (hébreu ou non),
//   mais reste aligné comme le reste de l'écran (voir styles.css).
// ===========================================================================

/**
 * Nom de fichier : l'extension reste collée au nom, et un nom long passe à la ligne au lieu d'être coupé (.fname).
 * Interface de gauche à droite : « 1 סיכום.pdf », comme sur l'ordinateur ; interface en hébreu : l'extension vient à la fin, à gauche.
 */
function FileName({ name }) {
  const ext = extOf(name);
  const cut = ext ? name.length - ext.length - 1 : name.length;
  const rtl = langInfo().dir === 'rtl' && textDir(name.slice(0, cut)) === 'rtl';
  return html`<span class="fname" dir=${rtl ? 'rtl' : 'ltr'}><bdi>${name.slice(0, cut)}</bdi>${name.slice(cut)}</span>`;
}

function FileIcon({ f, small }) {
  const ext = extOf(f.name) || (f.mimetype === 'application/pdf' ? 'pdf' : '');
  return html`<div class=${'file-ext' + (small ? ' small-ext' : '')} style=${{ background: isLink(f) ? '#12a594' : fileKind(ext)[1] }}>
    ${isLink(f) ? html`<${Icon} name="link" cls="sm" />` : ext ? ext.slice(0, 4).toUpperCase() : html`<${Icon} name="file" cls="sm" />`}</div>`;
}

/** Petites informations séparées par « · » ; chacune garde son sens de lecture. Si c'est « un nom : une valeur », chaque morceau est déjà isolé. */
function Meta({ items }) {
  return items.filter(Boolean).map((x, i) => html`${i ? ' · ' : ''}${typeof x === 'string' ? html`<bdi>${x}</bdi>` : x}`);
}

function FileRow({ f, ctx, isNew, onUse }) {
  const link = isLink(f);
  const open = () => { if (onUse) onUse(); return link ? ctx.openLink(f.url) : ctx.openFile(f); };
  const info = link ? [] : [subfolder(f), fmtSize(f.size), f.time ? fmtRelative(f.time) : ''].filter(Boolean);
  return html`
    <div class="file" onClick=${pressRow(open)}>
      <${FileIcon} f=${f} />
      <div class="grow">
        <div class="row">
          <div class="file-name" title=${link ? f.url : f.name} ...${press(open)}>${link ? html`<div class="ellipsis align" dir="ltr">${prettyUrl(f.url)}</div>` : html`<${FileName} name=${f.name} />`}</div>
          ${isNew && html`<span class="pill new">${t('common.new')}</span>`}
        </div>
        ${info.length > 0 && html`<div class="faint small ellipsis"><${Meta} items=${info} /></div>`}
      </div>
      <div class="file-actions">
        <button class="btn ghost sm icon-only" title=${t('common.open')} onClick=${open}><${Icon} name=${link ? 'external' : 'eye'} cls="sm" /></button>
        ${!link && html`<button class="btn ghost sm icon-only" title=${t('common.saveAs')} onClick=${() => { if (onUse) onUse(); ctx.saveFile(f); }}><${Icon} name="download" cls="sm" /></button>`}
      </div>
    </div>`;
}

/** Fichiers d'un dossier ou d'une nouveauté : les premiers (les nouveaux d'abord), le reste sur demande. */
function FileList({ files, ctx, isNew = () => false, onUse, max = 6, kept: name }) {
  const [all, setAll] = useKept(name, false);
  const list = [...files].sort((a, b) => isNew(b) - isNew(a));
  const shown = all || files.length <= max + 1 ? list : list.slice(0, max);
  return html`
    <div class="files">
      ${shown.map((f) => html`<${FileRow} key=${f.path || f.url} f=${f} ctx=${ctx} isNew=${isNew(f)} onUse=${onUse} />`)}
      ${shown.length < files.length && html`<button class="btn ghost sm files-more" onClick=${() => setAll(true)}>${t('feed.moreFiles', files.length - shown.length)}</button>`}
    </div>`;
}

function CoursePill({ course, ctx }) {
  if (!course) return null;
  return html`<button class="pill course" dir="auto" title=${course.fullname} style=${{ '--c': ctx.color(course.id) }} onClick=${(e) => { e.stopPropagation(); ctx.go({ view: 'course', courseId: course.id }); }}>${courseTag(course)}</button>`;
}

function Empty({ icon = 'inbox', title, text, children }) {
  return html`<div class="empty"><${Icon} name=${icon} /><div class="empty-title">${title}</div><div>${text}</div>${children && html`<div class="empty-actions">${children}</div>`}</div>`;
}

function Switch({ on, onChange, label }) {
  return html`<button type="button" class=${'switch' + (on ? ' on' : '')} onClick=${() => onChange(!on)} role="switch" aria-checked=${!!on} aria-label=${label}></button>`;
}

/** Suite d'une longue liste : ajoutée toute seule quand on arrive en bas (le bouton sert de secours). */
function More({ left, onMore }) {
  const ref = useRef(null);
  const more = useRef(onMore);
  more.current = onMore;
  useEffect(() => {
    if (!window.IntersectionObserver) return undefined;
    const watch = new IntersectionObserver((list) => { if (list.some((e) => e.isIntersecting)) more.current(); }, { root: ref.current.closest('.content'), rootMargin: '800px' });
    watch.observe(ref.current);
    return () => watch.disconnect();
  }, [left]);
  return html`<div class="more" ref=${ref}><button class="btn" onClick=${onMore}>${t('common.more', left)}</button></div>`;
}

/** Texte venant de Moodle, avec ses liens cliquables et le sens de lecture de chaque paragraphe. */
function RichText({ text, links, ctx, cls = '' }) {
  const { paragraphs, rest } = useMemo(() => richText(text, links), [text, links]);
  const follow = (l) => (e) => { e.preventDefault(); e.stopPropagation(); ctx.openLink(l.url); };
  return html`
    <div class=${'rich ' + cls}>
      ${paragraphs.map((p) => html`<p dir=${p.dir}>${p.parts.map((x) => (typeof x === 'string' ? x : html`<a href=${x.url} title=${prettyUrl(x.url)} onClick=${follow(x)}>${x.text}</a>`))}</p>`)}
      ${rest.length > 0 && html`<div class="links">${rest.map((l) => html`<a class="btn sm" href=${l.url} title=${prettyUrl(l.url)} onClick=${follow(l)}><${Icon} name="link" cls="sm" /> <span class="ellipsis" dir="auto">${l.text === l.url ? prettyUrl(l.url) : l.text}</span></a>`)}</div>`}
    </div>`;
}

/** Fenêtre au-dessus de l'écran. Un clic à côté la ferme, sauf s'il termine une sélection de texte commencée dedans. */
function Overlay({ onClose, children }) {
  const ref = useRef(null);
  const outside = useRef(false);
  useEffect(() => {
    const before = document.activeElement;
    if (!ref.current.contains(before)) ref.current.focus({ preventScroll: true });
    return () => { if (before && before.isConnected && before.focus) before.focus({ preventScroll: true }); };
  }, []);
  return html`
    <div class="overlay" ref=${ref} tabIndex="-1" role="dialog" aria-modal="true"
      onMouseDown=${(e) => { outside.current = e.target === e.currentTarget; }}
      onClick=${(e) => { if (outside.current && e.target === e.currentTarget) onClose(); }}>${children}</div>`;
}
const CloseButton = ({ onClose }) => html`<button class="btn ghost icon-only" title=${t('common.close')} onClick=${onClose}><${Icon} name="x" /></button>`;

function LangSwitch({ onLang }) {
  return html`
    <div class="lang-switch" role="group" aria-label=${t('common.language')}>
      ${LANGS.map((l) => html`<button class=${getLang() === l.code ? 'active' : ''} onClick=${() => onLang(l.code)} lang=${l.code} title=${l.label}>${l.code === 'he' ? 'עב' : l.code.toUpperCase()}</button>`)}
    </div>`;
}

const Steps = ({ keys }) => html`<div class="steps">${keys.map((k, i) => html`<div class="step"><div class="step-num">${i + 1}</div><div>${tHtml(k)}</div></div>`)}</div>`;

// ===========================================================================
// Écran de connexion
// ===========================================================================
function LoginCard({ title, intro, error, onLang, expired, onDemo, onOffline, busy, children }) {
  return html`
    <div class="login-wrap">
      <div class="card login-card">
        <div class="row"><div class="brand-logo big">M+</div><span class="grow"></span><${LangSwitch} onLang=${onLang} /></div>
        <h1>${title}</h1>
        <p class="muted" style=${{ margin: 0 }}>${intro}</p>
        ${children}
        ${error && html`<div class="error" role="alert">${error}</div>`}
        <div class="divider">${t('common.or')}</div>
        ${expired
          ? html`<button class="btn block" onClick=${onOffline}>${t('app.offline')}</button>`
          : html`<button class="btn block" onClick=${onDemo} disabled=${busy}><${Icon} name="sparkles" cls="sm" /> ${t('common.demoButton')}</button>`}
        ${(!IS_WEB || expired) && html`<p class="faint small login-privacy"><${Icon} name="lock" cls="sm" /> ${t('login.privacy')}</p>`}
      </div>
    </div>`;
}

function LoginScreen({ onLoggedIn, expiredAccount, onOffline, onLang }) {
  const [url, setUrl] = useState(() => {
    if (expiredAccount) return expiredAccount.siteUrl;
    try { return localStorage.getItem('lastSite') || DEFAULT_SITE; } catch { return DEFAULT_SITE; }
  });
  const [site, setSite] = useState(null);
  const [busy, setBusy] = useState(false);
  const [waiting, setWaiting] = useState(false);
  const [error, setError] = useState('');

  /** Lance une action en affichant l'attente, puis l'erreur éventuelle (rien si l'utilisateur a lui-même annulé). */
  const attempt = async (setPending, fn) => {
    setError('');
    setPending(true);
    try { await fn(); } catch (e) { setError(isCancelled(e) ? '' : cleanErr(e)); } finally { setPending(false); }
  };
  const check = () => attempt(setBusy, async () => {
    setSite(await api.checkSite(url));
    try { localStorage.setItem('lastSite', url); } catch { /* navigation privée */ }
  });
  const login = () => attempt(setWaiting, async () => onLoggedIn(await api.login({ siteUrl: site.siteUrl, siteName: site.siteName, launchUrl: site.launchUrl })));
  const pair = (link) => attempt(setBusy, async () => onLoggedIn(await api.pairWithLink(link)));
  const demo = () => attempt(setBusy, async () => onLoggedIn(await api.startDemo()));

  // Session expirée : l'adresse est déjà connue, on prépare tout de suite le bouton « Se connecter »
  useEffect(() => { if (expiredAccount && !IS_WEB) check(); }, []);

  const card = { error, busy, onLang, onDemo: demo, onOffline, expired: !!expiredAccount };
  if (IS_WEB) return html`<${PhoneLogin} card=${card} onPair=${pair} />`;

  return html`
    <${LoginCard} ...${card} title=${t(expiredAccount ? 'login.expired' : 'login.welcome')} intro=${t(expiredAccount ? 'login.expiredText' : 'app.tagline')}>
      ${!site && html`
        <form onSubmit=${(e) => { e.preventDefault(); check(); }} style=${{ marginTop: '22px' }}>
          <label class="small muted" for="site" style=${{ fontWeight: 600 }}>${t('login.siteLabel')}</label>
          <input id="site" class="input" dir="ltr" type="text" inputmode="url" autocapitalize="none" autocorrect="off" spellcheck=${false} style=${{ marginTop: '6px' }} placeholder="moodle.mon-universite.fr" value=${url} onInput=${(e) => setUrl(e.target.value)} autofocus />
          <button class="btn primary block" style=${{ marginTop: '12px' }} disabled=${busy || !url.trim()}>
            ${busy && html`<${Icon} name="refresh" cls="sm spin" />`} ${t('login.continue')}
          </button>
        </form>`}
      ${site && html`
        <div class="site-preview">
          ${site.logo ? html`<img src=${site.logo} alt="" />` : html`<div class="brand-logo" style=${{ background: 'var(--accent)' }}><${Icon} name="book" /></div>`}
          <div class="grow">
            <div class="align" dir="auto" style=${{ fontWeight: 650 }}>${site.siteName}</div>
            <div class="faint small ellipsis align" dir="ltr">${site.siteUrl}</div>
          </div>
          ${!waiting && html`<button class="btn ghost sm" onClick=${() => { setSite(null); setError(''); }}>${t('login.change')}</button>`}
        </div>
        <${Steps} keys=${[IS_NATIVE ? 'login.step1.native' : IS_EXT ? 'login.step1.ext' : 'login.step1.app', 'login.step2', IS_NATIVE ? 'login.step3.native' : 'login.step3.app']} />
        ${waiting
          ? html`<div class="waiting"><${Icon} name="shield" cls="lg" /><div><b>${t('login.waiting')}</b><div class="small">${t('login.waitingHint')}</div></div></div>`
          : html`<button class="btn primary block" onClick=${login}><${Icon} name="lock" cls="sm" /> ${t('login.signIn')}</button>`}
      `}
    <//>`;
}

/** Web-app (iPhone) : connexion grâce à l'ordinateur, en scannant un QR code ou en collant le lien de connexion. */
function PhoneLogin({ card, onPair }) {
  const [link, setLink] = useState('');
  const input = useRef(null);
  const type = (e) => {
    const text = e.target.value;
    setLink(text);
    if (/#pair=[\w-]{20,}/.test(text)) onPair(text); // lien collé en entier : pas besoin d'un autre appui
  };
  const paste = async () => {
    let text = link.trim();
    if (!text) {
      try { text = (await navigator.clipboard.readText()).trim(); } catch { /* refusé : l'utilisateur colle lui-même dans le champ */ }
    }
    if (text) onPair(text);
    else input.current.focus();
  };
  const android = /android/i.test(navigator.userAgent);
  const fromHome = IS_IOS && IS_STANDALONE; // l'iPhone sépare les données de Safari et celles de l'écran d'accueil
  return html`
    <${LoginCard} ...${card} title=${t(card.expired ? 'phone.expired' : 'phone.title')} intro=${t(card.expired ? 'phone.expiredText' : 'phone.intro')}>
      ${android && html`
        <div class="waiting">
          <${Icon} name="download" cls="lg" />
          <div><b>${t('phone.androidTitle')}</b><div class="small">${t('phone.androidText')}</div>
          <a class="btn primary sm" style=${{ marginTop: '8px' }} href=${ANDROID_APK_URL}>${t('phone.androidButton')}</a></div>
        </div>`}
      ${fromHome && !card.expired && html`<div class="waiting"><${Icon} name="link" cls="lg" /><div><b>${t('phone.homeTitle')}</b><div class="small">${tHtml('phone.homeText')}</div></div></div>`}
      ${!fromHome && html`<${Steps} keys=${['phone.step1', 'phone.step2', 'phone.step3', 'phone.step4']} />`}
      <form class="paste-link" onSubmit=${(e) => { e.preventDefault(); paste(); }}>
        <label class="small muted" for="link" style=${{ fontWeight: 600 }}>${t('phone.linkLabel')}</label>
        <div class="row">
          <input id="link" ref=${input} class="input" dir="ltr" type="text" autocapitalize="none" autocorrect="off" autocomplete="off" spellcheck=${false} placeholder="https://…#pair=…" value=${link} onInput=${type} />
          <button class="btn primary" disabled=${card.busy}>${card.busy && html`<${Icon} name="refresh" cls="sm spin" />`} ${t(link.trim() ? 'login.continue' : 'phone.paste')}</button>
        </div>
      </form>
    <//>`;
}

function PairingModal({ onClose, ctx }) {
  const [pair, setPair] = useState(null);
  const [error, setError] = useState('');
  useEffect(() => { api.phonePairing().then(setPair).catch((e) => setError(cleanErr(e))); }, []);
  return html`
    <${Overlay} onClose=${onClose}>
      <div class="card modal">
        <div class="row"><h2 class="grow">${t('pair.title')}</h2><${CloseButton} onClose=${onClose} /></div>
        ${error && html`<div class="error">${error}</div>`}
        ${pair && html`
          <div class="pair">
            <img class="qr" src=${pair.qr} alt=${t('pair.alt')} />
            <${Steps} keys=${['pair.step1', 'pair.step2', 'pair.step3']} />
          </div>
          <button class="btn sm" style=${{ marginTop: '14px' }} onClick=${() => ctx.copy(pair.link, 'pair.copied')}><${Icon} name="link" cls="sm" /> ${t('pair.copy')}</button>
          <p class="small warn-text" style=${{ marginBottom: 0 }}><${Icon} name="lock" cls="sm" /> ${t('pair.warning')}</p>`}
        ${!pair && !error && html`<div class="empty"><${Icon} name="refresh" cls="spin" /></div>`}
      </div>
    <//>`;
}

// ===========================================================================
// Barre latérale & barre du haut
// ===========================================================================
const badgeText = (n) => (n > 99 ? '99+' : n);

function NavItem({ active, onClick, icon, label, badge, badgeCls = '' }) {
  return html`
    <button class=${'nav-item' + (active ? ' active' : '')} onClick=${onClick}>
      <${Icon} name=${icon} /> ${label}
      ${badge ? html`<span class=${'badge ' + badgeCls}>${badgeText(badge)}</span>` : null}
    </button>`;
}

function Sidebar({ ctx, route, state, counts }) {
  const user = state.data?.site?.user;
  const nav = (view, icon, label, badge, badgeCls) => html`<${NavItem} active=${route.view === view} onClick=${() => ctx.go({ view })} icon=${icon} label=${label} badge=${badge} badgeCls=${badgeCls} />`;
  return html`
    <aside class="sidebar">
      <div class="brand">
        <div class="brand-logo">M+</div>
        <div class="grow">
          <div class="brand-name align" dir="ltr">Moodle+</div>
          <div class="brand-site ellipsis" dir="auto" title=${state.account?.siteName}>${state.account?.siteName || ''}</div>
        </div>
      </div>
      <nav class="nav">
        ${nav('feed', 'sparkles', t('nav.feed'), counts.unread)}
        ${nav('deadlines', 'calendar', t('nav.deadlines'), counts.urgent, 'danger')}
        ${nav('courses', 'grid', t('nav.courses'))}
        ${nav('files', 'files', t('nav.files'))}
        ${nav('grades', 'award', t('nav.grades'))}
      </nav>
      <div class="nav-title">${t('nav.courseList')}</div>
      <div class="course-nav">
        ${ctx.courses.map((c) => html`
          <button key=${c.id} class=${'nav-item' + (route.view === 'course' && route.courseId === c.id ? ' active' : '') + (ctx.follows(c.id) ? '' : ' off')} onClick=${() => ctx.go({ view: 'course', courseId: c.id })} title=${c.fullname}>
            <span class="dot" style=${{ background: ctx.color(c.id) }}></span>
            <span class="ellipsis grow" dir="auto">${courseName(c)}</span>
            ${counts.byCourse[c.id] ? html`<span class="badge soft">${badgeText(counts.byCourse[c.id])}</span>` : null}
          </button>`)}
      </div>
      <div class="user-card">
        <${Avatar} user=${user} />
        <div class="grow">
          <div class="ellipsis" dir="auto" style=${{ fontWeight: 600 }}>${user?.fullname || '…'}</div>
          <div class="faint small">${state.demo ? t('user.demo') : t('user.connected')}</div>
        </div>
        <button class="btn ghost icon-only" title=${t('common.settings')} onClick=${ctx.openSettings}><${Icon} name="settings" /></button>
      </div>
    </aside>`;
}

function Avatar({ user }) {
  const [broken, setBroken] = useState(false);
  const real = user?.picture && !/\/u\/f[123]\b/.test(user.picture); // f1 : silhouette grise par défaut de Moodle
  useEffect(() => setBroken(false), [user?.picture]);
  return html`<div class="avatar">${real && !broken ? html`<img src=${user.picture} alt="" onError=${() => setBroken(true)} />` : initials(user?.fullname)}</div>`;
}

function Topbar({ title, ctx, state, left }) {
  const p = useProgress();
  const syncing = !!p || state.syncing;
  const label = syncing ? t('top.syncing') + (p ? ' ' + fmtPercent(p.ratio * 100) : '') : state.lastSync ? t('top.synced', fmtRelative(state.lastSync)) : '';
  return html`
    <header class="topbar">
      ${left}
      <h1 class="ellipsis" dir="auto">${title}</h1>
      <button class="search-btn" title=${t('top.search')} onClick=${ctx.openPalette}><${Icon} name="search" cls="sm" /> <span class="search-label">${t('top.search')}</span><kbd>${/^Mac/.test(navigator.platform) ? '⌘' : 'Ctrl'} K</kbd></button>
      <div class="row">
        <span class="faint small sync-label">${label}</span>
        <button class="btn icon-only" title=${t('top.syncNow')} onClick=${ctx.sync} disabled=${syncing}><${Icon} name="refresh" cls=${syncing ? 'spin' : ''} /></button>
        <button class="btn icon-only mobile-only" title=${t('common.settings')} onClick=${ctx.openSettings}><${Icon} name="settings" /></button>
      </div>
    </header>`;
}

function SyncBar() {
  const p = useProgress();
  return p && html`<div class="sync-bar" style=${{ width: Math.max(4, p.ratio * 100) + '%' }}></div>`;
}

function BottomNav({ ctx, route, counts }) {
  const items = [['feed', 'sparkles', t('nav.feed'), counts.unread], ['deadlines', 'calendar', t('nav.deadlines'), counts.urgent], ['courses', 'grid', t('nav.coursesShort'), 0], ['files', 'files', t('nav.filesShort'), 0], ['grades', 'award', t('nav.grades'), 0]];
  const current = route.view === 'course' ? 'courses' : route.view;
  return html`
    <nav class="bottom-nav">
      ${items.map(([view, icon, label, badge]) => html`
        <button class=${current === view ? 'active' : ''} onClick=${() => ctx.go({ view })}>
          <span class="bn-icon"><${Icon} name=${icon} />${badge ? html`<span class="bn-badge">${badgeText(badge)}</span>` : null}</span>
          <span>${label}</span>
        </button>`)}
    </nav>`;
}

/** Bandeau : dernière synchronisation ratée, ou session expirée mise de côté (« continuer hors ligne »). */
function SyncNotice({ ctx, state, expired }) {
  const p = useProgress();
  if (p || (!expired && !state.syncError)) return null;
  return html`
    <div class="notice" role="status">
      <${Icon} name="alert" />
      <div class="grow"><b>${expired ? t('login.expired') : t('sync.failed')}</b><div class="small">${expired ? t('sync.expiredText') : cleanErr(state.syncError)}</div></div>
      <button class="btn sm" onClick=${expired ? ctx.signInAgain : ctx.sync}>${t(expired ? 'sync.signIn' : 'common.retry')}</button>
    </div>`;
}

/** Juste après la connexion : les cours ne sont pas encore là. */
function FirstSync({ ctx, state }) {
  const p = useProgress();
  if (!p && !state.syncing) {
    return html`<div class="content-inner"><${Empty} icon=${state.syncError ? 'alert' : 'refresh'} title=${t(state.syncError ? 'sync.failed' : 'app.noData')} text=${state.syncError ? cleanErr(state.syncError) : t('app.noDataText')}>
      <button class="btn primary" onClick=${ctx.sync}><${Icon} name="refresh" cls="sm" /> ${t('common.retry')}</button>
    <//></div>`;
  }
  const step = p && p.step !== 'start' ? t('sync.step.' + p.step) : '';
  return html`
    <div class="content-inner">
      <${Empty} icon="refresh" title=${t('app.firstSync')} text=${t('app.firstSyncText')}>
        <div class="first-sync">
          <div class="progress"><div style=${{ width: Math.max(3, (p?.ratio || 0) * 100) + '%' }}></div></div>
          <div class="small muted">${step}${p?.detail ? ` ${p.detail.done} / ${p.detail.total}` : ''} </div>
        </div>
      <//>
    </div>`;
}

const Crash = ({ error, onRetry }) => html`
  <div class="login-wrap"><div class="card login-card"><${Empty} icon="alert" title=${t('app.crash')} text=${cleanErr(error)}><button class="btn primary" onClick=${onRetry}>${t('common.retry')}</button><//></div></div>`;

/** Si un écran plante (donnée inattendue de Moodle), le menu reste utilisable au lieu d'une page blanche. */
function Safe({ children, ctx }) {
  const [error, reset] = useErrorBoundary((e) => console.error(e));
  if (!error) return children;
  return html`<div class="content-inner"><${Empty} icon="alert" title=${t('app.crash')} text=${String(error.message || error)}>
    <button class="btn" onClick=${() => { reset(); ctx.go({ view: 'feed' }); }}>${t('nav.feed')}</button>
  <//></div>`;
}

// ===========================================================================
// Vue « Nouveautés »
// ===========================================================================
const FEED_FILTERS = ['all', 'files', 'activities', 'announcement', 'grade', 'notification'];
const FEED_PAGE = 40;
function matchFilter(item, f) {
  if (f === 'all') return true;
  if (f === 'files') return ['new_files', 'updated_files'].includes(item.type) || (item.type === 'new_module' && ['resource', 'folder'].includes(item.modname));
  if (f === 'activities') return item.type === 'new_module' && !['resource', 'folder'].includes(item.modname);
  return item.type === f;
}

function describe(item) {
  const n = (item.files || []).length;
  switch (item.type) {
    case 'new_module': return [modInfo(item.modname).icon, newLabel(item.modname)];
    case 'new_files': return [item.modname === 'folder' ? 'folder' : 'file', t('feed.newFiles', n)];
    case 'updated_files': return ['refresh', t('feed.updatedFiles', n)];
    case 'announcement': return ['megaphone', t('feed.announcement', isolate(item.author))];
    case 'grade': return ['award', item.grade ? t('feed.grade') : t('feed.feedback')];
    default: return ['bell', t('feed.notification')];
  }
}

const Grade = ({ grade, max }) => html`<span dir="ltr"><span class="grade-big"><bdi>${grade}</bdi></span>${max ? html`<span class="muted"> / ${Number(max)}</span>` : null}</span>`;

function FeedItem({ item, ctx }) {
  const course = ctx.course(item.courseId);
  const [icon, label] = describe(item);
  const files = item.files || [];
  const realFiles = files.filter((f) => !isLink(f));
  const read = () => { if (!item.read) ctx.markRead([item.id]); };

  // Comme dans une boîte mail : lu quand la souris y reste un moment (et non quand elle ne fait que passer)
  const timer = useRef(0);
  const leave = () => clearTimeout(timer.current);
  const enter = (e) => { leave(); if (e.pointerType === 'mouse' && !item.read) timer.current = setTimeout(read, 2500); };
  useEffect(() => leave, []);

  const open = () => {
    read();
    if (item.type === 'announcement') return ctx.showAnnouncement(item.courseId, item.announcementId, item);
    if (item.type === 'notification') return item.url && ctx.openInMoodle(item.url);
    if (item.type === 'grade') return ctx.go({ view: 'course', courseId: item.courseId, tab: 'grades' });
    return ctx.go({ view: 'course', courseId: item.courseId, highlight: item.moduleId, fresh: { id: item.moduleId, files: files.map((f) => f.path) } });
  };

  return html`
    <article class=${'card feed-item' + (item.read ? '' : ' unread')} style=${{ '--c': course ? ctx.color(course.id) : '#8a91a3' }} onPointerEnter=${enter} onPointerLeave=${leave}>
      <div class="feed-icon"><${Icon} name=${icon} /></div>
      <div class="grow">
        <div class="feed-head">
          <span class="feed-verb">${label}</span>
          <${CoursePill} course=${course} ctx=${ctx} />
          ${item.sectionName && html`<span class="ellipsis feed-section" dir="auto">${item.sectionName}</span>`}
          <span class="faint nowrap">${fmtRelative(item.time)}</span>
        </div>
        <h3 class="feed-title" dir="auto" ...${press(open)}>${item.title}</h3>
        ${item.type === 'grade' && item.grade && html`<div style=${{ marginTop: '4px' }}><${Grade} grade=${item.grade} max=${item.max} /></div>`}
        ${item.text && html`<p class="feed-text" dir="auto">${preview(item.text)}</p>`}
        ${files.length > 0 && html`<${FileList} files=${files} ctx=${ctx} onUse=${read} kept=${'feed:all:' + item.id} />`}
        <div class="feed-actions">
          ${CAN_BULK && realFiles.length > 1 && html`<button class="btn sm" onClick=${() => { read(); ctx.saveMany(realFiles.map((f) => [f]), item.title); }}><${Icon} name="download" cls="sm" /> ${t('common.downloadAll')}</button>`}
          ${item.type === 'announcement' && html`<button class="btn sm ghost" onClick=${open}><${Icon} name="eye" cls="sm" /> ${t('feed.readMore')}</button>`}
          ${item.type === 'notification' && item.url && html`<button class="btn sm ghost" onClick=${open}><${Icon} name="external" cls="sm" /> ${t('feed.see')}</button>`}
          ${item.type !== 'notification' && item.url && html`<button class="btn sm ghost" onClick=${() => { read(); ctx.openInMoodle(item.url); }}><${Icon} name="external" cls="sm" /> ${t('common.openInMoodle')}</button>`}
          ${item.read
            ? html`<button class="btn sm ghost" onClick=${() => ctx.markUnread(item.id)}>${t('feed.markUnread')}</button>`
            : html`<button class="btn sm ghost" onClick=${read}><${Icon} name="check" cls="sm" /> ${t('feed.markRead')}</button>`}
        </div>
      </div>
    </article>`;
}

function DeadlineCard({ d, ctx }) {
  const cd = countdown(d.time);
  return html`
    <button class="deadline-card" style=${{ '--c': ctx.color(d.courseId) }} onClick=${() => d.url && ctx.openInMoodle(d.url)}>
      <div class=${'countdown ' + cd.cls}>${cd.text}</div>
      <div style=${{ fontWeight: 620 }} class="clamp" dir="auto" title=${d.name}>${d.name}</div>
      <div class="row small muted"><${Icon} name=${modInfo(d.modname).icon} cls="sm" /><span class="ellipsis grow" dir="auto">${courseName(ctx.course(d.courseId)) || d.courseName}</span></div>
      <div class="faint small">${at(d.time)}</div>
    </button>`;
}

const Stat = ({ icon, tone, value, label, onClick }) => html`
  <button class="stat" onClick=${onClick}>
    <div class="stat-icon" style=${{ background: `var(--${tone}-soft)`, color: tone === 'accent' ? 'var(--accent-text)' : `var(--${tone})` }}><${Icon} name=${icon} /></div>
    <div><div class="stat-value">${value}</div><div class="stat-label">${label}</div></div>
  </button>`;

function FeedView({ ctx, state, counts }) {
  const { data, feed } = state;
  const [filter, setFilter] = useKept('feed:filter', 'all');
  const [unreadOnly, setUnreadOnly] = useKept('feed:unreadOnly', false);
  const [limit, setLimit] = useKept('feed:limit', FEED_PAGE);
  // « Non lues seulement » : ce qu'on vient de lire reste en place, sinon la liste bouge pendant la lecture
  const justRead = useRef(new Set());
  const list = useRef(null);
  const show = (f, only) => { justRead.current.clear(); setLimit(FEED_PAGE); setFilter(f); setUnreadOnly(only); };
  const showAndScroll = (f, only) => { show(f, only); list.current.scrollIntoView({ behavior: 'smooth', block: 'start' }); };
  const items = feed.filter((i) => {
    if (!i.read) justRead.current.add(i.id);
    return matchFilter(i, filter) && (!unreadOnly || !i.read || justRead.current.has(i.id));
  });
  const groups = [];
  for (const it of items.slice(0, limit)) {
    const label = dayLabel(it.time);
    if (!groups.length || groups[groups.length - 1].label !== label) groups.push({ label, items: [] });
    groups[groups.length - 1].items.push(it);
  }
  const now = nowS();
  const upcoming = (data.deadlines || []).filter((d) => d.time > now - 2 * DAY).sort((a, b) => a.time - b.time).slice(0, 4);
  const filesThisWeek = sum(feed.filter((i) => i.time > now - 7 * DAY && (i.type === 'new_files' || i.type === 'new_module')), (i) => (i.files || []).filter((f) => !isLink(f)).length);
  const hour = new Date().getHours();

  return html`
    <div class="content-inner">
      <p class="hello">${t(hour < 5 || hour >= 18 ? 'feed.hello.evening' : 'feed.hello.morning')} <bdi>${data.site?.user?.firstname || ''}</bdi> 👋</p>
      <div class="muted">${counts.unread ? t('feed.unreadSummary', counts.unread) : t('feed.upToDate')}</div>
      <div class="faint small mobile-only">${t('top.synced', fmtRelative(state.lastSync))}</div>
      <div class="stats">
        <${Stat} icon="sparkles" tone="accent" value=${counts.unread} label=${t('stat.unread')} onClick=${() => showAndScroll('all', true)} />
        <${Stat} icon="clock" tone="danger" value=${counts.week} label=${t('stat.week')} onClick=${() => ctx.go({ view: 'deadlines' })} />
        <${Stat} icon="folder" tone="warn" value=${filesThisWeek} label=${t('stat.files')} onClick=${() => showAndScroll('files', false)} />
        <${Stat} icon="book" tone="ok" value=${ctx.courses.filter((c) => ctx.follows(c.id)).length} label=${t('stat.courses')} onClick=${() => ctx.go({ view: 'courses' })} />
      </div>

      ${upcoming.length > 0 && html`
        <div class="section-title"><${Icon} name="calendar" /><h2>${t('feed.upcoming')}</h2><button class="btn ghost sm" style=${{ marginInlineStart: 'auto' }} onClick=${() => ctx.go({ view: 'deadlines' })}>${t('feed.seeAll')} <${Icon} name="chevron" cls="sm flip-rtl" /></button></div>
        <div class="deadline-strip">${upcoming.map((d) => html`<${DeadlineCard} key=${d.id} d=${d} ctx=${ctx} />`)}</div>`}

      <div class="section-title" ref=${list}><${Icon} name="sparkles" /><h2>${t('feed.title')}</h2></div>
      <div class="toolbar">
        ${FEED_FILTERS.map((k) => html`<button class=${'chip' + (filter === k ? ' active' : '')} onClick=${() => show(k, unreadOnly)}>${t('feed.filter.' + k)}</button>`)}
        <span class="grow"></span>
        <label class="row small muted" style=${{ cursor: 'pointer' }}><${Switch} on=${unreadOnly} onChange=${(on) => show(filter, on)} /> ${t('feed.unreadOnly')}</label>
        <button class="btn sm" onClick=${() => { justRead.current.clear(); ctx.markRead('all'); }} disabled=${!counts.unread}><${Icon} name="checkAll" cls="sm" /> ${t('feed.markAllRead')}</button>
      </div>
      ${groups.length === 0
        ? html`<${Empty} icon="inbox" title=${t('feed.empty')} text=${feed.length ? t('feed.emptyFilter') : t('feed.emptyAll')} />`
        : groups.map((g) => html`<div key=${g.label}><div class="day-label">${g.label}</div>${g.items.map((it) => html`<${FeedItem} key=${it.id} item=${it} ctx=${ctx} />`)}</div>`)}
      ${items.length > limit && html`<${More} left=${items.length - limit} onMore=${() => setLimit(limit + FEED_PAGE)} />`}
    </div>`;
}

// ===========================================================================
// Vue « Échéances »
// ===========================================================================
function DeadlinesView({ ctx, state }) {
  const now = nowS();
  const list = [...(state.data.deadlines || [])].sort((a, b) => a.time - b.time);
  if (!list.length) return html`<div class="content-inner"><${Empty} icon="calendar" title=${t('dl.none')} text=${t('dl.noneText')} /></div>`;
  const bucket = (d) => {
    if (d.time < now) return 'overdue';
    const days = dayDiff(d.time, now);
    return days === 0 ? 'today' : days === 1 ? 'tomorrow' : days < 7 ? 'week' : 'later';
  };
  return html`
    <div class="content-inner">
      ${[['overdue', 'danger'], ['today', 'danger'], ['tomorrow', 'warn'], ['week', 'warn'], ['later', 'ok']].map(([key, tone]) => {
        const items = list.filter((d) => bucket(d) === key);
        if (!items.length) return null;
        return html`
          <div class="timeline-group" key=${key}>
            <h3><span class=${'pill ' + tone}>${items.length}</span> ${t('dl.' + key)}</h3>
            <div class="card">
              ${items.map((d) => {
                const cd = countdown(d.time, now);
                const info = modInfo(d.modname);
                const course = ctx.course(d.courseId);
                return html`
                  <div class="deadline-row" key=${d.id}>
                    <div class="date-box" style=${{ borderInlineStart: `4px solid ${ctx.color(d.courseId)}` }}>
                      <div class="d">${new Date(d.time * 1000).getDate()}</div>
                      <div class="m">${fmtDate(d.time, { month: 'short' }).replace('.', '')}</div>
                    </div>
                    <div class="grow">
                      <div class="deadline-name" dir="auto">${d.name}</div>
                      <div class="row small muted wrap">
                        <span class="row nowrap"><${Icon} name=${info.icon} cls="sm" /> ${info.label}</span>
                        ${course ? html`<${CoursePill} course=${course} ctx=${ctx} />` : html`<span dir="auto">${d.courseName}</span>`}
                        <span class="nowrap">${at(d.time, now)}</span>
                      </div>
                    </div>
                    <div class=${'countdown ' + cd.cls}>${cd.text}</div>
                    ${d.url && html`<button class="btn sm" title=${d.actionName} onClick=${() => ctx.openInMoodle(d.url)}>${t('common.open')} <${Icon} name="external" cls="sm" /></button>`}
                  </div>`;
              })}
            </div>
          </div>`;
      })}
    </div>`;
}

// ===========================================================================
// Vue « Mes cours »
// ===========================================================================
function CoursesView({ ctx, state, counts }) {
  const [q, setQ] = useKept('courses:q', '');
  const words = normalize(q).split(' ');
  const courses = ctx.courses.filter((c) => { const name = normalize(`${c.fullname} ${c.shortname}`); return words.every((w) => name.includes(w)); });
  return html`
    <div class="content-inner">
      <div class="toolbar filters">
        <input class="input" type="search" placeholder=${t('courses.filter')} value=${q} onInput=${(e) => setQ(e.target.value)} />
        <button class="btn" onClick=${ctx.openFollow}><${Icon} name="bell" cls="sm" /> ${t('follow.choose')}</button>
      </div>
      ${!courses.length && html`<${Empty} icon="book" title=${t(state.data.courses.length ? 'courses.none' : 'courses.empty')} text=${t(state.data.courses.length ? 'courses.noneText' : 'courses.emptyText')} />`}
      <div class="course-grid">${courses.map((c) => html`<${CourseCard} key=${c.id} c=${c} ctx=${ctx} state=${state} news=${counts.byCourse[c.id]} />`)}</div>
    </div>`;
}

function CourseCard({ c, ctx, state, news }) {
  const color = ctx.color(c.id);
  const code = courseCode(c);
  const now = nowS();
  const next = (state.data.deadlines || []).filter((d) => d.courseId === c.id && d.time > now).sort((a, b) => a.time - b.time)[0];
  const cd = next && countdown(next.time, now);
  return html`
    <div class=${'card course-card' + (ctx.follows(c.id) ? '' : ' off')} title=${c.fullname} ...${press(() => ctx.go({ view: 'course', courseId: c.id }))}>
      <div class="course-cover" style=${{ background: cover(color) }}>
        <div class="cover-pattern"></div>
        <div class="row" style=${{ position: 'relative' }}>
          ${code && html`<span class="course-code">${code}</span>`}
          <span class="grow"></span>
          ${c.favourite && html`<${Icon} name="star" cls="sm" />`}
          ${!ctx.follows(c.id) && html`<span class="badge" style=${{ background: 'rgba(255,255,255,.9)', color: '#1a1040' }}>${t('follow.off')}</span>`}
          ${news ? html`<span class="badge" style=${{ background: 'white', color }}>${t('courses.newBadge', news)}</span>` : null}
        </div>
      </div>
      <div class="course-body">
        <div class="course-name" dir="auto">${courseName(c)}</div>
        ${c.progress !== null && html`<div><div class="row small muted"><span class="grow">${t('courses.progress')}</span><span>${fmtPercent(c.progress)}</span></div><div class="progress" style=${{ '--c': color }}><div style=${{ width: c.progress + '%' }}></div></div></div>`}
        <div class="row small muted wrap" style=${{ marginTop: 'auto' }}>
          <span class="row"><${Icon} name="files" cls="sm" /> ${t('courses.files', ctx.fileCount(c.id))}</span>
          ${c.courseGrade && html`<span class="row"><${Icon} name="award" cls="sm" /> <bdi>${c.courseGrade}</bdi></span>`}
        </div>
        ${next && html`<div class=${'small countdown row ' + cd.cls}><${Icon} name="clock" cls="sm" /> <span class="ellipsis"><bdi>${next.name}</bdi></span> <span class="nowrap">${cd.text}</span></div>`}
      </div>
    </div>`;
}

// ===========================================================================
// Vue d'un cours
// ===========================================================================
const isModuleFile = (m) => m.modname === 'resource' && m.files.length === 1; // une activité « fichier » = un seul fichier : on l'ouvre directement

function ModuleRow({ m, ctx, counts, kept: name }) {
  const info = modInfo(m.modname);
  const isNew = counts.newModules.has(m.id);
  const file = isModuleFile(m) ? m.files[0] : null;
  const link = m.modname === 'url' && m.files[0] ? m.files[0].url : null;
  const used = () => ctx.markModuleRead(m.id);
  const inMoodle = m.url ? () => { used(); ctx.openInMoodle(m.url); } : null;
  const open = file ? () => { used(); ctx.openFile(file); } : link ? () => { used(); ctx.openLink(link); } : inMoodle;
  const files = file || link ? [] : m.files;
  return html`
    <div class=${'module' + (isNew ? ' is-new' : '')} id=${'mod-' + m.id}>
      <div class=${'mod-icon' + (open ? ' clickable' : '')} onClick=${open} style=${{ background: `color-mix(in srgb, ${info.color} 15%, transparent)`, color: info.color }}><${Icon} name=${info.icon} /></div>
      <div class="grow">
        <div class="module-head">
          <div class="row wrap">
            <span class=${'module-name' + (open ? '' : ' plain')} dir="auto" ...${open ? press(open) : {}}>${m.name}</span>
            ${isNew && html`<span class="pill new">${t('common.new')}</span>`}
            ${!m.visible && html`<span class="pill"><${Icon} name="lock" cls="sm" /> ${t('module.restricted')}</span>`}
            ${m.completion === 1 || m.completion === 2 ? html`<span class="pill ok"><${Icon} name="check" cls="sm" /> ${t('module.done')}</span>` : null}
          </div>
          <div class="faint small">
            <${Meta} items=${[
              info.label,
              file && extOf(file.name).toUpperCase(),
              file && fmtSize(file.size),
              m.modname === 'folder' && t('courses.files', m.files.length),
              link && prettyUrl(link).split(/[/?]/)[0],
              ...m.dates.map((d) => html`<span style=${{ display: 'inline-block' }}><bdi>${d.label}</bdi> : <bdi>${fmtDate(d.time, { day: 'numeric', month: 'short' })} ${fmtTime(d.time)}</bdi></span>`),
            ]} />
          </div>
        </div>
        ${(m.description || m.links) && html`<${RichText} text=${m.description} links=${m.links} ctx=${ctx} cls="align muted small" />`}
        ${m.images && html`<${FileList} files=${m.images} ctx=${ctx} />`}
        ${m.availability && html`<div class="small align warn-text" dir="auto">${m.availability}</div>`}
        ${files.length > 0 && html`<${FileList} files=${files} ctx=${ctx} isNew=${(f) => counts.newFiles.has(`${m.id}:${f.path}`)} onUse=${used} kept=${`${name}:all:${m.id}`} />`}
      </div>
      <div class="row">
        ${CAN_BULK && files.length > 1 && html`<button class="btn sm ghost icon-only" title=${t('common.downloadAll')} onClick=${() => { used(); ctx.saveMany(files.map((f) => [f]), m.name); }}><${Icon} name="download" cls="sm" /></button>`}
        ${file && html`<button class="btn sm ghost icon-only" title=${t('common.saveAs')} onClick=${() => { used(); ctx.saveFile(file); }}><${Icon} name="download" cls="sm" /></button>`}
        ${inMoodle && html`<button class="btn sm ghost icon-only" title=${t('common.openInMoodle')} onClick=${inMoodle}><${Icon} name="external" cls="sm" /></button>`}
      </div>
    </div>`;
}

/** Texte (consignes, lien de visioconférence…) placé par l'enseignant entre deux activités. */
const SectionText = ({ l, ctx }) => html`
  <div class="module module-text" id=${'mod-' + l.id}>
    <div class="grow">
      ${(l.text || l.links) && html`<${RichText} text=${l.text} links=${l.links} ctx=${ctx} cls="align small" />`}
      ${l.images && html`<${FileList} files=${l.images} ctx=${ctx} />`}
    </div>
  </div>`;

/** Une section sans rien à montrer n'est pas affichée. */
const hasContent = (s) => !!(s.modules.length || s.summary || s.links || s.images || s.labels || s.availability);

/** Tous les fichiers des cours : [{ f, m, s, course, text }] */
function collectFiles(courses) {
  const rows = [];
  for (const course of courses) for (const s of course.sections) for (const m of s.modules) for (const f of m.files) {
    if (!isLink(f)) rows.push({ f, m, s, course, text: normalize(`${f.name} ${m.name} ${course.fullname}`) });
  }
  return rows;
}
const searchFiles = (rows, q) => { const words = normalize(q).split(' ').filter(Boolean); return words.length ? rows.filter((r) => words.every((w) => r.text.includes(w))) : rows; };

const SORTS = {
  name: (a, b) => compareText(a.f.name, b.f.name),
  course: (a, b) => compareText(courseName(a.course), courseName(b.course)),
  size: (a, b) => a.f.size - b.f.size,
  time: (a, b) => a.f.time - b.f.time,
};
const FILES_PAGE = 100;

/**
 * Fichiers en tableau. Dans une fenêtre étroite il ne reste que le nom : le reste s'écrit dessous (classes wide-only et
 * narrow-only), et les boutons de tri des colonnes cachées se rangent à côté de « Nom ».
 */
function FilesTable({ rows, ctx, counts, showCourse, kept: name }) {
  const [sort, setSort] = useKept(name + ':sort', { key: 'time', dir: -1 });
  const [limit, setLimit] = useKept(name + ':limit', FILES_PAGE);
  const sorted = useMemo(() => [...rows].sort((a, b) => SORTS[sort.key](a, b) * sort.dir || compareText(a.f.name, b.f.name)), [rows, sort]);
  if (!rows.length) return html`<${Empty} icon="files" title=${t('files.none')} text=${t('files.noneText')} />`;
  const columns = ['name', showCourse && 'course', 'size', 'time'].filter(Boolean);
  const sortButton = (k) => {
    const active = sort.key === k;
    const dir = active ? -sort.dir : k === 'name' || k === 'course' ? 1 : -1;
    return html`<button onClick=${() => { setSort({ key: k, dir }); setLimit(FILES_PAGE); }}>${t('files.' + k)}${active ? (sort.dir > 0 ? ' ↑' : ' ↓') : ''}</button>`;
  };
  return html`
    <div class="card files-card">
      <table class="files-table">
        <thead><tr>
          ${columns.map((k) => html`
            <th class=${'c-' + k} aria-sort=${sort.key === k ? (sort.dir > 0 ? 'ascending' : 'descending') : undefined}>
              ${sortButton(k)}${k === 'name' && html`<span class="narrow-only">${columns.slice(1).map(sortButton)}</span>`}
            </th>`)}
          <th class="c-actions"></th>
        </tr></thead>
        <tbody>
          ${sorted.slice(0, limit).map(({ f, m, s, course }) => {
            const isNew = counts.newFiles.has(`${m.id}:${f.path}`);
            const open = () => { ctx.markModuleRead(m.id); ctx.openFile(f); };
            const place = [m.modname === 'resource' ? s.name : m.name, subfolder(f)].filter(Boolean).join(' › ');
            const size = fmtSize(f.size);
            const time = f.time ? fmtDate(f.time) : '';
            return html`
              <tr key=${`${m.id}:${f.path}`} onClick=${pressRow(open)}>
                <td>
                  <div class="row">
                    <${FileIcon} f=${f} small />
                    <div class="grow">
                      <div class="row">
                        <div class="file-name" title=${f.name} ...${press(open)}><${FileName} name=${f.name} /></div>
                        ${isNew && html`<span class="pill new">${t('common.new')}</span>`}
                      </div>
                      <div class="faint small ellipsis wide-only" dir="auto" title=${`${s.name} › ${m.name}`}>${place}</div>
                      <div class="faint small ellipsis narrow-only"><${Meta} items=${[showCourse ? courseTag(course) : place, size, time]} /></div>
                    </div>
                  </div>
                </td>
                ${showCourse && html`<td class="c-course"><${CoursePill} course=${course} ctx=${ctx} /></td>`}
                <td class="c-size small muted nowrap"><bdi>${size}</bdi></td>
                <td class="c-time small muted nowrap">${time}</td>
                <td class="c-actions">
                  <button class="btn ghost sm icon-only" title=${t('common.open')} onClick=${open}><${Icon} name="eye" cls="sm" /></button>
                  <button class="btn ghost sm icon-only" title=${t('common.saveAs')} onClick=${() => { ctx.markModuleRead(m.id); ctx.saveFile(f); }}><${Icon} name="download" cls="sm" /></button>
                </td>
              </tr>`;
          })}
        </tbody>
      </table>
    </div>
    ${sorted.length > limit && html`<${More} left=${sorted.length - limit} onMore=${() => setLimit(limit + 2 * FILES_PAGE)} />`}`;
}

/** Partie d'un cours sans rien à montrer : vraiment vide, ou pas reçue de Moodle ('C' contenu, 'A' annonces, 'G' notes). */
function EmptyPart({ course, part, icon, title, text }) {
  const missing = course.missing?.includes(part);
  return html`<${Empty} icon=${missing ? 'alert' : icon} title=${missing ? t('course.missing') : title} text=${missing ? t('course.missingText') : text} />`;
}

function CourseView({ course, ctx, state, route, counts }) {
  const key = `course:${course.id}`;
  const [collapsed, setCollapsed] = useKept(key + ':collapsed', new Set());
  const [q, setQ] = useKept(key + ':q', '');
  const tab = route.tab || 'content';

  // Nouveauté touchée dans le fil, ou résultat de recherche : on déplie sa section, on y va et on la montre
  useEffect(() => {
    const target = route.highlight; // numéro d'une activité ou d'un texte, « s12 » pour une section
    if (!target) return undefined;
    const section = course.sections.find((s) => target === 's' + s.id || [...s.modules, ...(s.labels || [])].some((x) => x.id === target));
    if (!section) { ctx.toast(t('course.gone')); return undefined; }
    if (collapsed.has(section.id)) setCollapsed(new Set([...collapsed].filter((id) => id !== section.id)));
    const timer = setTimeout(() => {
      const el = document.getElementById('mod-' + target);
      if (!el) return;
      el.scrollIntoView({ behavior: 'smooth', block: el.offsetHeight > window.innerHeight / 2 ? 'start' : 'center' });
      el.animate([{ boxShadow: 'inset 0 0 0 2px var(--accent)' }, { boxShadow: 'inset 0 0 0 2px transparent' }], { duration: 2200 });
    }, 80);
    return () => clearTimeout(timer);
  }, [route.highlight, route.n]);

  const color = ctx.color(course.id);
  const code = courseCode(course);
  const files = useMemo(() => collectFiles([course]), [course]);
  const rows = useMemo(() => searchFiles(files, q), [files, q]);
  const sections = course.sections.filter(hasContent);
  const texts = (s, after) => (s.labels || []).filter((l) => l.after === after).map((l) => html`<${SectionText} key=${'l' + l.id} l=${l} ctx=${ctx} />`);
  const deadlines = (state.data.deadlines || []).filter((d) => d.courseId === course.id && d.time > nowS() - 2 * DAY).sort((a, b) => a.time - b.time);
  const toggle = (id) => { const next = new Set(collapsed); if (!next.delete(id)) next.add(id); setCollapsed(next); };
  const tabs = [
    ['content', t('course.tab.content'), 'layers', 0, course.sections.some((s) => s.modules.some((m) => counts.newModules.has(m.id)))],
    ['files', t('course.tab.files'), 'files', files.length, files.some(({ f, m }) => counts.newFiles.has(`${m.id}:${f.path}`))],
    ['announcements', t('course.tab.announcements'), 'megaphone', course.announcements.length, course.announcements.some((a) => counts.newAnnouncements.has(a.id))],
    ['grades', t('course.tab.grades'), 'award', course.grades.length, course.grades.some((g) => counts.newGrades.has(`${course.id}:${g.id}`))],
  ];

  return html`
    <div class="content-inner">
      <div class="course-hero" style=${{ background: cover(color) }}>
        <div class="cover-pattern"></div>
        <div class="row" style=${{ position: 'relative' }}>
          ${code && html`<span class="course-code">${code}</span>`}
          <span class="grow"></span>
          <button class=${'btn sm on-cover follow-btn' + (ctx.follows(course.id) ? ' on' : '')} aria-pressed=${ctx.follows(course.id)} title=${t('follow.text')} onClick=${() => ctx.setFollow(course.id, !ctx.follows(course.id))}><${Icon} name=${ctx.follows(course.id) ? 'check' : 'bell'} cls="sm" /> ${t(ctx.follows(course.id) ? 'follow.on' : 'follow.follow')}</button>
          <button class="btn sm on-cover" onClick=${() => ctx.openInMoodle(`${state.data.site.url}/course/view.php?id=${course.id}`)}><${Icon} name="external" cls="sm" /> ${t('common.openInMoodle')}</button>
        </div>
        <h2 dir="auto">${courseName(course)}</h2>
        <div class="hero-meta">
          <span>${t('course.activities', sum(course.sections, (s) => s.modules.length))}</span>
          <span>${t('courses.files', files.length)}</span>
          ${course.progress !== null && html`<span>${t('course.progress', fmtPercent(course.progress))}</span>`}
          ${course.courseGrade && html`<span>${t('course.total', isolate(course.courseGrade))}</span>`}
          ${counts.byCourse[course.id] ? html`<span><b>${t('course.news', counts.byCourse[course.id])}</b></span>` : null}
        </div>
      </div>

      ${deadlines.length > 0 && html`<div class="deadline-strip" style=${{ marginBottom: '18px' }}>${deadlines.map((d) => html`<${DeadlineCard} key=${d.id} d=${d} ctx=${ctx} />`)}</div>`}

      <div class="tabs" role="tablist">
        ${tabs.map(([k, l, i, n, fresh]) => html`<button role="tab" aria-selected=${tab === k} class=${'tab' + (tab === k ? ' active' : '')} onClick=${() => ctx.replace({ view: 'course', courseId: course.id, tab: k })}><${Icon} name=${i} cls="sm" /> ${l} ${n ? html`<span class="badge soft">${n}</span>` : null}${fresh && html`<span class="dot new" title=${t('common.new')}></span>`}</button>`)}
      </div>

      ${tab === 'content' && (sections.length ? html`
        <div class="toolbar">
          <button class="btn sm" onClick=${() => setCollapsed(new Set())}>${t('course.expandAll')}</button>
          <button class="btn sm" onClick=${() => setCollapsed(new Set(sections.map((s) => s.id)))}>${t('course.collapseAll')}</button>
        </div>
        ${sections.map((s) => {
          const open = !collapsed.has(s.id);
          const fresh = s.modules.filter((m) => counts.newModules.has(m.id)).length;
          return html`
            <div class="card section-card" key=${s.id} id=${'mod-s' + s.id}>
              <div class="section-head" aria-expanded=${open} ...${press(() => toggle(s.id))}>
                <${Icon} name="chevron" cls=${'sm chev' + (open ? ' open' : '')} />
                <h3 class="grow" dir="auto">${s.name}</h3>
                ${fresh ? html`<span class="pill new">${t('course.newInSection', fresh)}</span>` : null}
                <span class="faint small nowrap">${t('course.items', s.modules.length)}</span>
              </div>
              ${open && (s.summary || s.links || s.images || s.availability) && html`
                <div class="section-summary">
                  ${(s.summary || s.links) && html`<${RichText} text=${s.summary} links=${s.links} ctx=${ctx} cls="align muted small" />`}
                  ${s.images && html`<${FileList} files=${s.images} ctx=${ctx} />`}
                  ${s.availability && html`<div class="small align warn-text" dir="auto">${s.availability}</div>`}
                </div>`}
              ${open && texts(s, null)}
              ${open && s.modules.map((m) => [html`<${ModuleRow} key=${m.id} m=${m} ctx=${ctx} counts=${counts} kept=${key} />`, texts(s, m.id)])}
            </div>`;
        })}` : html`<${EmptyPart} course=${course} part="C" icon="layers" title=${t('course.empty')} text=${t('course.emptyText')} />`)}

      ${tab === 'files' && html`
        <div class="toolbar filters">
          <input class="input" type="search" placeholder=${t('course.filterFiles')} value=${q} onInput=${(e) => setQ(e.target.value)} />
          <span class="grow"></span>
          ${CAN_BULK && html`<button class="btn sm" onClick=${() => ctx.saveMany(rows.map((r) => [r.f, r.m]), courseName(course))} disabled=${!rows.length}><${Icon} name="download" cls="sm" /> ${t('course.downloadAll', rows.length)}</button>`}
        </div>
        <${FilesTable} rows=${rows} ctx=${ctx} counts=${counts} kept=${key} />`}

      ${tab === 'announcements' && (course.announcements.length
        ? course.announcements.map((a) => html`
            <div key=${a.id} class="card feed-item clickable" style=${{ '--c': color }} ...${press(() => ctx.showAnnouncement(course.id, a.id))}>
              <div class="feed-icon"><${Icon} name="megaphone" /></div>
              <div class="grow">
                <div class="feed-head"><b class="feed-verb"><bdi>${a.author}</bdi></b>${counts.newAnnouncements.has(a.id) && html`<span class="pill new">${t('common.new')}</span>`}<span class="faint nowrap">${fmtRelative(a.time)}</span></div>
                <h3 class="feed-title" dir="auto">${a.subject}</h3>
                ${a.message && html`<p class="feed-text" dir="auto">${preview(a.message)}</p>`}
                ${a.attachments?.length > 0 && html`<div class="row small muted" style=${{ marginTop: '6px' }}><${Icon} name="files" cls="sm" /> ${t('courses.files', a.attachments.length)}</div>`}
              </div>
            </div>`).concat((course.fullForums || []).map((id) => html`
            <button key=${`forum${id}`} class="btn" onClick=${() => ctx.openInMoodle(`${ctx.siteUrl}/mod/forum/view.php?f=${id}`)}><${Icon} name="external" cls="sm" /> ${t('course.olderNews')}</button>`))
        : html`<${EmptyPart} course=${course} part="A" icon="megaphone" title=${t('course.noAnnouncements')} text=${t('course.noAnnouncementsText')} />`)}

      ${tab === 'grades' && html`<${CourseGrades} course=${course} ctx=${ctx} counts=${counts} />`}
    </div>`;
}

/** Notes d'un cours : tout y est écrit, elles comptent donc comme lues (« Nouveau » reste affiché le temps de la visite). */
function CourseGrades({ course, ctx, counts }) {
  const fresh = useRef(new Set());
  counts.newGrades.forEach((k) => fresh.current.add(k));
  useEffect(() => ctx.markGradesRead(course.id), [counts.newGrades]);
  return html`<${GradesList} course=${course} ctx=${ctx} fresh=${fresh.current} />`;
}

/** Le commentaire est donné sans ses liens, et la copie corrigée n'est que sur Moodle : un bouton mène à l'activité. */
function GradesList({ course, ctx, fresh }) {
  const url = new Map(course.sections.flatMap((s) => s.modules).map((m) => [m.id, m.url]));
  if (!course.grades.length) return html`<${EmptyPart} course=${course} part="G" icon="award" title=${t('grades.none')} text=${t('grades.noneText')} />`;
  return html`
    <div class="card">
      ${course.grades.map((g) => html`
        <div class="grade-row" key=${g.id}>
          <div class="mod-icon" style=${{ background: 'var(--ok-soft)', color: 'var(--ok)' }}><${Icon} name="award" /></div>
          <div class="grow">
            <div class="row"><div class="deadline-name" dir="auto">${g.name}</div>${fresh.has(`${course.id}:${g.id}`) && html`<span class="pill new">${t('common.new')}</span>`}</div>
            <div class="faint small"><${Meta} items=${[g.time ? t('grades.graded', fmtRelative(g.time)) : '', g.percentage && g.percentage !== '-' ? g.percentage.replace(/\s+%/, '\u00a0%') : '']} /></div>
            ${g.feedback && html`<div class="muted small feedback align" dir="auto">💬 ${preview(g.feedback)}</div>`}
          </div>
          ${g.grade && html`<div class="nowrap"><${Grade} grade=${g.grade} max=${g.max} /></div>`}
          ${url.get(g.moduleId) && html`<button class="btn sm ghost icon-only" title=${t('common.openInMoodle')} onClick=${() => ctx.openInMoodle(url.get(g.moduleId))}><${Icon} name="external" cls="sm" /></button>`}
        </div>`)}
    </div>`;
}

// ===========================================================================
// Vue « Tous les fichiers » et « Notes »
// ===========================================================================
function FilesView({ ctx, counts }) {
  const [q, setQ] = useKept('files:q', '');
  const [courseId, setCourseId] = useKept('files:course', '');
  const [kind, setKind] = useKept('files:kind', '');
  const all = useMemo(() => collectFiles(ctx.courses), [ctx.courses]);
  const rows = useMemo(() => searchFiles(all, q).filter((r) => (!courseId || r.course.id === Number(courseId)) && (!kind || fileKind(extOf(r.f.name))[0] === kind)), [all, q, courseId, kind]);
  return html`
    <div class="content-inner">
      <div class="toolbar filters">
        <input class="input" type="search" placeholder=${t('files.search')} value=${q} onInput=${(e) => setQ(e.target.value)} />
        <select class="input" value=${courseId} onChange=${(e) => setCourseId(e.target.value)}>
          <option value="">${t('files.allCourses')}</option>
          ${ctx.courses.filter((c) => ctx.fileCount(c.id)).map((c) => html`<option value=${c.id}>${courseName(c)}</option>`)}
        </select>
        <select class="input" value=${kind} onChange=${(e) => setKind(e.target.value)}>
          <option value="">${t('files.allTypes')}</option>
          <option value="pdf">PDF</option>
          ${['office', 'media', 'archive', 'code'].map((k) => html`<option value=${k}>${t('files.type.' + k)}</option>`)}
        </select>
        <span class="grow"></span>
        <span class="faint small nowrap">${t('courses.files', rows.length)}</span>
      </div>
      <${FilesTable} rows=${rows} ctx=${ctx} counts=${counts} showCourse kept="files" />
    </div>`;
}

function GradesView({ ctx, counts }) {
  // Les cours qui ont reçu une note le plus récemment d'abord
  const last = (c) => c.grades.reduce((max, g) => Math.max(max, g.time || 0), 0);
  const courses = ctx.courses.filter((c) => c.grades.length || c.courseGrade).sort((a, b) => last(b) - last(a));
  if (!courses.length) return html`<div class="content-inner"><${Empty} icon="award" title=${t('grades.empty')} text=${t('grades.emptyText')} /></div>`;
  return html`
    <div class="content-inner">
      ${courses.map((c) => html`
        <div key=${c.id}>
          <div class="section-title clickable" ...${press(() => ctx.go({ view: 'course', courseId: c.id, tab: 'grades' }))}>
            <span class="dot" style=${{ background: ctx.color(c.id) }}></span><h2 class="clamp" dir="auto" title=${c.fullname}>${courseName(c)}</h2>
            ${c.courseGrade && html`<span class="pill" style=${{ marginInlineStart: 'auto' }}>${t('grades.total', isolate(c.courseGrade))}</span>`}
          </div>
          ${c.grades.length > 0 && html`<${GradesList} course=${c} ctx=${ctx} fresh=${counts.newGrades} />`}
        </div>`)}
    </div>`;
}

// ===========================================================================
// Recherche (Ctrl/Cmd + K)
// ===========================================================================
const SEARCH_GROUPS = [['courses', 12], ['activities', 25], ['sections', 10], ['files', 40], ['announcements', 15]]; // et nombre de résultats affichés

const linkTexts = (x) => (x.links || []).map((l) => l.text).join(' ');

function buildIndex(ctx) {
  const out = [];
  const add = (group, r, text) => out.push({ group, ...r, name: normalize(r.label), text: normalize(text) });
  for (const c of ctx.courses) {
    const tag = courseTag(c);
    const color = ctx.color(c.id);
    add('courses', { icon: 'book', color, label: courseName(c), sub: [courseCode(c)], run: (x) => x.go({ view: 'course', courseId: c.id }) }, `${c.fullname} ${c.shortname}`);
    const show = (highlight) => (x) => x.go({ view: 'course', courseId: c.id, highlight });
    for (const s of c.sections.filter(hasContent)) {
      add('sections', { icon: 'layers', color, label: s.name, sub: [tag], run: show('s' + s.id) }, `${s.name} ${s.summary} ${linkTexts(s)} ${c.fullname}`);
      for (const l of s.labels || []) {
        const words = l.text || linkTexts(l);
        if (words) add('sections', { icon: 'layers', color, label: words.replace(/\s+/g, ' ').slice(0, 160), sub: [tag, s.name], run: show(l.id) }, `${words} ${linkTexts(l)} ${c.fullname}`);
      }
      for (const m of s.modules) {
        const info = modInfo(m.modname);
        add('activities', { icon: info.icon, color: info.color, label: m.name, sub: [tag, s.name], run: show(m.id) }, `${m.name} ${m.description} ${linkTexts(m)} ${c.fullname}`);
        for (const f of m.files) {
          if (isLink(f)) continue;
          add('files', { file: f, label: f.name, sub: [tag, m.name, subfolder(f)], run: (x) => { x.markModuleRead(m.id); x.openFile(f); } }, `${f.name} ${m.name} ${c.fullname}`);
        }
      }
    }
    for (const a of c.announcements) add('announcements', { icon: 'megaphone', color, label: a.subject, sub: [tag, a.author], run: (x) => x.showAnnouncement(c.id, a.id) }, `${a.subject} ${a.author} ${a.message}`);
  }
  return out;
}

/** Résultats par catégorie ; dans chacune, ceux dont le NOM correspond passent avant ceux trouvés dans le texte. */
function search(index, q) {
  const words = normalize(q).split(' ').filter(Boolean);
  if (!words.length) return index.filter((r) => r.group === 'courses');
  const query = words.join(' ');
  const rank = (r) => (r.name.startsWith(query) ? 0 : r.name.includes(query) ? 1 : words.every((w) => r.name.includes(w)) ? 2 : 3);
  return SEARCH_GROUPS.flatMap(([group, max]) => index
    .filter((r) => r.group === group && words.every((w) => r.text.includes(w)))
    .map((r) => [rank(r), r]).sort((a, b) => a[0] - b[0]).slice(0, max).map(([, r]) => r));
}

function Palette({ ctx, onClose }) {
  const [q, setQ] = useState('');
  const [sel, setSel] = useState(0);
  const input = useRef(null);
  const list = useRef(null);
  useLayoutEffect(() => input.current.focus(), []); // tout de suite : le clavier du téléphone ne s'ouvre que pendant l'appui
  const index = useMemo(() => buildIndex(ctx), [ctx.courses]);
  const results = useMemo(() => search(index, q), [index, q]);
  const run = (r) => { onClose(); r.run(ctx); };
  const move = (step) => {
    const next = Math.max(0, Math.min(sel + step, results.length - 1));
    setSel(next);
    list.current.querySelectorAll('.result')[next]?.scrollIntoView({ block: 'nearest' });
  };
  const onKey = (e) => {
    if (e.isComposing) return;
    if (e.key === 'ArrowDown') { e.preventDefault(); move(1); }
    if (e.key === 'ArrowUp') { e.preventDefault(); move(-1); }
    if (e.key === 'Enter' && results[sel]) { e.preventDefault(); run(results[sel]); }
  };
  return html`
    <${Overlay} onClose=${onClose}>
      <div class="card palette">
        <div class="palette-input"><${Icon} name="search" />
          <input ref=${input} autofocus autocomplete="off" spellcheck=${false} enterkeyhint="search" placeholder=${t('search.placeholder')} value=${q} onInput=${(e) => { setQ(e.target.value); setSel(0); list.current.scrollTop = 0; }} onKeyDown=${onKey} />
          <kbd>${t('search.esc')}</kbd><span class="mobile-only"><${CloseButton} onClose=${onClose} /></span>
        </div>
        <div class="palette-results" ref=${list}>
          ${results.length === 0 && html`<div class="empty small">${t('search.none', isolate(q))}</div>`}
          ${results.map((r, i) => html`
            ${(!i || results[i - 1].group !== r.group) && html`<div class="result-group">${t('search.' + r.group)}</div>`}
            <div class=${'result' + (i === sel ? ' sel' : '')} onMouseMove=${() => { if (i !== sel) setSel(i); }} onClick=${() => run(r)}>
              ${r.file ? html`<${FileIcon} f=${r.file} small />` : html`<div class="mod-icon small-ext" style=${{ background: `color-mix(in srgb, ${r.color} 15%, transparent)`, color: r.color }}><${Icon} name=${r.icon} cls="sm" /></div>`}
              <div class="grow"><div class="result-name">${r.file ? html`<${FileName} name=${r.label} />` : html`<div class="clamp" dir="auto">${r.label}</div>`}</div><div class="faint small ellipsis"><${Meta} items=${r.sub} /></div></div>
            </div>`)}
        </div>
      </div>
    <//>`;
}

// ===========================================================================
// Réglages & annonce
// ===========================================================================
const Setting = ({ title, text, wrap, children }) => html`
  <div class=${'setting' + (wrap ? ' wrap' : '')}>
    <div class="grow"><div style=${{ fontWeight: 600 }}>${title}</div>${text && html`<div class="faint small">${text}</div>`}</div>
    ${children}
  </div>`;

function SettingsModal({ state, ctx, onClose }) {
  const s = state.settings;
  const set = ctx.setSettings;
  const where = IS_NATIVE ? 'native' : IS_EXT ? 'ext' : IS_WEB ? 'web' : 'app';
  const permission = state.notifPermission; // web-app seulement
  return html`
    <${Overlay} onClose=${onClose}>
      <div class="card modal">
        <div class="row"><h2 class="grow">${t('set.title')}</h2><${CloseButton} onClose=${onClose} /></div>
        <p class="muted small" style=${{ marginTop: 0 }}><bdi>${state.account?.siteName}</bdi> — <bdi dir="ltr">${state.account?.siteUrl}</bdi></p>
        <${Setting} title=${t('common.language')}><${LangSwitch} onLang=${(lang) => set({ lang })} /><//>
        ${IS_DESKTOP && !state.demo && html`
          <${Setting} title=${t('set.phone')} text=${t('set.phoneText')}><button class="btn primary" onClick=${ctx.openPairing}>${t('set.phoneButton')}</button><//>`}
        ${IS_WEB && !state.demo && html`
          <${Setting} wrap title=${t('set.link')} text=${t('set.linkText')}><button class="btn" onClick=${ctx.copyMyLink}><${Icon} name="link" cls="sm" /> ${t('set.linkCopy')}</button><//>`}
        <${Setting} wrap title=${t('set.autoSync')} text=${t('set.autoSync.' + (IS_NATIVE ? 'web' : where))}>
          <select class="input" value=${s.autoSyncMinutes} onChange=${(e) => set({ autoSyncMinutes: Number(e.target.value) })}>
            ${[0, 15, 30, 60, 180].map((m) => html`<option value=${m}>${t(m ? 'set.sync.' + m : 'set.sync.off')}</option>`)}
          </select>
        <//>
        <${Setting} title=${t('set.notifications')} text=${t('set.notif.' + where)}><${Switch} on=${s.notifications} label=${t('set.notifications')} onChange=${(on) => { set({ notifications: on }); if (on && permission === 'default') ctx.allowNotifications(); }} /><//>
        ${s.notifications && html`
          <div class="notify-options">
            ${[
              ['notifyContent', 'folder', 'set.notif.content'],
              ['notifyAnnouncements', 'megaphone', 'set.notif.announcements'],
              ['notifyGrades', 'award', 'set.notif.grades'],
              ['notifyReminders', 'clock', 'set.notif.reminders'],
            ].map(([key, icon, label]) => html`
              <label class="notify-option">
                <${Icon} name=${icon} cls="sm" /><span class="grow">${t(label)}</span>
                <${Switch} on=${s[key] !== false} onChange=${(v) => set({ [key]: v })} />
              </label>`)}
            ${permission === 'default' && html`<button class="btn primary sm" onClick=${ctx.allowNotifications}><${Icon} name="bell" cls="sm" /> ${t('set.notif.allow')}</button>`}
            ${(permission === 'denied' || permission === 'unsupported') && html`<p class="small warn-text" style=${{ margin: '8px 0 0' }}>${t(permission === 'denied' ? 'set.notif.blocked' : 'set.notif.unsupported')}</p>`}
            ${(IS_NATIVE || IS_EXT || permission === 'granted') && html`<button class="btn sm" style=${{ marginTop: '8px' }} onClick=${ctx.testNotification}><${Icon} name="bell" cls="sm" /> ${t('set.notif.test')}</button>`}
            ${IS_NATIVE && html`<p class="faint small" style=${{ margin: '8px 0 0' }}>${t('set.notif.battery')}</p>`}
          </div>`}
        ${state.data && html`
          <${Setting} wrap title=${t('follow.title')} text=${t('follow.count', ctx.courses.filter((c) => ctx.follows(c.id)).length, ctx.courses.length)}><button class="btn" onClick=${ctx.openFollow}><${Icon} name="bell" cls="sm" /> ${t('follow.choose')}</button><//>`}
        <${Setting} title=${t('set.theme')}>
          <select class="input" value=${s.theme} onChange=${(e) => set({ theme: e.target.value })}>
            ${['system', 'light', 'dark'].map((k) => html`<option value=${k}>${t('set.theme.' + k)}</option>`)}
          </select>
        <//>
        ${!state.demo && html`
          <${Setting} wrap title=${t('set.mcp')} text=${t('set.mcpText')}><button class="btn" onClick=${ctx.copyToken}><${Icon} name="lock" cls="sm" /> ${t('set.mcpCopy')}</button><//>`}
        ${IS_DESKTOP && !state.demo && html`
          <${Setting} wrap title=${t('set.webAppUrl')} text=${t('set.webAppUrlText')}><input class="input" dir="ltr" value=${s.webAppUrl} onChange=${(e) => set({ webAppUrl: e.target.value.trim() })} /><//>`}
        <${Setting} wrap title=${t('set.account')} text=${t('set.account.' + where)}>
          <button class="btn" onClick=${() => ctx.logout(false)}><${Icon} name="logout" cls="sm flip-rtl" /> ${t('set.logout')}</button>
          ${IS_DESKTOP && html`<button class="btn" style=${{ color: 'var(--danger-text)' }} onClick=${() => ctx.logout(true)}>${t('set.forget')}</button>`}
        <//>
        <p class="faint small" style=${{ marginBottom: 0 }}>Moodle+ v${state.version}</p>
      </div>
    <//>`;
}

/** Cours suivis : les autres ne donnent ni notification, ni rappel, ni nouveauté dans le fil. */
function FollowModal({ ctx, onClose }) {
  const [q, setQ] = useState('');
  // L'ordre reste celui de l'ouverture : un cours qu'on ne suit plus ne doit pas sauter en bas de la liste pendant qu'on choisit
  const [order] = useState(() => new Map(ctx.courses.map((c, i) => [c.id, i])));
  const words = normalize(q).split(' ');
  const list = [...ctx.courses].sort((a, b) => (order.get(a.id) ?? 1e9) - (order.get(b.id) ?? 1e9)).filter((c) => { const name = normalize(`${c.fullname} ${c.shortname}`); return words.every((w) => name.includes(w)); });
  const ids = list.map((c) => c.id);
  return html`
    <${Overlay} onClose=${onClose}>
      <div class="card modal">
        <div class="row"><h2 class="grow">${t('follow.title')}</h2><${CloseButton} onClose=${onClose} /></div>
        <p class="muted small" style=${{ marginTop: 0 }}>${t('follow.text')}</p>
        <div class="toolbar filters">
          <input class="input" type="search" placeholder=${t('courses.filter')} value=${q} onInput=${(e) => setQ(e.target.value)} />
          <button class="btn sm" onClick=${() => ctx.setFollow(ids, true)}>${t('follow.all')}</button>
          <button class="btn sm" onClick=${() => ctx.setFollow(ids, false)}>${t('follow.none')}</button>
        </div>
        <div class="faint small">${t('follow.count', ctx.courses.filter((c) => ctx.follows(c.id)).length, ctx.courses.length)}</div>
        <div class="follow-list">
          ${list.map((c) => html`
            <label key=${c.id} class="notify-option">
              <span class="dot" style=${{ background: ctx.color(c.id) }}></span><span class="grow clamp" dir="auto" title=${c.fullname}>${courseName(c)}</span>
              <${Switch} on=${ctx.follows(c.id)} label=${courseName(c)} onChange=${(on) => ctx.setFollow(c.id, on)} />
            </label>`)}
        </div>
      </div>
    <//>`;
}

function AnnouncementModal({ ctx, courseId, id, item, onClose }) {
  const course = ctx.course(courseId);
  const full = course?.announcements.find((x) => x.id === id);
  // Trop ancienne (ou supprimée) pour être encore dans la liste du cours : on montre ce que le fil en a gardé
  const a = full || { subject: item?.title || t('feed.announcement', ''), message: item?.text || '', author: item?.author, time: item?.time, attachments: [] };
  const url = `${ctx.siteUrl}/mod/forum/discuss.php?d=${id}`;
  return html`
    <${Overlay} onClose=${onClose}>
      <div class="card modal wide">
        <div class="row"><${CoursePill} course=${course} ctx=${ctx} /><span class="grow"></span><${CloseButton} onClose=${onClose} /></div>
        <h2 dir="auto" style=${{ marginTop: '12px' }}>${a.subject}</h2>
        <div class="muted small"><${Meta} items=${[a.author, a.time && t('ann.date', fmtDate(a.time, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }), fmtTime(a.time))]} /></div>
        ${!full && html`<p class="small warn-text">${t('ann.partial')}</p>`}
        <${RichText} text=${a.message} links=${a.links} ctx=${ctx} cls="announcement-body" />
        ${full && !a.message && !a.attachments.length && !a.links?.length && html`<p class="muted">${t('ann.empty')}</p>`}
        ${a.attachments.length > 0 && html`<${FileList} files=${a.attachments} ctx=${ctx} max=${20} />`}
        <button class="btn sm" style=${{ marginTop: '16px' }} onClick=${() => ctx.openInMoodle(url)}><${Icon} name="external" cls="sm" /> ${t('common.openInMoodle')}</button>
      </div>
    <//>`;
}

// ===========================================================================
// Application
// ===========================================================================
const TITLES = { feed: 'nav.feed', deadlines: 'nav.deadlines', courses: 'nav.courses', files: 'nav.files', grades: 'nav.grades' };
const VIEWS = { feed: FeedView, deadlines: DeadlinesView, courses: CoursesView, files: FilesView, grades: GradesView };

/** Langue au premier lancement : hébreu si le navigateur est en hébreu, sinon français (l'anglais se choisit dans les réglages). */
function resolveLang(code) {
  if (code && LANGS.some((l) => l.code === code)) return code;
  return /^(he|iw)/.test(navigator.language || '') ? 'he' : 'fr';
}

// L'écran affiché est gardé dans l'historique : « retour » (navigateur, Android, geste de l'iPhone) revient
// à l'écran précédent au lieu de quitter l'appli. entry = { route, depth, key } ; key sert à retrouver la position.
const HOME = { route: { view: 'feed' }, depth: 0, key: 'home' };
const savedEntry = (s) => (s && s.route && s.route.view ? { ...s, route: { ...s.route, highlight: undefined } } : HOME);
function remember(entry, replace) {
  try { window.history[replace ? 'replaceState' : 'pushState'](entry, ''); } catch { /* trop de changements d'écran d'affilée (Safari) */ }
}
/**
 * Où en était la lecture, par écran de l'historique : le défilement et la première ligne visible. La ligne compte : dans
 * un long cours, celles jamais affichées n'ont qu'une hauteur estimée (content-visibility), le défilement seul tomberait à côté.
 */
const positions = new Map();
const rowsOf = (el) => [...el.querySelectorAll('.module, .file')];
const offsetIn = (el, row) => row.getBoundingClientRect().top - el.getBoundingClientRect().top;
function readPosition(el) {
  const rows = rowsOf(el);
  const i = rows.findIndex((row) => offsetIn(el, row) >= 0);
  return { scroll: el.scrollTop, row: i, y: i < 0 ? 0 : offsetIn(el, rows[i]) };
}
function restorePosition(el, saved) {
  el.scrollTop = saved ? saved.scroll : 0;
  const row = saved && rowsOf(el)[saved.row];
  if (row) el.scrollTop += offsetIn(el, row) - saved.y;
}

function App() {
  const [state, setState] = useState(null);
  const [fatal, setFatal] = useState(null);
  const [entry, setEntry] = useState(() => savedEntry(window.history.state));
  const [overlay, setOverlay] = useState(null); // fenêtre ouverte : { type: 'search' | 'settings' | 'pairing' | 'announcement', … }
  const [toasts, setToasts] = useState([]);
  const [expired, setExpired] = useState(null); // session expirée : 'ask' (écran de connexion) ou 'offline' (on continue avec les données enregistrées)
  const content = useRef(null);
  const live = useRef({}); // valeurs à jour pour ce qui s'exécute plus tard (événements, minuteries)
  live.current = { entry, overlay, state, signedOut: !state?.loggedIn || expired === 'ask' };
  const { route } = entry;
  const data = state?.loggedIn ? state.data : null;
  const feed = state?.feed || [];
  const unfollowed = state?.settings?.unfollowed;
  const off = useMemo(() => new Set(unfollowed || []), [unfollowed]); // cours non suivis

  // ---------- Messages ----------
  /** Affiche un message ; renvoie une fonction qui le retire. `sticky` : reste jusqu'à ce qu'on le retire. */
  const toast = useCallback((text, { type = '', sticky = false } = {}) => {
    const id = uid();
    const close = () => setToasts((list) => list.filter((x) => x.id !== id));
    setToasts((list) => [...list.slice(-2), { id, text, type, close }]);
    if (!sticky) setTimeout(close, type === 'error' ? 7000 : 4500);
    return close;
  }, []);
  const expiredAt = useRef(-Infinity);
  const fail = (e) => {
    const explained = performance.now() - expiredAt.current < 1000; // l'écran « session expirée » vient de s'ouvrir
    if (!explained && !isCancelled(e)) toast(cleanErr(e), { type: 'error' });
  };
  /** Exécute une action en signalant son échec. L'appel part tout de suite : l'iPhone n'ouvre un onglet que pendant l'appui. */
  const attempt = async (fn) => { try { return await fn(); } catch (e) { fail(e); return undefined; } };

  // ---------- Navigation ----------
  const savePosition = () => { if (content.current) positions.set(live.current.entry.key, readPosition(content.current)); };
  const go = (next) => {
    const cur = live.current.entry;
    const same = cur.route.view === next.view && cur.route.courseId === next.courseId;
    savePosition();
    setOverlay(null);
    if (!same) forget(next.view === 'course' ? `course:${next.courseId}:` : next.view + ':');
    const e = { route: { ...next, n: uid() }, depth: same ? cur.depth : cur.depth + 1, key: same ? cur.key : uid() };
    remember(e, same);
    setEntry(e);
    if (same && !next.highlight && content.current) content.current.scrollTop = 0;
  };
  const replace = (next) => { const e = { ...live.current.entry, route: next }; remember(e, true); setEntry(e); };
  /** Nouvelle connexion ou déconnexion : on repart du premier écran, sans rien garder du compte précédent. */
  const restart = () => {
    kept.clear();
    positions.clear();
    setOverlay(null);
    if (live.current.entry.depth > 0) window.history.go(-live.current.entry.depth); // revient au premier écran de l'historique
    else remember(HOME, true);
    setEntry(HOME);
  };
  const back = () => {
    const { overlay: open, entry: cur, signedOut } = live.current;
    if (open) return setOverlay(null);
    if (!signedOut && cur.depth > 0) return window.history.back();
    if (!signedOut && cur.route.view !== 'feed') return replace(HOME.route);
    if (api.exitApp) api.exitApp(); // Android : réduit l'appli
  };
  useLayoutEffect(() => { if (content.current) restorePosition(content.current, positions.get(entry.key)); }, [entry.key]);

  // ---------- Démarrage et événements ----------
  const handlers = useRef({});
  handlers.current = { go, back };
  const start = () => {
    setFatal(null);
    api.getState().then((s) => {
      setState(s);
      if (s.route) handlers.current.go(s.route); // ouvert en touchant une notification
    }).catch(setFatal);
  };
  useEffect(() => {
    start();
    const onPop = (e) => {
      const { entry: cur, overlay: open } = live.current;
      if (open) { // « retour » ferme d'abord la fenêtre ouverte
        setOverlay(null);
        remember(cur, false);
        return;
      }
      if (content.current) positions.set(cur.key, readPosition(content.current));
      setEntry(savedEntry(e.state));
    };
    window.addEventListener('popstate', onPop);
    const offs = [
      () => window.removeEventListener('popstate', onPop),
      api.on('state', (s) => { setState(s); if (!s.syncError && !s.syncing) setExpired(null); }),
      api.on('auth:expired', () => { expiredAt.current = performance.now(); setOverlay(null); setExpired('ask'); }),
      api.on('navigate', (r) => handlers.current.go(r)),
      api.on('back', () => handlers.current.back()),
    ];
    return () => offs.forEach((f) => f && f());
  }, []);

  // Durées et comptes à rebours : l'écran est rafraîchi toutes les 30 s, et dès qu'on revient sur l'appli
  const [, setTick] = useState(0);
  useEffect(() => {
    const refresh = () => { if (document.visibilityState === 'visible') setTick((x) => x + 1); };
    const timer = setInterval(refresh, 30000);
    document.addEventListener('visibilitychange', refresh);
    return () => { clearInterval(timer); document.removeEventListener('visibilitychange', refresh); };
  }, []);

  useEffect(() => {
    const theme = state?.settings?.theme;
    if (theme === 'light' || theme === 'dark') document.documentElement.dataset.theme = theme;
    else delete document.documentElement.dataset.theme;
  }, [state?.settings?.theme]);

  useEffect(() => {
    const onKey = (e) => {
      if (!e.key) return; // remplissage automatique du navigateur
      if (e.key === 'Escape') return setOverlay(null);
      if (!(e.ctrlKey || e.metaKey) || e.altKey || e.shiftKey) return;
      // Clavier hébreu : la touche K donne « ל » → on regarde alors la touche elle-même
      const key = /^[a-z]$/i.test(e.key) ? e.key.toLowerCase() : String(e.code).replace(/^Key/, '').toLowerCase();
      if (key === 'k' && data) { e.preventDefault(); setOverlay((open) => (open?.type === 'search' ? null : { type: 'search' })); }
      if (key === 'r' && IS_DESKTOP && data) { e.preventDefault(); ctx.sync(); } // dans un navigateur, Ctrl+R recharge la page
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  // ---------- Données calculées ----------
  const { courses, byId, colors, fileCounts } = useMemo(() => {
    const list = data?.courses || [];
    const activity = new Map(list.map((c) => [c.id, courseActivity(c)]));
    return {
      // Favoris d'abord, puis les plus récents ; à la fin, ceux que l'étudiant a masqués dans Moodle
      // Les cours non suivis tout à la fin
      courses: [...list].sort((a, b) => (off.has(a.id) - off.has(b.id)) || (b.favourite - a.favourite) || (a.hidden - b.hidden) || activity.get(b.id) - activity.get(a.id)),
      byId: new Map(list.map((c) => [c.id, c])),
      colors: new Map([...list].sort((a, b) => a.id - b.id).map((c, i) => [c.id, PALETTE[i % PALETTE.length]])),
      fileCounts: new Map(list.map((c) => [c.id, sum(c.sections, (s) => sum(s.modules, (m) => m.files.filter((f) => !isLink(f)).length))])),
    };
  }, [data, off]);

  // Les nouveautés et échéances des cours non suivis n'apparaissent pas (la page du cours montre quand même ses échéances)
  const shown = useMemo(() => (data ? { ...state, feed: feed.filter((i) => !off.has(i.courseId)), data: { ...data, deadlines: (data.deadlines || []).filter((d) => !off.has(d.courseId)) } } : state), [state, off]);
  const news = useMemo(() => {
    const unread = (shown?.feed || []).filter((i) => !i.read);
    const byCourse = {};
    const newModules = new Set();
    const newFiles = new Set(); // seulement les fichiers ajoutés ou modifiés, pas tout le dossier qui les contient
    const newAnnouncements = new Set();
    const newGrades = new Set(); // « cours:note »
    for (const i of unread) {
      if (i.courseId) byCourse[i.courseId] = (byCourse[i.courseId] || 0) + 1;
      if (i.moduleId && i.type !== 'grade') newModules.add(i.moduleId);
      for (const f of i.files || []) newFiles.add(`${i.moduleId}:${f.path}`);
      if (i.type === 'announcement') newAnnouncements.add(i.announcementId);
      if (i.type === 'grade') newGrades.add(i.id.split(':').slice(1, 3).join(':')); // g:<cours>:<note>:…
    }
    return { unread: unread.length, byCourse, newModules, newFiles, newAnnouncements, newGrades };
  }, [shown]);
  const now = nowS();
  const due = (days) => (shown?.data?.deadlines || []).filter((d) => d.time > now && d.time < now + days * DAY).length;
  const counts = { ...news, urgent: due(2), week: due(7) };
  if (route.fresh) { // nouveauté qu'on vient de toucher : elle compte comme lue, mais l'écran du cours montre encore ce qui est nouveau
    counts.newModules = new Set([...news.newModules, route.fresh.id]);
    counts.newFiles = new Set([...news.newFiles, ...route.fresh.files.map((f) => `${route.fresh.id}:${f}`)]);
  }
  useEffect(() => { document.title = counts.unread ? `(${badgeText(counts.unread)}) Moodle+` : 'Moodle+'; }, [counts.unread]);

  // ---------- Actions ----------
  const setFeed = (f) => { if (f) setState((s) => ({ ...s, feed: f })); };
  const readWhere = (test) => {
    const ids = (live.current.state?.feed || []).filter((i) => !i.read && test(i)).map((i) => i.id);
    if (ids.length) ctx.markRead(ids);
  };
  const ctx = {
    courses,
    course: (id) => byId.get(id),
    color: (id) => colors.get(id) || '#8a91a3',
    fileCount: (id) => fileCounts.get(id) || 0,
    siteUrl: state?.data?.site?.url,
    toast, go, replace,
    openPalette: () => setOverlay({ type: 'search' }),
    openSettings: () => setOverlay({ type: 'settings' }),
    openPairing: () => setOverlay({ type: 'pairing' }),
    openFollow: () => setOverlay({ type: 'follow' }),
    follows: (id) => !off.has(id),
    /** Suit (ou ne suit plus) un ou plusieurs cours. Le Moodle est noté : ces numéros ne valent que pour lui. */
    setFollow: (ids, on) => {
      const next = new Set(off);
      for (const id of [].concat(ids)) { if (on) next.delete(id); else next.add(id); }
      ctx.setSettings({ unfollowed: [...next], unfollowedSite: state.account?.siteUrl });
    },
    signInAgain: () => setExpired('ask'),

    sync: () => attempt(async () => {
      const r = await api.sync();
      setState(r.state);
      setExpired(null);
      toast(r.newItems ? t('toast.found', r.newItems) : t('toast.upToDate'));
    }),
    markRead: async (ids) => setFeed(await attempt(() => api.markRead(ids))),
    markUnread: async (id) => setFeed(await attempt(() => api.markUnread(id))),
    markModuleRead: (moduleId) => readWhere((i) => i.moduleId === moduleId && i.type !== 'grade'),
    markGradesRead: (courseId) => readWhere((i) => i.courseId === courseId && i.type === 'grade'),
    showAnnouncement: (courseId, id, item) => {
      const known = item || (live.current.state?.feed || []).find((i) => i.type === 'announcement' && i.announcementId === id);
      setOverlay({ type: 'announcement', courseId, id, item: known });
      if (known && !known.read) ctx.markRead([known.id]);
    },

    openInMoodle: (url) => attempt(() => api.openInMoodle(url)),
    openFile: (f) => {
      // Sur l'ordinateur, le fichier est d'abord téléchargé : le message reste affiché pendant ce temps
      const done = IS_DESKTOP ? toast(t('toast.opening', isolate(f.name)), { sticky: true }) : () => {};
      return attempt(() => api.openFile({ url: f.url, name: f.name, time: f.time })).finally(done);
    },
    /** Lien trouvé dans un cours ou une annonce : fichier ou page de Moodle (ouverts déjà connecté), sinon le navigateur. */
    openLink: (url) => {
      let ours = false;
      try { ours = new URL(url).host === new URL(state.account.siteUrl).host; } catch { /* adresse incomplète : refusée plus loin */ }
      if (ours && /\/pluginfile\.php\//.test(url)) return ctx.openFile({ url, name: fileNameOf(url) });
      return attempt(() => (ours ? api.openInMoodle(url) : api.openExternal(url)));
    },
    saveFile: async (f) => { if (await attempt(() => api.saveFile({ url: f.url, name: f.name }))) toast(t('toast.saved')); },
    /** `list` : [[fichier, activité?], …] — rangés dans un sous-dossier par dossier Moodle. */
    saveMany: async (list, folderName) => {
      const files = list.map(([f, m]) => ({ url: f.url, name: f.name, size: f.size, folder: [m && m.modname === 'folder' ? m.name.replace(/\//g, '-') : '', subfolder(f)].filter(Boolean).join('/') }));
      const done = toast(t('toast.downloading', files.length), { sticky: true });
      const r = await attempt(() => api.saveMany({ files, folderName })).finally(done);
      if (r) toast(r.failed ? t('toast.partial', r.saved, r.failed) : t('toast.folderSaved'), { type: r.failed ? 'error' : '' });
    },

    copy: (text, message) => attempt(async () => { await api.copy(text); toast(t(message)); }),
    copyMyLink: () => attempt(async () => { await api.copy(await api.pairingLink()); toast(t('set.linkCopied')); }),
    copyToken: () => window.confirm(t('set.mcpConfirm')) && attempt(async () => { await api.copy((await api.exportToken()).token); toast(t('set.mcpCopied')); }),
    setSettings: (patch) => attempt(async () => {
      setState((s) => ({ ...s, settings: { ...s.settings, ...patch } })); // tout de suite : un interrupteur ne doit pas attendre
      const settings = await api.setSettings(patch);
      setState((s) => ({ ...s, settings }));
    }),
    allowNotifications: () => attempt(async () => { const notifPermission = await api.requestNotifications(); setState((s) => ({ ...s, notifPermission })); }),
    testNotification: () => attempt(async () => { await api.testNotification(); toast(t('set.notif.sent')); }),
    logout: (forgetDevice) => {
      if (!window.confirm(t(forgetDevice ? 'set.forgetConfirm' : 'set.logoutConfirm'))) return;
      attempt(async () => { const s = await api.logout({ forgetDevice }); restart(); setExpired(null); setState(s); });
    },
  };

  const toastZone = html`<div class="toast-zone" role="status">${toasts.map((x) => html`<div key=${x.id} class=${'toast ' + x.type} onClick=${x.close}>${x.text}</div>`)}</div>`;

  if (fatal) return html`<${Crash} error=${fatal} onRetry=${start} />`;
  if (!state) return null;
  setLang(resolveLang(state.settings?.lang));

  if (!state.loggedIn || expired === 'ask') {
    return html`
      <${LoginScreen} key=${expired ? 'again' : 'first'} onLang=${(lang) => ctx.setSettings({ lang })} expiredAccount=${expired && state.loggedIn ? state.account : null}
        onOffline=${() => setExpired('offline')} onLoggedIn=${(s) => { restart(); setExpired(null); setState(s); }} />
      ${toastZone}`;
  }

  const course = route.view === 'course' ? ctx.course(route.courseId) : null;
  const title = course ? courseName(course) : t(TITLES[route.view] || 'nav.courses');
  const backButton = route.view === 'course' && html`<button class="btn ghost icon-only" title=${t('common.back')} onClick=${() => (entry.depth ? back() : go({ view: 'courses' }))}><${Icon} name="back" cls="flip-rtl" /></button>`;
  const View = VIEWS[route.view];
  let view;
  if (!data) view = html`<${FirstSync} ctx=${ctx} state=${state} />`;
  else if (course) view = html`<${CourseView} key=${course.id} course=${course} ctx=${ctx} state=${state} route=${route} counts=${counts} />`;
  else if (View) view = html`<${View} ctx=${ctx} state=${shown} counts=${counts} />`;
  else view = html`<div class="content-inner"><${Empty} icon="book" title=${t('course.notFound')} text=${t('course.notFoundText')}><button class="btn" onClick=${() => go({ view: 'courses' })}>${t('nav.courses')}</button><//></div>`;

  const close = () => setOverlay(null);
  return html`
    <${SyncBar} />
    <div class="layout">
      <${Sidebar} ctx=${ctx} route=${route} state=${state} counts=${counts} />
      <main class="main">
        <${Topbar} title=${title} ctx=${ctx} state=${state} left=${backButton} />
        <div class="content" ref=${content}>
          ${data && html`<${SyncNotice} ctx=${ctx} state=${state} expired=${expired === 'offline'} />`}
          <${Safe} key=${route.view + (route.courseId || '')} ctx=${ctx}>${view}<//>
        </div>
      </main>
    </div>
    <${BottomNav} ctx=${ctx} route=${route} counts=${counts} />
    ${overlay?.type === 'pairing' && html`<${PairingModal} ctx=${ctx} onClose=${close} />`}
    ${overlay?.type === 'follow' && data && html`<${FollowModal} ctx=${ctx} onClose=${close} />`}
    ${overlay?.type === 'search' && data && html`<${Palette} ctx=${ctx} onClose=${close} />`}
    ${overlay?.type === 'settings' && html`<${SettingsModal} state=${state} ctx=${ctx} onClose=${close} />`}
    ${overlay?.type === 'announcement' && data && html`<${AnnouncementModal} ctx=${ctx} courseId=${overlay.courseId} id=${overlay.id} item=${overlay.item} onClose=${close} />`}
    ${toastZone}`;
}

/** Dernier filet : une erreur en dehors des écrans (menu, recherche, réglages…) ne laisse pas une page blanche. */
function Root() {
  const [error, reset] = useErrorBoundary((e) => console.error(e));
  return error ? html`<${Crash} error=${error} onRetry=${reset} />` : html`<${App} />`;
}

render(html`<${Root} />`, document.getElementById('app'));
