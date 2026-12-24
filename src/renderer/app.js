// Moodle+ — interface (Preact + htm, no build step). This file holds the state of the app and shows the right screen.
import { html, render, useState, useEffect, useLayoutEffect, useMemo, useRef, useCallback, useErrorBoundary } from './preact.js';
import { t, setLang } from './i18n.js';
import { nowS, courseName, courseActivity, subfolder, isolate, fileNameOf } from './format.js';
import { api, IS_DESKTOP, DAY } from './env.js';
import { Icon } from './icons.js';
import { PALETTE, isLink } from './catalog.js';
import { uid, isCancelled, cleanErr, forget, kept, sum } from './tools.js';
import { badgeText, Empty } from './components.js';
import { savedEntry, positions, readPosition, remember, HOME, restorePosition } from './history.js';
import { LoginScreen, PairingModal } from './views/login.js';
import { Crash, FirstSync, SyncBar, Sidebar, Topbar, SyncNotice, Safe, BottomNav } from './views/layout.js';
import { FeedView } from './views/feed.js';
import { DeadlinesView } from './views/deadlines.js';
import { CoursesView } from './views/courses.js';
import { CourseView } from './views/course.js';
import { FilesView } from './views/files.js';
import { GradesView } from './views/grades.js';
import { Palette } from './views/search.js';
import { SettingsModal } from './views/settings.js';
import { FollowModal } from './views/follow.js';
import { AnnouncementModal } from './views/announcement.js';

const TITLES = { feed: 'nav.feed', deadlines: 'nav.deadlines', courses: 'nav.courses', files: 'nav.files', grades: 'nav.grades' };
const VIEWS = { feed: FeedView, deadlines: DeadlinesView, courses: CoursesView, files: FilesView, grades: GradesView };

/** Language on first launch: Hebrew if the browser is in Hebrew, otherwise French (English is chosen in the settings). */
function App() {
  const [state, setState] = useState(null);
  const [fatal, setFatal] = useState(null);
  const [entry, setEntry] = useState(() => savedEntry(window.history.state));
  const [overlay, setOverlay] = useState(null); // open window: { type: 'search' | 'settings' | 'pairing' | 'announcement', … }
  const [toasts, setToasts] = useState([]);
  const [expired, setExpired] = useState(null); // expired session: 'ask' (sign-in screen) or 'offline' (go on with the saved data)
  const content = useRef(null);
  const live = useRef({}); // up-to-date values for what runs later (events, timers)
  live.current = { entry, overlay, state, signedOut: !state?.loggedIn || expired === 'ask' };
  const { route } = entry;
  const data = state?.loggedIn ? state.data : null;
  const feed = state?.feed || [];
  const unfollowed = state?.settings?.unfollowed;
  const off = useMemo(() => new Set(unfollowed || []), [unfollowed]); // courses that aren't followed

  // ---------- Messages ----------
  /** Shows a message; returns a function that removes it. `sticky`: stays until it is removed. */
  const toast = useCallback((text, { type = '', sticky = false } = {}) => {
    const id = uid();
    const close = () => setToasts((list) => list.filter((x) => x.id !== id));
    setToasts((list) => [...list.slice(-2), { id, text, type, close }]);
    if (!sticky) setTimeout(close, type === 'error' ? 7000 : 4500);
    close.update = (next) => setToasts((list) => list.map((x) => (x.id === id ? { ...x, text: next } : x)));
    return close;
  }, []);
  const expiredAt = useRef(-Infinity);
  const fail = (e) => {
    const explained = performance.now() - expiredAt.current < 1000; // the "session expired" screen has just opened
    if (!explained && !isCancelled(e)) toast(cleanErr(e), { type: 'error' });
  };
  /** Runs an action and reports its failure. The call starts at once: the iPhone only opens a tab during the tap. */
  const attempt = async (fn) => { try { return await fn(); } catch (e) { fail(e); return undefined; } };

  // ---------- Navigation ----------
  const savePosition = () => { if (content.current) positions.set(live.current.entry.key, readPosition(content.current)); };
  const go = (next) => {
    const cur = live.current.entry;
    const same = cur.route.view === next.view && cur.route.courseId === next.courseId;
    savePosition();
    setOverlay(null);
    if (!same) forget(next.view === 'course' ? `course:${next.courseId}:` : next.view + ':');
    const e = { route: { ...next, n: uid() }, depth: same ? cur.depth : cur.depth + 1, key: same ? cur.key : uid() };
    remember(e, same);
    setEntry(e);
    if (same && !next.highlight && content.current) content.current.scrollTop = 0;
    return e;
  };
  const replace = (next) => { const e = { ...live.current.entry, route: next }; remember(e, true); setEntry(e); };
  /** New sign-in or sign-out: start again from the first screen, keeping nothing of the previous account. */
  const restart = () => {
    kept.clear();
    positions.clear();
    setOverlay(null);
    if (live.current.entry.depth > 0) window.history.go(-live.current.entry.depth); // goes back to the first screen of the history
    else remember(HOME, true);
    setEntry(HOME);
  };
  /**
   * Screen of a notification that was touched. The background task may have found something this page doesn't know yet:
   * the course is shown at once, then what it is about as soon as a sync has brought it.
   */
  const openRoute = async ({ open, ...next }, s = live.current.state) => {
    if (!s?.loggedIn) return;
    const known = (st) => {
      if (next.view !== 'course') return true;
      const c = st.data?.courses.find((x) => x.id === next.courseId);
      return !!c && (!open || c.announcements.some((x) => x.id === open)) && (!next.highlight || c.sections.some((x) => x.modules.some((m) => m.id === next.highlight)));
    };
    const ready = known(s);
    const { n } = go(ready ? next : { ...next, highlight: undefined }).route;
    if (!ready) {
      const r = await attempt(() => api.sync());
      if (!r) return; // no network…: the error has been shown
      setState(r.state);
      if (live.current.entry.route.n !== n || live.current.overlay) return; // the user is already elsewhere
      if (next.highlight) replace({ ...next, n: uid() });
    }
    if (open) ctx.showAnnouncement(next.courseId, open);
  };
  const back = () => {
    const { overlay: open, entry: cur, signedOut } = live.current;
    if (open) return setOverlay(null);
    if (!signedOut && cur.depth > 0) return window.history.back();
    if (!signedOut && cur.route.view !== 'feed') return replace(HOME.route);
    if (api.exitApp) api.exitApp(); // Android: minimises the app
  };
  useLayoutEffect(() => { if (content.current) restorePosition(content.current, positions.get(entry.key)); }, [entry.key]);

  // ---------- Start and events ----------
  const handlers = useRef({});
  handlers.current = { openRoute, back };
  const start = () => {
    setFatal(null);
    api.getState().then((s) => {
      setState(s);
      if (s.route) handlers.current.openRoute(s.route, s); // opened by touching a notification
    }).catch(setFatal);
  };
  useEffect(() => {
    start();
    const onPop = (e) => {
      const { entry: cur, overlay: open } = live.current;
      if (open) { // "back" first closes the open window
        setOverlay(null);
        remember(cur, false);
        return;
      }
      if (content.current) positions.set(cur.key, readPosition(content.current));
      setEntry(savedEntry(e.state));
    };
    window.addEventListener('popstate', onPop);
    const offs = [
      () => window.removeEventListener('popstate', onPop),
      api.on('state', (s) => { setState(s); if (!s.syncError && !s.syncing) setExpired(null); }),
      api.on('auth:expired', () => { expiredAt.current = performance.now(); setOverlay(null); setExpired('ask'); }),
      api.on('navigate', (r) => handlers.current.openRoute(r)),
      api.on('back', () => handlers.current.back()),
    ];
    return () => offs.forEach((f) => f && f());
  }, []);

  // Durations and countdowns: the screen is refreshed every 30 s, and as soon as the app is shown again
  const [, setTick] = useState(0);
  useEffect(() => {
    const refresh = () => { if (document.visibilityState === 'visible') setTick((x) => x + 1); };
    const timer = setInterval(refresh, 30000);
    document.addEventListener('visibilitychange', refresh);
    return () => { clearInterval(timer); document.removeEventListener('visibilitychange', refresh); };
  }, []);

  useEffect(() => {
    const theme = state?.settings?.theme;
    if (theme === 'light' || theme === 'dark') document.documentElement.dataset.theme = theme;
    else delete document.documentElement.dataset.theme;
  }, [state?.settings?.theme]);

  useEffect(() => {
    const onKey = (e) => {
      if (!e.key) return; // browser autofill
      if (e.key === 'Escape') return setOverlay(null);
      if (!(e.ctrlKey || e.metaKey) || e.altKey || e.shiftKey) return;
      // Hebrew keyboard: the K key gives "ל" → look at the key itself
      const key = /^[a-z]$/i.test(e.key) ? e.key.toLowerCase() : String(e.code).replace(/^Key/, '').toLowerCase();
      if (key === 'k' && data) { e.preventDefault(); setOverlay((open) => (open?.type === 'search' ? null : { type: 'search' })); }
      if (key === 'r' && IS_DESKTOP && data) { e.preventDefault(); ctx.sync(); } // in a browser, Ctrl+R reloads the page
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  // ---------- Computed data ----------
  const { courses, byId, colors, fileCounts } = useMemo(() => {
    const list = data?.courses || [];
    const activity = new Map(list.map((c) => [c.id, courseActivity(c)]));
    return {
      // Favourites first, then the most recent ones; at the end, those the student hid in Moodle
      // Courses that aren't followed come last
      courses: [...list].sort((a, b) => (off.has(a.id) - off.has(b.id)) || (b.favourite - a.favourite) || (a.hidden - b.hidden) || activity.get(b.id) - activity.get(a.id)),
      byId: new Map(list.map((c) => [c.id, c])),
      colors: new Map([...list].sort((a, b) => a.id - b.id).map((c, i) => [c.id, PALETTE[i % PALETTE.length]])),
      fileCounts: new Map(list.map((c) => [c.id, sum(c.sections, (s) => sum(s.modules, (m) => m.files.filter((f) => !isLink(f)).length))])),
    };
  }, [data, off]);

  // News and deadlines of courses that aren't followed don't appear (the course page still shows its deadlines)
  const shown = useMemo(() => (data ? { ...state, feed: feed.filter((i) => !off.has(i.courseId)), data: { ...data, deadlines: (data.deadlines || []).filter((d) => !off.has(d.courseId)) } } : state), [state, off]);
  const news = useMemo(() => {
    const unread = (shown?.feed || []).filter((i) => !i.read);
    const byCourse = {};
    const newModules = new Set();
    const newFiles = new Set(); // only the files added or changed, not the whole folder that holds them
    const newAnnouncements = new Set();
    const newGrades = new Set(); // "course:grade"
    for (const i of unread) {
      if (i.courseId) byCourse[i.courseId] = (byCourse[i.courseId] || 0) + 1;
      if (i.moduleId && i.type !== 'grade') newModules.add(i.moduleId);
      for (const f of i.files || []) newFiles.add(`${i.moduleId}:${f.path}`);
      if (i.type === 'announcement') newAnnouncements.add(i.announcementId);
      if (i.type === 'grade') newGrades.add(i.id.split(':').slice(1, 3).join(':')); // g:<course>:<grade>:…
    }
    return { unread: unread.length, byCourse, newModules, newFiles, newAnnouncements, newGrades };
  }, [shown]);
  const now = nowS();
  const due = (days) => (shown?.data?.deadlines || []).filter((d) => d.time > now && d.time < now + days * DAY).length;
  const counts = { ...news, urgent: due(2), week: due(7) };
  if (route.fresh) { // feed item just touched: it counts as read, but the course screen still shows what is new
    counts.newModules = new Set([...news.newModules, route.fresh.id]);
    counts.newFiles = new Set([...news.newFiles, ...route.fresh.files.map((f) => `${route.fresh.id}:${f}`)]);
  }
  useEffect(() => { document.title = counts.unread ? `(${badgeText(counts.unread)}) Moodle+` : 'Moodle+'; }, [counts.unread]);

  // ---------- Actions ----------
  const setFeed = (f) => { if (f) setState((s) => ({ ...s, feed: f })); };
  const readWhere = (test) => {
    const ids = (live.current.state?.feed || []).filter((i) => !i.read && test(i)).map((i) => i.id);
    if (ids.length) ctx.markRead(ids);
  };
  const ctx = {
    courses,
    course: (id) => byId.get(id),
    color: (id) => colors.get(id) || '#8a91a3',
    fileCount: (id) => fileCounts.get(id) || 0,
    siteUrl: state?.data?.site?.url,
    toast, go, replace,
    openPalette: () => setOverlay({ type: 'search' }),
    openSettings: () => setOverlay({ type: 'settings' }),
    openPairing: () => setOverlay({ type: 'pairing' }),
    openFollow: () => setOverlay({ type: 'follow' }),
    follows: (id) => !off.has(id),
    /** Follows (or stops following) one or several courses. The Moodle is noted: these ids only make sense there. */
    setFollow: (ids, on) => {
      const next = new Set(off);
      for (const id of [].concat(ids)) { if (on) next.delete(id); else next.add(id); }
      ctx.setSettings({ unfollowed: [...next], unfollowedSite: state.account?.siteUrl });
    },
    /** What a course may announce: 'all', 'important' (announcements, grades, deadlines) or 'none'. */
    levelOf: (id) => state.settings.courseLevels?.[id] || 'all',
    setLevel: (id, level) => {
      const { [id]: _, ...levels } = state.settings.courseLevels || {};
      ctx.setSettings({ courseLevels: level === 'all' ? levels : { ...levels, [id]: level }, unfollowedSite: state.account?.siteUrl });
    },
    signInAgain: () => setExpired('ask'),

    sync: () => attempt(async () => {
      const r = await api.sync();
      setState(r.state);
      setExpired(null);
      toast(r.newItems ? t('toast.found', r.newItems) : t('toast.upToDate'));
    }),
    markRead: async (ids) => setFeed(await attempt(() => api.markRead(ids))),
    markUnread: async (id) => setFeed(await attempt(() => api.markUnread(id))),
    markModuleRead: (moduleId) => readWhere((i) => i.moduleId === moduleId && i.type !== 'grade'),
    markGradesRead: (courseId) => readWhere((i) => i.courseId === courseId && i.type === 'grade'),
    showAnnouncement: (courseId, id, item) => {
      const known = item || (live.current.state?.feed || []).find((i) => i.type === 'announcement' && i.announcementId === id);
      setOverlay({ type: 'announcement', courseId, id, item: known });
      if (known && !known.read) ctx.markRead([known.id]);
    },

    openInMoodle: (url) => attempt(() => api.openInMoodle(url)),
    openFile: (f) => {
      // On the computer, the file is downloaded first: the message stays meanwhile
      const done = IS_DESKTOP ? toast(t('toast.opening', isolate(f.name)), { sticky: true }) : () => {};
      return attempt(() => api.openFile({ url: f.url, name: f.name, time: f.time })).finally(done);
    },
    /** Link found in a course or an announcement: Moodle file or page (opened signed in), otherwise the browser. */
    openLink: (url) => {
      let ours = false;
      try { ours = new URL(url).host === new URL(state.account.siteUrl).host; } catch { /* incomplete address: refused later on */ }
      if (ours && /\/pluginfile\.php\//.test(url)) return ctx.openFile({ url, name: fileNameOf(url) });
      return attempt(() => (ours ? api.openInMoodle(url) : api.openExternal(url)));
    },
    saveFile: async (f) => { if (await attempt(() => api.saveFile({ url: f.url, name: f.name }))) toast(t('toast.saved')); },
    /** `list`: [[file, activity?], …] — stored in one subfolder per Moodle folder. */
    saveMany: async (list, folderName) => {
      const files = list.map(([f, m]) => ({ url: f.url, name: f.name, size: f.size, folder: [m && m.modname === 'folder' ? m.name.replace(/\//g, '-') : '', subfolder(f)].filter(Boolean).join('/') }));
      const done = toast(t('toast.downloading', files.length), { sticky: true });
      const id = uid();
      const stop = api.on('files:progress', (p) => { if (p.id === id) done.update(t('toast.progress', p.done, p.total)); }); // Android only
      const r = await attempt(() => api.saveMany({ files, folderName, id })).finally(() => { stop(); done(); });
      if (!r) return;
      const text = r.failed ? t('toast.partial', r.saved, r.failed) : r.waiting ? t('toast.waiting', r.saved, r.waiting) : t('toast.folderSaved');
      toast(r.folder ? `${text} ${t('toast.where', isolate(r.folder))}` : text, { type: r.failed ? 'error' : '' });
    },

    copy: (text, message) => attempt(async () => { await api.copy(text); toast(t(message)); }),
    copyMyLink: () => attempt(async () => { await api.copy(await api.pairingLink()); toast(t('set.linkCopied')); }),
    copyToken: () => window.confirm(t('set.mcpConfirm')) && attempt(async () => { await api.copy((await api.exportToken()).token); toast(t('set.mcpCopied')); }),
    setSettings: (patch) => attempt(async () => {
      setState((s) => ({ ...s, settings: { ...s.settings, ...patch } })); // right away: a switch must not wait
      const settings = await api.setSettings(patch);
      setState((s) => ({ ...s, settings }));
    }),
    allowNotifications: () => attempt(async () => { const notifPermission = await api.requestNotifications(); setState((s) => ({ ...s, notifPermission })); }),
    testNotification: () => attempt(async () => { await api.testNotification(); toast(t('set.notif.sent')); }),
    logout: (forgetDevice) => {
      if (!window.confirm(t(forgetDevice ? 'set.forgetConfirm' : 'set.logoutConfirm'))) return;
      attempt(async () => { const s = await api.logout({ forgetDevice }); restart(); setExpired(null); setState(s); });
    },
  };

  const toastZone = html`<div class="toast-zone" role="status">${toasts.map((x) => html`<div key=${x.id} class=${'toast ' + x.type} onClick=${x.close}>${x.text}</div>`)}</div>`;

  if (fatal) return html`<${Crash} error=${fatal} onRetry=${start} />`;
  if (!state) return null;
  setLang(state.settings.lang);

  if (!state.loggedIn || expired === 'ask') {
    return html`
      <${LoginScreen} key=${expired ? 'again' : 'first'} onLang=${(lang) => ctx.setSettings({ lang })} expiredAccount=${expired && state.loggedIn ? state.account : null}
        onOffline=${() => setExpired('offline')} onLoggedIn=${(s) => { restart(); setExpired(null); setState(s); }} />
      ${toastZone}`;
  }

  const course = route.view === 'course' ? ctx.course(route.courseId) : null;
  const title = course ? courseName(course) : t(TITLES[route.view] || 'nav.courses');
  const backButton = route.view === 'course' && html`<button class="btn ghost icon-only" title=${t('common.back')} onClick=${() => (entry.depth ? back() : go({ view: 'courses' }))}><${Icon} name="back" cls="flip-rtl" /></button>`;
  const View = VIEWS[route.view];
  let view;
  if (!data) view = html`<${FirstSync} ctx=${ctx} state=${state} />`;
  else if (course) view = html`<${CourseView} key=${course.id} course=${course} ctx=${ctx} state=${state} route=${route} counts=${counts} />`;
  else if (View) view = html`<${View} ctx=${ctx} state=${shown} counts=${counts} />`;
  else view = html`<div class="content-inner"><${Empty} icon="book" title=${t('course.notFound')} text=${t('course.notFoundText')}><button class="btn" onClick=${() => go({ view: 'courses' })}>${t('nav.courses')}</button><//></div>`;

  const close = () => setOverlay(null);
  return html`
    <${SyncBar} />
    <div class="layout">
      <${Sidebar} ctx=${ctx} route=${route} state=${state} counts=${counts} />
      <main class="main">
        <${Topbar} title=${title} ctx=${ctx} state=${state} left=${backButton} />
        <div class="content" ref=${content}>
          ${data && html`<${SyncNotice} ctx=${ctx} state=${state} expired=${expired === 'offline'} />`}
          <${Safe} key=${route.view + (route.courseId || '')} ctx=${ctx}>${view}<//>
        </div>
      </main>
    </div>
    <${BottomNav} ctx=${ctx} route=${route} counts=${counts} />
    ${overlay?.type === 'pairing' && html`<${PairingModal} ctx=${ctx} onClose=${close} />`}
    ${overlay?.type === 'follow' && data && html`<${FollowModal} ctx=${ctx} onClose=${close} />`}
    ${overlay?.type === 'search' && data && html`<${Palette} ctx=${ctx} onClose=${close} />`}
    ${overlay?.type === 'settings' && html`<${SettingsModal} state=${state} ctx=${ctx} onClose=${close} />`}
    ${overlay?.type === 'announcement' && data && html`<${AnnouncementModal} ctx=${ctx} courseId=${overlay.courseId} id=${overlay.id} item=${overlay.item} onClose=${close} />`}
    ${toastZone}`;
}

/** Last safety net: an error outside the screens (menu, search, settings…) doesn't leave a blank page. */
function Root() {
  const [error, reset] = useErrorBoundary((e) => console.error(e));
  return error ? html`<${Crash} error=${error} onRetry=${reset} />` : html`<${App} />`;
}

render(html`<${Root} />`, document.getElementById('app'));
