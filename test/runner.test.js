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

/** What the app gives to the task after each sync. */
const appState = (origin, token, data, settings, more) => ({
  account: { siteUrl: origin, token },
  snapshot: buildSnapshot(data),
  lastSync: Math.floor(Date.now() / 1000),
  settings: { notifications: true, ...settings },
  deadlines: data.deadlines,
  courses: data.courses.map((c) => ({ id: c.id, shortname: c.shortname, fullname: c.fullname })),
  ...more,
});

/** Runs `fn` with a fake Moodle and a background task that already knows its contents. */
async function withTask(settings, fn) {
  const server = await mock.start();
  const origin = `http://127.0.0.1:${server.address().port}`;
  try {
    const r = makeRunner();
    const data = await fetchEverything(new MoodleClient(origin, server.TOKEN));
    const state = (more) => appState(origin, server.TOKEN, data, settings, more);
    await r.dispatch('syncState', state());
    await fn({ r, data, state, publish: () => fetch(origin + '/__publish') });
  } finally {
    server.close();
  }
}

/** Quiet hours in progress now, for one more hour. */
const quietNow = () => {
  const d = new Date();
  const now = d.getHours() * 60 + d.getMinutes();
  return { on: true, from: (now + 1430) % 1440, to: (now + 60) % 1440 };
};

test('Android background: a notification says which screen it opens and which kind it is', async () => {
  await withTask({ lang: 'en' }, async ({ r, publish }) => {
    assert.deepStrictEqual([JSON.parse(r.notifications[0].actionTypeId), r.notifications[0].channelId, r.notifications[0].channelName], [{ view: 'deadlines' }, 'deadlines', 'Deadlines']);
    await publish();
    await r.dispatch('checkMoodle', {});
    const n = r.notifications[1];
    const route = JSON.parse(n.actionTypeId);
    assert.ok(route.view === 'course' && route.courseId && route.highlight, n.actionTypeId);
    assert.deepStrictEqual([n.channelId, n.channelName], ['files', 'Files and activities']);
    await r.dispatch('test', {});
    assert.strictEqual(r.notifications[2].actionTypeId, undefined, 'simply opens the app');
  });
});

test('Android background: news found during the quiet hours leave afterwards, even without network', async () => {
  await withTask({ quietHours: quietNow() }, async ({ r, publish }) => {
    r.notifications.length = 0;
    await publish();
    assert.strictEqual((await r.dispatch('checkMoodle', {})).newItems, 1);
    assert.strictEqual(r.notifications.length, 0);
    await r.dispatch('checkMoodle', {});
    assert.strictEqual(r.notifications.length, 0);
    r.clock.shift = 2 * 3600 * 1000;
    r.network.connected = false;
    assert.strictEqual((await r.dispatch('checkMoodle', {})).skipped, 'offline');
    assert.strictEqual(r.notifications.filter((n) => n.channelId === 'files').length, 1);
    await r.dispatch('checkMoodle', {});
    assert.strictEqual(r.notifications.filter((n) => n.channelId === 'files').length, 1, 'only once');
  });
});

test('Android background: news seen in the app in the meantime aren’t announced any more', async () => {
  await withTask({ quietHours: quietNow() }, async ({ r, state, publish }) => {
    r.notifications.length = 0;
    await publish();
    assert.strictEqual((await r.dispatch('checkMoodle', {})).newItems, 1);
    const { account: { siteUrl, token } } = state();
    const seen = await fetchEverything(new MoodleClient(siteUrl, token));
    await r.dispatch('syncState', state({ snapshot: buildSnapshot(seen), lastSync: Math.floor(Date.now() / 1000) + 5 }));
    r.clock.shift = 2 * 3600 * 1000;
    assert.strictEqual((await r.dispatch('checkMoodle', {})).newItems, 0);
    assert.strictEqual(r.notifications.filter((n) => n.channelId === 'files').length, 0);
  });
});

test('Android background: a sync of the app that ended off screen doesn’t swallow its news', async () => {
  await withTask({}, async ({ r, state, publish }) => {
    r.notifications.length = 0;
    await publish();
    const { account: { siteUrl, token } } = state();
    const fresh = await fetchEverything(new MoodleClient(siteUrl, token));
    await r.dispatch('syncState', { ...state(), snapshot: buildSnapshot(fresh), seen: false });
    assert.strictEqual((await r.dispatch('checkMoodle', {})).newItems, 1);
    // On screen, on the other hand: seen
    r.notifications.length = 0;
    await publish();
    const later = await fetchEverything(new MoodleClient(siteUrl, token));
    await r.dispatch('syncState', { ...state(), lastSync: Math.floor(Date.now() / 1000) + 5, snapshot: buildSnapshot(later), seen: true });
    assert.strictEqual((await r.dispatch('checkMoodle', {})).newItems, 0);
    assert.strictEqual(r.notifications.length, 0);
  });
});

test('Android background: the reminders leave even if Moodle is down or the session has expired', async () => {
  await withTask({ reminderHours: [2] }, async ({ r }) => {
    assert.strictEqual(r.notifications.length, 0, 'due in 18 h: too early for the chosen delay');
    const st = JSON.parse(r.kv.get('mp.state'));
    st.account.token = 'expired';
    r.kv.set('mp.state', JSON.stringify(st));
    r.clock.shift = 16.5 * 3600 * 1000;
    await r.dispatch('checkMoodle', {});
    assert.deepStrictEqual(r.notifications.map((n) => n.channelId).sort(), ['deadlines', 'general']);
    assert.match(r.notifications.find((n) => n.channelId === 'deadlines').title, /Practice quiz/);
    await r.dispatch('checkMoodle', {});
    assert.strictEqual(r.notifications.length, 2);
  });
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
