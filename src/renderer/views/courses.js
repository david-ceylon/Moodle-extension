// "My courses" screen.
import { html } from '../preact.js';
import { t } from '../i18n.js';
import { nowS, courseName, courseCode, fmtPercent, countdown, normalize } from '../format.js';
import { Icon } from '../icons.js';
import { useKept, press, cover } from '../tools.js';
import { Empty } from '../components.js';

export function CoursesView({ ctx, state, counts }) {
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
