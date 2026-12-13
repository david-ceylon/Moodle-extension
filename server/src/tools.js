'use strict';
/**
 * MCP tools exposed to Claude. All are read-only.
 */
const { z } = require('zod');
const { McpServer } = require('@modelcontextprotocol/sdk/server/mcp.js');
const { UserError, isAuthError } = require('./moodle');

const DAY = 86400;
const READ_ONLY = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true };
const courseArg = z.union([z.number().int(), z.string().min(1)])
  .describe('Course id (number) or part of the course name / short name, e.g. "Algorithms" or "INF301".');

/** Parses `since` (ISO date or datetime) or `days` into unix seconds. */
function sinceFrom({ since, days }) {
  if (since) {
    const t = Date.parse(since);
    if (Number.isNaN(t)) throw new UserError(`Could not read the date "${since}". Use ISO format, e.g. 2026-12-01 or 2026-12-01T08:00:00Z.`);
    return Math.floor(t / 1000);
  }
  return Math.floor(Date.now() / 1000) - (days ?? 7) * DAY;
}

function buildMcpServer(moodle, { version = '1.0.0' } = {}) {
  const server = new McpServer(
    { name: 'moodle-plus', title: 'Moodle+', version },
    {
      instructions:
        'Read-only access to the student\'s Moodle (courses, files, assignments, deadlines, announcements, grades). ' +
        'Start with moodle_overview for a summary; use moodle_whats_new for anything new since a date. ' +
        'Dates are given in ISO and in the student\'s local time. Course and file names may be in Hebrew. ' +
        'URLs open in the student\'s browser (Moodle login required); they never contain credentials.',
    },
  );

  const run = (fn) => async (args) => {
    try {
      const result = await fn(args || {});
      return { content: [{ type: 'text', text: JSON.stringify(result, null, 1) }] };
    } catch (e) {
      const message = e instanceof UserError
        ? e.message
        : isAuthError(e)
          ? 'Moodle refused the stored access token (it may have expired). The owner must set a new MOODLE_TOKEN on the server.'
          : `Moodle could not be reached: ${e.message}`;
      return { isError: true, content: [{ type: 'text', text: message }] };
    }
  };

  server.registerTool('moodle_overview', {
    title: 'Moodle overview',
    description: 'Summary of the student\'s Moodle: courses, what is new in the last N days (files, activities, announcements, grades) and deadlines in the next 7 days. Good first call.',
    inputSchema: {
      days: z.number().int().min(1).max(60).optional().describe('How many past days count as "new" (default 7).'),
      refresh: z.boolean().optional().describe('Fetch fresh data from Moodle instead of the cache (data is cached for 5 minutes).'),
    },
    annotations: { ...READ_ONLY, title: 'Moodle overview' },
  }, run(({ days, refresh }) => moodle.overview({ days: days ?? 7, refresh: !!refresh })));

  server.registerTool('moodle_whats_new', {
    title: 'What\'s new on Moodle',
    description: 'Everything added or changed on Moodle since a date: new folders and files, updated files, new or edited activities (assignments, quizzes…), announcements, grades and Moodle notifications. Newest first.',
    inputSchema: {
      since: z.string().optional().describe('ISO date or datetime, e.g. "2026-12-01". Overrides `days`.'),
      days: z.number().int().min(1).max(120).optional().describe('Look back this many days (default 7).'),
      course: courseArg.optional(),
      types: z.array(z.enum(['files', 'activities', 'announcements', 'grades', 'notifications'])).optional()
        .describe('Only these kinds of items (default: all).'),
    },
    annotations: { ...READ_ONLY, title: 'What\'s new on Moodle' },
  }, run((a) => moodle.whatsNew({ since: sinceFrom(a), course: a.course, types: a.types })));

  server.registerTool('moodle_deadlines', {
    title: 'Upcoming deadlines',
    description: 'Assignments and quizzes to submit, sorted by due date, with overdue items first. Moodle hides items already submitted.',
    inputSchema: {
      days_ahead: z.number().int().min(1).max(180).optional().describe('How far ahead to look (default 14 days).'),
      include_overdue: z.boolean().optional().describe('Include overdue items (default true).'),
    },
    annotations: { ...READ_ONLY, title: 'Upcoming deadlines' },
  }, run((a) => moodle.deadlines({ daysAhead: a.days_ahead ?? 14, includeOverdue: a.include_overdue ?? true })));

  server.registerTool('moodle_list_courses', {
    title: 'List courses',
    description: 'The student\'s enrolled courses with ids, progress, course grade and counts of activities, files and announcements.',
    inputSchema: {},
    annotations: { ...READ_ONLY, title: 'List courses' },
  }, run(() => moodle.listCourses()));

  server.registerTool('moodle_course', {
    title: 'Course content',
    description: 'Full content of one course: sections, activities (with type, dates, availability, completion) and their files.',
    inputSchema: {
      course: courseArg,
      include_files: z.boolean().optional().describe('List the files of each activity (default true).'),
    },
    annotations: { ...READ_ONLY, title: 'Course content' },
  }, run((a) => moodle.course(a.course, { includeFiles: a.include_files ?? true })));

  server.registerTool('moodle_announcements', {
    title: 'Announcements',
    description: 'Teacher announcements (news forum posts) with their full text, newest first.',
    inputSchema: {
      course: courseArg.optional(),
      since: z.string().optional().describe('Only announcements after this ISO date.'),
      limit: z.number().int().min(1).max(50).optional().describe('Maximum number of announcements (default 10).'),
    },
    annotations: { ...READ_ONLY, title: 'Announcements' },
  }, run((a) => moodle.announcements({ course: a.course, limit: a.limit ?? 10, since: a.since ? sinceFrom({ since: a.since }) : undefined })));

  server.registerTool('moodle_grades', {
    title: 'Grades',
    description: 'Published grades with teacher feedback, per course.',
    inputSchema: { course: courseArg.optional() },
    annotations: { ...READ_ONLY, title: 'Grades' },
  }, run((a) => moodle.grades({ course: a.course })));

  server.registerTool('moodle_search', {
    title: 'Search Moodle',
    description: 'Search course names, activities, file names and announcements (all words must match, accents ignored).',
    inputSchema: {
      query: z.string().min(1).describe('Words to search for.'),
      limit: z.number().int().min(1).max(100).optional().describe('Maximum results (default 30).'),
    },
    annotations: { ...READ_ONLY, title: 'Search Moodle' },
  }, run((a) => moodle.search(a.query, { limit: a.limit ?? 30 })));

  return server;
}

module.exports = { buildMcpServer };
