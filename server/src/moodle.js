'use strict';
/**
 * Read-only access to one Moodle account, shaped for an AI assistant.
 *
 * - Reuses the app's Moodle client and sync logic (src/main/moodle-client.js and src/main/sync.js).
 * - Fetches Moodle on demand and caches the result for a few minutes (the server sleeps when idle,
 *   so there is no background polling and nothing is stored on disk).
 * - "What's new" is computed from Moodle's own timestamps and from Moodle's
 *   core_course_get_updates_since API, so it needs no saved state.
 * - Every URL returned to the assistant is stripped of the Moodle token.
 * - Assistants refuse very large answers (a single course can hold 1000 files): every answer stays below
 *   MAX_CHARS, and says what was left out and how to get it.
 * - Moodle partly or completely unreachable: the previous data is used and the answer carries a `warning`.
 */
const path = require('path');

const shared = (name) => require(path.join(__dirname, '..', '..', 'src', 'main', name));
const { MoodleClient, isAuthError, isTransientError } = shared('moodle-client.js');
const { fetchEverything, mapLimit, cut } = shared('sync.js');

const DAY = 86400;
const MAX_CHARS = 60000;
const STALE_MAX = DAY * 1000; // when Moodle is down, data up to one day old is better than nothing…
const OUTAGE_PAUSE = 60 * 1000; // … and Moodle is left alone for a minute

// Moodle's change log also reports what is not news: what the student did themselves…
const OWN_ACTIONS = new Set(['completion', 'submissions', 'attempts', 'answers', 'tracks', 'timers', 'pagesviewed', 'questionattempts', 'attemptsfinished', 'attemptsunfinished']);
// … and grades, which are reported separately
const GRADE_CHANGES = new Set(['grades', 'gradeitems', 'outcomes', 'assessmentgrades', 'submissiongrades']);
const CHANGES = {
  configuration: 'activity added, or its settings / instructions edited',
  discussions: 'new messages in the forum',
  questions: 'questions changed',
  entries: 'new entries',
  pages: 'pages changed',
  messages: 'new messages',
  comments: 'new comments',
  ratings: 'new ratings',
};
const describeChange = (name) => CHANGES[name] || (/files$|^fileareas$/.test(name) ? 'files changed' : name);

class MoodleService {
  /**
   * @param {object} opts
   * @param {string} opts.siteUrl   e.g. https://moodle.jct.ac.il
   * @param {string} opts.token     Moodle web-service token (moodle_mobile_app service)
   * @param {number} [opts.cacheSeconds=300]
   * @param {string} [opts.timeZone='Asia/Jerusalem']  used for human-readable dates
   * @param {Function} [opts.fetchImpl]
   * @param {object} [opts.client]  replaces the Moodle client (tests)
   */
  constructor({ siteUrl, token, cacheSeconds = 300, timeZone = 'Asia/Jerusalem', fetchImpl, client }) {
    if (!siteUrl || !token) throw new Error('MOODLE_URL and MOODLE_TOKEN are required');
    this.siteUrl = siteUrl.replace(/\/+$/, '');
    this.token = token;
    this.client = client || new MoodleClient(this.siteUrl, token, fetchImpl);
    this.cacheMs = cacheSeconds * 1000;
    this.timeZone = timeZone;
    this.cache = null; // { at, data }
    this.inflight = null;
    this.outageAt = 0; // set when the last refresh failed and older data is being served
    this.changeLog = true; // false once Moodle says that it doesn't offer core_course_get_updates_since
    this.dateFormat = new Intl.DateTimeFormat('en-GB', {
      timeZone, weekday: 'short', day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit',
    });
    this.dayFormat = new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' });
  }

  /** All Moodle data (courses, contents, announcements, grades, deadlines, notifications), cached. */
  async getData({ refresh = false } = {}) {
    if (!refresh && this.cache && (Date.now() - this.cache.at < this.cacheMs || Date.now() - this.outageAt < OUTAGE_PAUSE)) return this.cache.data;
    if (!this.inflight) {
      // `prev`: whatever could not be checked this time keeps its previous value
      this.inflight = fetchEverything(this.client, { now: nowS(), prev: this.cache ? this.cache.data : null })
        .then((data) => {
          this.cache = { at: Date.now(), data };
          this.outageAt = 0;
          return data;
        })
        .catch((e) => {
          if (!isOutage(e) || !this.cache || Date.now() - this.cache.at > STALE_MAX) throw e;
          this.outageAt = Date.now();
          return this.cache.data;
        })
        .finally(() => { this.inflight = null; });
    }
    return this.inflight;
  }

  get lastSync() {
    return this.cache ? new Date(this.cache.at).toISOString() : null;
  }

  /** What the assistant must tell the student about the reliability of the last answer (null when all is well). */
  warning() {
    if (this.outageAt) return `Moodle is not answering right now: this answer uses the data fetched on ${this.when(this.cache.at / 1000).local}.`;
    const data = this.cache && this.cache.data;
    if (!data || !data.failed.length) return null;
    const names = { contents: 'course contents', assignments: 'files attached to assignments', grades: 'grades', forum: 'announcements', forums: 'announcements', deadlines: 'deadlines', notifications: 'notifications' };
    const parts = [...new Set(data.failed.map((part) => {
      const [kind, id] = part.split(':');
      const course = kind !== 'forum' && data.courses.find((c) => c.id === Number(id));
      return names[kind] + (course ? ` of "${course.title}"` : '');
    }))];
    return `Moodle did not answer for: ${parts.slice(0, 8).join(', ')}${parts.length > 8 ? `, and ${parts.length - 8} more` : ''}. This answer may be incomplete there; call moodle_overview with refresh=true to try again.`;
  }

  // ---------------------------------------------------------------------------
  // Formatting helpers
  // ---------------------------------------------------------------------------

  /** Link for the student's browser: no Moodle token, and normal file links instead of web-service ones. */
  publicUrl(url) {
    if (!url) return undefined;
    try {
      const u = new URL(url);
      if (!['http:', 'https:', 'mailto:'].includes(u.protocol)) return undefined;
      if (u.pathname.includes('pluginfile.php/')) {
        u.searchParams.delete('token');
        u.pathname = u.pathname.replace('/webservice/pluginfile.php', '/pluginfile.php').replace(/\/tokenpluginfile\.php\/[^/]+/, '/pluginfile.php');
      }
      if (u.href.includes(this.token)) return undefined; // whatever happens, the Moodle token never leaves the server
      // Hebrew letters stay readable: "%D7%90" takes six times more room than the letter, for the same address
      return u.href.replace(/%D7%(?:9[0-9A-F]|A[0-9A])/gi, decodeURIComponent);
    } catch {
      return undefined;
    }
  }

  when(ts) {
    if (!ts) return undefined;
    return { iso: new Date(ts * 1000).toISOString(), local: `${this.dateFormat.format(new Date(ts * 1000))} (${this.timeZone})` };
  }

  /** Local day, e.g. 2026-12-01. */
  day(ts) {
    return ts ? this.dayFormat.format(new Date(ts * 1000)) : undefined;
  }

  /**
   * Start of the period asked for, in unix seconds.
   * A date without time zone ("2026-12-01", "2026-12-01T08:00") is understood in the student's time zone.
   */
  since({ since, days = 7 }) {
    if (!since) return nowS() - days * DAY;
    const text = String(since).trim();
    const local = /^(\d{4}-\d{2}-\d{2})(?:[T ](\d{2}:\d{2}(?::\d{2})?)(?:\.\d+)?)?$/.exec(text);
    const t = local ? zonedTime(Date.parse(`${local[1]}T${local[2] || '00:00'}Z`), this.timeZone) : Date.parse(text);
    if (Number.isNaN(t)) throw new UserError(`Could not read the date "${since}". Use ISO format, e.g. 2026-12-01 or 2026-12-01T08:00:00Z.`);
    return Math.floor(t / 1000);
  }

  courseRef(course) {
    if (!course) return null;
    const code = course.shortname && course.shortname.length <= 16 && course.shortname !== course.title ? course.shortname : undefined;
    return { id: course.id, name: course.title, short_name: code };
  }

  links(list) {
    return list && list.length ? list.map((l) => ({ text: l.text === l.url ? undefined : l.text, url: this.publicUrl(l.url) })) : undefined;
  }

  file(f, { urls = true } = {}) {
    const link = f.type === 'url';
    return {
      name: f.name,
      kind: link ? 'link' : undefined,
      size_kb: f.size ? Math.max(1, Math.round(f.size / 1024)) : undefined,
      modified: this.day(f.time),
      url: urls || link ? this.publicUrl(f.url) : undefined,
    };
  }

  /** Pictures the teacher put in a text. */
  images(list) {
    return list && list.length ? list.map((f) => this.publicUrl(f.url)) : undefined;
  }

  /** Files of an activity: `max` of them, the others are only counted. */
  files(list, { max = Infinity, urls = true } = {}) {
    if (!list || !list.length) return undefined;
    const out = list.slice(0, max).map((f) => this.file(f, { urls }));
    if (list.length > max) out.push(`… and ${list.length - max} more files`);
    return out;
  }

  module(m, { withFiles = true, files = {}, text = 5000 } = {}) {
    return {
      id: m.id,
      name: m.name,
      type: m.modname,
      url: this.publicUrl(m.url),
      description: m.description ? cut(m.description, text) : undefined,
      links: this.links(m.links),
      images: this.images(m.images),
      restricted: m.visible ? undefined : true,
      availability: m.availability || undefined,
      completed: m.completion === 1 || m.completion === 2 ? true : undefined,
      dates: m.dates.length ? m.dates.map((d) => ({ label: d.label, ...this.when(d.time) })) : undefined,
      files: withFiles ? this.files(m.files, files) : undefined,
      files_count: !withFiles && m.files.length ? m.files.length : undefined,
    };
  }

  /** A course of a past semester (a student quickly has dozens): over, and neither favourite nor opened lately. */
  isPast(c, now = nowS()) {
    const over = c.enddate ? c.enddate < now - 14 * DAY : c.startdate > 0 && c.startdate < now - 330 * DAY;
    return over && !c.favourite && !(c.lastaccess > now - 14 * DAY);
  }

  /** Current courses first, then the most recent ones. */
  ordered(data) {
    const now = nowS();
    const rank = new Map(data.courses.map((c) => [c, this.isPast(c, now) ? 1 : 0]));
    return [...data.courses].sort((a, b) => rank.get(a) - rank.get(b) || Math.max(b.lastaccess, b.startdate) - Math.max(a.lastaccess, a.startdate));
  }

  /** Finds a course by numeric id, by its exact name, or by some words of its name. Null when no course was asked for. */
  findCourse(data, ref) {
    const q = normalize(ref);
    if (!q) return null;
    const byId = data.courses.find((c) => String(c.id) === String(ref).trim());
    if (byId) return byId;
    const words = q.split(' ');
    const starts = (text) => words.every((w) => (/^\d+$/.test(w) ? ` ${text} `.includes(` ${w} `) : ` ${text}`.includes(` ${w}`)));
    const list = this.ordered(data).map((c) => ({ c, title: normalize(c.title), names: [c.title, c.fullname, c.shortname].map(normalize) }));
    // From the most precise to the loosest: the first rule that finds something wins
    const matches = [
      (x) => x.names.includes(q),
      (x) => x.title.includes(q),
      (x) => starts(x.title),
      (x) => x.names.some((n) => n.includes(q)),
      (x) => starts(x.names.join(' ')),
      (x) => words.every((w) => x.names.join(' ').includes(w)),
    ].reduce((found, rule) => (found.length ? found : list.filter(rule)), []).map((x) => x.c);
    if (matches.length === 1) return matches[0];
    if (matches.length > 1) {
      const which = matches.slice(0, 10).map((c) => `${c.fullname} (id ${c.id}${c.startdate ? `, started ${this.day(c.startdate)}` : ''})`).join('; ');
      throw new UserError(`"${ref}" matches ${matches.length} courses: ${which}${matches.length > 10 ? '…' : ''}. Use the course id.`);
    }
    throw new UserError(`No course matches "${ref}". Call moodle_list_courses to see course names and ids.`);
  }

  /** The course asked for, or all of them (current ones first). */
  coursesFor(data, ref) {
    const one = this.findCourse(data, ref);
    return one ? [one] : this.ordered(data);
  }

  // ---------------------------------------------------------------------------
  // Queries used by the MCP tools
  // ---------------------------------------------------------------------------

  async listCourses() {
    const data = await this.getData();
    const now = nowS();
    return {
      site: data.site.name,
      student: data.site.user.fullname,
      courses: this.ordered(data).map((c) => ({
        id: c.id,
        name: c.fullname,
        short_name: c.shortname && c.shortname !== c.fullname ? c.shortname : undefined,
        past: this.isPast(c, now) || undefined,
        started: this.day(c.startdate),
        progress_percent: c.progress ?? undefined,
        course_grade: c.courseGrade || undefined,
        favourite: c.favourite || undefined,
        activities: sum(c.sections, (s) => s.modules.length),
        files: sum(c.sections, (s) => sum(s.modules, (m) => m.files.filter((f) => f.type !== 'url').length)),
        announcements: c.announcements.length,
        last_access: this.day(c.lastaccess),
      })),
    };
  }

  /**
   * Moodle's own change log (activities created or edited, files added): the API used by the official Moodle app.
   * Past courses are not asked for unless one is requested: their files, announcements and grades are still checked.
   * @returns {Promise<{changes: Map<number, {time: number, names: string[]}>, failed: object[]}>} changes by activity id, courses that did not answer
   */
  async changesSince(courses, since) {
    const changes = new Map();
    const failed = [];
    const now = nowS();
    const asked = courses.length === 1 ? courses : courses.filter((c) => !this.isPast(c, now));
    await mapLimit(asked, 6, async (c) => {
      if (!this.changeLog) return;
      let res;
      try {
        res = await this.client.call('core_course_get_updates_since', { courseid: c.id, since });
      } catch (e) {
        if (isAuthError(e)) throw e;
        if (isOutage(e)) failed.push(c);
        else if (['invalidfunction', 'invalidrecord', 'accessexception'].includes(e.code)) this.changeLog = false; // not offered by this site: file dates are used instead
        return;
      }
      for (const inst of (res && res.instances) || []) {
        if (inst.contextlevel !== 'module') continue;
        const updates = (inst.updates || []).filter((u) => !OWN_ACTIONS.has(u.name) && !GRADE_CHANGES.has(u.name));
        if (updates.length) changes.set(inst.id, { time: Math.max(0, ...updates.map((u) => u.timeupdated || 0)), names: updates.map((u) => u.name) });
      }
    });
    return { changes, failed };
  }

  /**
   * Everything that changed since a date, newest first (Moodle gives no date for some changes: they come last).
   * @param {boolean} [q.brief]  shorter texts and file lists (overview)
   */
  async collectNews(data, { since, course, types, brief = false }) {
    const want = new Set(types && types.length ? types : ['files', 'activities', 'announcements', 'grades', 'notifications']);
    const only = this.findCourse(data, course);
    const courses = only ? [only] : this.ordered(data);
    const log = want.has('files') || want.has('activities') ? await this.changesSince(courses, since) : { changes: new Map(), failed: [] };
    const text = brief ? 400 : 3000;
    const files = brief ? { max: 6, urls: false } : { max: 25 };
    const items = [];
    const add = (time, item) => items.push({ time: time || 0, item: { ...item, date: this.when(time) } });

    for (const c of courses) {
      const ref = this.courseRef(c);
      const news = c.announcements.filter((a) => a.time >= since);
      for (const s of c.sections) {
        for (const m of s.modules) {
          if (!m.visible) continue;
          const real = m.files.filter((f) => f.type !== 'url');
          const newFiles = real.filter((f) => f.created >= since);
          const changedFiles = real.filter((f) => f.created < since && f.time >= since);
          const touched = newFiles.length + changedFiles.length > 0;
          const change = log.changes.get(m.id);
          if (!touched && !change) continue;
          // A post in the announcements forum is listed as an announcement
          if (!touched && change.names.every((n) => n === 'discussions') && want.has('announcements') && news.some((a) => a.moduleId === m.id)) continue;
          const isFileModule = m.modname === 'resource' || m.modname === 'folder';
          if (!want.has(isFileModule ? 'files' : 'activities') && !(touched && want.has('files'))) continue;
          let type = 'activity_added_or_edited'; // also when all its files are new: Moodle doesn't say if the activity itself existed before
          if (newFiles.length && newFiles.length < real.length) type = 'files_added';
          else if (newFiles.length && isFileModule) type = 'new_files';
          else if (!newFiles.length && changedFiles.length) type = 'files_updated';
          add(Math.max(change ? change.time : 0, ...newFiles.map((f) => f.created), ...changedFiles.map((f) => f.time)), {
            type,
            course: ref,
            section: s.name,
            activity: { id: m.id, name: m.name, type: m.modname, url: this.publicUrl(m.url) },
            new_files: this.files(newFiles, files),
            updated_files: this.files(changedFiles, files),
            changes: touched ? undefined : [...new Set(change.names.map(describeChange))],
          });
        }
      }
      if (want.has('announcements')) {
        for (const a of news) {
          add(a.time, { type: 'announcement', course: ref, subject: a.subject, author: a.author, message: cut(a.message, text), links: this.links(a.links), attachments: a.attachments && a.attachments.length ? a.attachments.map((f) => f.name) : undefined });
        }
      }
      if (want.has('grades')) {
        for (const g of c.grades.filter((x) => x.time >= since)) add(g.time, { type: 'grade', course: ref, ...this.grade(g, 300) });
      }
    }
    if (want.has('notifications')) {
      for (const n of data.notifications.filter((x) => x.time >= since && (!only || x.courseId === only.id))) {
        const c = data.courses.find((x) => x.id === n.courseId);
        add(n.time, { type: 'notification', course: c ? this.courseRef(c) : undefined, subject: n.subject, text: n.text || undefined, url: this.publicUrl(n.url) });
      }
    }
    items.sort((a, b) => b.time - a.time);
    return {
      items: items.map((i) => i.item),
      incomplete: log.failed.length ? `Moodle did not answer for ${log.failed.slice(0, 5).map((c) => c.title).join(', ')}${log.failed.length > 5 ? '…' : ''}: edited activities may be missing there.` : undefined,
    };
  }

  /**
   * @param {object} q
   * @param {number} q.since  unix seconds
   * @param {string|number} [q.course]
   * @param {string[]} [q.types]  subset of files, activities, announcements, grades, notifications
   */
  async whatsNew(q) {
    const { items, incomplete } = await this.collectNews(await this.getData(), q);
    const shown = fitList(items);
    return {
      since: this.when(q.since),
      count: items.length,
      not_shown: items.length > shown.length ? `${items.length - shown.length} older items: ask for a shorter period, one course, or some types only.` : undefined,
      incomplete,
      items: shown,
    };
  }

  /** "due tomorrow", "due in 3 days": calendar days in the student's time zone. */
  dueStatus(time, now) {
    if (time < now) return 'overdue';
    const days = Math.round((Date.parse(this.day(time)) - Date.parse(this.day(now))) / (DAY * 1000));
    return days === 0 ? 'due today' : days === 1 ? 'due tomorrow' : `due in ${days} days`;
  }

  async deadlines({ daysAhead = 14, includeOverdue = true } = {}) {
    const data = await this.getData();
    const now = nowS();
    const list = data.deadlines
      .filter((d) => d.time <= now + daysAhead * DAY && (includeOverdue || d.time >= now))
      .sort((a, b) => a.time - b.time)
      .map((d) => {
        const c = data.courses.find((x) => x.id === d.courseId);
        return {
          name: d.name,
          type: d.modname,
          course: c ? this.courseRef(c) : { name: d.courseName || undefined },
          due: this.when(d.time),
          status: this.dueStatus(d.time, now),
          action: d.actionName || undefined,
          open: d.actionable ? undefined : false, // Moodle doesn't accept anything for now (not open yet, or closed)
          url: this.publicUrl(d.url),
        };
      });
    return { now: this.when(now), count: list.length, deadlines: list };
  }

  /** Content of a course, or of the sections whose name matches `section`. */
  async course(ref, { includeFiles = true, section } = {}) {
    const data = await this.getData();
    const c = this.findCourse(data, ref);
    if (!c) throw new UserError('Give a course id or name.');
    let sections = c.sections.filter((s) => s.modules.length || s.summary || s.links || s.images || s.labels || s.availability);
    if (normalize(section)) {
      const q = normalize(section);
      const exact = sections.filter((s) => normalize(s.name) === q);
      const found = exact.length ? exact : sections.filter((s) => normalize(s.name).includes(q));
      if (!found.length) throw new UserError(`No section of "${c.title}" matches "${section}". Sections: ${cut(sections.map((s) => s.name).join('; '), 3000)}.`);
      sections = found;
    }
    const missing = (c.missing || []).filter((k) => k !== 'D'); // D: files attached to assignments, which some sites don't give
    const info = {
      ...this.courseRef(c),
      full_name: c.fullname !== c.title ? c.fullname : undefined,
      url: `${this.siteUrl}/course/view.php?id=${c.id}`,
      started: this.day(c.startdate),
      progress_percent: c.progress ?? undefined,
      course_grade: c.courseGrade || undefined,
      summary: c.summary || undefined,
      announcements: c.announcements.length,
      grades: c.grades.length,
      unavailable: missing.length ? missing.map((k) => ({ C: 'content', A: 'announcements', G: 'grades' })[k]).join(', ') + ' (Moodle did not give access)' : undefined,
    };
    const describe = (options) => sections.map((s) => ({
      name: s.name,
      summary: cut(s.summary, options.text || 5000) || undefined,
      links: this.links(s.links),
      images: this.images(s.images),
      availability: s.availability || undefined,
      texts: s.labels ? s.labels.map((l) => ({ text: cut(l.text, options.text || 5000) || undefined, links: this.links(l.links), images: this.images(l.images) })) : undefined,
      activities: s.modules.map((m) => this.module(m, options)),
    }));
    const hint = 'Use `section` to see one section in full, or moodle_search to find a file.';
    return fit([
      () => ({ ...info, sections: describe({ withFiles: includeFiles }) }),
      () => ({ ...info, note: `Long course: files are listed without their links. ${hint}`, sections: describe({ withFiles: includeFiles, files: { urls: false }, text: 400 }) }),
      () => ({ ...info, note: `Long course: only some files are listed. ${hint}`, sections: describe({ withFiles: includeFiles, files: { max: 5, urls: false }, text: 200 }) }),
      () => ({ ...info, note: `Very long course: activities are listed without their files. ${hint}`, sections: sections.map((s) => ({ name: s.name, activities: s.modules.map((m) => ({ id: m.id, name: m.name, type: m.modname, files_count: m.files.length || undefined })) })) }),
      () => ({ ...info, note: `Very long course: only the sections are listed. ${hint}`, sections: sections.map((s) => ({ name: s.name, activities: s.modules.length, files: sum(s.modules, (m) => m.files.length) })) }),
    ]);
  }

  async announcements({ course, limit = 10, since } = {}) {
    const data = await this.getData();
    const list = [];
    const courses = this.coursesFor(data, course);
    for (const c of courses) {
      for (const a of c.announcements) if (!since || a.time >= since) list.push({ c, a });
    }
    list.sort((x, y) => y.a.time - x.a.time);
    const more = courses.some((c) => c.fullForums.length) ? 'Only the latest announcements of each forum are available here: older ones can be read on Moodle.' : '';
    const describe = (max) => list.slice(0, limit).map(({ c, a }) => ({
      course: this.courseRef(c),
      subject: a.subject,
      author: a.author,
      date: this.when(a.time),
      message: cut(a.message, max),
      links: this.links(a.links),
      attachments: a.attachments && a.attachments.length ? a.attachments.map((f) => ({ name: f.name, url: this.publicUrl(f.url) })) : undefined,
      url: `${this.siteUrl}/mod/forum/discuss.php?d=${a.id}`,
    }));
    const answer = (items, short = '') => ({
      count: items.length,
      total: list.length,
      note: [short, items.length === list.length && more].filter(Boolean).join(' ') || undefined,
      announcements: items,
    });
    return fit([
      () => answer(describe(Infinity)),
      () => answer(fitList(describe(2500)), 'Long messages are shortened: ask for one course with a small limit to read them in full.'),
    ]);
  }

  grade(g, feedback) {
    return { item: g.name, grade: g.grade || undefined, out_of: g.max ? Number(g.max) : undefined, percentage: g.percentage || undefined, feedback: g.feedback ? cut(g.feedback, feedback) : undefined };
  }

  async grades({ course } = {}) {
    const data = await this.getData();
    const courses = this.coursesFor(data, course).filter((c) => c.grades.length || c.courseGrade || (course && (c.missing || []).includes('G')));
    const describe = (feedback) => courses.map((c) => ({
      ...this.courseRef(c),
      past: this.isPast(c) || undefined,
      unavailable: (c.missing || []).includes('G') ? 'Moodle does not show the grades of this course' : undefined,
      course_total: c.courseGrade || undefined,
      grades: c.grades.map((g) => ({ ...this.grade(g, feedback), graded: this.day(g.time) })),
    }));
    return fit([
      () => ({ courses: describe(3000) }),
      () => {
        const shown = fitList(describe(200));
        return { note: `Teacher feedback is shortened${shown.length < courses.length ? ` and ${courses.length - shown.length} older courses are left out` : ''}: ask for one course to see everything.`, courses: shown };
      },
    ]);
  }

  /**
   * All the words must match. At least one must be in the item's own name or text; the others may be in the
   * name of its course, section or folder ("algorithms corrected exercise 2").
   */
  async search(query, { limit = 30 } = {}) {
    const data = await this.getData();
    const terms = normalize(query).split(' ').filter(Boolean);
    if (!terms.length) throw new UserError('Give at least one search word.');
    const results = [];
    const check = (own, around, build) => {
      const mine = normalize(own);
      const all = `${mine} ${normalize(around)}`;
      if (!terms.every((w) => all.includes(w))) return;
      const inName = terms.filter((w) => mine.includes(w)).length;
      if (inName) results.push({ score: inName, build });
    };
    for (const c of this.ordered(data)) {
      const names = `${c.fullname} ${c.shortname}`;
      const ref = this.courseRef(c);
      check(names, '', () => ({ kind: 'course', course: ref }));
      for (const s of c.sections) {
        for (const l of [{ text: s.summary, links: s.links }, ...(s.labels || [])]) check(`${l.text} ${(l.links || []).map((x) => x.text).join(' ')}`, `${s.name} ${names}`, () => ({ kind: 'text', course: ref, section: s.name, text: cut(l.text, 400) || undefined, links: this.links(l.links) }));
        for (const m of s.modules) {
          check(`${m.name} ${m.description}`, `${s.name} ${names}`, () => ({ kind: 'activity', course: ref, section: s.name, activity: this.module(m, { withFiles: false, text: 300 }) }));
          for (const f of m.files) {
            if (f.type !== 'url') check(f.name, `${m.name} ${s.name} ${names}`, () => ({ kind: 'file', course: ref, activity: m.name, file: this.file(f) }));
          }
        }
      }
      for (const a of c.announcements) check(`${a.subject} ${a.message}`, names, () => ({ kind: 'announcement', course: ref, subject: a.subject, date: this.when(a.time), message: cut(a.message, 400), links: this.links(a.links) }));
    }
    results.sort((a, b) => b.score - a.score); // stable: current courses stay first
    const shown = fitList(results.slice(0, limit).map((r) => r.build()));
    return { query, count: shown.length, total: results.length, results: shown };
  }

  async overview({ days = 7, refresh = false } = {}) {
    const data = await this.getData({ refresh });
    const now = nowS();
    const news = await this.collectNews(data, { since: now - days * DAY, brief: true });
    const dl = await this.deadlines({ daysAhead: 7, includeOverdue: true });
    const counts = {};
    for (const i of news.items) counts[i.type] = (counts[i.type] || 0) + 1;
    const current = this.ordered(data).filter((c) => !this.isPast(c, now));
    const past = data.courses.length - current.length;
    return {
      site: data.site.name,
      student: data.site.user.fullname,
      now: this.when(now),
      data_fetched_at: this.lastSync,
      courses: current.map((c) => this.courseRef(c)),
      past_courses: past ? `${past} more courses from past semesters: see moodle_list_courses.` : undefined,
      new_in_last_days: { days, total: news.items.length, counts, latest: news.items.slice(0, 15), incomplete: news.incomplete },
      deadlines_next_7_days: dl.deadlines,
    };
  }
}

/** An error the assistant should see as a normal message (bad course name, empty search...). */
class UserError extends Error {}

/** Moodle is unreachable or broken for now (as opposed to a refusal, or to a bug of this server). */
function isOutage(e) {
  return !!e && e.name === 'MoodleError' && isTransientError(e);
}

/** Tries the complete answer first, then shorter and shorter versions, until one is small enough. */
function fit(versions, max = MAX_CHARS) {
  let result;
  for (const build of versions) {
    result = build();
    if (JSON.stringify(result).length <= max) break;
  }
  return result;
}

/** The first items of a list, as many as an answer can hold. */
function fitList(items, max = MAX_CHARS) {
  let size = 0;
  const end = items.findIndex((item, i) => { size += JSON.stringify(item).length + 1; return i > 0 && size > max; });
  return end < 0 ? items : items.slice(0, end);
}

/** For comparisons: no accents, Hebrew vowel points, punctuation, invisible characters or double spaces. */
function normalize(s) {
  return String(s ?? '').normalize('NFKD').toLowerCase()
    .replace(/[\u0300-\u036f\u0591-\u05bd\u05bf-\u05c7\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff]/g, '')
    .replace(/["'\u05f3\u05f4\u2018-\u201f\u00ab\u00bb`]/g, '')
    .replace(/[\s\u05be.,;:!?()[\]{}/\\|_\u2010-\u2015-]+/g, ' ')
    .trim();
}

/** Offset of a time zone at a given moment, in milliseconds. */
function zoneOffset(ms, timeZone) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', {
    timeZone, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric',
  }).formatToParts(new Date(ms)).map((x) => [x.type, Number(x.value)]));
  return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) - Math.floor(ms / 1000) * 1000;
}

/** Wall-clock time (given as if it were UTC) in a time zone → real time, in milliseconds. */
function zonedTime(wall, timeZone) {
  if (Number.isNaN(wall)) return NaN;
  return wall - zoneOffset(wall - zoneOffset(wall, timeZone), timeZone);
}

function sum(list, fn) {
  return list.reduce((n, x) => n + fn(x), 0);
}

function nowS() {
  return Math.floor(Date.now() / 1000);
}

module.exports = { MoodleService, UserError, isAuthError, isOutage, MAX_CHARS };
