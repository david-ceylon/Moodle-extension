// Service worker: keeps the interface in cache so that it opens even offline or on a very slow network.
// Calls to Moodle (another domain) are never intercepted.
// Other sites may share the same address (GitHub Pages: <account>.github.io/<project>/): only touch what is ours.
const PREFIX = 'moodleplus-';
const BUILD = '__BUILD__';
const CACHE = PREFIX + BUILD;
// Files requested with their version number (see scripts/build-web.js): they never change under that name
const FILES = ['styles.css', 'app.js', 'web-bridge.js', 'vendor/htm-preact.js', 'shared/moodle-client.js', 'shared/sync.js', 'shared/demo.js', 'shared/web-core.js', 'i18n.js', 'format.js'].map((f) => `${f}?v=${BUILD}`);
const SHELL = ['./', 'index.html', ...FILES, 'manifest.webmanifest', 'icon-192.png'];
const SLOW = 4000; // ms before showing the saved copy when the network doesn't answer

self.addEventListener('install', (e) => {
  // "reload": no files of an old version kept by the browser's usual cache
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL.map((u) => new Request(u, { cache: 'reload' })))).then(() => self.skipWaiting()));
});
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((k) => k.startsWith(PREFIX) && k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});

/**
 * File of a precise version: saved copy first. The rest (including the page itself, which tells which version to load):
 * network first, to get the latest version; saved copy when offline, or when the site is down or too slow.
 */
async function respond(e) {
  const saved = async () => (await caches.match(e.request)) || (e.request.mode === 'navigate' ? caches.match('index.html') : undefined);
  const copy = new URL(e.request.url).searchParams.has('v') && (await saved());
  if (copy) return copy;
  const network = fetch(e.request, { cache: 'no-cache' }).then((res) => {
    if (res.ok) {
      const toSave = res.clone();
      e.waitUntil(caches.open(CACHE).then((c) => c.put(e.request, toSave)));
    }
    return res;
  });
  e.waitUntil(network.catch(() => {}));
  try {
    const res = await Promise.race([network, new Promise((r) => { setTimeout(r, SLOW, null); })]);
    if (res && res.ok) return res;
  } catch { /* offline */ }
  return (await saved()) || network;
}
self.addEventListener('fetch', (e) => {
  if (new URL(e.request.url).origin !== location.origin || e.request.method !== 'GET') return;
  e.respondWith(respond(e));
});

self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  const route = e.notification.data && e.notification.data.route;
  e.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((list) => {
    const page = list.find((c) => c.url.startsWith(self.registration.scope));
    if (!page) return self.clients.openWindow('./');
    if (route) page.postMessage({ type: 'navigate', route });
    return page.focus();
  }));
});
