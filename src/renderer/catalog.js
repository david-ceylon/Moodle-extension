// Kinds of activities and files: icon, colour and name of each one.
import { t } from './i18n.js';

export const PALETTE = ['#5b5bf0', '#e5484d', '#12a594', '#e2711d', '#8e4ec6', '#2f6fe4', '#d6409f', '#1d9a57', '#c28a00', '#0891b2', '#6e56cf', '#e54666'];

const MODS = {
  resource: { icon: 'file', color: '#2f6fe4' },
  folder: { icon: 'folder', color: '#d99100' },
  assign: { icon: 'clipboard', color: '#e2711d' },
  quiz: { icon: 'quiz', color: '#d6409f' },
  url: { icon: 'link', color: '#12a594' },
  forum: { icon: 'message', color: '#8e4ec6' },
  page: { icon: 'fileText', color: '#64748b' },
  book: { icon: 'book', color: '#0891b2' },
  lesson: { icon: 'book', color: '#0891b2' },
  glossary: { icon: 'book', color: '#0891b2' },
  wiki: { icon: 'edit', color: '#0891b2' },
  choice: { icon: 'check', color: '#1d9a57' },
  feedback: { icon: 'check', color: '#1d9a57' },
  workshop: { icon: 'users', color: '#6e56cf' },
  h5pactivity: { icon: 'sparkles', color: '#2f6fe4' },
  scorm: { icon: 'layers', color: '#2f6fe4' },
  bigbluebuttonbn: { icon: 'video', color: '#e5484d' },
  zoom: { icon: 'video', color: '#2f6fe4' },
  lti: { icon: 'external', color: '#64748b' },
};
export const modInfo = (m) => ({ ...(MODS[m] || { icon: 'layers', color: '#64748b' }), label: MODS[m] ? t('mod.' + m) : t('mod.other') });
export const newLabel = (m) => (MODS[m] && t('new.' + m) !== 'new.' + m ? t('new.' + m) : t('new.other'));

const FILE_KINDS = [
  ['pdf', '#e5484d', /^pdf$/],
  ['office', '#2f6fe4', /^(doc[xm]?|dotx|odt|rtf)$/],
  ['office', '#1d9a57', /^(xls[xmb]?|csv|ods)$/],
  ['office', '#e2711d', /^(ppt[xm]?|pps[xm]?|odp)$/],
  ['archive', '#8e4ec6', /^(zip|rar|7z|tar|gz|tgz)$/],
  ['media', '#12a594', /^(png|jpe?g|gif|svg|webp|bmp|tiff?|heic)$/],
  ['media', '#d6409f', /^(mp4|m4v|mov|avi|mkv|webm|mp3|m4a|wav|ogg)$/],
  ['code', '#475569', /^(py|java|c|cc|cpp|h|hpp|cs|js|ts|jsx|tsx|sql|ipynb|r|m|asm|s|v|vhd|html?|css|json|xml|ya?ml|sh|txt|md|tex)$/],
];
export const fileKind = (ext) => FILE_KINDS.find(([, , re]) => re.test(ext)) || ['', '#8a91a3'];
export const isLink = (f) => f.type === 'url';
