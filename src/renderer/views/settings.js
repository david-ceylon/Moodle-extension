// Settings.
import { html } from '../preact.js';
import { t } from '../i18n.js';
import { IS_NATIVE, IS_EXT, IS_WEB, IS_DESKTOP } from '../env.js';
import { Icon } from '../icons.js';
import { Overlay, CloseButton, Setting, LangSwitch, Switch } from '../components.js';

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
