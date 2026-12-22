// The current screen is kept in the browser history: "back" (browser, Android, iPhone gesture) returns
// to the previous screen instead of leaving the app. entry = { route, depth, key }; key is used to restore the position.

export const HOME = { route: { view: 'feed' }, depth: 0, key: 'home' };
export const savedEntry = (s) => (s && s.route && s.route.view ? { ...s, route: { ...s.route, highlight: undefined } } : HOME);
export function remember(entry, replace) {
  try { window.history[replace ? 'replaceState' : 'pushState'](entry, ''); } catch { /* too many screen changes in a row (Safari) */ }
}
/**
 * Where the reading was, for each screen of the history: the scroll offset and the first visible row. The row matters: in
 * a long course, rows never displayed only have an estimated height (content-visibility), so the offset alone would miss.
 */
export const positions = new Map();
const rowsOf = (el) => [...el.querySelectorAll('.module, .file')];
const offsetIn = (el, row) => row.getBoundingClientRect().top - el.getBoundingClientRect().top;
export function readPosition(el) {
  const rows = rowsOf(el);
  const i = rows.findIndex((row) => offsetIn(el, row) >= 0);
  return { scroll: el.scrollTop, row: i, y: i < 0 ? 0 : offsetIn(el, rows[i]) };
}
export function restorePosition(el, saved) {
  el.scrollTop = saved ? saved.scroll : 0;
  const row = saved && rowsOf(el)[saved.row];
  if (row) el.scrollTop += offsetIn(el, row) - saved.y;
}
