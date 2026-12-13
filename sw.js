// 서비스 워커: 앱 화면 파일만 저장해서 오프라인에서도 열리게 함
// 지도 타일·검색·경로·Supabase 데이터는 저장하지 않음(이용약관 및 개인정보 보호)
const CACHE = 'trip-planner-v101';
const SHELL = ['./', 'index.html', 'css/app.css?v=101', 'js/config.js?v=101', 'js/app.js?v=101', 'js/util.js', 'js/schedule.js', 'js/optimize.js', 'js/geo.js', 'js/store.js',
  'js/importexport.js', 'js/map/leaflet-view.js', 'js/map/google-view.js', 'vendor/leaflet/leaflet.js?v=101', 'vendor/leaflet/leaflet.css?v=101',
  'vendor/Sortable.min.js?v=101', 'vendor/supabase.js?v=101', 'manifest.webmanifest', 'icons/icon-192.png', 'icons/icon-512.png'];
self.addEventListener('install', e => { e.waitUntil(caches.open(CACHE).then(c => c.addAll(SHELL)).then(() => self.skipWaiting())); });
self.addEventListener('activate', e => { e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim())); });
self.addEventListener('fetch', e => {
  const u = new URL(e.request.url);
  if (e.request.method !== 'GET' || u.origin !== location.origin) return; // 외부(지도·Supabase)는 관여하지 않음
  // 화면 파일: 네트워크 우선, 실패하면 저장본
  e.respondWith(fetch(e.request, { cache: 'no-cache' }).then(r => {
    if (r.ok) { const copy = r.clone(); caches.open(CACHE).then(c => c.put(e.request, copy)); }
    return r;
  }).catch(() => caches.match(e.request, { ignoreSearch: false }).then(r => r || caches.match(e.request, { ignoreSearch: true })).then(r => r || caches.match('index.html'))));
});
