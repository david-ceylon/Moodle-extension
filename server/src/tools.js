'use strict';
/**
 * MCP tools exposed to Claude. All are read-only.
 */
const { z } = require('zod');
const { McpServer } = require('@modelcontextprotocol/sdk/server/mcp.js');
const { UserError, isAuthError, isOutage } = require('./moodle');
const { version: VERSION } = require('../package.json');

const READ_ONLY = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true };
const courseArg = z.union([z.number().int(), z.string().min(1)])
  .describe('Course id (number) or part of the course name / short name, e.g. "Algorithms" or "INF301".');

/** Error text for the assistant: what happened, and what can be done about it. */
function explain(e) {
  if (e instanceof UserError) return e.message;
  if (isAuthError(e)) return 'Moodle refused the stored access token (it may have expired). The owner must set a new MOODLE_TOKEN on the server.';
  const detail = String((e && e.message) || e);
  if (detail.startsWith('[maintenance]')) return 'Moodle is under maintenance. Try again later.';
  const text = detail.replace(/^\[\w+\] /, '');
  if (isOutage(e)) return `Moodle is not answering right now (${text}). Try again in a few minutes.`;
  if (e && e.name === 'MoodleError') return `Moodle answered with an error: ${text}`;
  console.error('Tool failed:', e);
  return `Unexpected error in the Moodle+ server: ${text}`;
}

function buildMcpServer(moodle, { version = VERSION } = {}) {
  const server = new McpServer(
    { name: 'moodle-plus', title: 'Moodle+', version },
    {
      instructions:
        'Read-only access to the student\'s Moodle (courses, files, assignments, deadlines, announcements, grades). ' +
        'Start with moodle_overview for a summary; use moodle_whats_new for anything new since a date. ' +
        'Dates are given in ISO and in the student\'s local time. Course and file names may be in Hebrew. ' +
        'Courses of past semesters are marked `past`. When an answer has a `warning`, `incomplete` or `note` field, tell the student. ' +
        'URLs open in the student\'s browser (Moodle login required); they never contain credentials.',
    },
  );

  const run = (fn) => async (args) => {
    try {
      const result = await fn(args || {});
      const warning = moodle.warning();
      return { content: [{ type: 'text', text: JSON.stringify(warning ? { warning, ...result } : result) }] };
    } catch (e) {
      return { isError: true, content: [{ type: 'text', text: explain(e) }] };
    }
  };

  server.registerTool('moodle_overview', {
    title: 'Moodle overview',
    description: 'Summary of the student\'s Moodle: current courses, what is new in the last N days (files, activities, announcements, grades) and deadlines in the next 7 days. Good first call.',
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
      since: z.string().optional().describe('ISO date or datetime, e.g. "2026-12-01" (student\'s local time unless a time zone is given). Overrides `days`.'),
      days: z.number().int().min(1).max(120).optional().describe('Look back this many days (default 7).'),
      course: courseArg.optional(),
      types: z.array(z.enum(['files', 'activities', 'announcements', 'grades', 'notifications'])).optional()
        .describe('Only these kinds of items (default: all).'),
    },
    annotations: { ...READ_ONLY, title: 'What\'s new on Moodle' },
  }, run((a) => moodle.whatsNew({ since: moodle.since(a), course: a.course, types: a.types })));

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
    description: 'The student\'s enrolled courses (current ones first, the others marked `past`) with ids, progress, course grade and counts of activities, files and announcements.',
    inputSchema: {},
    annotations: { ...READ_ONLY, title: 'List courses' },
  }, run(() => moodle.listCourses()));

  server.registerTool('moodle_course', {
    title: 'Course content',
    description: 'Content of one course: sections with the teacher\'s texts and links, activities (with type, dates, availability, completion) and their files. Very long courses are shortened (see `note`): use `section` to get one section in full.',
    inputSchema: {
      course: courseArg,
      section: z.string().optional().describe('Only the sections whose name contains this text.'),
      include_files: z.boolean().optional().describe('List the files of each activity (default true).'),
    },
    annotations: { ...READ_ONLY, title: 'Course content' },
  }, run((a) => moodle.course(a.course, { includeFiles: a.include_files ?? true, section: a.section })));

  server.registerTool('moodle_announcements', {
    title: 'Announcements',
    description: 'Teacher announcements (news forum posts) with their full text and links, newest first.',
    inputSchema: {
      course: courseArg.optional(),
      since: z.string().optional().describe('Only announcements after this ISO date.'),
      limit: z.number().int().min(1).max(50).optional().describe('Maximum number of announcements (default 10).'),
    },
    annotations: { ...READ_ONLY, title: 'Announcements' },
  }, run((a) => moodle.announcements({ course: a.course, limit: a.limit ?? 10, since: a.since ? moodle.since({ since: a.since }) : undefined })));

  server.registerTool('moodle_grades', {
    title: 'Grades',
    description: 'Published grades with teacher feedback, per course.',
    inputSchema: { course: courseArg.optional() },
    annotations: { ...READ_ONLY, title: 'Grades' },
  }, run((a) => moodle.grades({ course: a.course })));

  server.registerTool('moodle_search', {
    title: 'Search Moodle',
    description: 'Search course names, activities, file names, teachers\' texts and announcements. All words must match (accents ignored); some of them may be in the name of the course or section, e.g. "algorithms exercise 2".',
    inputSchema: {
      query: z.string().min(1).describe('Words to search for.'),
      limit: z.number().int().min(1).max(100).optional().describe('Maximum results (default 30).'),
    },
    annotations: { ...READ_ONLY, title: 'Search Moodle' },
  }, run((a) => moodle.search(a.query, { limit: a.limit ?? 30 })));

  return server;
}

module.exports = { buildMcpServer };
