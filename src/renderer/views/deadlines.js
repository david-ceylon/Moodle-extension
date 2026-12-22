// "Deadlines" screen.
import { html } from '../preact.js';
import { t } from '../i18n.js';
import { nowS, courseName, fmtDate, dayDiff, at, countdown } from '../format.js';
import { Icon } from '../icons.js';
import { modInfo } from '../catalog.js';
import { Empty, CoursePill } from '../components.js';

export function DeadlineCard({ d, ctx }) {
  const cd = countdown(d.time);
  return html`
    <button class="deadline-card" style=${{ '--c': ctx.color(d.courseId) }} onClick=${() => d.url && ctx.openInMoodle(d.url)}>
      <div class=${'countdown ' + cd.cls}>${cd.text}</div>
      <div style=${{ fontWeight: 620 }} class="clamp" dir="auto" title=${d.name}>${d.name}</div>
      <div class="row small muted"><${Icon} name=${modInfo(d.modname).icon} cls="sm" /><span class="ellipsis grow" dir="auto">${courseName(ctx.course(d.courseId)) || d.courseName}</span></div>
      <div class="faint small">${at(d.time)}</div>
    </button>`;
}

export function DeadlinesView({ ctx, state }) {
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
