// Settings.
import { html } from '../preact.js';
import { t } from '../i18n.js';
import { IS_NATIVE, IS_EXT, IS_WEB, IS_DESKTOP, REMINDER_HOURS } from '../env.js';
import { Icon } from '../icons.js';
import { Overlay, CloseButton, Setting, LangSwitch, Switch } from '../components.js';

const pad = (n) => String(n).padStart(2, '0');

/** Time of the day; `value` in minutes since midnight. A field being emptied changes nothing. */
const TimeInput = ({ value, label, onChange }) => html`
  <input class="input time" type="time" dir="ltr" aria-label=${label} value=${`${pad(Math.floor(value / 60))}:${pad(value % 60)}`}
    onChange=${(e) => { const [h, m] = e.target.value.split(':').map(Number); if (h >= 0 && m >= 0) onChange(h * 60 + m); }} />`;

const Option = ({ icon, label, text, on, onChange, children }) => html`
  <div class="notify-group">
    <label class="notify-option">
      <${Icon} name=${icon} cls="sm" /><span class="grow">${label}${text && html`<span class="faint small notify-hint">${text}</span>`}</span>
      <${Switch} on=${on} label=${label} onChange=${onChange} />
    </label>
    ${on && children && html`<div class="notify-details">${children}</div>`}
  </div>`;

/** What is notified, when, and with which details. */
function NotifyOptions({ s, set }) {
  const toggle = (key) => ({ on: s[key], onChange: (v) => set({ [key]: v }) });
  const hours = s.reminderHours;
  /** At least one delay stays chosen: removing the last one turns the reminders off. */
  const setHour = (h) => {
    const next = hours.includes(h) ? hours.filter((x) => x !== h) : [...hours, h];
    set(next.length ? { reminderHours: next } : { notifyReminders: false });
  };
  return html`
    <${Option} icon="folder" label=${t('set.notif.content')} ...${toggle('notifyContent')} />
    <${Option} icon="edit" label=${t('set.notif.updates')} ...${toggle('notifyUpdates')} />
    <${Option} icon="megaphone" label=${t('set.notif.announcements')} ...${toggle('notifyAnnouncements')} />
    <${Option} icon="award" label=${t('set.notif.grades')} ...${toggle('notifyGrades')}>
      <label class="notify-option"><span class="grow small">${t('set.notif.hideGrades')}</span><${Switch} label=${t('set.notif.hideGrades')} ...${toggle('hideGrades')} /></label>
    <//>
    <${Option} icon="bell" label=${t('set.notif.moodle')} ...${toggle('notifyMoodle')} />
    <${Option} icon="clock" label=${t('set.notif.reminders')} ...${toggle('notifyReminders')}>
      <div class="row wrap">${REMINDER_HOURS.map((h) => html`<button class=${'chip' + (hours.includes(h) ? ' active' : '')} aria-pressed=${hours.includes(h)} onClick=${() => setHour(h)}>${t('set.before', h)}</button>`)}</div>
    <//>
    <${Option} icon="moon" label=${t('set.quiet')} text=${t('set.quietText')} on=${s.quietHours.on} onChange=${(on) => set({ quietHours: { ...s.quietHours, on } })}>
      <div class="row wrap">
        ${['from', 'to'].map((k) => html`<label class="row small">${t('set.quiet.' + k)} <${TimeInput} value=${s.quietHours[k]} label=${t('set.quiet.' + k)} onChange=${(v) => set({ quietHours: { ...s.quietHours, [k]: v } })} /></label>`)}
      </div>
    <//>
    <${Option} icon="calendar" label=${t('set.digest')} text=${t('set.digestText')} on=${s.digest.on} onChange=${(on) => set({ digest: { ...s.digest, on } })}>
      <label class="row small">${t('set.digest.at')} <${TimeInput} value=${s.digest.at} label=${t('set.digest.at')} onChange=${(at) => set({ digest: { ...s.digest, at } })} /></label>
    <//>`;
}

export function SettingsModal({ state, ctx, onClose }) {
  const s = state.settings;
  const set = ctx.setSettings;
  const where = IS_NATIVE ? 'native' : IS_EXT ? 'ext' : IS_WEB ? 'web' : 'app';
  const permission = state.notifPermission; // web app only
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
            <${NotifyOptions} s=${s} set=${set} />
            ${permission === 'default' && html`<button class="btn primary sm" onClick=${ctx.allowNotifications}><${Icon} name="bell" cls="sm" /> ${t('set.notif.allow')}</button>`}
            ${(permission === 'denied' || permission === 'unsupported') && html`<p class="small warn-text" style=${{ margin: '8px 0 0' }}>${t(permission === 'denied' ? 'set.notif.blocked' : 'set.notif.unsupported')}</p>`}
            ${(IS_NATIVE || IS_EXT || permission === 'granted') && html`<button class="btn sm" style=${{ marginTop: '8px' }} onClick=${ctx.testNotification}><${Icon} name="bell" cls="sm" /> ${t('set.notif.test')}</button>`}
            ${IS_NATIVE && html`<p class="faint small" style=${{ margin: '8px 0 0' }}>${t('set.notif.sounds')}</p><p class="faint small" style=${{ margin: '8px 0 0' }}>${t('set.notif.battery')}</p>`}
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
