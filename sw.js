// sw.js — 离线缓存应用壳（module 类型，缓存名自动跟随版本源）
import { APP_VERSION } from './js/version.js';
const CACHE = 'driving-coach-v' + APP_VERSION;
const SHELL = [
  './', './index.html', './css/app.css', './css/vendor/leaflet.css',
  './js/ui.js', './js/analysis.js', './js/store.js', './js/sensors.js', './js/charts.js', './js/github.js', './js/version.js', './js/demo.js', './js/naming.js', './js/profile.js', './js/vendor/leaflet.js',
  './manifest.webmanifest', './icons/icon-192.png', './icons/icon-512.png',
];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(SHELL)).then(() => self.skipWaiting()).catch(() => {}));
});

self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim()));
});

self.addEventListener('fetch', e => {
  if (e.request.method !== 'GET') return;
  const url = new URL(e.request.url);
  if (url.origin !== self.location.origin) return;
  e.respondWith(
    caches.match(e.request).then(cached => {
      const fetchPromise = fetch(e.request).then(resp => {
        if (resp && resp.status === 200) {
          const clone = resp.clone();
          caches.open(CACHE).then(c => c.put(e.request, clone)).catch(() => {});
        }
        return resp;
      }).catch(() => cached);
      return cached || fetchPromise;
    })
  );
});
