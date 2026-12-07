// Service worker: makes editorapp open with no network once it has been loaded once.
//
// - Everything the app needs is precached on install (list below).
// - Page loads (navigations) go network-first, so a deploy is picked up on the next
//   online load; offline, or if the network takes >3s, the cached index.html is used.
// - Everything else same-origin is cache-first.
//
// When you add/rename/update a file in ./vendor or ./icons, update PRECACHE and bump
// CACHE so installed copies fetch the new files. tests/run-tests.sh checks that every
// vendored file is listed here.
const CACHE = 'editorapp-v5.10';

const PRECACHE = [
  './',
  'index.html',
  'manifest.webmanifest',
  'icons/icon.svg',
  'icons/icon-192.png',
  'icons/icon-512.png',
  'icons/icon-maskable-512.png',
  'vendor/quill.min.js',
  'vendor/quill.snow.css',
  'vendor/marked.min.js',
  'vendor/turndown.js',
  'vendor/jszip.min.js',
  'vendor/purify.min.js',
  'vendor/fonts/fonts.css',
  'vendor/fonts/inter-cyrillic-ext.woff2',
  'vendor/fonts/inter-cyrillic.woff2',
  'vendor/fonts/inter-greek-ext.woff2',
  'vendor/fonts/inter-greek.woff2',
  'vendor/fonts/inter-latin-ext.woff2',
  'vendor/fonts/inter-latin.woff2',
  'vendor/fonts/inter-vietnamese.woff2',
  'vendor/fonts/jetbrains-mono-cyrillic-ext.woff2',
  'vendor/fonts/jetbrains-mono-cyrillic.woff2',
  'vendor/fonts/jetbrains-mono-greek.woff2',
  'vendor/fonts/jetbrains-mono-latin-ext.woff2',
  'vendor/fonts/jetbrains-mono-latin.woff2',
  'vendor/fonts/jetbrains-mono-vietnamese.woff2',
  'vendor/fonts/merriweather-cyrillic-ext.woff2',
  'vendor/fonts/merriweather-cyrillic.woff2',
  'vendor/fonts/merriweather-latin-ext.woff2',
  'vendor/fonts/merriweather-latin.woff2',
  'vendor/fonts/merriweather-vietnamese.woff2',
  'vendor/fonts/syne-greek.woff2',
  'vendor/fonts/syne-latin-ext.woff2',
  'vendor/fonts/syne-latin.woff2',
];

const NETWORK_TIMEOUT_MS = 3000;

self.addEventListener('install', event => {
  event.waitUntil(
    caches.open(CACHE)
      .then(cache => cache.addAll(PRECACHE.map(url => new Request(url, { cache: 'reload' }))))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', event => {
  event.waitUntil(
    caches.keys()
      .then(keys => Promise.all(keys.filter(k => k.startsWith('editorapp-') && k !== CACHE).map(k => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', event => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return; // let the browser handle anything external

  if (req.mode === 'navigate') {
    event.respondWith(networkFirst(req));
  } else {
    event.respondWith(cacheFirst(req));
  }
});

async function networkFirst(req) {
  const cache = await caches.open(CACHE);
  try {
    const res = await withTimeout(fetch(req), NETWORK_TIMEOUT_MS);
    if (res.ok && isAppPage(req, res)) cache.put('index.html', res.clone());
    return res;
  } catch (_) {
    // The app is a single page, so any navigation falls back to the latest index.html.
    return (await cache.match('index.html'))
        || (await cache.match(req, { ignoreSearch: true }))
        || Response.error();
  }
}

// Only the app page itself may become the offline copy. Opening README.md or a vendor file
// in a tab is a navigation too, and caching that as index.html would replace the app offline.
function isAppPage(req, res) {
  const scope = new URL(self.registration.scope).pathname;
  const path  = new URL(req.url).pathname;
  return (path === scope || path === scope + 'index.html')
      && /^text\/html\b/i.test(res.headers.get('content-type') || '');
}

async function cacheFirst(req) {
  const cached = await caches.match(req, { ignoreSearch: true });
  if (cached) return cached;
  const res = await fetch(req);
  if (res.ok && res.type === 'basic') (await caches.open(CACHE)).put(req, res.clone());
  return res;
}

function withTimeout(promise, ms) {
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error('timeout')), ms);
    promise.then(v => { clearTimeout(t); resolve(v); }, e => { clearTimeout(t); reject(e); });
  });
}
