'use strict';
/**
 * Completes the notifications of the Android background plugin (@capacitor/background-runner), which knows neither
 * channels nor long texts: `largeBody`, `channelId` and `channelName` are declared (or documented) but never used.
 *  - one Android channel per kind of notification: the user can choose a sound for each one, or silence it;
 *  - long text shown when the notification is expanded.
 * Run by `npm install` / `npm ci` (postinstall). Can be run again without effect; fails if the plugin has changed.
 */
const fs = require('fs');
const path = require('path');

const API = 'android/src/main/java/io/ionic/backgroundrunner/plugin/api';
const DONE = '// Moodle+: '; // marks what this script has added

/** [file, text of the plugin, text that replaces it] */
const CHANGES = [
  [`${API}/Notification.kt`,
    '    var channelId: String? = null\n',
    '    var channelId: String? = null\n    var channelName: String? = null\n'],
  [`${API}/Notification.kt`,
    '        actionTypeId = jsonObject.optString("actionTypeId", null)\n',
    `        actionTypeId = jsonObject.optString("actionTypeId", null)
        ${DONE}read what the plugin declares but ignores
        largeBody = jsonObject.optString("largeBody", "").ifEmpty { null }
        channelId = jsonObject.optString("channelId", "").ifEmpty { null }
        channelName = jsonObject.optString("channelName", "").ifEmpty { null }
`],
  [`${API}/Notifications.kt`,
    '            val channelId = it.channelId ?: defaultNotificationChannelID\n',
    `            val channelId = it.channelId ?: defaultNotificationChannelID
            ${DONE}create the channel, or give it its name in the current language
            if (it.channelId != null && Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                val channel = NotificationChannel(channelId, it.channelName ?: channelId, NotificationManager.IMPORTANCE_DEFAULT)
                manager.createNotificationChannel(channel)
            }
`],
  [`${API}/Notifications.kt`,
    '                style.setSummaryText(it.summaryText)\n',
    `                style.setSummaryText(it.summaryText)
                ${DONE}the plugin forgets to use the style
                builder.setStyle(style)
`],
];

/** Changes the plugin found in `dir`. Returns the files that were changed. */
function patch(dir) {
  const files = new Map();
  for (const [name] of CHANGES) if (!files.has(name)) files.set(name, fs.readFileSync(path.join(dir, name), 'utf8').replace(/\r\n/g, '\n'));
  const todo = [...files].filter(([, text]) => !text.includes(DONE)).map(([name]) => name);
  for (const [name, from, to] of CHANGES) {
    if (!todo.includes(name)) continue;
    const text = files.get(name);
    if (text.split(from).length !== 2) throw new Error(`${name} has changed: check scripts/patch-background-runner.js. Expected once:\n${from}`);
    files.set(name, text.replace(from, () => to));
  }
  for (const name of todo) fs.writeFileSync(path.join(dir, name), files.get(name));
  return todo;
}

module.exports = { patch };

if (require.main === module) {
  const dir = path.join(__dirname, '..', 'node_modules/@capacitor/background-runner');
  if (fs.existsSync(dir)) console.log(`Android background plugin: ${patch(dir).length ? 'completed' : 'already complete'}`);
}
