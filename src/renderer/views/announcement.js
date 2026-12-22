// An announcement, in full.
import { html } from '../preact.js';
import { t } from '../i18n.js';
import { fmtDate, fmtTime } from '../format.js';
import { Icon } from '../icons.js';
import { Overlay, CoursePill, CloseButton, Meta, RichText, FileList } from '../components.js';

export function AnnouncementModal({ ctx, courseId, id, item, onClose }) {
  const course = ctx.course(courseId);
  const full = course?.announcements.find((x) => x.id === id);
  // Too old (or deleted) to still be in the course's list: show what the feed kept of it
  const a = full || { subject: item?.title || t('feed.announcement', ''), message: item?.text || '', author: item?.author, time: item?.time, attachments: [] };
  const url = `${ctx.siteUrl}/mod/forum/discuss.php?d=${id}`;
  return html`
    <${Overlay} onClose=${onClose}>
      <div class="card modal wide">
        <div class="row"><${CoursePill} course=${course} ctx=${ctx} /><span class="grow"></span><${CloseButton} onClose=${onClose} /></div>
        <h2 dir="auto" style=${{ marginTop: '12px' }}>${a.subject}</h2>
        <div class="muted small"><${Meta} items=${[a.author, a.time && t('ann.date', fmtDate(a.time, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }), fmtTime(a.time))]} /></div>
        ${!full && html`<p class="small warn-text">${t('ann.partial')}</p>`}
        <${RichText} text=${a.message} links=${a.links} ctx=${ctx} cls="announcement-body" />
        ${full && !a.message && !a.attachments.length && !a.links?.length && html`<p class="muted">${t('ann.empty')}</p>`}
        ${a.attachments.length > 0 && html`<${FileList} files=${a.attachments} ctx=${ctx} max=${20} />`}
        <button class="btn sm" style=${{ marginTop: '16px' }} onClick=${() => ctx.openInMoodle(url)}><${Icon} name="external" cls="sm" /> ${t('common.openInMoodle')}</button>
      </div>
    <//>`;
}
