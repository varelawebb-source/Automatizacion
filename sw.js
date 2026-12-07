/* Service worker: guarda la interfaz para que abra sin internet.
   Firebase usa conexiones en tiempo real que NO pasan por aquí: sin internet, el botón no hace nada. */

const VERSION = 'varela-fb-15'; // cambia este número cada vez que subas cambios
const SDK = 'https://www.gstatic.com/firebasejs/10.12.2/';
const ARCHIVOS = [
  './',
  './index.html',
  './styles.css',
  './app.js',
  './firebase-config.js',
  './correo-config.js',
  './manifest.json',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './icons/icon-maskable-512.png',
];
const SDK_ARCHIVOS = ['firebase-app.js', 'firebase-auth.js', 'firebase-database.js'].map((f) => SDK + f);

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(VERSION).then(async (cache) => {
      await cache.addAll(ARCHIVOS);
      try { await cache.addAll(SDK_ARCHIVOS); } catch (e) { /* se guardarán después */ }
    }).then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((nombres) => Promise.all(nombres.filter((n) => n !== VERSION).map((n) => caches.delete(n))))
      .then(() => self.clients.claim())
  );
});

// "Primero la red": usa lo más nuevo si hay internet; si no, la copia guardada.
self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const esPropio = new URL(req.url).origin === self.location.origin;
  const esSdk = req.url.startsWith(SDK);
  if (!esPropio && !esSdk) return;

  // Para los archivos de la app, pregunta SIEMPRE a GitHub si hay versión nueva (no usa copias viejas).
  const pedido = esPropio ? fetch(req.url, { cache: 'no-cache' }) : fetch(req);

  event.respondWith(
    pedido
      .then((resp) => {
        if (resp && (resp.ok || resp.type === 'opaque')) {
          const copia = resp.clone();
          caches.open(VERSION).then((cache) => cache.put(req, copia));
        }
        return resp;
      })
      .catch(async () => {
        const guardado = await caches.match(req, { ignoreSearch: true });
        if (guardado) return guardado;
        if (req.mode === 'navigate') return caches.match('./index.html');
        return Response.error();
      })
  );
});
