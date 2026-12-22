'use strict';
/**
 * Test of the real Chrome extension: loaded in Chromium, sign-in to the fake Moodle through the sign-in
 * window (password + 2FA), capture of the token, counter on the icon, background sync and notifications.
 *   EXT_DEV=1 node scripts/build-extension.js && xvfb-run -a node test/e2e-extension.js [screenshots-folder]
 */
const path = require('path');
const fs = require('fs');
const os = require('os');
const { chromium } = require('playwright');
const mock = require('./mock-moodle-server');

(async () => {
  const outDir = process.argv[2] || path.join(__dirname, '..', 'screenshots');
  fs.mkdirSync(outDir, { recursive: true });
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
    await page.screenshot({ path: path.join(outDir, '40-extension-sign-in.png') });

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
      await page.screenshot({ path: path.join(outDir, 'debug-ext.png') });
      if (!login.isClosed()) await login.screenshot({ path: path.join(outDir, 'debug-ext-popup.png') });
      throw e;
    });
    console.log('✅ signed in from the extension:', await page.locator('.feed-item').count(), 'news items — sign-in window closed:', login.isClosed());
    await page.waitForTimeout(500);
    console.log('🔢 counter on the icon:', await sw.evaluate(() => chrome.action.getBadgeText({})));
    console.log('⏰ scheduled check:', JSON.stringify(await sw.evaluate(async () => (await chrome.alarms.getAll()).map((a) => [a.name, a.periodInMinutes]))));
    await page.screenshot({ path: path.join(outDir, '41-extension-feed.png') });

    // Background sync (tab open or not): a teacher publishes, the background task sees it and notifies
    await fetch(origin + '/__publish');
    const res = await sw.evaluate(() => check());
    const notifs = await sw.evaluate(() => new Promise((r) => chrome.notifications.getAll(r)));
    console.log('🔔 background task:', JSON.stringify(res), '— notifications shown:', Object.keys(notifs).join(', '));
    await page.waitForTimeout(500);
    console.log('🔄 the tab refreshed itself:', (await page.locator('.feed-item.unread').count()) > 0, '— counter:', await sw.evaluate(() => chrome.action.getBadgeText({})));

    // Mark all as read → counter cleared
    await page.click('text=Tout marquer comme lu');
    await page.waitForTimeout(300);
    console.log('✔️  after "all read", counter:', JSON.stringify(await sw.evaluate(() => chrome.action.getBadgeText({}))));

    // Group download through Chrome
    await page.evaluate(async () => {
      const st = await window.moodle.getState();
      const folder = st.data.courses[0].sections[1].modules.find((m) => m.modname === 'folder');
      await window.moodle.saveMany({ files: folder.files, folderName: 'CS301 Tutorial 1' });
    });
    await page.waitForTimeout(1500);
    const dls = await sw.evaluate(() => new Promise((r) => chrome.downloads.search({}, r)));
    console.log('⬇️  downloads:', dls.map((d) => path.basename(d.filename) + ' (' + d.state + ')').join(', '));

    // Claude connector: the "Copy the Moodle token" button exports the right token
    const exported = await page.evaluate(() => window.moodle.exportToken());
    await page.click('.user-card button');
    console.log('🤖 "Copy the Moodle token" button:', await page.locator('.modal button:has-text("Copier le jeton Moodle")').count() === 1, '— exported token correct:', exported.token === server.TOKEN);
    await page.click('.modal button[title]');

    // Hebrew
    await page.click('.user-card button');
    await page.click('.modal .lang-switch button[lang=he]');
    await page.click('.modal button[title]');
    await page.waitForTimeout(300);
    await page.screenshot({ path: path.join(outDir, '42-extension-hebrew.png') });
    console.log('🌍 Hebrew in the extension:', await page.evaluate(() => document.documentElement.dir), '—', await page.locator('.topbar h1').innerText());
  } catch (e) {
    console.error('❌', e);
    process.exitCode = 1;
  } finally {
    await context.close();
    server.close();
  }
})();
