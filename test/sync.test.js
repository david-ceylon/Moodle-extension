'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { MoodleClient, normalizeSiteUrl, flattenParams } = require('../src/main/moodle-client');
const { fetchEverything, buildSnapshot, diff, mergeFeed } = require('../src/main/sync');
const { decodeTokenUrl } = require('../src/main/auth');
const { createDemoClient } = require('../src/main/demo');
const mock = require('./mock-moodle-server');

test('normalizeSiteUrl cleans the typed addresses', () => {
  assert.strictEqual(normalizeSiteUrl('moodle.univ.fr'), 'https://moodle.univ.fr');
  assert.strictEqual(normalizeSiteUrl('https://moodle.univ.fr/my/'), 'https://moodle.univ.fr');
  assert.strictEqual(normalizeSiteUrl('https://elearn.univ.fr/moodle/login/index.php'), 'https://elearn.univ.fr/moodle');
  assert.strictEqual(normalizeSiteUrl('https://elearn.univ.fr/moodle/course/view.php?id=3'), 'https://elearn.univ.fr/moodle');
});

test('flattenParams produces Moodle’s array format', () => {
  const p = flattenParams({ courseids: [3, 4], options: { a: true }, x: 'y' });
  assert.strictEqual(p.toString(), 'courseids%5B0%5D=3&courseids%5B1%5D=4&options%5Ba%5D=1&x=y');
  assert.deepStrictEqual(mock.unflatten(new URLSearchParams(p.toString())), { courseids: [3, 4], options: { a: 1 }, x: 'y' });
});

test('decodeTokenUrl decodes the token returned by launch.php', () => {
  const b64 = Buffer.from('abc:::TOKEN123:::PRIV').toString('base64');
  assert.deepStrictEqual(decodeTokenUrl(`moodlemobile://token=${b64}`), { signature: 'abc', token: 'TOKEN123', privateToken: 'PRIV' });
  assert.strictEqual(decodeTokenUrl('moodlemobile://autre'), null);
});

test('fileUrl adds the token and goes through webservice/pluginfile.php', () => {
  const c = new MoodleClient('https://m.fr', 'T');
  assert.strictEqual(c.fileUrl('https://m.fr/pluginfile.php/1/a.pdf'), 'https://m.fr/webservice/pluginfile.php/1/a.pdf?token=T');
  assert.strictEqual(c.fileUrl('https://m.fr/webservice/pluginfile.php/1/a.pdf?forcedownload=1'), 'https://m.fr/webservice/pluginfile.php/1/a.pdf?forcedownload=1&token=T');
  assert.strictEqual(c.fileUrl('https://youtube.com/x'), 'https://youtube.com/x');
});

test('1st sync: only recent items (< 14 days) enter the feed', async () => {
  const now = Math.floor(Date.now() / 1000);
  const data = await fetchEverything(createDemoClient(), { now });
  assert.strictEqual(data.courses.length, 6);
  const items = diff(data, null, 0, now);
  assert.ok(items.length > 0);
  for (const i of items) assert.ok(i.time >= now - 14 * 86400, `${i.title} is too old`);
  assert.ok(items.some((i) => i.type === 'announcement'));
  assert.ok(items.some((i) => i.type === 'grade'));
});

test('next sync: detects an added folder, added files and changed files', async () => {
  const now = Math.floor(Date.now() / 1000);
  const before = await fetchEverything(createDemoClient(), { now });
  const snap = buildSnapshot(before);
  const after = JSON.parse(JSON.stringify(before));
  const sec = after.courses[0].sections[1];
  sec.modules.push({ id: 999999, name: 'Annales', modname: 'folder', url: 'u', description: '', visible: true, dates: [], files: [{ name: 'a.pdf', path: '/a.pdf', time: now }, { name: 'b.pdf', path: '/b.pdf', time: now }], lastModified: now });
  const folder = sec.modules.find((m) => m.modname === 'folder' && m.id !== 999999);
  folder.files.push({ name: 'new.pdf', path: '/new.pdf', time: now });
  folder.files[0].time = now;

  const items = diff(after, snap, now - 60, now);
  const types = items.map((i) => i.type).sort();
  assert.deepStrictEqual(types, ['new_files', 'new_module', 'updated_files']);
  const added = items.find((i) => i.type === 'new_module');
  assert.strictEqual(added.files.length, 2);
  assert.strictEqual(items.find((i) => i.type === 'new_files').files[0].name, 'new.pdf');

  // Nothing new when syncing again without any change
  assert.deepStrictEqual(diff(after, buildSnapshot(after), now, now + 10), []);
});

test('mergeFeed avoids duplicates and keeps the read state', () => {
  const feed = [{ id: 'a', time: 1, read: true }];
  const merged = mergeFeed(feed, [{ id: 'a', time: 1, read: false }, { id: 'b', time: 2, read: false }]);
  assert.deepStrictEqual(merged.map((i) => [i.id, i.read]), [['b', false], ['a', true]]);
});

test('REST client against the fake Moodle server (token, errors, files)', async () => {
  const server = await mock.start();
  const origin = `http://127.0.0.1:${server.address().port}`;
  try {
    const bad = new MoodleClient(origin, 'mauvais');
    await assert.rejects(() => bad.call('core_webservice_get_site_info'), (e) => e.code === 'invalidtoken');
    const c = new MoodleClient(origin, server.TOKEN);
    const data = await fetchEverything(c);
    assert.strictEqual(data.courses.length, 6);
    const f = data.courses[0].sections[1].modules[0].files[0];
    assert.ok(f.url.startsWith(origin) && !f.url.includes('token='), 'the token is not saved in the address');
    assert.strictEqual((await fetch(f.url)).status, 403);
    const res = await fetch(c.fileUrl(f.url));
    assert.ok((await res.text()).startsWith('%PDF'));
  } finally {
    server.close();
  }
});
