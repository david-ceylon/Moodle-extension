// Search (Ctrl/Cmd + K).
import { html, useState, useLayoutEffect, useMemo, useRef } from '../preact.js';
import { t } from '../i18n.js';
import { courseName, courseTag, courseCode, subfolder, isolate, normalize } from '../format.js';
import { Icon } from '../icons.js';
import { modInfo, isLink } from '../catalog.js';
import { Overlay, CloseButton, FileIcon, FileName, Meta } from '../components.js';
import { hasContent } from './course.js';

const SEARCH_GROUPS = [['courses', 12], ['activities', 25], ['sections', 10], ['files', 40], ['announcements', 15]]; // and how many results are shown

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

/** Results by category; in each one, those whose NAME matches come before those found in the text. */
function search(index, q) {
  const words = normalize(q).split(' ').filter(Boolean);
  if (!words.length) return index.filter((r) => r.group === 'courses');
  const query = words.join(' ');
  const rank = (r) => (r.name.startsWith(query) ? 0 : r.name.includes(query) ? 1 : words.every((w) => r.name.includes(w)) ? 2 : 3);
  return SEARCH_GROUPS.flatMap(([group, max]) => index
    .filter((r) => r.group === group && words.every((w) => r.text.includes(w)))
    .map((r) => [rank(r), r]).sort((a, b) => a[0] - b[0]).slice(0, max).map(([, r]) => r));
}

export function Palette({ ctx, onClose }) {
  const [q, setQ] = useState('');
  const [sel, setSel] = useState(0);
  const input = useRef(null);
  const list = useRef(null);
  useLayoutEffect(() => input.current.focus(), []); // right away: the phone keyboard only opens during the tap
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
