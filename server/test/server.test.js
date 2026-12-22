'use strict';
/**
 * End-to-end test of the MCP server, the way claude.ai uses it:
 * dynamic client registration -> password page -> code + PKCE -> tokens -> MCP tool calls,
 * against the fake Moodle server used by the app's tests.
 */
const test = require('node:test');
const assert = require('node:assert');
const crypto = require('crypto');
const { Client } = require('@modelcontextprotocol/sdk/client/index.js');
const { StreamableHTTPClientTransport } = require('@modelcontextprotocol/sdk/client/streamableHttp.js');
const { createApp } = require('../src/app');
const mockMoodle = require('../../test/mock-moodle-server');

const REDIRECT = 'https://claude.ai/api/mcp/auth_callback';
const PASSWORD = 'correct horse battery';

function listen(app) {
  return new Promise((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
}

/**
 * Starts the app. `publicUrl` can be forced to simulate a restart of the same deployment
 * (same public address) while listening on a fresh local port.
 */
async function startServer(moodleOrigin, token, overrides = {}, forcedPublicUrl) {
  const placeholder = await listen(require('express')());
  const port = placeholder.address().port;
  await new Promise((r) => placeholder.close(r));
  const publicUrl = forcedPublicUrl || `http://127.0.0.1:${port}`;
  const { app } = createApp({ publicUrl, moodleUrl: moodleOrigin, moodleToken: token, connectorPassword: PASSWORD, ...overrides });
  const server = await new Promise((resolve) => { const s = app.listen(port, '127.0.0.1', () => resolve(s)); });
  return { server, base: publicUrl, local: `http://127.0.0.1:${port}` };
}

const form = (o) => new URLSearchParams(Object.entries(o).filter(([, v]) => v !== undefined)).toString();

async function oauthLogin(base, { password = PASSWORD, headers = {} } = {}) {
  const reg = await fetch(`${base}/register`, {
    method: 'POST', headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify({ client_name: 'Claude', redirect_uris: [REDIRECT], token_endpoint_auth_method: 'none', grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'] }),
  });
  assert.strictEqual(reg.status, 201);
  const client = await reg.json();
  const verifier = crypto.randomBytes(32).toString('base64url');
  const challenge = crypto.createHash('sha256').update(verifier).digest('base64url');
  const authorize = new URL(`${base}/authorize`);
  Object.entries({ response_type: 'code', client_id: client.client_id, redirect_uri: REDIRECT, code_challenge: challenge, code_challenge_method: 'S256', state: 'xyz', resource: `${base}/mcp` })
    .forEach(([k, v]) => authorize.searchParams.set(k, v));
  const page = await fetch(authorize, { headers });
  const html = await page.text();
  assert.strictEqual(page.status, 200, html);
  assert.match(html, /type="password"/);
  assert.match(html, /sent back to <b>claude\.ai<\/b>/);
  assert.strictEqual(page.headers.get('x-frame-options'), 'DENY');
  // The form must be allowed to end on the client's callback (browsers apply form-action to the redirect)
  assert.match(page.headers.get('content-security-policy'), /form-action 'self' https:\/\/claude\.ai;/);
  const login = await fetch(`${base}/oauth/login`, {
    method: 'POST', redirect: 'manual', headers: { 'content-type': 'application/x-www-form-urlencoded', ...headers },
    body: form({ client_id: client.client_id, redirect_uri: REDIRECT, state: 'xyz', code_challenge: challenge, scope: '', resource: `${base}/mcp`, password }),
  });
  return { client, verifier, login };
}

async function exchange(base, client, body) {
  const res = await fetch(`${base}/token`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: form({ client_id: client.client_id, ...body }) });
  return { status: res.status, json: await res.json() };
}

async function mcpClient(base, accessToken) {
  const transport = new StreamableHTTPClientTransport(new URL(`${base}/mcp`), { requestInit: { headers: { Authorization: `Bearer ${accessToken}` } } });
  const client = new Client({ name: 'test', version: '1.0.0' });
  await client.connect(transport);
  return client;
}

const parse = (r) => JSON.parse(r.content[0].text);

test('MCP server: OAuth like claude.ai, then read-only Moodle tools', async () => {
  const moodle = await mockMoodle.start();
  const moodleOrigin = `http://127.0.0.1:${moodle.address().port}`;
  const { server, base } = await startServer(moodleOrigin, moodle.TOKEN);
  let server2;
  try {
    // Without a token: 401 pointing to the OAuth metadata (that is how claude.ai discovers the login)
    const anon = await fetch(`${base}/mcp`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
    assert.strictEqual(anon.status, 401);
    assert.match(anon.headers.get('www-authenticate') || '', /resource_metadata=.*oauth-protected-resource\/mcp/);
    const meta = await (await fetch(`${base}/.well-known/oauth-authorization-server`)).json();
    assert.ok(meta.registration_endpoint && meta.authorization_endpoint && meta.token_endpoint);
    assert.deepStrictEqual(meta.code_challenge_methods_supported, ['S256']);
    const prm = await (await fetch(`${base}/.well-known/oauth-protected-resource/mcp`)).json();
    assert.strictEqual(prm.resource, `${base}/mcp`);

    // Wrong password: stays on the page
    const bad = await oauthLogin(base, { password: 'nope' });
    assert.strictEqual(bad.login.status, 401);

    // Right password -> redirect with code and state
    const { client, verifier, login } = await oauthLogin(base);
    assert.strictEqual(login.status, 302);
    // A malformed request is refused properly (not a server error)
    const malformed = await fetch(`${base}/oauth/login`, {
      method: 'POST', redirect: 'manual', headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: form({ client_id: client.client_id, redirect_uri: REDIRECT, code_challenge: 'x', resource: 'not a url', password: PASSWORD }),
    });
    assert.strictEqual(malformed.status, 400);
    const back = new URL(login.headers.get('location'));
    assert.strictEqual(back.origin + back.pathname, REDIRECT);
    assert.strictEqual(back.searchParams.get('state'), 'xyz');
    const code = back.searchParams.get('code');

    // Wrong PKCE verifier is refused, right one gives tokens; the code works only once
    assert.strictEqual((await exchange(base, client, { grant_type: 'authorization_code', code, code_verifier: 'x'.repeat(43), redirect_uri: REDIRECT })).status, 400);
    const tok = await exchange(base, client, { grant_type: 'authorization_code', code, code_verifier: verifier, redirect_uri: REDIRECT });
    assert.strictEqual(tok.status, 200, JSON.stringify(tok.json));
    assert.ok(tok.json.access_token && tok.json.refresh_token);
    assert.strictEqual((await exchange(base, client, { grant_type: 'authorization_code', code, code_verifier: verifier, redirect_uri: REDIRECT })).status, 400);

    // Stateless: a restarted server (same secrets) accepts the same client and tokens
    server.closeAllConnections();
    server.close();
    let base2;
    ({ server: server2, local: base2 } = await startServer(moodleOrigin, moodle.TOKEN, {}, base));
    const refreshed = await exchange(base2, client, { grant_type: 'refresh_token', refresh_token: tok.json.refresh_token });
    assert.strictEqual(refreshed.status, 200, JSON.stringify(refreshed.json));

    const mcp = await mcpClient(base2, refreshed.json.access_token);
    const tools = (await mcp.listTools()).tools.map((t) => t.name).sort();
    assert.deepStrictEqual(tools, ['moodle_announcements', 'moodle_course', 'moodle_deadlines', 'moodle_grades', 'moodle_list_courses', 'moodle_overview', 'moodle_search', 'moodle_whats_new']);
    for (const t of (await mcp.listTools()).tools) assert.strictEqual(t.annotations.readOnlyHint, true, t.name);

    const outputs = [];
    const call = async (name, args = {}) => { const r = await mcp.callTool({ name, arguments: args }); outputs.push(r.content[0].text); return r; };

    const overview = parse(await call('moodle_overview'));
    assert.strictEqual(overview.courses.length, 6);
    assert.ok(overview.new_in_last_days.latest.length > 0);
    assert.ok(overview.deadlines_next_7_days.length >= 3);

    // A teacher publishes something -> moodle_whats_new (fresh data) shows it first
    await fetch(`${moodleOrigin}/__publish`);
    await call('moodle_overview', { refresh: true });
    const news = parse(await call('moodle_whats_new', { days: 1 }));
    assert.ok(news.items.length >= 1);
    assert.ok(news.items.some((i) => i.type === 'new_files' || i.type === 'files_added'), JSON.stringify(news.items[0]));

    const course = parse(await call('moodle_course', { course: 'Algorithms' }));
    assert.strictEqual(course.short_name, 'CS301');
    assert.ok(course.sections.length > 3);
    const section = parse(await call('moodle_course', { course: course.id, section: course.sections[1].name }));
    assert.deepStrictEqual(section.sections, [course.sections[1]]);
    const ambiguous = await call('moodle_course', { course: 'zzz-unknown' });
    assert.strictEqual(ambiguous.isError, true);
    assert.match(ambiguous.content[0].text, /No course matches/);

    const dl = parse(await call('moodle_deadlines', { days_ahead: 30 }));
    assert.ok(dl.deadlines[0].status === 'overdue');
    assert.ok(parse(await call('moodle_announcements', { limit: 3 })).announcements.length === 3);
    assert.ok(parse(await call('moodle_grades')).courses.length >= 2);
    assert.ok(parse(await call('moodle_search', { query: 'tutorial2 solutions' })).total >= 1);
    assert.ok(parse(await call('moodle_list_courses')).courses.length === 6);

    // The Moodle token must never reach the assistant
    for (const o of outputs) assert.ok(!o.includes(moodle.TOKEN), 'Moodle token leaked in a tool result');
    assert.ok(outputs.join('').includes('/pluginfile.php/'), 'file links are given as normal Moodle links');
    assert.ok(!outputs.join('').includes('/webservice/pluginfile.php'));
    await mcp.close();

    // Changing the password revokes every token
    server2.closeAllConnections();
    server2.close();
    let base3;
    ({ server: server2, local: base3 } = await startServer(moodleOrigin, moodle.TOKEN, { connectorPassword: 'another password' }, base));
    const after = await fetch(`${base3}/mcp`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${refreshed.json.access_token}`, accept: 'application/json, text/event-stream' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }) });
    assert.strictEqual(after.status, 401);
  } finally {
    server.close();
    if (server2) server2.close();
    moodle.close();
  }
});

test('login is rate limited after repeated wrong passwords', async () => {
  const moodle = await mockMoodle.start();
  const { server, base } = await startServer(`http://127.0.0.1:${moodle.address().port}`, moodle.TOKEN);
  try {
    let last;
    for (let i = 0; i < 11; i++) last = (await oauthLogin(base, { password: 'wrong' })).login.status;
    assert.strictEqual(last, 429);
  } finally {
    server.close();
    moodle.close();
  }
});

test('on Fly.io, wrong passwords typed by someone else do not lock the owner out', async () => {
  const moodle = await mockMoodle.start();
  const { server, base } = await startServer(`http://127.0.0.1:${moodle.address().port}`, moodle.TOKEN, { onFly: true });
  // What Fly's proxy sends: the visitor, then the address of the app itself
  const from = (ip) => ({ 'fly-client-ip': ip, 'x-forwarded-for': `${ip}, 192.0.2.1` });
  try {
    let last;
    for (let i = 0; i < 11; i++) last = (await oauthLogin(base, { password: 'wrong', headers: from('198.51.100.7') })).login.status;
    assert.strictEqual(last, 429);
    assert.strictEqual((await oauthLogin(base, { headers: from('203.0.113.9') })).login.status, 302);
  } finally {
    server.close();
    moodle.close();
  }
});
