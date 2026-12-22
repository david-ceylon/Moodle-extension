// "All files" screen, and the table of files (also used by the course screen).
import { html, useMemo } from '../preact.js';
import { t } from '../i18n.js';
import { courseName, courseTag, extOf, subfolder, fmtSize, compareText, fmtDate, normalize } from '../format.js';
import { Icon } from '../icons.js';
import { isLink, fileKind } from '../catalog.js';
import { useKept, pressRow, press } from '../tools.js';
import { Empty, FileIcon, FileName, Meta, CoursePill, More } from '../components.js';

/** All the files of the courses: [{ f, m, s, course, text }] */
export function collectFiles(courses) {
  const rows = [];
  for (const course of courses) for (const s of course.sections) for (const m of s.modules) for (const f of m.files) {
    if (!isLink(f)) rows.push({ f, m, s, course, text: normalize(`${f.name} ${m.name} ${course.fullname}`) });
  }
  return rows;
}
export const searchFiles = (rows, q) => { const words = normalize(q).split(' ').filter(Boolean); return words.length ? rows.filter((r) => words.every((w) => r.text.includes(w))) : rows; };

const SORTS = {
  name: (a, b) => compareText(a.f.name, b.f.name),
  course: (a, b) => compareText(courseName(a.course), courseName(b.course)),
  size: (a, b) => a.f.size - b.f.size,
  time: (a, b) => a.f.time - b.f.time,
};
const FILES_PAGE = 100;

/**
 * Files as a table. In a narrow window only the name is left: the rest is written below it (classes wide-only and
 * narrow-only), and the sort buttons of the hidden columns move next to "Name".
 */
export function FilesTable({ rows, ctx, counts, showCourse, kept: name }) {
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

export function FilesView({ ctx, counts }) {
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
