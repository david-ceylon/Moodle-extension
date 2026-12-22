// Around the screens: side bar, top bar, bottom bar, sync messages.
import { html, useState, useEffect, useErrorBoundary } from '../preact.js';
import { t } from '../i18n.js';
import { courseName, fmtPercent, fmtRelative, initials } from '../format.js';
import { Icon } from '../icons.js';
import { useProgress, cleanErr } from '../tools.js';
import { badgeText, Empty } from '../components.js';

function NavItem({ active, onClick, icon, label, badge, badgeCls = '' }) {
  return html`
    <button class=${'nav-item' + (active ? ' active' : '')} onClick=${onClick}>
      <${Icon} name=${icon} /> ${label}
      ${badge ? html`<span class=${'badge ' + badgeCls}>${badgeText(badge)}</span>` : null}
    </button>`;
}

export function Sidebar({ ctx, route, state, counts }) {
  const user = state.data?.site?.user;
  const nav = (view, icon, label, badge, badgeCls) => html`<${NavItem} active=${route.view === view} onClick=${() => ctx.go({ view })} icon=${icon} label=${label} badge=${badge} badgeCls=${badgeCls} />`;
  return html`
    <aside class="sidebar">
      <div class="brand">
        <div class="brand-logo">M+</div>
        <div class="grow">
          <div class="brand-name align" dir="ltr">Moodle+</div>
          <div class="brand-site ellipsis" dir="auto" title=${state.account?.siteName}>${state.account?.siteName || ''}</div>
        </div>
      </div>
      <nav class="nav">
        ${nav('feed', 'sparkles', t('nav.feed'), counts.unread)}
        ${nav('deadlines', 'calendar', t('nav.deadlines'), counts.urgent, 'danger')}
        ${nav('courses', 'grid', t('nav.courses'))}
        ${nav('files', 'files', t('nav.files'))}
        ${nav('grades', 'award', t('nav.grades'))}
      </nav>
      <div class="nav-title">${t('nav.courseList')}</div>
      <div class="course-nav">
        ${ctx.courses.map((c) => html`
          <button key=${c.id} class=${'nav-item' + (route.view === 'course' && route.courseId === c.id ? ' active' : '') + (ctx.follows(c.id) ? '' : ' off')} onClick=${() => ctx.go({ view: 'course', courseId: c.id })} title=${c.fullname}>
            <span class="dot" style=${{ background: ctx.color(c.id) }}></span>
            <span class="ellipsis grow" dir="auto">${courseName(c)}</span>
            ${counts.byCourse[c.id] ? html`<span class="badge soft">${badgeText(counts.byCourse[c.id])}</span>` : null}
          </button>`)}
      </div>
      <div class="user-card">
        <${Avatar} user=${user} />
        <div class="grow">
          <div class="ellipsis" dir="auto" style=${{ fontWeight: 600 }}>${user?.fullname || '…'}</div>
          <div class="faint small">${state.demo ? t('user.demo') : t('user.connected')}</div>
        </div>
        <button class="btn ghost icon-only" title=${t('common.settings')} onClick=${ctx.openSettings}><${Icon} name="settings" /></button>
      </div>
    </aside>`;
}

function Avatar({ user }) {
  const [broken, setBroken] = useState(false);
  const real = user?.picture && !/\/u\/f[123]\b/.test(user.picture); // f1: Moodle's default grey silhouette
  useEffect(() => setBroken(false), [user?.picture]);
  return html`<div class="avatar">${real && !broken ? html`<img src=${user.picture} alt="" onError=${() => setBroken(true)} />` : initials(user?.fullname)}</div>`;
}

export function Topbar({ title, ctx, state, left }) {
  const p = useProgress();
  const syncing = !!p || state.syncing;
  const label = syncing ? t('top.syncing') + (p ? ' ' + fmtPercent(p.ratio * 100) : '') : state.lastSync ? t('top.synced', fmtRelative(state.lastSync)) : '';
  return html`
    <header class="topbar">
      ${left}
      <h1 class="ellipsis" dir="auto">${title}</h1>
      <button class="search-btn" title=${t('top.search')} onClick=${ctx.openPalette}><${Icon} name="search" cls="sm" /> <span class="search-label">${t('top.search')}</span><kbd>${/^Mac/.test(navigator.platform) ? '⌘' : 'Ctrl'} K</kbd></button>
      <div class="row">
        <span class="faint small sync-label">${label}</span>
        <button class="btn icon-only" title=${t('top.syncNow')} onClick=${ctx.sync} disabled=${syncing}><${Icon} name="refresh" cls=${syncing ? 'spin' : ''} /></button>
        <button class="btn icon-only mobile-only" title=${t('common.settings')} onClick=${ctx.openSettings}><${Icon} name="settings" /></button>
      </div>
    </header>`;
}

export function SyncBar() {
  const p = useProgress();
  return p && html`<div class="sync-bar" style=${{ width: Math.max(4, p.ratio * 100) + '%' }}></div>`;
}

export function BottomNav({ ctx, route, counts }) {
  const items = [['feed', 'sparkles', t('nav.feed'), counts.unread], ['deadlines', 'calendar', t('nav.deadlines'), counts.urgent], ['courses', 'grid', t('nav.coursesShort'), 0], ['files', 'files', t('nav.filesShort'), 0], ['grades', 'award', t('nav.grades'), 0]];
  const current = route.view === 'course' ? 'courses' : route.view;
  return html`
    <nav class="bottom-nav">
      ${items.map(([view, icon, label, badge]) => html`
        <button class=${current === view ? 'active' : ''} onClick=${() => ctx.go({ view })}>
          <span class="bn-icon"><${Icon} name=${icon} />${badge ? html`<span class="bn-badge">${badgeText(badge)}</span>` : null}</span>
          <span>${label}</span>
        </button>`)}
    </nav>`;
}

/** Banner: last sync failed, or expired session put aside ("continue offline"). */
export function SyncNotice({ ctx, state, expired }) {
  const p = useProgress();
  if (p || (!expired && !state.syncError)) return null;
  return html`
    <div class="notice" role="status">
      <${Icon} name="alert" />
      <div class="grow"><b>${expired ? t('login.expired') : t('sync.failed')}</b><div class="small">${expired ? t('sync.expiredText') : cleanErr(state.syncError)}</div></div>
      <button class="btn sm" onClick=${expired ? ctx.signInAgain : ctx.sync}>${t(expired ? 'sync.signIn' : 'common.retry')}</button>
    </div>`;
}

/** Right after signing in: the courses aren't there yet. */
export function FirstSync({ ctx, state }) {
  const p = useProgress();
  if (!p && !state.syncing) {
    return html`<div class="content-inner"><${Empty} icon=${state.syncError ? 'alert' : 'refresh'} title=${t(state.syncError ? 'sync.failed' : 'app.noData')} text=${state.syncError ? cleanErr(state.syncError) : t('app.noDataText')}>
      <button class="btn primary" onClick=${ctx.sync}><${Icon} name="refresh" cls="sm" /> ${t('common.retry')}</button>
    <//></div>`;
  }
  const step = p && p.step !== 'start' ? t('sync.step.' + p.step) : '';
  return html`
    <div class="content-inner">
      <${Empty} icon="refresh" title=${t('app.firstSync')} text=${t('app.firstSyncText')}>
        <div class="first-sync">
          <div class="progress"><div style=${{ width: Math.max(3, (p?.ratio || 0) * 100) + '%' }}></div></div>
          <div class="small muted">${step}${p?.detail ? ` ${p.detail.done} / ${p.detail.total}` : ''} </div>
        </div>
      <//>
    </div>`;
}

export const Crash = ({ error, onRetry }) => html`
  <div class="login-wrap"><div class="card login-card"><${Empty} icon="alert" title=${t('app.crash')} text=${cleanErr(error)}><button class="btn primary" onClick=${onRetry}>${t('common.retry')}</button><//></div></div>`;

/** If a screen crashes (unexpected Moodle data), the menu still works instead of showing a blank page. */
export function Safe({ children, ctx }) {
  const [error, reset] = useErrorBoundary((e) => console.error(e));
  if (!error) return children;
  return html`<div class="content-inner"><${Empty} icon="alert" title=${t('app.crash')} text=${String(error.message || error)}>
    <button class="btn" onClick=${() => { reset(); ctx.go({ view: 'feed' }); }}>${t('nav.feed')}</button>
  <//></div>`;
}
