'use strict';
/**
 * Stateless OAuth 2.1 authorization server for the claude.ai connector.
 *
 * The server sleeps when idle and has no disk, so nothing can be remembered between requests.
 * Every OAuth artefact is therefore a signed, self-contained value (HMAC-SHA256):
 *   - client ids from dynamic client registration encode the client's redirect URIs;
 *   - authorization codes (5 min), access tokens (1 h) and refresh tokens (60 days) encode who they belong to.
 * The signing key is derived from CONNECTOR_PASSWORD and MOODLE_TOKEN (or AUTH_SECRET if set):
 * changing the password revokes every client and token at once.
 *
 * Signing in = typing CONNECTOR_PASSWORD on a small page served by /authorize.
 */
const crypto = require('crypto');
const { InvalidGrantError, InvalidTokenError } = require('@modelcontextprotocol/sdk/server/auth/errors.js');

const SCOPE = 'moodle:read';
const CODE_TTL = 5 * 60;
const ACCESS_TTL = 60 * 60;
const REFRESH_TTL = 60 * 24 * 3600;
const LOGIN_WINDOW_MS = 15 * 60 * 1000;
const LOGIN_MAX_FAILURES = 10;

const b64 = (buf) => Buffer.from(buf).toString('base64url');
const nowS = () => Math.floor(Date.now() / 1000);

class Signer {
  constructor(key) {
    this.key = key;
  }

  sign(type, payload, ttlSeconds) {
    const body = b64(JSON.stringify({ ...payload, typ: type, exp: ttlSeconds ? nowS() + ttlSeconds : undefined }));
    return `${body}.${this.mac(type, body)}`;
  }

  /** Returns the payload, or null if the value is forged, of another type, or expired. */
  verify(type, value) {
    if (typeof value !== 'string') return null;
    const [body, sig, extra] = value.split('.');
    if (!body || !sig || extra !== undefined) return null;
    const expected = this.mac(type, body);
    if (sig.length !== expected.length || !crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expected))) return null;
    let payload;
    try {
      payload = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
    } catch {
      return null;
    }
    if (payload.typ !== type) return null;
    if (payload.exp && payload.exp < nowS()) return null;
    return payload;
  }

  mac(type, body) {
    return crypto.createHmac('sha256', this.key).update(`${type}.${body}`).digest('base64url');
  }

  derive(label) {
    return crypto.createHmac('sha256', this.key).update(label).digest('hex');
  }
}

/** Key used to sign everything: AUTH_SECRET if given, otherwise derived from the two existing secrets. */
function deriveKey({ password, moodleToken, authSecret }) {
  if (authSecret) return crypto.createHash('sha256').update(`moodle-plus|${authSecret}`).digest();
  return crypto.createHmac('sha256', moodleToken).update(`moodle-plus-connector|${password}`).digest();
}

function samePassword(a, b) {
  const ha = crypto.createHash('sha256').update(String(a)).digest();
  const hb = crypto.createHash('sha256').update(String(b)).digest();
  return crypto.timingSafeEqual(ha, hb);
}

function hostOf(url) {
  try { return new URL(url).host; } catch { return String(url); }
}

/**
 * CSP source for the client's redirect URI. Browsers apply `form-action` to the redirect that follows
 * a form POST too, so the login form must be allowed to end up on the client's callback (e.g. claude.ai),
 * otherwise Chrome silently blocks the submission. The URI was already checked against the client's
 * registered redirect URIs.
 */
function redirectSource(redirectUri) {
  try {
    const u = new URL(redirectUri);
    if (u.origin && u.origin !== 'null') return u.origin; // https://claude.ai
    return /^[a-z][a-z0-9+.-]*:$/i.test(u.protocol) ? u.protocol : null; // custom scheme of a native app
  } catch {
    return null;
  }
}

/** Login pages: no scripts, no framing (clickjacking), never cached; the form may only go to us and back to the client. */
function sendPage(res, status, html, redirectUri) {
  const back = redirectSource(redirectUri);
  res.status(status).type('html').set({
    'Content-Security-Policy': `default-src 'none'; style-src 'unsafe-inline'; form-action 'self'${back ? ' ' + back : ''}; frame-ancestors 'none'`,
    'Cache-Control': 'no-store',
    'X-Frame-Options': 'DENY',
    'Referrer-Policy': 'no-referrer',
  }).send(html);
}

function escapeHtml(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
}

/**
 * OAuthServerProvider implementation for @modelcontextprotocol/sdk's mcpAuthRouter.
 */
class StatelessOAuthProvider {
  /**
   * @param {object} opts
   * @param {string} opts.password      CONNECTOR_PASSWORD
   * @param {string} opts.moodleToken   MOODLE_TOKEN (key material only)
   * @param {string} [opts.authSecret]  optional AUTH_SECRET
   * @param {string} opts.resourceUrl   public URL of the MCP endpoint (…/mcp)
   */
  constructor({ password, moodleToken, authSecret, resourceUrl }) {
    if (!password || password.length < 8) throw new Error('CONNECTOR_PASSWORD must be set (8 characters or more)');
    this.password = password;
    this.signer = new Signer(deriveKey({ password, moodleToken, authSecret }));
    this.resourceUrl = resourceUrl;
    this.usedCodes = new Map(); // code -> expiry (best effort, in memory)
    this.revoked = new Set(); // revoked tokens (best effort, in memory)
    this.failures = new Map(); // ip -> [timestamps]
    const signer = this.signer;

    this.clientsStore = {
      /** Client ids are signed descriptions of the client: no database needed. */
      getClient(clientId) {
        const p = signer.verify('client', clientId);
        if (!p) return undefined;
        const confidential = p.m && p.m !== 'none';
        return {
          client_id: clientId,
          client_id_issued_at: p.iat,
          client_name: p.n,
          redirect_uris: p.r,
          token_endpoint_auth_method: p.m || 'none',
          grant_types: ['authorization_code', 'refresh_token'],
          response_types: ['code'],
          scope: SCOPE,
          client_secret: confidential ? signer.derive(`secret|${clientId}`) : undefined,
          client_secret_expires_at: confidential ? 0 : undefined,
        };
      },
      registerClient(info) {
        const clientId = signer.sign('client', {
          r: info.redirect_uris,
          m: info.token_endpoint_auth_method || 'client_secret_post',
          n: info.client_name ? String(info.client_name).slice(0, 80) : undefined,
          iat: nowS(),
        });
        return this.getClient(clientId);
      },
    };
  }

  // --- Authorization: show the password page -------------------------------------------------

  async authorize(client, params, res) {
    sendPage(res, 200, this.loginPage(client, params), params.redirectUri);
  }

  loginPage(client, params, error) {
    const hidden = {
      client_id: client.client_id,
      redirect_uri: params.redirectUri,
      state: params.state,
      code_challenge: params.codeChallenge,
      scope: (params.scopes || []).join(' '),
      resource: params.resource ? params.resource.href : '',
    };
    const inputs = Object.entries(hidden)
      .filter(([, v]) => v !== undefined && v !== null)
      .map(([k, v]) => `<input type="hidden" name="${k}" value="${escapeHtml(v)}">`)
      .join('');
    return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Moodle+ — connect Claude</title>
<style>
body{margin:0;min-height:100vh;display:grid;place-items:center;font:15px/1.5 system-ui,-apple-system,"Segoe UI",sans-serif;background:#f5f6fa;color:#171a23}
form{background:#fff;padding:28px;border-radius:16px;box-shadow:0 8px 30px rgba(20,24,40,.12);width:min(360px,calc(100vw - 32px))}
.logo{width:44px;height:44px;border-radius:12px;display:grid;place-items:center;color:#fff;font-weight:800;background:linear-gradient(135deg,#6a5cff,#b45cff)}
h1{font-size:20px;margin:14px 0 4px}p{color:#545b6e;margin:0 0 16px}
input[type=password]{width:100%;box-sizing:border-box;padding:11px 12px;border:1px solid #d9dce6;border-radius:10px;font:inherit}
button{margin-top:12px;width:100%;padding:11px;border:0;border-radius:10px;background:#5b5bf0;color:#fff;font:inherit;font-weight:600;cursor:pointer}
.dest{font-size:13px}.err{background:#feecec;color:#c9363b;padding:9px 11px;border-radius:9px;margin-bottom:12px}
@media (prefers-color-scheme:dark){body{background:#0f1115;color:#eceef3}form{background:#171a21}p{color:#a7adbb}input[type=password]{background:#1e222b;color:#eceef3;border-color:#2a2f3b}}
</style></head><body>
<form method="post" action="/oauth/login">
<div class="logo">M+</div>
<h1>Connect ${escapeHtml(client.client_name || 'Claude')} to Moodle+</h1>
<p>This gives read-only access to your Moodle courses, deadlines, announcements and grades.</p>
<p class="dest">You will be sent back to <b>${escapeHtml(hostOf(params.redirectUri))}</b>. If that is not claude.ai or claude.com, don't continue.</p>
${error ? `<div class="err">${escapeHtml(error)}</div>` : ''}
<input type="password" name="password" placeholder="Connector password" autocomplete="current-password" required autofocus>
${inputs}
<button type="submit">Allow access</button>
</form></body></html>`;
  }

  /** POST /oauth/login — checks the password and redirects back to the client with a code. */
  async handleLogin(req, res) {
    const ip = req.ip || 'unknown';
    const body = req.body || {};
    const client = await this.clientsStore.getClient(body.client_id);
    if (!client) return res.status(400).type('text').send('Unknown client. Remove the connector in Claude and add it again.');
    if (!client.redirect_uris.includes(body.redirect_uri)) return res.status(400).type('text').send('Invalid redirect URI.');
    if (!body.code_challenge || typeof body.code_challenge !== 'string') return res.status(400).type('text').send('Missing PKCE code challenge.');
    if (body.resource && !URL.canParse(String(body.resource))) return res.status(400).type('text').send('Invalid resource.');
    const params = {
      redirectUri: body.redirect_uri,
      state: body.state || undefined,
      codeChallenge: body.code_challenge,
      scopes: body.scope ? String(body.scope).split(' ').filter(Boolean) : [],
      resource: body.resource ? new URL(String(body.resource)) : undefined,
    };

    for (const [k, times] of this.failures) if (times.every((t) => Date.now() - t >= LOGIN_WINDOW_MS)) this.failures.delete(k);
    const recent = (this.failures.get(ip) || []).filter((t) => Date.now() - t < LOGIN_WINDOW_MS);
    if (recent.length >= LOGIN_MAX_FAILURES) {
      return sendPage(res, 429, this.loginPage(client, params, 'Too many attempts. Try again in 15 minutes.'), params.redirectUri);
    }
    if (!samePassword(body.password || '', this.password)) {
      recent.push(Date.now());
      this.failures.set(ip, recent);
      return sendPage(res, 401, this.loginPage(client, params, 'Wrong password.'), params.redirectUri);
    }
    this.failures.delete(ip);

    const code = this.signer.sign('code', {
      c: client.client_id,
      ch: params.codeChallenge,
      r: params.redirectUri,
      s: params.scopes.length ? params.scopes : [SCOPE],
      res: params.resource ? params.resource.href : undefined,
      n: crypto.randomBytes(8).toString('hex'),
    }, CODE_TTL);
    const target = new URL(params.redirectUri);
    target.searchParams.set('code', code);
    if (params.state) target.searchParams.set('state', params.state);
    res.redirect(302, target.toString());
  }

  // --- Token endpoint ------------------------------------------------------------------------

  readCode(client, code) {
    const p = this.signer.verify('code', code);
    if (!p || p.c !== client.client_id) throw new InvalidGrantError('Invalid or expired authorization code');
    if (this.usedCodes.has(code)) throw new InvalidGrantError('Authorization code already used');
    return p;
  }

  async challengeForAuthorizationCode(client, code) {
    return this.readCode(client, code).ch;
  }

  async exchangeAuthorizationCode(client, code, _verifier, redirectUri) {
    const p = this.readCode(client, code);
    if (redirectUri && redirectUri !== p.r) throw new InvalidGrantError('redirect_uri does not match');
    this.usedCodes.set(code, p.exp);
    for (const [k, exp] of this.usedCodes) if (exp < nowS()) this.usedCodes.delete(k);
    return this.issueTokens(client.client_id, p.s, p.res);
  }

  async exchangeRefreshToken(client, refreshToken, scopes) {
    const p = this.signer.verify('refresh', refreshToken);
    if (!p || p.c !== client.client_id || this.revoked.has(refreshToken)) throw new InvalidGrantError('Invalid or expired refresh token');
    return this.issueTokens(client.client_id, scopes && scopes.length ? scopes : p.s, p.res);
  }

  issueTokens(clientId, scopes, resource) {
    const payload = { c: clientId, s: scopes, res: resource, n: crypto.randomBytes(6).toString('hex') };
    return {
      access_token: this.signer.sign('access', payload, ACCESS_TTL),
      token_type: 'bearer',
      expires_in: ACCESS_TTL,
      refresh_token: this.signer.sign('refresh', payload, REFRESH_TTL),
      scope: scopes.join(' '),
    };
  }

  async verifyAccessToken(token) {
    const p = this.signer.verify('access', token);
    if (!p || this.revoked.has(token)) throw new InvalidTokenError('Invalid or expired access token');
    // A token issued for another resource (RFC 8707) is refused.
    if (p.res && this.resourceUrl && p.res.replace(/\/$/, '') !== this.resourceUrl.replace(/\/$/, '')) {
      throw new InvalidTokenError('Token was issued for another resource');
    }
    return { token, clientId: p.c, scopes: p.s || [SCOPE], expiresAt: p.exp, resource: p.res ? new URL(p.res) : undefined };
  }

  async revokeToken(_client, request) {
    this.revoked.add(request.token);
  }
}

module.exports = { StatelessOAuthProvider, SCOPE };
