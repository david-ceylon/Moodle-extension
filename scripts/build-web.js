'use strict';
/**
 * Construit la web-app téléphone dans dist-web/ (publiée ensuite par GitHub Pages).
 * Elle réutilise exactement la même interface et la même logique que l'application de bureau.
 *   node scripts/build-web.js
 */
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const out = path.join(root, 'dist-web');
const build = Date.now().toString(36);
const { version } = require(path.join(root, 'package.json'));
// NATIVE=1 : version embarquée dans l'appli Android (Capacitor injecte ses propres scripts,
// incompatibles avec la politique de sécurité stricte de la version web).
const NATIVE = !!process.env.NATIVE;
// Web-app : chaque fichier est demandé avec le numéro de sa version (« app.js?v=… »). Après une mise à jour, une page ne peut
// donc pas mélanger anciens et nouveaux fichiers (réseau lent, cache du navigateur), ce qui la laisserait blanche.
const V = NATIVE || process.env.EXTENSION ? '' : `?v=${build}`;

fs.rmSync(out, { recursive: true, force: true });
fs.mkdirSync(path.join(out, 'vendor'), { recursive: true });
fs.mkdirSync(path.join(out, 'shared'), { recursive: true });

const copy = (from, to) => fs.copyFileSync(path.join(root, from), path.join(out, to));
const write = (to, text) => fs.writeFileSync(path.join(out, to), text);
const read = (from) => fs.readFileSync(path.join(root, from), 'utf8');
/** Module : ses imports portent le même numéro que la page (sinon le navigateur chargerait deux fois le même fichier). */
const copyModule = (from, to) => write(to, read(from).replace('../../node_modules/htm/preact/standalone.module.js', './vendor/htm-preact.js').replace(/ from '(\.\/[^'?]+)'/g, ` from '$1${V}'`));

// Modules partagés avec l'ordinateur, isolés dans une fonction pour ne pas polluer la page
for (const f of ['moodle-client', 'sync', 'demo']) {
  write(`shared/${f}.js`, `(function () {\n${read(`src/main/${f}.js`)}\n})();\n`);
}

copy('node_modules/htm/preact/standalone.module.js', 'vendor/htm-preact.js');
copy('src/renderer/styles.css', 'styles.css');
write('web-bridge.js', read('src/renderer/web-bridge.js').replace('__VERSION__', version));
copy('src/renderer/web-core.js', 'shared/web-core.js');
for (const f of ['i18n.js', 'format.js', 'app.js']) copyModule(`src/renderer/${f}`, f);
for (const f of fs.readdirSync(path.join(root, 'src/web'))) {
  if (f === 'sw.js') write(f, read(`src/web/${f}`).replace('__BUILD__', build));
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
</head>
<body>
  <div id="app"></div>
${['shared/moodle-client.js', 'shared/sync.js', 'shared/demo.js', 'shared/web-core.js', 'web-bridge.js'].map((f) => `  <script src="${f}${V}"></script>\n`).join('')}  <script type="module" src="app.js${V}"></script>
</body>
</html>
`);
write('.nojekyll', '');

// Tâche d'arrière-plan Android : moteur JS minimal (pas d'URLSearchParams) → petit remplaçant + logique partagée
if (NATIVE) {
  fs.mkdirSync(path.join(out, 'runners'), { recursive: true });
  write('runners/background.js', require('./runner-bundle').bundleRunner(root));
}
console.log('Web-app construite dans', path.relative(root, out));
