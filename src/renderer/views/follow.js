// Choice of the followed courses.
import { html, useState } from '../preact.js';
import { t } from '../i18n.js';
import { courseName, normalize } from '../format.js';
import { Overlay, CloseButton, Switch, LevelSelect } from '../components.js';

/** Followed courses: the others give no notification, no reminder and nothing in the feed. */
export function FollowModal({ ctx, onClose }) {
  const [q, setQ] = useState('');
  // Keeps the order it opened with: a course that is no longer followed must not jump to the bottom while choosing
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
            <div key=${c.id} class="follow-row">
              <label class="notify-option">
                <span class="dot" style=${{ background: ctx.color(c.id) }}></span><span class="grow clamp" dir="auto" title=${c.fullname}>${courseName(c)}</span>
                <${Switch} on=${ctx.follows(c.id)} label=${courseName(c)} onChange=${(on) => ctx.setFollow(c.id, on)} />
              </label>
              ${ctx.follows(c.id) && html`<${LevelSelect} courseId=${c.id} ctx=${ctx} cls="small" />`}
            </div>`)}
        </div>
      </div>
    <//>`;
}
