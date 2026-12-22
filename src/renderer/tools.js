// Small tools shared by the screens.
import { html, useState, useEffect } from './preact.js';
import { t } from './i18n.js';
import { api } from './env.js';

export const sum = (list, f) => list.reduce((n, x) => n + f(x), 0);
// Translated texts holding a little HTML (<b>…</b>): only our own strings, never Moodle content
export const tHtml = (key, ...a) => html`<span dangerouslySetInnerHTML=${{ __html: t(key, ...a) }}></span>`;
export const cover = (c) => `linear-gradient(135deg, ${c} 0%, color-mix(in srgb, ${c} 55%, #1a1040) 100%)`;
export const uid = () => Math.random().toString(36).slice(2);

/** Readable error message: "[code] text" → translation of the code, when there is one. */
export function cleanErr(err) {
  const msg = String((err && err.message) || err).replace(/^Error invoking remote method '[^']+': /, '').replace(/^\w*Error: /, '');
  const m = /^\[(\w+)\]\s*(.*)$/s.exec(msg);
  if (!m) return msg;
  const tr = t('err.' + m[1]);
  return tr === 'err.' + m[1] ? m[2] : tr;
}
export const isCancelled = (err) => (err && err.code === 'cancelled') || /\[cancelled\]/.test(String(err && err.message));

/** Makes any element usable with the mouse, a finger and the keyboard. */
export const press = (fn) => ({
  role: 'button',
  tabIndex: 0,
  onClick: fn,
  onKeyDown: (e) => {
    if ((e.key !== 'Enter' && e.key !== ' ') || e.target !== e.currentTarget) return;
    e.preventDefault();
    fn(e);
  },
});

/** The whole row opens the item (easier to touch), except its buttons and links. */
export const pressRow = (open) => (e) => { if (!e.target.closest('button, a, [role="button"]') && !String(getSelection())) open(); };

/** Sync progress: tracked on its own, so that the whole screen isn't redrawn at each step. */
let progress = null;
const progressViews = new Set();
api.on('sync:progress', (p) => { progress = p; progressViews.forEach((set) => set(p)); });
export function useProgress() {
  const [p, set] = useState(progress);
  useEffect(() => { set(progress); progressViews.add(set); return () => progressViews.delete(set); }, []);
  return p;
}

/** Filters and expanded lists: found again when coming "back" to the screen. Without a name, nothing is kept. */
export const kept = new Map();
export const forget = (prefix) => { for (const k of [...kept.keys()]) if (k.startsWith(prefix)) kept.delete(k); };
export function useKept(key, initial) {
  const [value, set] = useState(kept.has(key) ? kept.get(key) : initial);
  return [value, (v) => { if (key) kept.set(key, v); set(v); }];
}
