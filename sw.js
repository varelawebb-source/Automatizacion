/* Service worker: guarda la interfaz para que abra sin internet.
   El control MQTT usa WebSocket, que NO pasa por aquí: sin internet, el botón no hace nada. */

const VERSION = 'varela-v3'; // cambia este número cada vez que subas cambios
const MQTT_CDN = 'https://cdn.jsdelivr.net/npm/mqtt@5.11.0/dist/mqtt.min.js';
const ARCHIVOS = [
  './',
  './index.html',
  './styles.css',
  './app.js',
  './manifest.json',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './icons/icon-maskable-512.png',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(VERSION).then(async (cache) => {
      await cache.addAll(ARCHIVOS);
      try { await cache.add(MQTT_CDN); } catch (e) { /* sin internet al instalar: se guardará después */ }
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

// Estrategia "primero la red": si hay internet usa lo más nuevo y lo guarda;
// si no hay, usa la copia guardada.
self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;

  const url = new URL(req.url);
  const esPropio = url.origin === self.location.origin;
  const esLibreria = req.url === MQTT_CDN;
  if (!esPropio && !esLibreria) return;

  event.respondWith(
    fetch(req)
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
