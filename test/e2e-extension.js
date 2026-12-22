'use strict';
/**
 * Test of the real Chrome extension: loaded in Chromium, sign-in to the fake Moodle through the sign-in
 * window (password + 2FA), capture of the token, counter on the icon, background sync and notifications.
 *   EXT_DEV=1 node scripts/build-extension.js && xvfb-run -a node test/e2e-extension.js [screenshots-folder]
 */
const assert = require('assert');
const path = require('path');
const fs = require('fs');
const os = require('os');
const { chromium } = require('playwright');
const mock = require('./mock-moodle-server');

(async () => {
  const outDir = process.argv[2] || path.join(__dirname, '..', 'screenshots');
  fs.mkdirSync(outDir, { recursive: true });
  /** Pictures for whoever wants to look: not a check, and a machine without a graphics card may refuse to take them. */
  const shot = (p, name) => p.screenshot({ path: path.join(outDir, name) }).catch((e) => console.warn('📸 no picture', name, '—', e.message.split('\n')[0]));
  const ext = path.join(__dirname, '..', 'dist-extension');
  const server = await mock.start();
  const origin = `http://127.0.0.1:${server.address().port}`;
  const context = await chromium.launchPersistentContext(fs.mkdtempSync(path.join(os.tmpdir(), 'mp-ext-')), {
    headless: false,
    viewport: { width: 1360, height: 880 },
    args: [`--disable-extensions-except=${ext}`, `--load-extension=${ext}`],
  });
  try {
    const sw = context.serviceWorkers()[0] || (await context.waitForEvent('serviceworker'));
    const extId = new URL(sw.url()).host;
    console.log('🧩 extension loaded, identifier:', extId);
    // When installed, the extension opens its own tab
    let page = context.pages().find((p) => p.url().includes('app.html'));
    if (!page) page = await context.waitForEvent('page', { predicate: (p) => p.url().includes('app.html'), timeout: 10000 }).catch(() => null);
    if (!page) { page = await context.newPage(); await page.goto(`chrome-extension://${extId}/app.html`); }
    page.on('pageerror', (e) => console.error('page error:', e.message));
    await page.waitForSelector('.login-card input');
    console.log('🏫 site already filled in:', await page.inputValue('.login-card input'));
    await shot(page, '40-extension-sign-in.png');

    await page.fill('.login-card input', origin);
    await page.click('text=Continuer');
    await page.waitForSelector('text=Moodle Test (fake server)');
    const popupPromise = context.waitForEvent('page');
    await page.click('button:has-text("Se connecter")');
    const login = await popupPromise;
    if (process.env.DEBUG) {
      login.on('framenavigated', (f) => f === login.mainFrame() && console.log('  popup →', f.url().slice(0, 100)));
      login.on('close', () => console.log('  popup closed'));
      page.on('console', (m) => console.log('  console:', m.text()));
    }
    await login.waitForSelector('input[name=username]');
    await login.fill('input[name=username]', 'student');
    await login.fill('input[name=password]', 'secret');
    await login.click('button');
    await login.waitForSelector('input[name=code]');
    await login.fill('input[name=code]', '123456');
    await login.click('button');

    await page.waitForSelector('.feed-item', { timeout: 15000 }).catch(async (e) => {
      await shot(page, 'debug-ext.png');
      if (!login.isClosed()) await shot(login, 'debug-ext-popup.png');
      throw e;
    });
    console.log('✅ signed in from the extension:', await page.locator('.feed-item').count(), 'news items');
    assert.ok(login.isClosed(), 'sign-in window closed');
    await page.waitForTimeout(500);
    const badge = () => sw.evaluate(() => chrome.action.getBadgeText({}));
    const before = Number(await badge());
    assert.ok(before > 0, 'counter on the icon');
    assert.deepEqual(await sw.evaluate(async () => (await chrome.alarms.getAll()).map((a) => [a.name, a.periodInMinutes])), [['moodle-check', 30]]);
    await shot(page, '41-extension-feed.png');

    // Background sync (tab open or not): a teacher publishes, the background task sees it and notifies
    await fetch(origin + '/__publish');
    const res = await sw.evaluate(() => check());
    assert.equal(res.newItems, 1);
    const shown = () => sw.evaluate(() => new Promise((ok) => { chrome.notifications.getAll((all) => ok(Object.keys(all))); }));
    const ids = await shown();
    console.log('🔔 notifications shown:', ids.join(', '));
    await page.waitForFunction((n) => document.querySelectorAll('.feed-item.unread').length && Number(document.title.match(/\d+/)[0]) === n, before + 1);
    assert.equal(await badge(), String(before + 1), 'the tab and the counter are up to date');

    // Notifications touched: the open tab shows the new file, then the deadlines
    const touch = (part) => sw.evaluate((id) => openApp(routeFor(id)), ids.find((id) => id.includes(part)));
    await touch('mp-new:');
    const { highlight } = JSON.parse(ids.find((id) => id.startsWith('mp-new:')).split('|')[1]);
    await page.waitForSelector(`#mod-${highlight}`);
    await touch('deadlines');
    await page.waitForFunction(() => document.querySelector('.topbar h1').innerText === 'Échéances');
    await page.click('.sidebar .nav .nav-item >> nth=0');

    // Quiet hours: found but not shown; the news that waits leaves once they are over
    await page.evaluate(() => { const m = new Date().getHours() * 60 + new Date().getMinutes(); return window.moodle.setSettings({ quietHours: { on: true, from: (m + 1430) % 1440, to: (m + 60) % 1440 } }); });
    await fetch(origin + '/__publish');
    assert.equal((await sw.evaluate(() => check())).newItems, 1);
    assert.equal((await shown()).length, ids.length);
    await page.evaluate(() => window.moodle.setSettings({ quietHours: { on: false, from: 0, to: 0 } }));
    await sw.evaluate(() => check());
    assert.equal((await shown()).length, ids.length + 1);
    console.log('🌙 quiet hours respected');

    // Mark all as read → counter cleared
    await page.click('text=Tout marquer comme lu');
    await page.waitForTimeout(300);
    assert.equal(await badge(), '', 'counter cleared');

    // Group download through Chrome
    await page.evaluate(async () => {
      const st = await window.moodle.getState();
      const folder = st.data.courses[0].sections[1].modules.find((m) => m.modname === 'folder');
      await window.moodle.saveMany({ files: folder.files, folderName: 'CS301 Tutorial 1' });
    });
    await page.waitForTimeout(1500);
    const dls = await sw.evaluate(() => new Promise((r) => chrome.downloads.search({}, r)));
    assert.ok(dls.length && dls.every((d) => d.state === 'complete'));
    console.log('⬇️  downloads:', dls.map((d) => path.basename(d.filename) + ' (' + d.state + ')').join(', '));

    // Claude connector: the "Copy the Moodle token" button exports the right token
    const exported = await page.evaluate(() => window.moodle.exportToken());
    await page.click('.user-card button');
    assert.equal(await page.locator('.modal button:has-text("Copier le jeton Moodle")').count(), 1);
    assert.equal(exported.token, server.TOKEN);
    await page.click('.modal button[title]');

    // Hebrew
    await page.click('.user-card button');
    await page.click('.modal .lang-switch button[lang=he]');
    await page.click('.modal button[title]');
    await page.waitForTimeout(300);
    await shot(page, '42-extension-hebrew.png');
    assert.deepEqual([await page.evaluate(() => document.documentElement.dir), await page.locator('.topbar h1').innerText()], ['rtl', 'עדכונים']);
    console.log('🌍 Hebrew in the extension');
  } catch (e) {
    console.error('❌', e);
    process.exitCode = 1;
  } finally {
    await context.close();
    server.close();
  }
})();
