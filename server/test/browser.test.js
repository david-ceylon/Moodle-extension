'use strict';
/**
 * The password page in a real browser (Chromium via Playwright): submitting the right password must
 * land on the client's callback with a code. Browsers apply CSP `form-action` to the redirect after the
 * POST, which plain HTTP tests cannot see. Skipped when Playwright is not installed.
 */
const test = require('node:test');
const assert = require('node:assert');
const crypto = require('crypto');
const http = require('http');
const { createApp } = require('../src/app');
const mockMoodle = require('../../test/mock-moodle-server');

let chromium = null;
try { ({ chromium } = require('playwright')); } catch { /* optional */ }

test('password page: wrong password shows an error, right password redirects to the client', { skip: !chromium && 'Playwright not installed' }, async () => {
  const moodle = await mockMoodle.start();
  // The "claude.ai" callback lives on another origin, like in production
  const callback = http.createServer((req, res) => res.end('callback')).listen(0, '127.0.0.1');
  await new Promise((r) => callback.on('listening', r));
  const redirect = `http://localhost:${callback.address().port}/api/mcp/auth_callback`;
  const probe = http.createServer().listen(0, '127.0.0.1');
  await new Promise((r) => probe.on('listening', r));
  const port = probe.address().port;
  await new Promise((r) => probe.close(r));
  const base = `http://127.0.0.1:${port}`;
  const { app } = createApp({ publicUrl: base, moodleUrl: `http://127.0.0.1:${moodle.address().port}`, moodleToken: moodle.TOKEN, connectorPassword: 'correct horse battery' });
  const server = app.listen(port, '127.0.0.1');
  const browser = await chromium.launch();
  try {
    const client = await (await fetch(`${base}/register`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ client_name: 'Claude', redirect_uris: [redirect], token_endpoint_auth_method: 'none' }),
    })).json();
    const challenge = crypto.createHash('sha256').update('v'.repeat(50)).digest('base64url');
    const url = `${base}/authorize?response_type=code&client_id=${encodeURIComponent(client.client_id)}&redirect_uri=${encodeURIComponent(redirect)}&code_challenge=${challenge}&code_challenge_method=S256&state=s1`;
    const page = await browser.newPage();
    const cspErrors = [];
    page.on('console', (m) => { if (/Content Security Policy/i.test(m.text())) cspErrors.push(m.text()); });

    await page.goto(url);
    await page.fill('input[type=password]', 'wrong password');
    await page.click('button[type=submit]');
    await page.waitForSelector('.err');
    assert.match(await page.textContent('.err'), /Wrong password/);

    await page.fill('input[type=password]', 'correct horse battery');
    await Promise.all([page.waitForURL((u) => u.href.startsWith(redirect), { timeout: 10000 }), page.click('button[type=submit]')]);
    const landed = new URL(page.url());
    assert.ok(landed.searchParams.get('code'), 'authorization code in the callback URL');
    assert.strictEqual(landed.searchParams.get('state'), 's1');
    assert.deepStrictEqual(cspErrors, []);
  } finally {
    await browser.close();
    server.close();
    callback.close();
    moodle.close();
  }
});
