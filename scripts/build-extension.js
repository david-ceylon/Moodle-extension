'use strict';
/**
 * Builds the Chrome extension in dist-extension/ (to be loaded with chrome://extensions → "Load unpacked").
 * Same interface and same logic as the web app: start from the web build, then add
 * the manifest, the background task and the icons of the extension.
 *   node scripts/build-extension.js          (EXT_DEV=1: also allows http://127.0.0.1 for the tests)
 */
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const root = path.join(__dirname, '..');
const web = path.join(root, 'dist-web');
const out = path.join(root, 'dist-extension');

execFileSync(process.execPath, [path.join(__dirname, 'build-web.js')], { env: { ...process.env, EXTENSION: '1' }, stdio: 'inherit' });
fs.rmSync(out, { recursive: true, force: true });
fs.cpSync(web, out, { recursive: true });

// Files that belong to the public web app, useless in the extension
for (const f of ['sw.js', 'manifest.webmanifest', '.nojekyll', 'apple-touch-icon.png', 'icon-maskable.png']) fs.rmSync(path.join(out, f), { force: true });
// The page of the extension: no CSP tag (Chrome already applies its own strict one) and no web manifest
const html = fs.readFileSync(path.join(out, 'index.html'), 'utf8')
  .replace(/\s*<meta http-equiv="Content-Security-Policy"[^>]*>/, '')
  .replace(/\s*<link rel="manifest"[^>]*>/, '')
  .replace(/\s*<link rel="apple-touch-icon"[^>]*>/, '')
  .replace('href="icon-192.png"', 'href="icons/icon-32.png"');
fs.writeFileSync(path.join(out, 'app.html'), html);
fs.rmSync(path.join(out, 'index.html'));

fs.cpSync(path.join(root, 'extension', 'icons'), path.join(out, 'icons'), { recursive: true });
fs.copyFileSync(path.join(root, 'extension', 'background.js'), path.join(out, 'background.js'));
const manifest = JSON.parse(fs.readFileSync(path.join(root, 'extension', 'manifest.json'), 'utf8'));
manifest.version = require(path.join(root, 'package.json')).version;
if (process.env.EXT_DEV) manifest.host_permissions.push('http://127.0.0.1/*', 'http://localhost/*');
fs.writeFileSync(path.join(out, 'manifest.json'), JSON.stringify(manifest, null, 2));
console.log('Extension built in', path.relative(root, out));
