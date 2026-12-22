// Small reusable components.
//   dir="auto": each name coming from Moodle keeps its reading direction (Hebrew or not),
//   but stays aligned with the rest of the screen (see styles.css).
import { html, useEffect, useMemo, useRef } from './preact.js';
import { t, getLang, langInfo, LANGS } from './i18n.js';
import { courseTag, extOf, subfolder, fmtSize, fmtRelative, textDir, prettyUrl, richText } from './format.js';
import { Icon } from './icons.js';
import { isLink, fileKind } from './catalog.js';
import { pressRow, press, useKept, tHtml } from './tools.js';

/**
 * File name: the extension stays attached to the name, and a long name wraps instead of being cut (.fname).
 * Left-to-right interface: "1 סיכום.pdf", as on a computer; Hebrew interface: the extension comes last, on the left.
 */
export function FileName({ name }) {
  const ext = extOf(name);
  const cut = ext ? name.length - ext.length - 1 : name.length;
  const rtl = langInfo().dir === 'rtl' && textDir(name.slice(0, cut)) === 'rtl';
  return html`<span class="fname" dir=${rtl ? 'rtl' : 'ltr'}><bdi>${name.slice(0, cut)}</bdi>${name.slice(cut)}</span>`;
}

export function FileIcon({ f, small }) {
  const ext = extOf(f.name) || (f.mimetype === 'application/pdf' ? 'pdf' : '');
  return html`<div class=${'file-ext' + (small ? ' small-ext' : '')} style=${{ background: isLink(f) ? '#12a594' : fileKind(ext)[1] }}>
    ${isLink(f) ? html`<${Icon} name="link" cls="sm" />` : ext ? ext.slice(0, 4).toUpperCase() : html`<${Icon} name="file" cls="sm" />`}</div>`;
}

/** Small pieces of information separated by "·"; each keeps its reading direction. For "a name: a value", each part is already isolated. */
export function Meta({ items }) {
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

/** Files of a folder or of a feed item: the first ones (new ones on top), the rest on demand. */
export function FileList({ files, ctx, isNew = () => false, onUse, max = 6, kept: name }) {
  const [all, setAll] = useKept(name, false);
  const list = [...files].sort((a, b) => isNew(b) - isNew(a));
  const shown = all || files.length <= max + 1 ? list : list.slice(0, max);
  return html`
    <div class="files">
      ${shown.map((f) => html`<${FileRow} key=${f.path || f.url} f=${f} ctx=${ctx} isNew=${isNew(f)} onUse=${onUse} />`)}
      ${shown.length < files.length && html`<button class="btn ghost sm files-more" onClick=${() => setAll(true)}>${t('feed.moreFiles', files.length - shown.length)}</button>`}
    </div>`;
}

export function CoursePill({ course, ctx }) {
  if (!course) return null;
  return html`<button class="pill course" dir="auto" title=${course.fullname} style=${{ '--c': ctx.color(course.id) }} onClick=${(e) => { e.stopPropagation(); ctx.go({ view: 'course', courseId: course.id }); }}>${courseTag(course)}</button>`;
}

export function Empty({ icon = 'inbox', title, text, children }) {
  return html`<div class="empty"><${Icon} name=${icon} /><div class="empty-title">${title}</div><div>${text}</div>${children && html`<div class="empty-actions">${children}</div>`}</div>`;
}

export function Switch({ on, onChange, label }) {
  return html`<button type="button" class=${'switch' + (on ? ' on' : '')} onClick=${() => onChange(!on)} role="switch" aria-checked=${!!on} aria-label=${label}></button>`;
}

/** What a followed course may announce (see courseLevel in notify.js). */
export function LevelSelect({ courseId, ctx, cls = '' }) {
  return html`
    <select class=${`input level ${cls}${ctx.levelOf(courseId) === 'all' ? '' : ' set'}`} aria-label=${t('level.title')} title=${t('level.title')} value=${ctx.levelOf(courseId)} onChange=${(e) => ctx.setLevel(courseId, e.target.value)}>
      ${['all', 'important', 'none'].map((k) => html`<option value=${k}>${t('level.' + k)}</option>`)}
    </select>`;
}

/** Rest of a long list: added by itself when the bottom is reached (the button is a fallback). */
export function More({ left, onMore }) {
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

/** Text coming from Moodle, with clickable links and the reading direction of each paragraph. */
export function RichText({ text, links, ctx, cls = '' }) {
  const { paragraphs, rest } = useMemo(() => richText(text, links), [text, links]);
  const follow = (l) => (e) => { e.preventDefault(); e.stopPropagation(); ctx.openLink(l.url); };
  return html`
    <div class=${'rich ' + cls}>
      ${paragraphs.map((p) => html`<p dir=${p.dir}>${p.parts.map((x) => (typeof x === 'string' ? x : html`<a href=${x.url} title=${prettyUrl(x.url)} onClick=${follow(x)}>${x.text}</a>`))}</p>`)}
      ${rest.length > 0 && html`<div class="links">${rest.map((l) => html`<a class="btn sm" href=${l.url} title=${prettyUrl(l.url)} onClick=${follow(l)}><${Icon} name="link" cls="sm" /> <span class="ellipsis" dir="auto">${l.text === l.url ? prettyUrl(l.url) : l.text}</span></a>`)}</div>`}
    </div>`;
}

/** Window on top of the screen. A click outside closes it, unless it ends a text selection started inside. */
export function Overlay({ onClose, children }) {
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
export const CloseButton = ({ onClose }) => html`<button class="btn ghost icon-only" title=${t('common.close')} onClick=${onClose}><${Icon} name="x" /></button>`;

export function LangSwitch({ onLang }) {
  return html`
    <div class="lang-switch" role="group" aria-label=${t('common.language')}>
      ${LANGS.map((l) => html`<button class=${getLang() === l.code ? 'active' : ''} onClick=${() => onLang(l.code)} lang=${l.code} title=${l.label}>${l.code === 'he' ? 'עב' : l.code.toUpperCase()}</button>`)}
    </div>`;
}

export const Steps = ({ keys }) => html`<div class="steps">${keys.map((k, i) => html`<div class="step"><div class="step-num">${i + 1}</div><div>${tHtml(k)}</div></div>`)}</div>`;

export const badgeText = (n) => (n > 99 ? '99+' : n);

export const Grade = ({ grade, max }) => html`<span dir="ltr"><span class="grade-big"><bdi>${grade}</bdi></span>${max ? html`<span class="muted"> / ${Number(max)}</span>` : null}</span>`;

/** Part of a course with nothing to show: really empty, or not received from Moodle ('C' contents, 'A' announcements, 'G' grades). */
export function EmptyPart({ course, part, icon, title, text }) {
  const missing = course.missing?.includes(part);
  return html`<${Empty} icon=${missing ? 'alert' : icon} title=${missing ? t('course.missing') : title} text=${missing ? t('course.missingText') : text} />`;
}

export const Setting = ({ title, text, wrap, children }) => html`
  <div class=${'setting' + (wrap ? ' wrap' : '')}>
    <div class="grow"><div style=${{ fontWeight: 600 }}>${title}</div>${text && html`<div class="faint small">${text}</div>`}</div>
    ${children}
  </div>`;
