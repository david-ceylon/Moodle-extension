'use strict';
/**
 * Moodle+ MCP server — entry point.
 *
 * Environment:
 *   PUBLIC_URL          public base URL, e.g. https://moodle-plus-david.fly.dev (defaults to https://$FLY_APP_NAME.fly.dev)
 *   MOODLE_URL          Moodle site, e.g. https://moodle.jct.ac.il
 *   MOODLE_TOKEN        (secret) Moodle web-service token, copied from the Moodle+ app
 *   CONNECTOR_PASSWORD  (secret) password typed once in claude.ai when connecting
 *   AUTH_SECRET         (optional secret) signing key; by default derived from the two secrets above
 *   CACHE_SECONDS       Moodle data cache (default 300)
 *   TIMEZONE            for human-readable dates (default Asia/Jerusalem)
 *   PORT                (default 8080)
 */
const { createApp } = require('./app');

const env = process.env;
const publicUrl = env.PUBLIC_URL || (env.FLY_APP_NAME ? `https://${env.FLY_APP_NAME}.fly.dev` : `http://localhost:${env.PORT || 8080}`);
const missing = ['MOODLE_URL', 'MOODLE_TOKEN', 'CONNECTOR_PASSWORD'].filter((k) => !env[k]);
if (missing.length) {
  console.error(`Missing configuration: ${missing.join(', ')}. See server/README.md.`);
  process.exit(1);
}

const { app } = createApp({
  publicUrl,
  moodleUrl: env.MOODLE_URL,
  moodleToken: env.MOODLE_TOKEN,
  connectorPassword: env.CONNECTOR_PASSWORD,
  authSecret: env.AUTH_SECRET,
  cacheSeconds: Number(env.CACHE_SECONDS) || 300,
  timeZone: env.TIMEZONE || 'Asia/Jerusalem',
  onFly: !!env.FLY_APP_NAME,
});

const port = Number(env.PORT) || 8080;
app.listen(port, '0.0.0.0', () => {
  console.log(`Moodle+ MCP server listening on :${port} — connector URL: ${publicUrl}/mcp`);
});
