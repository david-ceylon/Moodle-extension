// Service worker : garde l'interface en cache pour qu'elle s'ouvre même hors connexion ou avec un réseau très lent.
// Les appels à Moodle (autre domaine) ne sont jamais interceptés.
// D'autres sites peuvent partager la même adresse (GitHub Pages : <compte>.github.io/<projet>/) : on ne touche qu'à ce qui est à nous.
const PREFIX = 'moodleplus-';
const BUILD = '__BUILD__';
const CACHE = PREFIX + BUILD;
// Fichiers demandés avec le numéro de leur version (voir scripts/build-web.js) : ils ne changent jamais sous ce nom
const FILES = ['styles.css', 'app.js', 'web-bridge.js', 'vendor/htm-preact.js', 'shared/moodle-client.js', 'shared/sync.js', 'shared/demo.js', 'shared/web-core.js', 'i18n.js', 'format.js'].map((f) => `${f}?v=${BUILD}`);
const SHELL = ['./', 'index.html', ...FILES, 'manifest.webmanifest', 'icon-192.png'];
const SLOW = 4000; // ms avant d'afficher la copie enregistrée si le réseau ne répond pas

self.addEventListener('install', (e) => {
  // « reload » : pas de fichiers d'une ancienne version gardés par le cache habituel du navigateur
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL.map((u) => new Request(u, { cache: 'reload' })))).then(() => self.skipWaiting()));
});
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((k) => k.startsWith(PREFIX) && k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});

/**
 * Fichier d'une version précise : copie enregistrée d'abord. Le reste (dont la page elle-même, qui dit quelle version charger) :
 * réseau d'abord, pour avoir la dernière version ; copie enregistrée si on est hors ligne, si le site est en panne ou trop lent.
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
  } catch { /* hors ligne */ }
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
