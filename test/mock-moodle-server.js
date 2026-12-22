'use strict';
/**
 * Fake Moodle server for the end-to-end tests:
 *  - SSO sign-in page + two-factor authentication step (code 123456)
 *  - launch.php, which redirects to moodlemobile://token=…
 *  - REST API (data of the demo) and download of files protected by a token
 *
 * To run it by hand:  node test/mock-moodle-server.js 8099
 */
const http = require('http');
const crypto = require('crypto');
const { createDemoClient } = require('../src/main/demo');

const TOKEN = 'tok_' + crypto.randomBytes(6).toString('hex');
const PRIVATE = 'priv_' + crypto.randomBytes(6).toString('hex');
const DEMO_SITE = 'https://moodle.demo-university.example';

function unflatten(params) {
  const out = {};
  for (const [k, raw] of params) {
    const v = /^-?\d+$/.test(raw) ? Number(raw) : raw;
    const parts = k.replace(/\]/g, '').split('[');
    let cur = out;
    parts.forEach((p, i) => {
      if (i === parts.length - 1) cur[p] = v;
      else cur = cur[p] = cur[p] || (/^\d+$/.test(parts[i + 1]) ? [] : {});
    });
  }
  return out;
}

function readBody(req) {
  return new Promise((resolve) => {
    let b = '';
    req.on('data', (c) => (b += c));
    req.on('end', () => resolve(b));
  });
}

function cookies(req) {
  return Object.fromEntries((req.headers.cookie || '').split(/;\s*/).filter(Boolean).map((c) => c.split('=')));
}

const page = (body) => `<!doctype html><html><head><meta charset="utf-8"><title>CAS — Connexion</title>
<style>body{font-family:sans-serif;background:#eef2f7;display:grid;place-items:center;height:100vh;margin:0}
form{background:#fff;padding:28px;border-radius:12px;width:300px;box-shadow:0 4px 20px rgba(0,0,0,.1)}
input,button{width:100%;padding:10px;margin-top:10px;box-sizing:border-box}button{background:#1d4ed8;color:#fff;border:0;border-radius:6px}</style>
</head><body>${body}</body></html>`;

/**
 * `client`: where the courses come from (the demo, or the large invented campus of campus.js).
 * Simulated failures: server.down (Moodle answers a 503 error), server.expired (token refused), server.slow (ms of waiting per call).
 */
function start(port = 0, client = createDemoClient()) {
  const server = http.createServer(async (req, res) => {
    const origin = `http://127.0.0.1:${server.address().port}`;
    const url = new URL(req.url, origin);
    const ck = cookies(req);
    const send = (code, body, headers = {}) => { res.writeHead(code, { 'content-type': 'text/html; charset=utf-8', ...headers }); res.end(body); };
    server.log.push(`${req.method} ${url.pathname}`);

    // CORS preflight request (browsers) — the Android app goes through the native network and doesn't send any
    if (req.method === 'OPTIONS') {
      return send(204, '', { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': 'GET, POST' });
    }
    // Simulates a teacher publishing new content
    if (url.pathname === '/__publish') {
      client.publishSomething();
      return send(200, 'ok');
    }
    if (url.pathname === '/lib/ajax/service-nologin.php') {
      return send(200, JSON.stringify([{ error: false, data: { sitename: 'Moodle Test (fake server)', wwwroot: origin, httpswwwroot: origin, typeoflogin: 2, launchurl: `${origin}/admin/tool/mobile/launch.php` } }]), { 'content-type': 'application/json', 'access-control-allow-origin': '*' });
    }
    if (url.pathname === '/admin/tool/mobile/launch.php') {
      if (ck.MoodleSession !== 'ok') {
        return send(303, '', { location: '/login/index.php', 'set-cookie': `wants=${encodeURIComponent(url.search)}; Path=/` });
      }
      const sig = crypto.createHash('md5').update(origin + url.searchParams.get('passport')).digest('hex');
      const tok = Buffer.from(`${sig}:::${TOKEN}:::${PRIVATE}`).toString('base64');
      return send(303, '', { location: `${url.searchParams.get('urlscheme')}://token=${tok}` });
    }
    if (url.pathname === '/login/index.php') {
      if (req.method === 'POST') {
        const p = new URLSearchParams(await readBody(req));
        if (p.get('username') && p.get('password')) return send(303, '', { location: '/mfa', 'set-cookie': 'pending=1; Path=/' });
      }
      return send(200, page(`<form method="post"><h3>School sign-in</h3><input name="username" placeholder="Username"><input name="password" type="password" placeholder="Password"><button>Sign in</button></form>`));
    }
    if (url.pathname === '/mfa') {
      if (req.method === 'POST') {
        const p = new URLSearchParams(await readBody(req));
        if (p.get('code') === '123456' && ck.pending) {
          // Like many SSO (CAS, SAML…): back to Moodle through an HTML page that redirects
          const back = '/admin/tool/mobile/launch.php' + decodeURIComponent(ck.wants || '');
          return send(200, `<!doctype html><meta http-equiv="refresh" content="0;url=${back}"><p>Redirection…</p>`, { 'set-cookie': 'MoodleSession=ok; Path=/' });
        }
      }
      return send(200, page(`<form method="post"><h3>Two-factor authentication</h3><p>Code received by SMS:</p><input name="code" placeholder="123456"><button>Confirm</button></form>`));
    }
    if (url.pathname === '/webservice/rest/server.php') {
      if (server.slow) await new Promise((r) => { setTimeout(r, server.slow); });
      if (server.down) return send(503, 'Service indisponible', { 'access-control-allow-origin': '*' });
      const args = unflatten(new URLSearchParams(await readBody(req)));
      // Like the real Moodle: the Web Services API allows calls from another origin (CORS)
      const json = (o) => send(200, JSON.stringify(o).split(DEMO_SITE).join(origin), { 'content-type': 'application/json', 'access-control-allow-origin': '*' });
      if (args.wstoken !== TOKEN || server.expired) return json({ exception: 'moodle_exception', errorcode: 'invalidtoken', message: 'Jeton invalide' });
      const { wstoken, wsfunction, moodlewsrestformat, ...rest } = args;
      if (wsfunction === 'tool_mobile_get_autologin_key') return json({ key: 'k', autologinurl: `${origin}/admin/tool/mobile/autologin.php` });
      try {
        return json(await client.call(wsfunction, rest));
      } catch (e) {
        return json({ exception: 'invalid_parameter_exception', errorcode: e.code || 'invalidfunction', message: e.message });
      }
    }
    if (url.pathname.startsWith('/webservice/pluginfile.php')) {
      if (url.searchParams.get('token') !== TOKEN) return send(403, '{"error":"Jeton manquant"}', { 'content-type': 'application/json' });
      return send(200, '%PDF-1.4\n% fake test PDF\n', { 'content-type': 'application/pdf' });
    }
    send(404, 'Not found');
  });
  server.log = [];
  server.TOKEN = TOKEN;
  return new Promise((r) => server.listen(port, '127.0.0.1', () => r(server)));
}

if (require.main === module) {
  start(Number(process.argv[2]) || 8099).then((s) => console.log(`Fake Moodle on http://127.0.0.1:${s.address().port} (2FA: 123456)`));
}

module.exports = { start, unflatten };
