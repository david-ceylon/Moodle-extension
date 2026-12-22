// Screen of a course: contents, files, announcements, grades.
import { html, useEffect, useMemo, useRef } from '../preact.js';
import { t } from '../i18n.js';
import { nowS, courseName, courseCode, extOf, fmtSize, fmtPercent, fmtDate, fmtTime, fmtRelative, isolate, prettyUrl, preview } from '../format.js';
import { CAN_BULK, DAY } from '../env.js';
import { Icon } from '../icons.js';
import { modInfo } from '../catalog.js';
import { press, useKept, cover, sum } from '../tools.js';
import { Meta, RichText, FileList, EmptyPart, LevelSelect } from '../components.js';
import { DeadlineCard } from './deadlines.js';
import { collectFiles, searchFiles, FilesTable } from './files.js';
import { GradesList } from './grades.js';

const isModuleFile = (m) => m.modname === 'resource' && m.files.length === 1; // a "file" activity = a single file: it is opened directly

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

/** Text (instructions, video-call link…) placed by the teacher between two activities. */
const SectionText = ({ l, ctx }) => html`
  <div class="module module-text" id=${'mod-' + l.id}>
    <div class="grow">
      ${(l.text || l.links) && html`<${RichText} text=${l.text} links=${l.links} ctx=${ctx} cls="align small" />`}
      ${l.images && html`<${FileList} files=${l.images} ctx=${ctx} />`}
    </div>
  </div>`;

/** A section with nothing to show isn't displayed. */
export const hasContent = (s) => !!(s.modules.length || s.summary || s.links || s.images || s.labels || s.availability);

export function CourseView({ course, ctx, state, route, counts }) {
  const key = `course:${course.id}`;
  const [collapsed, setCollapsed] = useKept(key + ':collapsed', new Set());
  const [q, setQ] = useKept(key + ':q', '');
  const tab = route.tab || 'content';

  // Feed item touched, or search result: expand its section, go to it and highlight it
  useEffect(() => {
    const target = route.highlight; // id of an activity or a text, "s12" for a section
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
          ${ctx.follows(course.id) && html`<${LevelSelect} courseId=${course.id} ctx=${ctx} cls="on-cover" />`}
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

/** Grades of a course: everything is written there, so they count as read ("New" stays for the time of the visit). */
function CourseGrades({ course, ctx, counts }) {
  const fresh = useRef(new Set());
  counts.newGrades.forEach((k) => fresh.current.add(k));
  useEffect(() => ctx.markGradesRead(course.id), [counts.newGrades]);
  return html`<${GradesList} course=${course} ctx=${ctx} fresh=${fresh.current} />`;
}
