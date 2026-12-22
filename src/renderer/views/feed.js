// "What's new" screen.
import { html, useEffect, useRef } from '../preact.js';
import { t } from '../i18n.js';
import { nowS, fmtRelative, dayLabel, isolate, preview } from '../format.js';
import { CAN_BULK, DAY } from '../env.js';
import { Icon } from '../icons.js';
import { modInfo, newLabel, isLink } from '../catalog.js';
import { press, useKept, sum } from '../tools.js';
import { CoursePill, Grade, FileList, Switch, Empty, More } from '../components.js';
import { DeadlineCard } from './deadlines.js';

const FEED_FILTERS = ['all', 'files', 'activities', 'announcement', 'grade', 'notification'];
const FEED_PAGE = 40;
function matchFilter(item, f) {
  if (f === 'all') return true;
  if (f === 'files') return ['new_files', 'updated_files'].includes(item.type) || (item.type === 'new_module' && ['resource', 'folder'].includes(item.modname));
  if (f === 'activities') return item.type === 'new_module' && !['resource', 'folder'].includes(item.modname);
  return item.type === f;
}

function describe(item) {
  const n = (item.files || []).length;
  switch (item.type) {
    case 'new_module': return [modInfo(item.modname).icon, newLabel(item.modname)];
    case 'new_files': return [item.modname === 'folder' ? 'folder' : 'file', t('feed.newFiles', n)];
    case 'updated_files': return ['refresh', t('feed.updatedFiles', n)];
    case 'announcement': return ['megaphone', t('feed.announcement', isolate(item.author))];
    case 'grade': return ['award', item.grade ? t('feed.grade') : t('feed.feedback')];
    default: return ['bell', t('feed.notification')];
  }
}

function FeedItem({ item, ctx }) {
  const course = ctx.course(item.courseId);
  const [icon, label] = describe(item);
  const files = item.files || [];
  const realFiles = files.filter((f) => !isLink(f));
  const read = () => { if (!item.read) ctx.markRead([item.id]); };

  // As in a mailbox: read when the mouse stays on it for a while (not when it only passes by)
  const timer = useRef(0);
  const leave = () => clearTimeout(timer.current);
  const enter = (e) => { leave(); if (e.pointerType === 'mouse' && !item.read) timer.current = setTimeout(read, 2500); };
  useEffect(() => leave, []);

  const open = () => {
    read();
    if (item.type === 'announcement') return ctx.showAnnouncement(item.courseId, item.announcementId, item);
    if (item.type === 'notification') return item.url && ctx.openInMoodle(item.url);
    if (item.type === 'grade') return ctx.go({ view: 'course', courseId: item.courseId, tab: 'grades' });
    return ctx.go({ view: 'course', courseId: item.courseId, highlight: item.moduleId, fresh: { id: item.moduleId, files: files.map((f) => f.path) } });
  };

  return html`
    <article class=${'card feed-item' + (item.read ? '' : ' unread')} style=${{ '--c': course ? ctx.color(course.id) : '#8a91a3' }} onPointerEnter=${enter} onPointerLeave=${leave}>
      <div class="feed-icon"><${Icon} name=${icon} /></div>
      <div class="grow">
        <div class="feed-head">
          <span class="feed-verb">${label}</span>
          <${CoursePill} course=${course} ctx=${ctx} />
          ${item.sectionName && html`<span class="ellipsis feed-section" dir="auto">${item.sectionName}</span>`}
          <span class="faint nowrap">${fmtRelative(item.time)}</span>
        </div>
        <h3 class="feed-title" dir="auto" ...${press(open)}>${item.title}</h3>
        ${item.type === 'grade' && item.grade && html`<div style=${{ marginTop: '4px' }}><${Grade} grade=${item.grade} max=${item.max} /></div>`}
        ${item.text && html`<p class="feed-text" dir="auto">${preview(item.text)}</p>`}
        ${files.length > 0 && html`<${FileList} files=${files} ctx=${ctx} onUse=${read} kept=${'feed:all:' + item.id} />`}
        <div class="feed-actions">
          ${CAN_BULK && realFiles.length > 1 && html`<button class="btn sm" onClick=${() => { read(); ctx.saveMany(realFiles.map((f) => [f]), item.title); }}><${Icon} name="download" cls="sm" /> ${t('common.downloadAll')}</button>`}
          ${item.type === 'announcement' && html`<button class="btn sm ghost" onClick=${open}><${Icon} name="eye" cls="sm" /> ${t('feed.readMore')}</button>`}
          ${item.type === 'notification' && item.url && html`<button class="btn sm ghost" onClick=${open}><${Icon} name="external" cls="sm" /> ${t('feed.see')}</button>`}
          ${item.type !== 'notification' && item.url && html`<button class="btn sm ghost" onClick=${() => { read(); ctx.openInMoodle(item.url); }}><${Icon} name="external" cls="sm" /> ${t('common.openInMoodle')}</button>`}
          ${item.read
            ? html`<button class="btn sm ghost" onClick=${() => ctx.markUnread(item.id)}>${t('feed.markUnread')}</button>`
            : html`<button class="btn sm ghost" onClick=${read}><${Icon} name="check" cls="sm" /> ${t('feed.markRead')}</button>`}
        </div>
      </div>
    </article>`;
}

const Stat = ({ icon, tone, value, label, onClick }) => html`
  <button class="stat" onClick=${onClick}>
    <div class="stat-icon" style=${{ background: `var(--${tone}-soft)`, color: tone === 'accent' ? 'var(--accent-text)' : `var(--${tone})` }}><${Icon} name=${icon} /></div>
    <div><div class="stat-value">${value}</div><div class="stat-label">${label}</div></div>
  </button>`;

export function FeedView({ ctx, state, counts }) {
  const { data, feed } = state;
  const [filter, setFilter] = useKept('feed:filter', 'all');
  const [unreadOnly, setUnreadOnly] = useKept('feed:unreadOnly', false);
  const [limit, setLimit] = useKept('feed:limit', FEED_PAGE);
  // "Unread only": what has just been read stays in place, otherwise the list would move while reading
  const justRead = useRef(new Set());
  const list = useRef(null);
  const show = (f, only) => { justRead.current.clear(); setLimit(FEED_PAGE); setFilter(f); setUnreadOnly(only); };
  const showAndScroll = (f, only) => { show(f, only); list.current.scrollIntoView({ behavior: 'smooth', block: 'start' }); };
  const items = feed.filter((i) => {
    if (!i.read) justRead.current.add(i.id);
    return matchFilter(i, filter) && (!unreadOnly || !i.read || justRead.current.has(i.id));
  });
  const groups = [];
  for (const it of items.slice(0, limit)) {
    const label = dayLabel(it.time);
    if (!groups.length || groups[groups.length - 1].label !== label) groups.push({ label, items: [] });
    groups[groups.length - 1].items.push(it);
  }
  const now = nowS();
  const upcoming = (data.deadlines || []).filter((d) => d.time > now - 2 * DAY).sort((a, b) => a.time - b.time).slice(0, 4);
  const filesThisWeek = sum(feed.filter((i) => i.time > now - 7 * DAY && (i.type === 'new_files' || i.type === 'new_module')), (i) => (i.files || []).filter((f) => !isLink(f)).length);
  const hour = new Date().getHours();

  return html`
    <div class="content-inner">
      <p class="hello">${t(hour < 5 || hour >= 18 ? 'feed.hello.evening' : 'feed.hello.morning')} <bdi>${data.site?.user?.firstname || ''}</bdi> 👋</p>
      <div class="muted">${counts.unread ? t('feed.unreadSummary', counts.unread) : t('feed.upToDate')}</div>
      <div class="faint small mobile-only">${t('top.synced', fmtRelative(state.lastSync))}</div>
      <div class="stats">
        <${Stat} icon="sparkles" tone="accent" value=${counts.unread} label=${t('stat.unread')} onClick=${() => showAndScroll('all', true)} />
        <${Stat} icon="clock" tone="danger" value=${counts.week} label=${t('stat.week')} onClick=${() => ctx.go({ view: 'deadlines' })} />
        <${Stat} icon="folder" tone="warn" value=${filesThisWeek} label=${t('stat.files')} onClick=${() => showAndScroll('files', false)} />
        <${Stat} icon="book" tone="ok" value=${ctx.courses.filter((c) => ctx.follows(c.id)).length} label=${t('stat.courses')} onClick=${() => ctx.go({ view: 'courses' })} />
      </div>

      ${upcoming.length > 0 && html`
        <div class="section-title"><${Icon} name="calendar" /><h2>${t('feed.upcoming')}</h2><button class="btn ghost sm" style=${{ marginInlineStart: 'auto' }} onClick=${() => ctx.go({ view: 'deadlines' })}>${t('feed.seeAll')} <${Icon} name="chevron" cls="sm flip-rtl" /></button></div>
        <div class="deadline-strip">${upcoming.map((d) => html`<${DeadlineCard} key=${d.id} d=${d} ctx=${ctx} />`)}</div>`}

      <div class="section-title" ref=${list}><${Icon} name="sparkles" /><h2>${t('feed.title')}</h2></div>
      <div class="toolbar">
        ${FEED_FILTERS.map((k) => html`<button class=${'chip' + (filter === k ? ' active' : '')} onClick=${() => show(k, unreadOnly)}>${t('feed.filter.' + k)}</button>`)}
        <span class="grow"></span>
        <label class="row small muted" style=${{ cursor: 'pointer' }}><${Switch} on=${unreadOnly} onChange=${(on) => show(filter, on)} /> ${t('feed.unreadOnly')}</label>
        <button class="btn sm" onClick=${() => { justRead.current.clear(); ctx.markRead('all'); }} disabled=${!counts.unread}><${Icon} name="checkAll" cls="sm" /> ${t('feed.markAllRead')}</button>
      </div>
      ${groups.length === 0
        ? html`<${Empty} icon="inbox" title=${t('feed.empty')} text=${feed.length ? t('feed.emptyFilter') : t('feed.emptyAll')} />`
        : groups.map((g) => html`<div key=${g.label}><div class="day-label">${g.label}</div>${g.items.map((it) => html`<${FeedItem} key=${it.id} item=${it} ctx=${ctx} />`)}</div>`)}
      ${items.length > limit && html`<${More} left=${items.length - limit} onMore=${() => setLimit(limit + FEED_PAGE)} />`}
    </div>`;
}
