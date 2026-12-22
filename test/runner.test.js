'use strict';
/**
 * Android background task run in a sandbox that imitates the plugin's QuickJS engine:
 * no URL, no URLSearchParams, no Intl, no DOM — only fetch, CapacitorKV,
 * CapacitorNotifications, CapacitorDevice and addEventListener.
 */
const test = require('node:test');
const assert = require('node:assert');
const { makeRunner } = require('./runner-sandbox');
const { MoodleClient } = require('../src/main/moodle-client');
const { fetchEverything, buildSnapshot } = require('../src/main/sync');
const mock = require('./mock-moodle-server');

test('the background task loads without URL/URLSearchParams/Intl and declares its events', () => {
  const r = makeRunner();
  assert.deepStrictEqual(Object.keys(r.handlers).sort(), ['checkMoodle', 'logout', 'settings', 'syncState', 'test']);
});

test('Android background: nothing for courses that aren’t followed (neither news nor reminder)', async () => {
  const server = await mock.start();
  const origin = `http://127.0.0.1:${server.address().port}`;
  try {
    const r = makeRunner();
    const data = await fetchEverything(new MoodleClient(origin, server.TOKEN));
    const quizCourse = data.deadlines.find((d) => d.time - Date.now() / 1000 < 86400).courseId;
    const state = (settings) => ({
      account: { siteUrl: origin, token: server.TOKEN },
      snapshot: buildSnapshot(data),
      lastSync: Math.floor(Date.now() / 1000),
      settings: { notifications: true, ...settings },
      deadlines: data.deadlines,
      courses: data.courses.map((c) => ({ id: c.id, shortname: c.shortname, fullname: c.fullname })),
    });
    assert.strictEqual((await r.dispatch('syncState', state({ unfollowed: [quizCourse] }))).reminders, 0, 'no reminder');
    // No followed course left: what a teacher publishes isn't announced
    await r.dispatch('settings', { settings: { unfollowed: data.courses.map((c) => c.id) } });
    await fetch(origin + '/__publish');
    assert.strictEqual((await r.dispatch('checkMoodle', {})).newItems, 0);
    assert.strictEqual(r.notifications.length, 0);
    // The course is followed again: its reminder arrives
    await r.dispatch('settings', { settings: { unfollowed: [] } });
    assert.strictEqual((await r.dispatch('checkMoodle', {})).reminders, 1);
  } finally {
    server.close();
  }
});

test('background: reminders, news, no duplicates, expired session, sign-out', async () => {
  const server = await mock.start();
  const origin = `http://127.0.0.1:${server.address().port}`;
  try {
    const r = makeRunner();
    assert.deepStrictEqual(await r.dispatch('checkMoodle', {}), { skipped: 'not signed in' });

    // The app has just synced and passes on its state
    const data = await fetchEverything(new MoodleClient(origin, server.TOKEN));
    const res = await r.dispatch('syncState', {
      account: { siteUrl: origin, token: server.TOKEN },
      snapshot: buildSnapshot(data),
      lastSync: Math.floor(Date.now() / 1000),
      settings: { notifications: true },
      deadlines: data.deadlines,
      courses: data.courses.map((c) => ({ id: c.id, shortname: c.shortname, fullname: c.fullname })),
    });
    // The fake Moodle has a quiz due in 18 h → "less than 24 h" reminder
    assert.strictEqual(res.reminders, 1);
    assert.match(r.notifications[0].title, /Practice quiz/);
    assert.match(r.notifications[0].body, /À rendre dans 17 h|À rendre dans 18 h/);

    // Nothing new → no notification
    r.notifications.length = 0;
    assert.deepStrictEqual(await r.dispatch('checkMoodle', {}), { newItems: 0, reminders: 0 });
    assert.strictEqual(r.notifications.length, 0);

    // A teacher publishes something → notification
    await fetch(origin + '/__publish');
    const out = await r.dispatch('checkMoodle', {});
    assert.strictEqual(out.newItems, 1);
    assert.strictEqual(r.notifications.length, 1);
    assert.match(r.notifications[0].title, /Nouveau (fichier|dossier)|Nouvelle activité/);
    assert.ok(Number.isInteger(r.notifications[0].id) && r.notifications[0].id > 0);

    // … and not a second time
    r.notifications.length = 0;
    await r.dispatch('checkMoodle', {});
    assert.strictEqual(r.notifications.length, 0);

    // "Announcements / content off" setting respected
    await r.dispatch('settings', { settings: { notifyContent: false } });
    await fetch(origin + '/__publish');
    assert.strictEqual((await r.dispatch('checkMoodle', {})).newItems, 0);

    // Token refused → a single "sign in again" notification
    const st = JSON.parse(r.kv.get('mp.state'));
    st.account.token = 'perime';
    r.kv.set('mp.state', JSON.stringify(st));
    await r.dispatch('checkMoodle', {});
    await r.dispatch('checkMoodle', {});
    assert.strictEqual(r.notifications.filter((n) => /reconnexion/.test(n.title)).length, 1);

    await r.dispatch('logout', {});
    assert.strictEqual(r.kv.size, 0);
  } finally {
    server.close();
  }
});
