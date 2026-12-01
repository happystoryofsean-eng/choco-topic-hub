/* Service worker: network-first for the app shell, encrypted data and quotes.json,
   offline fallback to the last cached copy. 외부 API(날씨)는 건드리지 않는다. */
var CACHE = 'choco-brief-v14';
var SHELL = [
  './',
  'index.html',
  'styles.css?v=11',
  'app.js?v=11',
  'manifest.json',
  'icon-192.png',
  'icon-512.png',
  'icon-maskable-512.png',
  'apple-touch-icon.png',
  'favicon-32.png'
];

self.addEventListener('install', function (event) {
  event.waitUntil(
    caches.open(CACHE).then(function (cache) {
      return cache.addAll(SHELL.map(function (url) { return new Request(url, { cache: 'reload' }); }));
    }).then(function () { return self.skipWaiting(); })
  );
});

self.addEventListener('activate', function (event) {
  event.waitUntil(
    caches.keys().then(function (keys) {
      return Promise.all(keys.map(function (k) {
        if (k !== CACHE) return caches.delete(k);
        return null;
      }));
    }).then(function () { return self.clients.claim(); })
  );
});

function putInCache(req, res) {
  if (res && res.status === 200 && res.type === 'basic') {
    var copy = res.clone();
    caches.open(CACHE).then(function (c) { c.put(req, copy); }).catch(function () {});
  }
  return res;
}

self.addEventListener('fetch', function (event) {
  var req = event.request;
  if (req.method !== 'GET') return;
  var url = new URL(req.url);
  if (url.origin !== self.location.origin) return; /* 날씨·시세 외부 API는 네트워크 그대로 */

  var isDoc = req.mode === 'navigate' || url.pathname.slice(-1) === '/' || url.pathname.indexOf('.html') >= 0;
  var isVolatile = url.pathname.indexOf('data.enc.json') >= 0 || url.pathname.indexOf('quotes.json') >= 0;

  if (isDoc || isVolatile || url.pathname.indexOf('styles.css') >= 0 || url.pathname.indexOf('app.js') >= 0) {
    event.respondWith(
      fetch(req, { cache: 'no-cache' }).then(function (res) {
        return putInCache(req, res);
      }).catch(function () {
        return caches.match(req, { ignoreSearch: true }).then(function (hit) {
          return hit || caches.match('index.html');
        });
      })
    );
    return;
  }

  event.respondWith(
    caches.match(req, { ignoreSearch: true }).then(function (hit) {
      if (hit) return hit;
      return fetch(req).then(function (res) { return putInCache(req, res); });
    })
  );
});
