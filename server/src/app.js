'use strict';
/**
 * HTTP application: OAuth endpoints (for the claude.ai connector) + the MCP endpoint at /mcp.
 */
const express = require('express');
const { mcpAuthRouter, getOAuthProtectedResourceMetadataUrl } = require('@modelcontextprotocol/sdk/server/auth/router.js');
const { requireBearerAuth } = require('@modelcontextprotocol/sdk/server/auth/middleware/bearerAuth.js');
const { StreamableHTTPServerTransport } = require('@modelcontextprotocol/sdk/server/streamableHttp.js');
const { StatelessOAuthProvider, SCOPE } = require('./oauth');
const { MoodleService } = require('./moodle');
const { buildMcpServer } = require('./tools');

/**
 * @param {object} config
 * @param {string} config.publicUrl         e.g. https://moodle-plus-david.fly.dev
 * @param {string} config.moodleUrl
 * @param {string} config.moodleToken
 * @param {string} config.connectorPassword
 * @param {string} [config.authSecret]
 * @param {number} [config.cacheSeconds]
 * @param {string} [config.timeZone]
 * @param {boolean} [config.onFly]          runs behind Fly.io's proxy
 */
function createApp(config) {
  const publicUrl = config.publicUrl.replace(/\/+$/, '');
  const mcpUrl = new URL(`${publicUrl}/mcp`);
  const moodle = new MoodleService({
    siteUrl: config.moodleUrl, token: config.moodleToken, cacheSeconds: config.cacheSeconds, timeZone: config.timeZone,
  });
  const provider = new StatelessOAuthProvider({
    password: config.connectorPassword, moodleToken: config.moodleToken, authSecret: config.authSecret, resourceUrl: mcpUrl.href,
  });

  const app = express();
  // Per-IP rate limits need the visitor's address. On Fly.io the last address of X-Forwarded-For is the one of the app itself:
  // the visitor's is in Fly-Client-IP, which Fly's proxy always sets (elsewhere, anyone could forge that header).
  app.set('trust proxy', 1);
  if (config.onFly) {
    app.use((req, _res, next) => {
      if (req.headers['fly-client-ip']) req.headers['x-forwarded-for'] = req.headers['fly-client-ip'];
      next();
    });
  }
  app.disable('x-powered-by');

  app.get('/', (_req, res) => res.type('text').send('Moodle+ MCP server. Add ' + mcpUrl.href + ' as a custom connector in Claude.'));
  app.get('/healthz', (_req, res) => res.json({ ok: true }));

  // Standard OAuth endpoints: metadata, /authorize, /token, /register, /revoke
  app.use(mcpAuthRouter({
    provider,
    issuerUrl: new URL(publicUrl),
    resourceServerUrl: mcpUrl,
    resourceName: 'Moodle+',
    scopesSupported: [SCOPE],
    clientRegistrationOptions: { clientSecretExpirySeconds: 0 },
  }));
  // Some clients look for the protected-resource metadata at the root as well
  app.get('/.well-known/oauth-protected-resource', (_req, res) => res.json({
    resource: mcpUrl.href, authorization_servers: [`${publicUrl}/`], scopes_supported: [SCOPE], resource_name: 'Moodle+',
  }));
  app.post('/oauth/login', express.urlencoded({ extended: false, limit: '20kb' }), (req, res, next) => provider.handleLogin(req, res).catch(next));

  const bearer = requireBearerAuth({ verifier: provider, resourceMetadataUrl: getOAuthProtectedResourceMetadataUrl(mcpUrl) });

  // Stateless Streamable HTTP: a fresh MCP server per request (nothing to keep between requests)
  app.post('/mcp', bearer, express.json({ limit: '1mb' }), async (req, res) => {
    const server = buildMcpServer(moodle);
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    res.on('close', () => { transport.close(); server.close(); });
    try {
      await server.connect(transport);
      await transport.handleRequest(req, res, req.body);
    } catch (e) {
      console.error('MCP request failed:', e);
      if (!res.headersSent) res.status(500).json({ jsonrpc: '2.0', error: { code: -32603, message: 'Internal error' }, id: null });
    }
  });
  const notAllowed = (_req, res) => res.status(405).set('Allow', 'POST').json({ jsonrpc: '2.0', error: { code: -32000, message: 'Method not allowed.' }, id: null });
  app.get('/mcp', bearer, notAllowed);
  app.delete('/mcp', bearer, notAllowed);

  return { app, moodle, provider };
}

module.exports = { createApp };
