'use strict';
/**
 * Test of the logic of the Android app WITHOUT an emulator: the "native" version of the interface is loaded
 * in a mobile Chrome, with the native parts simulated (InAppBrowser built-in browser, back button,
 * background task). The sign-in goes through the real pages of the fake Moodle (password + 2FA),
 * and the final redirection moodlemobile://token=… is passed on the way Android would do it.
 *   NATIVE=1 node scripts/build-web.js && node test/e2e-android.js [screenshots-folder]
 */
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
      async requestPermissions() { window.__permAsked = true; return { notifications: 'granted' }; },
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
    console.log('🌐 page opened in the built-in browser:', calls[0].url.replace(origin, '<moodle>').slice(0, 90));
    await page.waitForTimeout(300);
    await page.screenshot({ path: path.join(outDir, '32-android-feed.png') });

    // The app passed its state on to the background task (and asked for the permission to notify)
    await page.waitForFunction(() => window.__runnerCalls.some((c) => c.event === 'syncState'));
    const call = (await page.evaluate(() => window.__runnerCalls)).find((c) => c.event === 'syncState');
    console.log('🔔 state sent to the background task:', call.label, '— token', call.details.account.token === server.TOKEN ? 'OK' : 'WRONG',
      '— snapshot of', Object.keys(call.details.snapshot).length, 'items —', call.details.deadlines.length, 'deadlines — permission asked:', await page.evaluate(() => !!window.__permAsked));
    // … and the REAL background task understands this message
    const bg = makeRunner();
    const res = await bg.dispatch('syncState', call.details);
    await fetch(origin + '/__publish');
    const check = await bg.dispatch('checkMoodle', {});
    console.log('📲 background task: reminders =', res.reminders, '; then news detected =', check.newItems, '→', bg.notifications.map((n) => n.title).join(' | '));

    // Settings: choice of notifications + test button
    await page.click('.topbar button[title="Réglages"]');
    await page.click('.notify-option:has-text("Annonces") .switch');
    await page.click('text=Tester une notification');
    await page.waitForTimeout(300);
    await page.screenshot({ path: path.join(outDir, '33-android-settings.png') });
    const events = (await page.evaluate(() => window.__runnerCalls)).map((c) => c.event);
    const sett = (await page.evaluate(() => window.__runnerCalls)).filter((c) => c.event === 'settings').pop();
    console.log('⚙️  events sent:', [...new Set(events)].join(', '), '— announcements off passed on:', sett && sett.details.settings.notifyAnnouncements === false);
    await page.click('.modal button:has(svg) >> nth=0');

    // Android back button
    await page.click('.bottom-nav button:has-text("Échéances")');
    await page.evaluate(() => window.__appListeners.backButton());
    await page.waitForTimeout(200);
    const title = await page.locator('.topbar h1').innerText();
    await page.evaluate(() => window.__appListeners.backButton());
    console.log('⬅️  back: returned to', JSON.stringify(title), '— app minimised on the 2nd press:', await page.evaluate(() => !!window.__minimized));

    // Opening a file → system browser
    await page.evaluate(async () => {
      const st = await window.moodle.getState();
      await window.moodle.openFile(st.data.courses[0].sections[1].modules[0].files[0]);
    });
    const last = (await page.evaluate(() => window.__iabCalls)).pop();
    console.log('📄 file opened with', last.target, '(token present:', last.url.includes('token='), ')');

    // The data stays after restarting the app
    await page.reload();
    await page.waitForSelector('.bottom-nav');
    console.log('💾 still signed in after a restart:', (await page.locator('.login-card').count()) === 0);
  } catch (e) {
    console.error('❌', e);
    process.exitCode = 1;
  } finally {
    await browser.close();
    web.kill();
    server.close();
  }
})();
