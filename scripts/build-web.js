'use strict';
/**
 * Builds the phone web app in dist-web/ (then published by GitHub Pages).
 * It uses exactly the same interface and the same logic as the desktop application.
 *   node scripts/build-web.js
 */
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const out = path.join(root, 'dist-web');
const build = Date.now().toString(36);
const { version } = require(path.join(root, 'package.json'));
// NATIVE=1: version embedded in the Android app (Capacitor injects its own scripts,
// which don't work with the strict security policy of the web version).
const NATIVE = !!process.env.NATIVE;
// Web app: each file is requested with its version number ("app.js?v=…"). After an update, a page therefore
// cannot mix old and new files (slow network, browser cache), which would leave it blank.
const V = NATIVE || process.env.EXTENSION ? '' : `?v=${build}`;

fs.rmSync(out, { recursive: true, force: true });
fs.mkdirSync(path.join(out, 'vendor'), { recursive: true });
fs.mkdirSync(path.join(out, 'shared'), { recursive: true });

const copy = (from, to) => fs.copyFileSync(path.join(root, from), path.join(out, to));
const write = (to, text) => fs.writeFileSync(path.join(out, to), text);
const read = (from) => fs.readFileSync(path.join(root, from), 'utf8');
/** Module: its imports carry the same number as the page (otherwise the browser would load the same file twice). */
const copyModule = (from, to) => write(to, read(from).replace('../../node_modules/htm/preact/standalone.module.js', './vendor/htm-preact.js').replace(/ from '(\.\.?\/[^'?]+)'/g, ` from '$1${V}'`));

// Classic scripts, loaded in this order before the interface. Those shared with the computer are wrapped in a function to keep the page clean.
const SHARED = ['moodle-client', 'sync', 'notify', 'demo'];
const SCRIPTS = [...SHARED.map((f) => `shared/${f}.js`), 'shared/web-core.js', 'web-bridge.js'];
for (const f of SHARED) write(`shared/${f}.js`, `(function () {\n${read(`src/main/${f}.js`)}\n})();\n`);

// Modules of the interface: everything else in src/renderer
const modulesIn = (dir) => fs.readdirSync(path.join(root, 'src/renderer', dir), { withFileTypes: true }).flatMap((e) => {
  const f = path.posix.join(dir, e.name);
  if (e.isDirectory()) return modulesIn(f);
  return f.endsWith('.js') && !['web-bridge.js', 'web-core.js'].includes(f) ? [f] : [];
});
const MODULES = modulesIn('');

copy('node_modules/htm/preact/standalone.module.js', 'vendor/htm-preact.js');
copy('src/renderer/styles.css', 'styles.css');
write('web-bridge.js', read('src/renderer/web-bridge.js').replace('__VERSION__', version));
copy('src/renderer/web-core.js', 'shared/web-core.js');
for (const f of MODULES) {
  fs.mkdirSync(path.dirname(path.join(out, f)), { recursive: true });
  copyModule(`src/renderer/${f}`, f);
}
for (const f of fs.readdirSync(path.join(root, 'src/web'))) {
  if (f === 'sw.js') write(f, read(`src/web/${f}`).replace('__BUILD__', build).replace("'__FILES__'", ['styles.css', 'vendor/htm-preact.js', ...SCRIPTS, ...MODULES].map((x) => `'${x}'`).join(', ')));
  else copy(`src/web/${f}`, f);
}

write('index.html', `<!doctype html>
<html lang="fr">
<head>
  <meta charset="utf-8" />
${NATIVE ? '' : `  <meta http-equiv="Content-Security-Policy" content="default-src 'self'; img-src 'self' https: data:; style-src 'self' 'unsafe-inline'; script-src 'self'; connect-src 'self' https:${process.env.WEB_DEV ? ' http:' : ''}" />\n`}  <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />
  <meta name="referrer" content="no-referrer" />
  <meta name="theme-color" content="#5b5bf0" />
  <meta name="apple-mobile-web-app-capable" content="yes" />
  <meta name="mobile-web-app-capable" content="yes" />
  <meta name="apple-mobile-web-app-status-bar-style" content="default" />
  <meta name="apple-mobile-web-app-title" content="Moodle+" />
  <link rel="manifest" href="manifest.webmanifest" />
  <link rel="icon" href="icon-192.png" />
  <link rel="apple-touch-icon" href="apple-touch-icon.png" />
  <title>Moodle+</title>
  <link rel="stylesheet" href="styles.css${V}" />
${MODULES.map((f) => `  <link rel="modulepreload" href="${f}${V}" />\n`).join('')}</head>
<body>
  <div id="app"></div>
${SCRIPTS.map((f) => `  <script src="${f}${V}"></script>\n`).join('')}  <script type="module" src="app.js${V}"></script>
</body>
</html>
`);
write('.nojekyll', '');

// Android background task: minimal JS engine (no URLSearchParams) → small replacement + shared logic
if (NATIVE) {
  fs.mkdirSync(path.join(out, 'runners'), { recursive: true });
  write('runners/background.js', require('./runner-bundle').bundleRunner(root));
}
console.log('Web app built in', path.relative(root, out));
