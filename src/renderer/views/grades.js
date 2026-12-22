// "Grades" screen.
import { html } from '../preact.js';
import { t } from '../i18n.js';
import { courseName, fmtRelative, isolate, preview } from '../format.js';
import { Icon } from '../icons.js';
import { press } from '../tools.js';
import { EmptyPart, Meta, Grade, Empty } from '../components.js';

/** The feedback comes without its links, and the marked copy is only on Moodle: a button leads to the activity. */
export function GradesList({ course, ctx, fresh }) {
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

export function GradesView({ ctx, counts }) {
  // Courses that got a grade most recently come first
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
