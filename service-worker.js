// Safe Raahi service worker.
// Pages, scripts and styles: network-first (always the latest code), cached copy used when offline.
// Face models and images: cache-first. Firebase, Maps and other cross-origin calls are never touched.
const VERSION = 'v15';
const STATIC_CACHE = 'safe-raahi-static-' + VERSION;

const PRECACHE = [
  'home.html', 'login.html', 'register.html', 'vehicleInput.html', 'index.html',
  'splash.html', 'splash2.html', 'UserDetailPage.html', 'about.html',
  'theme.css', 'auth.css', 'style.css', 'pages.css', 'profile.css', 'splash.css',
  'common.js', 'firebaseConfig.js', 'login.js', 'register.js', 'vehicleInput.js',
  'script.js', 'navigation.js', 'mapview.js', 'places.js', 'assistant.js', 'vendor/maplibre/maplibre-gl.js', 'vendor/maplibre/maplibre-gl.css', 'camera.js', 'splash.js', 'UserDetailPage.js', 'stations.js', 'dashcam.js', 'road.js',
  'stations.html', 'profile.css', 'vendor/leaflet/leaflet.js', 'vendor/leaflet/leaflet.css',
  'img/bg.jpg', 'img/splash.jpg', 'img/logo-96.png', 'img/logo-192.png',
  'img/car.jpg', 'img/bus.jpg', 'img/truck.jpg', 'img/bike.jpg',
  'manifest.json'
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(STATIC_CACHE)
      // Add one by one so a single missing file cannot break the install
      .then((cache) => Promise.all(PRECACHE.map((url) => cache.add(url).catch(() => {}))))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== STATIC_CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  if (url.pathname.startsWith('/api/')) return; // live data and keys: never cache
  if (req.headers.has('range')) return; // audio/video range requests go straight to the network

  const cacheFirst = url.pathname.includes('/models/') || /\.(png|jpe?g|webp|mp3)$/i.test(url.pathname);

  event.respondWith(
    caches.open(STATIC_CACHE).then(async (cache) => {
      const cached = await cache.match(req);
      if (cacheFirst && cached) return cached;

      try {
        const res = await fetch(req);
        if (res && res.ok) cache.put(req, res.clone());
        return res;
      } catch (e) {
        if (cached) return cached;
        throw e;
      }
    })
  );
});
