/**
 * 1% — Mejora un poco cada día
 * sw.js — Service Worker básico para funcionamiento offline / PWA
 */

const CACHE_NAME   = 'uno-cache-v17';
const ASSETS_CACHE = 'uno-assets-v17';

/* Archivos a cachear en el install */
const STATIC_ASSETS = [
  './',
  './index.html',
  './style.css',
  './app.js',
  './firebase.js',
  './summary.js',
  './manifest.json',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './icons/icon-maskable-512.png',
  // Google Fonts (si hay conexión, se cachean automáticamente en runtime)
];

/* ─── Install ────────────────────────────────────────────── */
self.addEventListener('install', event => {
  console.log('[1% SW] Instalando…');
  event.waitUntil(
    caches.open(CACHE_NAME)
      .then(cache => {
        console.log('[1% SW] Pre-cacheando assets estáticos');
        // cache: 'reload' evita copiar archivos viejos desde la caché HTTP del navegador
        return Promise.all(STATIC_ASSETS.map(url =>
          fetch(new Request(url, { cache: 'reload' })).then(r => { if (r.ok) return cache.put(url, r); })
        ));
      })
      .then(() => self.skipWaiting())
  );
});

/* ─── Activate ───────────────────────────────────────────── */
self.addEventListener('activate', event => {
  console.log('[1% SW] Activando…');
  event.waitUntil(
    caches.keys().then(keys =>
      Promise.all(
        keys
          .filter(k => k !== CACHE_NAME && k !== ASSETS_CACHE)
          .map(k => {
            console.log('[1% SW] Eliminando caché obsoleta:', k);
            return caches.delete(k);
          })
      )
    ).then(() => self.clients.claim())
  );
});

/* ─── Fetch — Estrategia: Cache First con Network Fallback ─ */
self.addEventListener('fetch', event => {
  const url = new URL(event.request.url);

  // Sólo manejar peticiones GET al mismo origen (o fonts de Google)
  if (event.request.method !== 'GET') return;

  // Fuentes y módulos del SDK de Firebase: se cachean para que la app abra sin conexión.
  const isGoogleFont = url.hostname.includes('fonts.googleapis.com') ||
                       url.hostname.includes('fonts.gstatic.com') ||
                       (url.hostname === 'www.gstatic.com' && url.pathname.startsWith('/firebasejs/'));

  // Las llamadas a la API de Firebase/Google (Firestore, Auth) nunca pasan por la caché.
  if (url.origin !== self.location.origin && !isGoogleFont) return;

  // Archivos de la propia app: red primero (siempre la versión nueva) y caché si no hay conexión.
  if (url.origin === self.location.origin) {
    event.respondWith(
      fetch(event.request, { cache: 'no-cache' })
        .then(response => {
          if (response && response.status === 200) {
            const clone = response.clone();
            caches.open(CACHE_NAME).then(cache => cache.put(event.request, clone));
          }
          return response;
        })
        .catch(() =>
          caches.match(event.request).then(cached =>
            cached || (event.request.mode === 'navigate' ? caches.match('./index.html') : undefined)
          )
        )
    );
    return;
  }

  // Fuentes y SDK de Firebase: caché primero, se renuevan en segundo plano.
  event.respondWith(
    caches.match(event.request).then(cached => {
      const network = fetch(event.request)
        .then(response => {
          if (response && response.status === 200 && response.type !== 'opaque') {
            const clone = response.clone();
            caches.open(ASSETS_CACHE).then(cache => cache.put(event.request, clone));
          }
          return response;
        })
        .catch(() => cached);
      return cached || network;
    })
  );
});

/* ─── Message: forzar actualización ─────────────────────── */
self.addEventListener('message', event => {
  if (event.data && event.data.type === 'SKIP_WAITING') {
    self.skipWaiting();
  }
});
