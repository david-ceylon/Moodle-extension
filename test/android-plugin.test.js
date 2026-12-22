'use strict';
/** Android background plugin completed by scripts/patch-background-runner.js (the compilation itself is checked by GitHub Actions). */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { patch } = require('../scripts/patch-background-runner');

const PLUGIN = path.join(__dirname, '../node_modules/@capacitor/background-runner');
const API = 'android/src/main/java/io/ionic/backgroundrunner/plugin/api';
const FILES = [`${API}/Notification.kt`, `${API}/Notifications.kt`];

test('the installed plugin knows channels and long texts, and its click event hasn’t changed', () => {
  patch(PLUGIN); // already done by `npm ci`
  const [notification, notifications] = FILES.map((f) => fs.readFileSync(path.join(PLUGIN, f), 'utf8'));
  for (const field of ['largeBody', 'channelId', 'channelName']) assert.ok(notification.includes(`${field} = jsonObject.optString("${field}"`), field);
  assert.strictEqual(notifications.split('manager.createNotificationChannel(channel)').length - 1, 1);
  assert.strictEqual(notifications.split('builder.setStyle(style)').length - 1, 1);
  // What the app relies on to open the right screen (see web-bridge.js)
  assert.ok(notifications.includes('putExtra("actionTypeId", it.actionTypeId)'));
  const plugin = fs.readFileSync(path.join(PLUGIN, 'android/src/main/java/io/ionic/backgroundrunner/plugin/BackgroundRunnerPlugin.kt'), 'utf8');
  assert.ok(plugin.includes('notifyListeners("backgroundRunnerNotificationReceived", it, true)'));
});

test('patch: nothing the second time, and a clear failure if the plugin changes', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'plugin-'));
  try {
    fs.mkdirSync(path.join(dir, API), { recursive: true });
    for (const f of FILES) fs.copyFileSync(path.join(PLUGIN, f), path.join(dir, f));
    assert.deepStrictEqual(patch(dir), []);
    const other = 'class Notification {}\n';
    fs.writeFileSync(path.join(dir, FILES[0]), other);
    assert.throws(() => patch(dir), /Notification\.kt has changed/);
    assert.strictEqual(fs.readFileSync(path.join(dir, FILES[0]), 'utf8'), other, 'untouched');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
