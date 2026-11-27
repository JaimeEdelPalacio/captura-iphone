// Funciona sin red: la app y los planos quedan guardados en el iPhone.
// app (html/js): primero la red (para recibir cambios), si no hay, lo guardado.
// planos e iconos: primero lo guardado.
const CACHE = 'captura-iphone-v1';
const BASE = ['./', 'index.html', 'app.js', 'manifest.webmanifest', 'icono-180.png', 'icono-192.png', 'icono-512.png', 'planos/planos.json'];

self.addEventListener('install', (e) => {
  e.waitUntil((async () => {
    const c = await caches.open(CACHE);
    await c.addAll(BASE);
    const planos = await (await fetch('planos/planos.json')).json();
    await c.addAll(planos.map((p) => 'planos/' + p.fichero));
    self.skipWaiting();
  })());
});
self.addEventListener('activate', (e) => {
  e.waitUntil((async () => {
    for (const k of await caches.keys()) if (k !== CACHE) await caches.delete(k);
    await self.clients.claim();
  })());
});
self.addEventListener('fetch', (e) => {
  if (e.request.method !== 'GET') return;
  const url = new URL(e.request.url);
  if (url.origin !== location.origin) return;
  const estatico = /\.(png|webmanifest)$/.test(url.pathname);
  e.respondWith((async () => {
    const c = await caches.open(CACHE);
    if (estatico) {
      const g = await c.match(e.request);
      if (g) return g;
    }
    try {
      const r = await fetch(e.request);
      if (r.ok) c.put(e.request, r.clone());
      return r;
    } catch (err) {
      const g = await c.match(e.request, { ignoreSearch: true });
      if (g) return g;
      throw err;
    }
  })());
});
