'use strict';
/**
 * End-to-end test: starts the real Electron application, signs in to the fake Moodle
 * through the sign-in window + 2FA, then takes screenshots.
 *   xvfb-run -a node test/e2e.js [screenshots-folder]
 */
const path = require('path');
const fs = require('fs');
const os = require('os');
const assert = require('assert');
const { _electron: electron } = require('playwright');
const mock = require('./mock-moodle-server');

(async () => {
  const outDir = process.argv[2] || path.join(__dirname, '..', 'screenshots');
  fs.mkdirSync(outDir, { recursive: true });
  const server = await mock.start();
  const origin = `http://127.0.0.1:${server.address().port}`;
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'moodleplus-'));
  const app = await electron.launch({
    executablePath: require('electron'),
    args: [path.join(__dirname, '..'), '--no-sandbox'],
    env: { ...process.env, MOODLEPLUS_USER_DATA: userData },
  });
  const shot = async (page, name) => {
    await page.waitForTimeout(400);
    await page.screenshot({ path: path.join(outDir, name + '.png') });
    console.log('📸', name);
  };
  try {
    // No real PDF reader: it would stay open and keep the test from ending. What it is asked to open is noted instead
    await app.evaluate(({ shell }) => { global.openedFiles = []; shell.openPath = async (file) => { global.openedFiles.push(file); return ''; }; });
    const win = await app.firstWindow();
    await win.setViewportSize({ width: 1360, height: 880 });
    await win.waitForSelector('.login-card');
    await shot(win, '01-sign-in');

    await win.fill('.login-card input', origin);
    await win.click('text=Continuer');
    await win.waitForSelector('text=Moodle Test (fake server)');

    const popupPromise = app.waitForEvent('window');
    await win.click('button:has-text("Se connecter")');
    const login = await popupPromise;
    await login.waitForSelector('input[name=username]');
    await shot(win, '02-waiting-2fa');
    await login.fill('input[name=username]', 'student');
    await login.fill('input[name=password]', 'secret');
    await login.click('button');
    await login.waitForSelector('input[name=code]');
    await login.fill('input[name=code]', '123456');
    await login.click('button');

    await win.waitForSelector('.feed-item', { timeout: 30000 });
    console.log('✅ signed in, feed loaded:', await win.locator('.feed-item').count(), 'items');
    await shot(win, '03-feed');

    await win.click('.nav-item:has-text("Échéances")');
    await shot(win, '04-deadlines');
    await win.click('.nav-item:has-text("Mes cours")');
    await shot(win, '05-courses');
    await win.click('.course-card >> nth=0');
    await shot(win, '06-course');
    await win.click('.tab:has-text("Fichiers")');
    await shot(win, '07-course-files');
    await win.click('.nav-item:has-text("Tous les fichiers")');
    await shot(win, '08-all-files');
    await win.keyboard.press('Control+K');
    await win.waitForSelector('.palette input:focus');
    await win.keyboard.type('tutorial2 solutions');
    await win.waitForSelector('.result');
    await shot(win, '09-search');
    await win.keyboard.press('Escape');

    // New sync: the fake Moodle "publishes" a new folder
    await win.click('.nav-item:has-text("Nouveautés")');
    await win.click('text=Tout marquer comme lu');
    await fetch(origin + '/__publish');
    await win.click('button[title="Synchroniser maintenant"]');
    await win.waitForSelector('.toast');
    await win.waitForSelector('.toast:has-text("nouveauté trouvée")');
    console.log('🔄 new file found by the sync');
    await shot(win, '10-after-sync');

    // Download of a real file (with the token) into the local cache
    await win.evaluate(async () => {
      const st = await window.moodle.getState();
      const f = st.data.courses[0].sections[1].modules[0].files[0];
      await window.moodle.openFile({ url: f.url, name: f.name });
    });
    const cached = fs.readdirSync(path.join(userData, 'fichiers')).flatMap((d) => fs.readdirSync(path.join(userData, 'fichiers', d)));
    assert.equal(cached.length, 1);
    assert.deepEqual((await app.evaluate(() => global.openedFiles)).map((x) => path.basename(x)), cached);
    console.log('⬇️  file downloaded:', cached[0]);
    await win.click('.nav-item:has-text("Mes cours")');
    await win.click('button[title="Réglages"]');
    await shot(win, '11-settings');

    // Languages: Hebrew (right to left), then English, then back to French
    await win.click('.modal .lang-switch button[lang=he]');
    await win.waitForTimeout(300);
    assert.deepEqual([await win.evaluate(() => document.documentElement.dir), await win.locator('.modal h2').innerText()], ['rtl', 'הגדרות']);
    await win.click('.modal button[title]');
    await win.click('.nav-item >> nth=0');
    await shot(win, '12-hebrew');
    await win.click('.nav-item >> nth=2');
    await win.click('.course-card >> nth=0');
    await shot(win, '13-hebrew-course');
    await win.click('.user-card button');
    await win.click('.modal .lang-switch button[lang=en]');
    await win.click('.modal button[title]');
    await win.click('.nav-item >> nth=0');
    await shot(win, '14-english');
    await win.click('.user-card button');
    await win.click('.modal .lang-switch button[lang=fr]');
    assert.equal(await win.locator('.modal h2').innerText(), 'Réglages');
    console.log('🌍 Hebrew, English, then French again');

    // Settings of the notifications: complete in the interface, saved only when chosen
    await win.click('.notify-group:has-text("Heures calmes") .switch');
    await win.click('.notify-group:has-text("Nouveaux fichiers et activités") .switch');
    await win.waitForTimeout(200);
    const { settings } = JSON.parse(fs.readFileSync(path.join(userData, 'moodle-plus.json'), 'utf8'));
    assert.deepEqual([settings.quietHours, settings.notifyContent, settings.notifyUpdates, settings.digest], [{ on: true, from: 1320, to: 420 }, false, true, undefined]);
    console.log('🌙 notification settings saved');
    const store = JSON.parse(fs.readFileSync(path.join(userData, 'moodle-plus.json'), 'utf8'));
    // Without a system keychain (as in a container), the token can only be stored as it is, in a file reserved for the user
    if (store.token.enc) assert.ok(!JSON.stringify(store).includes(server.TOKEN), 'token readable in the file');
    console.log('🔐 token stored encrypted:', store.token.enc);

    // Forget this device: data, token and opened files are erased
    await win.evaluate(() => { window.confirm = () => true; });
    await win.click('.modal button:has-text("Oublier cet appareil")');
    await win.waitForSelector('.login-card');
    const left = JSON.parse(fs.readFileSync(path.join(userData, 'moodle-plus.json'), 'utf8'));
    assert.ok(!fs.existsSync(path.join(userData, 'fichiers')), 'the opened files are still there');
    assert.deepStrictEqual(['token', 'account', 'data', 'snapshot', 'feed'].filter((k) => k in left), []);
    console.log('🧹 device forgotten: data and files erased');
  } catch (e) {
    console.error('❌', e);
    process.exitCode = 1;
  } finally {
    await app.close();
    server.close();
  }
})();
