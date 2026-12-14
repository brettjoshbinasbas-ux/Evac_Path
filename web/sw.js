'use strict';

const CACHE_PREFIX = 'evacpath-pwa-';
const META_CACHE = 'evacpath-pwa-meta';
const META_KEY = './__active_cache__';

const MUTABLE_SHELL_FILES = new Set([
  'index.html',
  'flutter_bootstrap.js',
  'manifest.json',
  'precache_manifest.json',
]);

function fnv1aHex(str) {
  let hash = 0x811c9dc5;
  for (let i = 0; i < str.length; i++) {
    hash ^= str.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
}

async function getActiveCacheName() {
  try {
    const meta = await caches.open(META_CACHE);
    const res = await meta.match(META_KEY);
    if (res) {
      const name = (await res.text()).trim();
      if (name.startsWith(CACHE_PREFIX)) return name;
    }
  } catch (_) {
    // Fall through to cache inspection.
  }
  const keys = await caches.keys();
  const appCaches = keys.filter((k) => k.startsWith(CACHE_PREFIX));
  return appCaches.length > 0 ? appCaches[appCaches.length - 1] : null;
}

async function putInActiveCache(request, response) {
  const cacheName = await getActiveCacheName();
  if (!cacheName) return;
  const cache = await caches.open(cacheName);
  await cache.put(request, response);
}

self.addEventListener('install', (event) => {
  event.waitUntil(
    (async () => {
      let manifestRes;
      try {
        manifestRes = await fetch('./precache_manifest.json', { cache: 'no-store' });
      } catch (_) {
        await self.skipWaiting();
        return;
      }

      if (!manifestRes || !manifestRes.ok) {
        // Dev mode (e.g. `flutter run`) does not emit precache_manifest.json.
        await self.skipWaiting();
        return;
      }

      const manifest = await manifestRes.json();
      const entries = Array.isArray(manifest && manifest.entries) ? manifest.entries : [];
      const digestInput = entries.map((e) => `${e.url}:${e.hash}`).join('|');
      const cacheName = CACHE_PREFIX + fnv1aHex(digestInput || 'empty');

      const cache = await caches.open(cacheName);

      // Build deduplicated list of { url, reload } items to precache.
      const items = [{ url: './', reload: true }];
      const seen = new Set(['./']);

      for (const entry of entries) {
        if (!entry || typeof entry.url !== 'string') continue;
        const rel = entry.url.replace(/^\/+/, '');
        if (
          rel === 'sw.js' ||
          rel === 'flutter_service_worker.js' ||
          rel.startsWith('canvaskit/') ||
          rel.startsWith('assets/NOTICES')
        ) {
          continue;
        }
        const target = './' + rel;
        if (seen.has(target)) continue;
        seen.add(target);
        items.push({ url: target, reload: entry.urlHashed === false });
      }

      const BATCH_SIZE = 4;
      for (let i = 0; i < items.length; i += BATCH_SIZE) {
        const batch = items.slice(i, i + BATCH_SIZE);
        await Promise.all(
          batch.map(async (item) => {
            const req = item.reload ? new Request(item.url, { cache: 'reload' }) : new Request(item.url);
            const res = await fetch(req);
            if (!res.ok) {
              throw new Error(`Failed to precache ${item.url}: ${res.status}`);
            }
            await cache.put(item.url, res);
          })
        );
      }

      const meta = await caches.open(META_CACHE);
      await meta.put(META_KEY, new Response(cacheName));

      await self.skipWaiting();
    })()
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      const activeCache = await getActiveCacheName();
      const keys = await caches.keys();
      await Promise.all(
        keys.map((key) => {
          if (key.startsWith(CACHE_PREFIX) && key !== activeCache) {
            return caches.delete(key);
          }
          return Promise.resolve();
        })
      );
      await self.clients.claim();
    })()
  );
});

self.addEventListener('message', (event) => {
  const data = event.data;
  if (!data || data.type !== 'CACHE_URLS' || !Array.isArray(data.urls)) return;
  event.waitUntil(
    (async () => {
      const cacheName = await getActiveCacheName();
      if (!cacheName) return;
      const cache = await caches.open(cacheName);
      for (const rawUrl of data.urls) {
        try {
          const u = new URL(rawUrl, self.location.origin);
          if (u.origin !== self.location.origin) continue;
          if (u.pathname === '/status' || u.pathname.endsWith('/status')) continue;
          const existing = await cache.match(u.href);
          if (existing) continue;
          const res = await fetch(u.href);
          if (res && res.ok) {
            await cache.put(u.href, res);
          }
        } catch (_) {
          // Ignore individual background cache failures.
        }
      }
    })()
  );
});

self.addEventListener('fetch', (event) => {
  // IoT Safety Guard: never intercept non-GET, cross-origin (ESP32), /status, or sw.js.
  if (event.request.method !== 'GET') return;

  const url = new URL(event.request.url);
  if (url.origin !== self.location.origin) return;
  if (url.pathname === '/status' || url.pathname.endsWith('/status')) return;
  if (url.pathname.endsWith('/sw.js')) return;

  const basename = url.pathname.split('/').pop() || '';
  const isNavigate = event.request.mode === 'navigate';
  const isMutableShell = isNavigate || MUTABLE_SHELL_FILES.has(basename);

  if (isMutableShell) {
    event.respondWith(
      (async () => {
        try {
          const networkRes = await fetch(event.request);
          if (networkRes && networkRes.ok && basename !== 'precache_manifest.json') {
            await putInActiveCache(event.request, networkRes.clone());
          }
          return networkRes;
        } catch (_) {
          const cached = await caches.match(event.request);
          if (cached) return cached;
          if (isNavigate) {
            const indexCached = (await caches.match('./index.html')) || (await caches.match('./'));
            if (indexCached) return indexCached;
          }
          throw _;
        }
      })()
    );
    return;
  }

  // Static & hashed app assets: cache-first with network fallback.
  event.respondWith(
    (async () => {
      const cached = await caches.match(event.request);
      if (cached) return cached;
      const networkRes = await fetch(event.request);
      if (networkRes && networkRes.ok) {
        await putInActiveCache(event.request, networkRes.clone());
      }
      return networkRes;
    })()
  );
});
