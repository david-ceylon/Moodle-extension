'use strict';
/**
 * Test of the logic of the Android app WITHOUT an emulator: the "native" version of the interface is loaded
 * in a mobile Chrome, with the native parts simulated (InAppBrowser built-in browser, back button,
 * background task). The sign-in goes through the real pages of the fake Moodle (password + 2FA),
 * and the final redirection moodlemobile://token=… is passed on the way Android would do it.
 *   NATIVE=1 node scripts/build-web.js && node test/e2e-android.js [screenshots-folder]
 */
const assert = require('assert');
const path = require('path');
const fs = require('fs');
const { spawn } = require('child_process');
const { chromium, devices } = require('playwright');
const mock = require('./mock-moodle-server');
const { makeRunner } = require('./runner-sandbox');

const STUB = `
  window.__runnerCalls = [];
  window.Capacitor = { isNativePlatform: () => true, Plugins: {
    App: {
      addListener(ev, cb) { (window.__appListeners = window.__appListeners || {})[ev] = cb; },
      minimizeApp() { window.__minimized = true; },
    },
    CapacitorBackgroundRunner: {
      async dispatchEvent(o) { window.__runnerCalls.push(JSON.parse(JSON.stringify(o))); return {}; },
      // Notification touched: like the plugin, keeps the event until someone listens to it
      addListener(ev, cb) {
        if (ev !== 'backgroundRunnerNotificationReceived') return;
        window.__touch = cb;
        const kept = localStorage.getItem('test.touched');
        localStorage.removeItem('test.touched');
        if (kept) setTimeout(cb, 0, JSON.parse(kept));
      },
      async requestPermissions() { window.__permAsked = true; return { notifications: 'granted' }; },
    },
    // The real one is tested on an emulator: DownloadsTest.java
    Downloads: {
      addListener(ev, cb) { if (ev === 'progress') window.__progress = cb; },
      save(o) { window.__bulk = JSON.parse(JSON.stringify(o)); return new Promise((resolve, reject) => { window.__bulkEnd = { resolve, reject: (m) => reject(new Error(m)) }; }); },
    },
  } };
  window.cordova = { InAppBrowser: { open(url, target, opts) {
    (window.__iabCalls = window.__iabCalls || []).push({ url, target });
    const listeners = {};
    const win = target === '_blank' ? window.open(url, 'iab') : null;
    window.__iabEmit = (type, e) => (listeners[type] || []).forEach((cb) => cb(e));
    return {
      addEventListener(type, cb) { (listeners[type] = listeners[type] || []).push(cb); },
      close() { if (win) win.close(); },
      executeScript(o, cb) { if (cb) cb(['']); },
    };
  } } };`;

(async () => {
  const outDir = process.argv[2] || path.join(__dirname, '..', 'screenshots');
  fs.mkdirSync(outDir, { recursive: true });
  const server = await mock.start();
  const origin = `http://127.0.0.1:${server.address().port}`;
  const web = spawn(process.execPath, [path.join(__dirname, '..', 'scripts', 'serve-web.js'), '5198'], { stdio: 'ignore' });
  await new Promise((r) => setTimeout(r, 500));
  const browser = await chromium.launch();
  try {
    const context = await browser.newContext({ ...devices['Pixel 7'] });
    await context.addInitScript(STUB);
    const page = await context.newPage();
    page.on('pageerror', (e) => console.error('page error:', e.message));
    if (process.env.DEBUG) page.on('console', (m) => console.log('console:', m.text()));
    if (process.env.DEBUG) context.on('requestfailed', (r) => console.log('failed:', r.url().slice(0, 80), r.failure()?.errorText));
    await page.goto('http://localhost:5198/');
    await page.waitForSelector('.login-card input');
    console.log('🏫 site already filled in:', await page.inputValue('.login-card input'));
    await page.screenshot({ path: path.join(outDir, '30-android-sign-in.png') });

    await page.fill('.login-card input', origin);
    await page.click('text=Continuer');
    await page.waitForSelector('text=Moodle Test (fake server)');

    // The "built-in browser": the moodlemobile:// redirection is passed on to the app, like Android does
    await context.route('**/admin/tool/mobile/launch.php*', async (route) => {
      const resp = await route.fetch({ maxRedirects: 0, headers: await route.request().allHeaders() });
      const loc = resp.headers()['location'] || '';
      if (process.env.DEBUG) console.log('launch.php →', resp.status(), loc.slice(0, 60));
      if (loc.startsWith('moodlemobile://')) {
        await page.evaluate((u) => window.__iabEmit('customscheme', { url: u }), loc);
        return route.fulfill({ status: 200, body: 'ok' });
      }
      return route.fulfill({ response: resp });
    });
    const popupPromise = context.waitForEvent('page');
    await page.click('button:has-text("Se connecter")');
    const iab = await popupPromise;
    await iab.waitForSelector('input[name=username]');
    await page.screenshot({ path: path.join(outDir, '31-android-waiting-2fa.png') });
    await iab.fill('input[name=username]', 'student');
    await iab.fill('input[name=password]', 'secret');
    await iab.click('button');
    await iab.fill('input[name=code]', '123456');
    await iab.click('button');

    await page.waitForSelector('.feed-item', { timeout: 15000 }).catch(async (e) => { await page.screenshot({ path: path.join(outDir, 'debug.png') }); throw e; });
    console.log('✅ signed in directly from the "phone":', await page.locator('.feed-item').count(), 'news items');
    const calls = await page.evaluate(() => window.__iabCalls);
    assert.ok(calls[0].url.startsWith(`${origin}/admin/tool/mobile/launch.php?service=moodle_mobile_app&`), 'page opened in the built-in browser');
    await page.waitForTimeout(300);
    await page.screenshot({ path: path.join(outDir, '32-android-feed.png') });

    // The app passed its state on to the background task (and asked for the permission to notify)
    await page.waitForFunction(() => window.__runnerCalls.some((c) => c.event === 'syncState'));
    const runnerCalls = (event) => page.evaluate((e) => window.__runnerCalls.filter((c) => c.event === e), event);
    const [call] = await runnerCalls('syncState');
    assert.equal(call.label, 'fr.moodleplus.check');
    assert.equal(call.details.account.token, server.TOKEN);
    assert.ok(Object.keys(call.details.snapshot).length > 100 && call.details.deadlines.length > 0);
    assert.equal(call.details.seen, true);
    assert.ok(await page.evaluate(() => window.__permAsked));
    // … and the REAL background task understands this message
    const bg = makeRunner();
    const res = await bg.dispatch('syncState', call.details);
    await fetch(origin + '/__publish');
    const check = await bg.dispatch('checkMoodle', {});
    assert.deepEqual([res.reminders, check.newItems, bg.notifications.length], [1, 1, 2]);
    console.log('🔔 background task:', bg.notifications.map((n) => n.title).join(' | '));

    // Notification touched, about a file the app doesn't know yet: course, sync, then the file is shown
    const [reminder, news] = bg.notifications;
    const touch = (n) => page.evaluate((e) => window.__touch(e), { actionTypeId: n.actionTypeId, notificationId: n.id });
    const { highlight } = JSON.parse(news.actionTypeId);
    assert.equal(await page.evaluate((id) => window.moodle.getState().then((s) => JSON.stringify(s.data).includes(`"id":${id}`)), highlight), false);
    await touch(news);
    await page.waitForSelector(`#mod-${highlight}`);
    await page.waitForFunction((id) => { const r = document.getElementById(`mod-${id}`).getBoundingClientRect(); return r.top >= 0 && r.bottom <= innerHeight; }, highlight);
    await page.screenshot({ path: path.join(outDir, '34-android-notification-touched.png') });
    // Android gives the same event a second time: the user stays where they are
    await page.click('.bottom-nav button:has-text("Nouveautés")');
    await touch(news);
    await page.waitForTimeout(200);
    assert.equal(await page.locator('.topbar h1').innerText(), 'Nouveautés');
    // App closed: the notification starts it on the right screen
    await page.evaluate((e) => localStorage.setItem('test.touched', e), JSON.stringify({ actionTypeId: reminder.actionTypeId, notificationId: reminder.id }));
    await page.reload();
    await page.waitForFunction(() => document.querySelector('.topbar h1')?.innerText === 'Échéances');
    console.log('👆 notifications touched: file shown after a sync, then app started on the deadlines');

    // A sync that ends with the app off screen: the background task is told that nobody saw its news
    const visibility = (state) => page.evaluate((v) => { Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => v }); document.dispatchEvent(new Event('visibilitychange')); }, state);
    await page.waitForFunction(() => !document.querySelector('.topbar .spin'));
    await page.evaluate(() => { window.__runnerCalls = []; });
    await visibility('hidden');
    await page.evaluate(() => window.moodle.sync());
    await page.waitForFunction(() => window.__runnerCalls.some((c) => c.event === 'syncState'));
    assert.deepEqual((await runnerCalls('syncState')).map((c) => c.details.seen), [false]);
    await visibility('visible');
    await page.waitForFunction(() => window.__runnerCalls.filter((c) => c.event === 'syncState').length === 2);
    assert.equal((await runnerCalls('syncState'))[1].details.seen, true);

    // Settings: choice of notifications + test button
    await page.click('.topbar button[title="Réglages"]');
    await page.click('.notify-option:has-text("Annonces") .switch');
    await page.click('text=Tester une notification');
    await page.waitForTimeout(300);
    await page.screenshot({ path: path.join(outDir, '33-android-settings.png') });
    const { settings } = (await runnerCalls('settings')).pop().details;
    assert.deepEqual([settings.notifyAnnouncements, settings.notifyGrades, settings.lang], [false, true, 'fr']);
    assert.equal((await runnerCalls('test')).length, 1);
    console.log('⚙️  settings and test passed on to the background task');
    await page.click('.modal button:has(svg) >> nth=0');

    // Android back button
    await page.click('.bottom-nav button:has-text("Nouveautés")');
    await page.click('.bottom-nav button:has-text("Échéances")');
    await page.evaluate(() => window.__appListeners.backButton());
    await page.waitForTimeout(200);
    const title = await page.locator('.topbar h1').innerText();
    await page.evaluate(() => window.__appListeners.backButton());
    assert.equal(title, 'Nouveautés');
    console.log('⬅️  back: previous screen');

    // Opening a file → system browser
    await page.evaluate(async () => {
      const st = await window.moodle.getState();
      await window.moodle.openFile(st.data.courses[0].sections[1].modules[0].files[0]);
    });
    const last = (await page.evaluate(() => window.__iabCalls)).pop();
    assert.ok(last.target === '_system' && last.url.includes('token='), 'file opened by the phone');

    // "Download all" on the page of a course: everything goes to one folder of the phone
    const course = await page.evaluate(() => window.moodle.getState().then((s) => s.data.courses.find((c) => c.sections.some((x) => x.modules.some((m) => m.modname === 'folder')))));
    await page.evaluate((e) => window.__touch(e), { actionTypeId: JSON.stringify({ view: 'course', courseId: course.id }), notificationId: 'bulk' });
    await page.click('.tab:has-text("Fichiers")');
    const all = page.locator('.toolbar button:has-text("Tout télécharger")');
    await all.click();
    await page.waitForFunction(() => window.__bulkEnd);
    const bulk = await page.evaluate(() => window.__bulk);
    assert.equal(`Tout télécharger (${bulk.files.length})`, (await all.innerText()).trim());
    assert.ok(bulk.files.length > 3 && /^Moodle\+\/[^/]+$/.test(bulk.folder), bulk.folder);
    assert.ok(bulk.files.every((f) => f.url.startsWith(`${origin}/webservice/pluginfile.php/`) && f.url.includes('forcedownload=1') && f.url.includes(`token=${server.TOKEN}`) && typeof f.size === 'number'));
    assert.equal(new Set(bulk.files.map((f) => f.path.toLowerCase())).size, bulk.files.length, 'no two files with the same path');
    assert.ok(bulk.files.some((f) => f.path.includes('/')), 'the folders of Moodle are kept');
    assert.equal((await fetch(bulk.files[0].url)).status, 200);
    await page.evaluate((id) => { window.__progress({ id: 'other', done: 9, total: 9 }); window.__progress({ id, done: 2, total: 5 }); }, bulk.id);
    await page.waitForSelector('.toast:has-text("Téléchargement : 2 sur 5")');
    await page.screenshot({ path: path.join(outDir, '35-android-download-all.png') });
    await page.evaluate(() => window.__bulkEnd.resolve({ saved: 5, failed: 0, waiting: 0 }));
    await page.waitForSelector('.toast:has-text("Dossier enregistré")');
    assert.ok((await page.locator('.toast').last().innerText()).replace(/[\u2068\u2069]/g, '').endsWith(`Dans Téléchargements/${bulk.folder}`));
    assert.equal(await page.locator('.toast:has-text("Téléchargement :")').count(), 0);
    await page.screenshot({ path: path.join(outDir, '36-android-downloaded.png') });
    for (const [answer, message] of [
      [{ saved: 3, failed: 2, waiting: 0 }, '3 fichiers enregistrés, 2 en échec'],
      [{ saved: 3, failed: 0, waiting: 2 }, '2 en attente de connexion'],
      ['[storageDenied] refused', 'Accès au stockage refusé'],
    ]) {
      await page.evaluate(() => { window.__bulkEnd = null; });
      await all.click();
      await page.waitForFunction(() => window.__bulkEnd);
      await page.evaluate((a) => (typeof a === 'string' ? window.__bulkEnd.reject(a) : window.__bulkEnd.resolve(a)), answer);
      await page.waitForSelector(`.toast:has-text("${message}")`);
    }
    console.log('⬇️  download all:', bulk.files.length, 'files →', bulk.folder);

    // The data stays after restarting the app
    await page.reload();
    await page.waitForSelector('.bottom-nav');
    assert.equal(await page.locator('.login-card').count(), 0);
    // … and "back", screen after screen, ends up putting the app in the background
    for (let i = 0; i < 20 && !(await page.evaluate(() => window.__minimized)); i++) {
      await page.evaluate(() => window.__appListeners.backButton());
      await page.waitForTimeout(100);
    }
    assert.ok(await page.evaluate(() => window.__minimized));
    assert.equal(await page.locator('.topbar h1').innerText(), 'Nouveautés');
    console.log('💾 still signed in after a restart, and "back" ends up minimising the app');
  } catch (e) {
    console.error('❌', e);
    process.exitCode = 1;
  } finally {
    await browser.close();
    web.kill();
    server.close();
  }
})();
