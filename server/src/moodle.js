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
 */
const path = require('path');

const shared = (name) => require(path.join(__dirname, '..', '..', 'src', 'main', name));
const { MoodleClient, isAuthError } = shared('moodle-client.js');
const { fetchEverything, mapLimit } = shared('sync.js');

const DAY = 86400;

class MoodleService {
  /**
   * @param {object} opts
   * @param {string} opts.siteUrl   e.g. https://moodle.jct.ac.il
   * @param {string} opts.token     Moodle web-service token (moodle_mobile_app service)
   * @param {number} [opts.cacheSeconds=300]
   * @param {string} [opts.timeZone='Asia/Jerusalem']  used for human-readable dates
   * @param {Function} [opts.fetchImpl]
   */
  constructor({ siteUrl, token, cacheSeconds = 300, timeZone = 'Asia/Jerusalem', fetchImpl }) {
    if (!siteUrl || !token) throw new Error('MOODLE_URL and MOODLE_TOKEN are required');
    this.siteUrl = siteUrl.replace(/\/+$/, '');
    this.token = token;
    this.client = new MoodleClient(this.siteUrl, token, fetchImpl);
    this.cacheMs = cacheSeconds * 1000;
    this.timeZone = timeZone;
    this.cache = null; // { at, data }
    this.inflight = null;
    this.dateFormat = new Intl.DateTimeFormat('en-GB', {
      timeZone, weekday: 'short', day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit',
    });
  }

  /** All Moodle data (courses, contents, announcements, grades, deadlines, notifications), cached. */
  async getData({ refresh = false } = {}) {
    if (!refresh && this.cache && Date.now() - this.cache.at < this.cacheMs) return this.cache.data;
    if (!this.inflight) {
      this.inflight = fetchEverything(this.client, { now: nowS() })
        .then((data) => {
          this.cache = { at: Date.now(), data };
          return data;
        })
        .finally(() => { this.inflight = null; });
    }
    return this.inflight;
  }

  get lastSync() {
    return this.cache ? new Date(this.cache.at).toISOString() : null;
  }

  // ---------------------------------------------------------------------------
  // Formatting helpers
  // ---------------------------------------------------------------------------

  /** Removes the token from a Moodle URL and turns web-service file links into normal (browser) links. */
  publicUrl(url) {
    if (!url) return null;
    try {
      const u = new URL(url);
      u.searchParams.delete('token');
      u.searchParams.delete('wstoken');
      u.pathname = u.pathname.replace('/webservice/pluginfile.php', '/pluginfile.php');
      return u.toString();
    } catch {
      return null;
    }
  }

  when(ts) {
    if (!ts) return null;
    return { iso: new Date(ts * 1000).toISOString(), local: `${this.dateFormat.format(new Date(ts * 1000))} (${this.timeZone})` };
  }

  courseRef(course) {
    return course ? { id: course.id, name: course.fullname, short_name: course.shortname } : null;
  }

  file(f) {
    return {
      name: f.name,
      kind: f.type === 'url' ? 'link' : 'file',
      size_kb: f.size ? Math.round(f.size / 1024) : undefined,
      mimetype: f.mimetype || undefined,
      modified: this.when(f.time),
      url: f.type === 'url' ? f.url : this.publicUrl(f.url),
    };
  }

  module(m, { withFiles = true } = {}) {
    return {
      id: m.id,
      name: m.name,
      type: m.modname,
      url: this.publicUrl(m.url),
      description: m.description || undefined,
      restricted: m.visible ? undefined : true,
      availability: m.availability || undefined,
      completed: m.completion === 1 || m.completion === 2 ? true : undefined,
      dates: m.dates.length ? m.dates.map((d) => ({ label: d.label, ...this.when(d.time) })) : undefined,
      files: withFiles && m.files.length ? m.files.map((f) => this.file(f)) : undefined,
    };
  }

  /** Finds a course by numeric id or by (part of) its name / short name. */
  findCourse(data, ref) {
    if (ref === undefined || ref === null || ref === '') return null;
    const asNumber = Number(ref);
    if (Number.isInteger(asNumber) && String(ref).trim() !== '') {
      const byId = data.courses.find((c) => c.id === asNumber);
      if (byId) return byId;
    }
    const q = normalize(ref);
    const matches = data.courses.filter((c) => normalize(`${c.fullname} ${c.shortname}`).includes(q));
    if (matches.length === 1) return matches[0];
    if (matches.length > 1) {
      throw new UserError(`"${ref}" matches several courses: ${matches.map((c) => `${c.fullname} (id ${c.id})`).join('; ')}. Use the course id.`);
    }
    throw new UserError(`No course matches "${ref}". Call moodle_list_courses to see course names and ids.`);
  }

  // ---------------------------------------------------------------------------
  // Queries used by the MCP tools
  // ---------------------------------------------------------------------------

  async listCourses() {
    const data = await this.getData();
    return {
      site: data.site.name,
      student: data.site.user.fullname,
      courses: data.courses.map((c) => ({
        id: c.id,
        name: c.fullname,
        short_name: c.shortname,
        progress_percent: c.progress ?? undefined,
        course_grade: c.courseGrade || undefined,
        favourite: c.favourite || undefined,
        activities: c.sections.reduce((n, s) => n + s.modules.length, 0),
        files: c.sections.reduce((n, s) => n + s.modules.reduce((k, m) => k + m.files.length, 0), 0),
        announcements: c.announcements.length,
        last_access: this.when(c.lastaccess),
      })),
    };
  }

  /**
   * What changed since a date: new/updated activities and files, announcements, grades, notifications.
   * @param {object} q
   * @param {number} q.since  unix seconds
   * @param {string|number} [q.course]
   * @param {string[]} [q.types]  subset of files, activities, announcements, grades, notifications
   */
  async whatsNew({ since, course, types }) {
    const data = await this.getData();
    const want = new Set(types && types.length ? types : ['files', 'activities', 'announcements', 'grades', 'notifications']);
    const courses = course !== undefined && course !== null && course !== '' ? [this.findCourse(data, course)] : data.courses;
    const items = [];

    // Moodle's own change log per course (activities created/edited, files added) — the same API the
    // official Moodle app uses. Falls back to file timestamps when the site doesn't allow it.
    const updates = new Map();
    await mapLimit(courses, 4, async (c) => {
      const res = await this.client.tryCall('core_course_get_updates_since', { courseid: c.id, since }, null);
      for (const inst of res?.instances || []) {
        if (inst.contextlevel !== 'module') continue;
        const t = Math.max(0, ...(inst.updates || []).map((u) => u.timeupdated || 0));
        updates.set(inst.id, { time: t, what: (inst.updates || []).map((u) => u.name) });
      }
    });

    for (const c of courses) {
      for (const s of c.sections) {
        for (const m of s.modules) {
          if (!m.visible) continue;
          const newFiles = m.files.filter((f) => f.type !== 'url' && f.created >= since);
          const changedFiles = m.files.filter((f) => f.type !== 'url' && f.created < since && f.time >= since);
          const upd = updates.get(m.id);
          const isFileModule = m.modname === 'resource' || m.modname === 'folder';
          if (!newFiles.length && !changedFiles.length && !upd) continue;
          if (isFileModule ? !want.has('files') : !want.has('activities') && !(newFiles.length && want.has('files'))) continue;
          const allNew = m.files.length > 0 && newFiles.length === m.files.length;
          items.push({
            type: allNew ? (isFileModule ? 'new_files' : 'new_activity') : upd && !newFiles.length && !changedFiles.length ? 'activity_updated' : newFiles.length ? 'files_added' : 'files_updated',
            course: this.courseRef(c),
            section: s.name,
            activity: { id: m.id, name: m.name, type: m.modname, url: this.publicUrl(m.url) },
            new_files: newFiles.length ? newFiles.map((f) => this.file(f)) : undefined,
            updated_files: changedFiles.length ? changedFiles.map((f) => this.file(f)) : undefined,
            moodle_changes: upd ? upd.what : undefined,
            date: this.when(Math.max(upd?.time || 0, ...newFiles.map((f) => f.created), ...changedFiles.map((f) => f.time))),
          });
        }
      }
      if (want.has('announcements')) {
        for (const a of c.announcements.filter((x) => x.time >= since)) {
          items.push({ type: 'announcement', course: this.courseRef(c), subject: a.subject, author: a.author, date: this.when(a.time), message: a.message });
        }
      }
      if (want.has('grades')) {
        for (const g of c.grades.filter((x) => x.time >= since)) {
          items.push({ type: 'grade', course: this.courseRef(c), item: g.name, grade: g.grade, out_of: g.max ? Number(g.max) : undefined, percentage: g.percentage || undefined, feedback: g.feedback || undefined, date: this.when(g.time) });
        }
      }
    }
    if (want.has('notifications') && !course) {
      for (const n of data.notifications.filter((x) => x.time >= since)) {
        items.push({ type: 'notification', subject: n.subject, text: n.text, url: this.publicUrl(n.url), date: this.when(n.time) });
      }
    }
    items.sort((a, b) => (b.date?.iso || '').localeCompare(a.date?.iso || ''));
    return { since: this.when(since), count: items.length, items };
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
          course: c ? this.courseRef(c) : { name: d.courseName },
          due: this.when(d.time),
          status: d.time < now ? 'overdue' : d.time - now < DAY ? 'due within 24 hours' : `due in ${Math.ceil((d.time - now) / DAY)} days`,
          action: d.actionName || undefined,
          url: this.publicUrl(d.url),
        };
      });
    return { now: this.when(now), count: list.length, deadlines: list };
  }

  async course(ref, { includeFiles = true } = {}) {
    const data = await this.getData();
    const c = this.findCourse(data, ref);
    if (!c) throw new UserError('Give a course id or name.');
    return {
      ...this.courseRef(c),
      url: `${this.siteUrl}/course/view.php?id=${c.id}`,
      summary: c.summary || undefined,
      progress_percent: c.progress ?? undefined,
      course_grade: c.courseGrade || undefined,
      sections: c.sections
        .filter((s) => s.modules.length || s.summary)
        .map((s) => ({ name: s.name, summary: s.summary || undefined, activities: s.modules.map((m) => this.module(m, { withFiles: includeFiles })) })),
      announcements: c.announcements.length,
      grades: c.grades.length,
    };
  }

  async announcements({ course, limit = 10, since } = {}) {
    const data = await this.getData();
    const courses = course !== undefined && course !== null && course !== '' ? [this.findCourse(data, course)] : data.courses;
    const list = [];
    for (const c of courses) {
      for (const a of c.announcements) {
        if (since && a.time < since) continue;
        list.push({
          course: this.courseRef(c),
          subject: a.subject,
          author: a.author,
          date: this.when(a.time),
          message: a.message,
          attachments: a.attachments?.length ? a.attachments.map((f) => ({ name: f.name, url: this.publicUrl(f.url) })) : undefined,
        });
      }
    }
    list.sort((x, y) => y.date.iso.localeCompare(x.date.iso));
    return { count: Math.min(list.length, limit), total: list.length, announcements: list.slice(0, limit) };
  }

  async grades({ course } = {}) {
    const data = await this.getData();
    const courses = course !== undefined && course !== null && course !== '' ? [this.findCourse(data, course)] : data.courses;
    return {
      courses: courses
        .filter((c) => c.grades.length || c.courseGrade)
        .map((c) => ({
          ...this.courseRef(c),
          course_total: c.courseGrade || undefined,
          grades: c.grades.map((g) => ({
            item: g.name, grade: g.grade, out_of: g.max ? Number(g.max) : undefined, percentage: g.percentage || undefined,
            feedback: g.feedback || undefined, graded: this.when(g.time),
          })),
        })),
    };
  }

  async search(query, { limit = 30 } = {}) {
    const data = await this.getData();
    const terms = normalize(query).split(/\s+/).filter(Boolean);
    if (!terms.length) throw new UserError('Give at least one search word.');
    const hit = (text) => { const n = normalize(text); return terms.every((t) => n.includes(t)); };
    const results = [];
    for (const c of data.courses) {
      if (hit(`${c.fullname} ${c.shortname}`)) results.push({ kind: 'course', course: this.courseRef(c) });
      for (const s of c.sections) {
        for (const m of s.modules) {
          if (hit(`${m.name} ${m.description} ${s.name}`)) results.push({ kind: 'activity', course: this.courseRef(c), section: s.name, activity: this.module(m, { withFiles: false }) });
          for (const f of m.files) {
            if (f.type !== 'url' && hit(f.name)) results.push({ kind: 'file', course: this.courseRef(c), activity: m.name, file: this.file(f) });
          }
        }
      }
      for (const a of c.announcements) {
        if (hit(`${a.subject} ${a.message}`)) results.push({ kind: 'announcement', course: this.courseRef(c), subject: a.subject, date: this.when(a.time) });
      }
    }
    return { query, count: Math.min(results.length, limit), total: results.length, results: results.slice(0, limit) };
  }

  async overview({ days = 7, refresh = false } = {}) {
    const data = await this.getData({ refresh });
    const since = nowS() - days * DAY;
    const news = await this.whatsNew({ since });
    const dl = await this.deadlines({ daysAhead: 7, includeOverdue: true });
    const counts = {};
    for (const i of news.items) counts[i.type] = (counts[i.type] || 0) + 1;
    return {
      site: data.site.name,
      student: data.site.user.fullname,
      data_fetched_at: this.lastSync,
      courses: data.courses.map((c) => this.courseRef(c)),
      new_in_last_days: { days, counts, latest: news.items.slice(0, 15) },
      deadlines_next_7_days: dl.deadlines,
    };
  }
}

/** An error the assistant should see as a normal message (bad course name, empty search...). */
class UserError extends Error {}

function normalize(s) {
  return String(s || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');
}

function nowS() {
  return Math.floor(Date.now() / 1000);
}

module.exports = { MoodleService, UserError, isAuthError };
