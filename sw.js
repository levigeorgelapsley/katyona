// Offline support: keeps the game (page, code, charts, icons) on the device.
// Online: always fetch fresh (3 s timeout) and refresh the copy. Offline: serve the copy.
// Songs are kept separately by the page itself (Cache Storage "nf-audio-v1").
const CACHE = 'nf-shell-v2';
const SHELL = [
  './', 'index.html', 'css/style.css', 'manifest.webmanifest',
  'js/main.js', 'js/game.js', 'js/audio.js', 'js/i18n.js', 'js/config.js',
  'img/icon-180.png', 'img/icon-192.png', 'img/icon-512.png',
  'charts/index.json',
];

// Put every game file (and every chart) in the copy, fetching only what's missing unless `all`.
// Runs at install and again each time the game opens online, so the copy heals itself if another
// site on this domain deletes our cache.
async function fillShell(all) {
  const c = await caches.open(CACHE);
  let files = SHELL.slice();
  try {
    const idx = await (await fetch('charts/index.json', { cache: 'no-store' })).json();
    files = files.concat(idx.map((s) => `charts/${s.id}.json`));
  } catch (err) { /* offline: keep what we have */ }
  for (const f of files) {
    if (!all && await c.match(f, { ignoreSearch: true })) continue;
    try {
      const res = await fetch(f, { cache: 'no-store' });
      if (res.ok) await c.put(f, res);
    } catch (err) { /* offline */ }
  }
}

self.addEventListener('install', (e) => {
  e.waitUntil(fillShell(true).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil((async () => {
    for (const k of await caches.keys()) if (k.startsWith('nf-shell-') && k !== CACHE) await caches.delete(k);
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', (e) => {
  const req = e.request;
  const url = new URL(req.url);
  if (req.method !== 'GET' || url.origin !== location.origin) return;   // songs from the Pi: not ours
  e.respondWith((async () => {
    const c = await caches.open(CACHE);
    // one copy per file: pages map to index.html, query strings (?k=…, cache busters) ignored
    const key = req.mode === 'navigate' ? new URL('index.html', self.registration.scope).href : url.origin + url.pathname;
    try {
      const res = await Promise.race([
        // a navigation Request can't take options: fetch its URL instead
        fetch(req.mode === 'navigate' ? req.url : req, { cache: 'no-store' }),
        new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), 3000)),
      ]);
      if (res.ok) c.put(key, res.clone());
      if (req.mode === 'navigate') e.waitUntil(fillShell(false));
      return res;
    } catch (err) {
      const hit = await c.match(key, { ignoreSearch: true }) || await c.match(req, { ignoreSearch: true });
      if (hit) return hit;
      throw err;
    }
  })());
});
