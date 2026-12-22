/* Service Worker Produksi — Portal 04SIFP013 (BSSN / UU PDP Safe Cache) */
const CACHE_VERSION = 'v1';
const STATIC_CACHE = `sifp013-static-${CACHE_VERSION}`;
const MEDIA_CACHE = `sifp013-media-${CACHE_VERSION}`;
const ALLOWED_CACHES = new Set([STATIC_CACHE, MEDIA_CACHE]);

const MAX_STATIC_ENTRIES = 60;
const MAX_MEDIA_ENTRIES = 40;
const MEDIA_TTL_MS = 24 * 60 * 60 * 1000;
const MEDIA_TIMESTAMP_HEADER = 'x-sw-cached-at';

const TRUSTED_MEDIA_HOSTS = new Set(['i.ibb.co']);
const MUTABLE_SHELL_PATHS = new Set([
  '/offline.html',
  '/manifest.webmanifest',
  '/theme-init.js',
]);
const PRECACHE_URLS = [
  '/offline.html',
  '/manifest.webmanifest',
  '/theme-init.js',
  '/favicon.svg',
  '/pwa-icon.svg',
  '/pwa-192x192.png',
  '/pwa-512x512.png',
  '/pwa-maskable-512x512.png',
  '/apple-touch-icon.png',
];

const STATIC_EXT_RE = /\.(?:woff2?|ttf|otf|svg|png|jpe?g|webp|avif|ico)$/i;
const SENSITIVE_PATH_RE =
  /(?:^|\/)(?:api|rest\/v1|auth\/v1|realtime\/v1|storage\/v1|functions\/v1|rpc)(?:\/|$)/i;
const SENSITIVE_QUERY_RE =
  /(?:^|[?&])(?:access_token|refresh_token|provider_token|token_type|apikey|id_token|code|type=(?:recovery|signup|magiclink|invite|email_change))/i;
const SENSITIVE_HEADERS = ['authorization', 'apikey', 'x-client-info', 'range'];

function isLocalhostHost(hostname) {
  const host = String(hostname || '').toLowerCase();
  return host === 'localhost' || host === '127.0.0.1';
}

function isSupabaseHost(hostname) {
  const host = String(hostname || '').toLowerCase();
  return (
    host === 'supabase.co' ||
    host.endsWith('.supabase.co') ||
    host === 'supabase.in' ||
    host.endsWith('.supabase.in')
  );
}

function matchesExpectedContentType(pathname, contentType) {
  const type = String(contentType || '').toLowerCase();
  const path = String(pathname || '').toLowerCase();

  if (path.endsWith('.html')) return type.includes('text/html');
  if (path.endsWith('.js') || path.endsWith('.mjs')) {
    return type.includes('javascript') || type.includes('ecmascript');
  }
  if (path.endsWith('.css')) return type.includes('text/css');
  if (path.endsWith('.webmanifest') || path.endsWith('.json')) {
    return type.includes('manifest+json') || type.includes('application/json');
  }
  if (path.endsWith('.svg')) return type.includes('image/svg+xml');
  if (path.endsWith('.png')) return type.includes('image/png');
  if (path.endsWith('.jpg') || path.endsWith('.jpeg')) return type.includes('image/jpeg');
  if (path.endsWith('.webp')) return type.includes('image/webp');
  if (path.endsWith('.avif')) return type.includes('image/avif');
  if (path.endsWith('.ico')) return type.includes('icon') || type.includes('image/');
  if (path.endsWith('.woff2') || path.endsWith('.woff') || path.endsWith('.ttf') || path.endsWith('.otf')) {
    return type.includes('font') || type.includes('octet-stream');
  }
  return Boolean(type) && !type.includes('text/html');
}

function shouldBypass(request, url) {
  if (!request || !url) return true;
  if (request.method !== 'GET') return true;

  if (url.protocol === 'ws:' || url.protocol === 'wss:') return true;
  if (url.protocol !== 'https:' && !(isLocalhostHost(url.hostname) && url.protocol === 'http:')) {
    return true;
  }

  if (isSupabaseHost(url.hostname)) return true;

  for (let i = 0; i < SENSITIVE_HEADERS.length; i += 1) {
    if (request.headers.has(SENSITIVE_HEADERS[i])) return true;
  }

  const sameOrigin = url.origin === globalThis.location.origin;
  if (sameOrigin) {
    if (url.pathname === '/sw.js') return true;
    if (url.pathname === '/api' || url.pathname.startsWith('/api/')) return true;
    if (SENSITIVE_PATH_RE.test(url.pathname)) return true;
    if (SENSITIVE_QUERY_RE.test(url.search)) return true;
    return false;
  }

  // Host eksternal selain CDN avatar tepercaya tidak pernah di-cache SW
  return !TRUSTED_MEDIA_HOSTS.has(url.hostname.toLowerCase());
}

function isTrustedAvatarRequest(request, url) {
  if (!request || !url) return false;
  if (url.protocol !== 'https:') return false;
  if (!TRUSTED_MEDIA_HOSTS.has(url.hostname.toLowerCase())) return false;
  return request.destination === 'image' || STATIC_EXT_RE.test(url.pathname);
}

function isMutableShellFile(url) {
  return url.origin === globalThis.location.origin && MUTABLE_SHELL_PATHS.has(url.pathname);
}

function isVersionedStaticAsset(url) {
  if (url.origin !== globalThis.location.origin) return false;
  if (url.pathname === '/sw.js' || MUTABLE_SHELL_PATHS.has(url.pathname)) return false;
  return url.pathname.startsWith('/assets/') || STATIC_EXT_RE.test(url.pathname);
}

function isCacheableStaticResponse(response, pathname) {
  if (!response || !response.ok || response.status !== 200 || response.type !== 'basic') {
    return false;
  }
  const cacheControl = String(response.headers.get('cache-control') || '').toLowerCase();
  if (cacheControl.includes('no-store') && !MUTABLE_SHELL_PATHS.has(pathname)) {
    return false;
  }
  return matchesExpectedContentType(pathname, response.headers.get('content-type'));
}

function isCacheableMediaResponse(response) {
  if (!response || !response.ok || response.status !== 200 || response.type === 'opaque') {
    return false;
  }
  const contentType = String(response.headers.get('content-type') || '').toLowerCase();
  return contentType.startsWith('image/');
}

async function trimCache(cacheName, maxEntries) {
  if (!globalThis.caches) return;
  try {
    const cache = await globalThis.caches.open(cacheName);
    const keys = await cache.keys();
    const overflow = keys.length - maxEntries;
    if (overflow <= 0) return;
    await Promise.all(keys.slice(0, overflow).map((req) => cache.delete(req)));
  } catch {
    // Abaikan gangguan kuota penyimpanan
  }
}

async function cloneWithTimestamp(response) {
  const headers = new Headers(response.headers);
  headers.set(MEDIA_TIMESTAMP_HEADER, String(Date.now()));
  const body = await response.arrayBuffer();
  return new Response(body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

function isMediaExpired(cachedResponse) {
  if (!cachedResponse) return true;
  const rawTs = cachedResponse.headers.get(MEDIA_TIMESTAMP_HEADER);
  if (!rawTs) return true;
  const cachedAt = Number(rawTs);
  if (!Number.isFinite(cachedAt) || cachedAt <= 0) return true;
  return Date.now() - cachedAt > MEDIA_TTL_MS;
}

async function storeMediaResponse(cache, request, response) {
  if (!isCacheableMediaResponse(response)) return;
  try {
    const stamped = await cloneWithTimestamp(response);
    await cache.put(request, stamped);
    await trimCache(MEDIA_CACHE, MAX_MEDIA_ENTRIES);
  } catch {
    // Abaikan bila gagal menulis ke CacheStorage
  }
}

function buildEmergencyOfflineResponse() {
  const html =
    '<!doctype html><html lang="id"><head><meta charset="UTF-8" />' +
    '<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover" />' +
    '<title>Offline • Portal 04SIFP013</title>' +
    '<style>body{margin:0;min-height:100dvh;display:flex;align-items:center;justify-content:center;padding:24px;font-family:system-ui,-apple-system,sans-serif;background:#050914;color:#F8FAFC;text-align:center}a{display:inline-block;margin-top:16px;padding:12px 20px;border-radius:12px;background:#2563EB;color:#fff;font-weight:700;text-decoration:none}</style>' +
    '</head><body><div><h1>Koneksi Terputus</h1><p>Portal 04SIFP013 belum dapat terhubung ke internet.</p><a href="/">Coba Lagi</a></div></body></html>';

  return new Response(html, {
    status: 503,
    statusText: 'Service Unavailable',
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-store',
    },
  });
}

async function precacheOptionalAssets() {
  if (!globalThis.caches) return;
  const cache = await globalThis.caches.open(STATIC_CACHE);

  await Promise.allSettled(
    PRECACHE_URLS.map(async (assetPath) => {
      try {
        const res = await globalThis.fetch(assetPath, { cache: 'reload' });
        if (!res || !res.ok || res.status !== 200 || res.type !== 'basic') return;
        if (!matchesExpectedContentType(assetPath, res.headers.get('content-type'))) return;
        await cache.put(assetPath, res);
      } catch {
        // Toleran terhadap aset opsional (mis. ikon PNG belum tersedia)
      }
    })
  );

  await trimCache(STATIC_CACHE, MAX_STATIC_ENTRIES);
}

async function handleNavigationRequest(request, url) {
  const cache = globalThis.caches ? await globalThis.caches.open(STATIC_CACHE) : null;

  try {
    const networkRes = await globalThis.fetch(request);
    if (
      cache &&
      networkRes &&
      networkRes.ok &&
      networkRes.status === 200 &&
      networkRes.type === 'basic' &&
      !url.search &&
      (url.pathname === '/' || url.pathname === '/index.html') &&
      String(networkRes.headers.get('content-type') || '')
        .toLowerCase()
        .includes('text/html')
    ) {
      try {
        await cache.put('/index.html', networkRes.clone());
      } catch {
        // Abaikan jika penyimpanan penuh
      }
    }
    return networkRes;
  } catch {
    if (cache) {
      try {
        const cachedShell = await cache.match('/index.html');
        if (cachedShell) return cachedShell;

        const offlinePage = await cache.match('/offline.html');
        if (offlinePage) return offlinePage;
      } catch {
        // Lanjut ke halaman darurat inline
      }
    }
    return buildEmergencyOfflineResponse();
  }
}

async function handleNetworkFirstShell(request, url) {
  const cache = globalThis.caches ? await globalThis.caches.open(STATIC_CACHE) : null;

  try {
    const networkRes = await globalThis.fetch(request);
    if (cache && isCacheableStaticResponse(networkRes, url.pathname)) {
      try {
        await cache.put(url.pathname, networkRes.clone());
      } catch {
        // Abaikan jika gagal menyimpan cache
      }
    }
    return networkRes;
  } catch {
    if (cache) {
      try {
        const cached = await cache.match(url.pathname);
        if (cached) return cached;
      } catch {
        // Lanjut lempar error asli
      }
    }
    if (url.pathname === '/offline.html') {
      return buildEmergencyOfflineResponse();
    }
    return Response.error();
  }
}

async function handleCacheFirstStatic(request, url) {
  if (!globalThis.caches) {
    return globalThis.fetch(request);
  }

  const cache = await globalThis.caches.open(STATIC_CACHE);
  try {
    const cached = await cache.match(request);
    if (cached) return cached;
  } catch {
    // Lanjut ambil dari jaringan
  }

  const networkRes = await globalThis.fetch(request);
  if (isCacheableStaticResponse(networkRes, url.pathname)) {
    try {
      await cache.put(request, networkRes.clone());
      await trimCache(STATIC_CACHE, MAX_STATIC_ENTRIES);
    } catch {
      // Abaikan jika gagal menyimpan cache
    }
  }
  return networkRes;
}

async function handleStaleWhileRevalidateMedia(event, request) {
  if (!globalThis.caches) {
    return globalThis.fetch(request);
  }

  const cache = await globalThis.caches.open(MEDIA_CACHE);
  let cached = null;
  try {
    cached = await cache.match(request);
  } catch {
    cached = null;
  }

  const fetchAndUpdate = globalThis
    .fetch(request)
    .then(async (networkRes) => {
      if (isCacheableMediaResponse(networkRes)) {
        await storeMediaResponse(cache, request, networkRes.clone());
      }
      return networkRes;
    })
    .catch(() => null);

  if (cached && !isMediaExpired(cached)) {
    event.waitUntil(fetchAndUpdate);
    return cached;
  }

  const fresh = await fetchAndUpdate;
  if (fresh) return fresh;
  if (cached) return cached;
  return Response.error();
}

function isTrustedMessageEvent(event) {
  const sourceUrl = event?.source?.url;
  if (!sourceUrl) return false;
  try {
    return new URL(sourceUrl).origin === globalThis.location.origin;
  } catch {
    return false;
  }
}

async function clearUserCaches() {
  if (!globalThis.caches) return;
  try {
    const names = await globalThis.caches.keys();
    await Promise.all(
      names.map((name) => {
        if (name === MEDIA_CACHE || !ALLOWED_CACHES.has(name)) {
          return globalThis.caches.delete(name);
        }
        return Promise.resolve(false);
      })
    );
    const staticCache = await globalThis.caches.open(STATIC_CACHE);
    await staticCache.delete('/index.html');
  } catch {
    // Abaikan error pembersihan cache
  }
}

globalThis.addEventListener('install', (event) => {
  // Tanpa skipWaiting() otomatis agar pembaruan menunggu konfirmasi tombol "Muat Ulang"
  event.waitUntil(precacheOptionalAssets());
});

globalThis.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      if (globalThis.caches) {
        const cacheNames = await globalThis.caches.keys();
        await Promise.all(
          cacheNames
            .filter((name) => !ALLOWED_CACHES.has(name))
            .map((name) => globalThis.caches.delete(name))
        );
      }
      await trimCache(STATIC_CACHE, MAX_STATIC_ENTRIES);
      await trimCache(MEDIA_CACHE, MAX_MEDIA_ENTRIES);
      if (globalThis.clients && typeof globalThis.clients.claim === 'function') {
        await globalThis.clients.claim();
      }
    })()
  );
});

globalThis.addEventListener('message', (event) => {
  if (!isTrustedMessageEvent(event)) return;
  const payload = event.data;
  if (!payload || typeof payload !== 'object') return;

  if (payload.type === 'SKIP_WAITING') {
    globalThis.skipWaiting();
    return;
  }

  if (payload.type === 'CLEAR_USER_CACHES') {
    event.waitUntil(
      clearUserCaches().then(() => {
        event.ports?.[0]?.postMessage({ cleared: true });
      })
    );
    return;
  }

  if (payload.type === 'GET_SW_VERSION') {
    event.ports?.[0]?.postMessage({
      version: CACHE_VERSION,
      staticCache: STATIC_CACHE,
    });
  }
});

globalThis.addEventListener('fetch', (event) => {
  const { request } = event;
  let url;
  try {
    url = new URL(request.url);
  } catch {
    return;
  }

  if (shouldBypass(request, url)) return;

  if (isTrustedAvatarRequest(request, url)) {
    event.respondWith(handleStaleWhileRevalidateMedia(event, request));
    return;
  }

  if (url.origin !== globalThis.location.origin) return;

  if (request.mode === 'navigate') {
    event.respondWith(handleNavigationRequest(request, url));
    return;
  }

  if (isMutableShellFile(url)) {
    event.respondWith(handleNetworkFirstShell(request, url));
    return;
  }

  if (isVersionedStaticAsset(url)) {
    event.respondWith(handleCacheFirstStatic(request, url));
  }
});