// Google 지도 화면 (브라우저용 키 필요 · 키는 반드시 웹사이트 주소로 제한)
// 주의: 이 모듈은 실제 키가 없어 자동 테스트하지 못했습니다. 키 발급 후 3단계에서 점검합니다.
let loading = null;
function loadGoogle(key) {
  if (window.google?.maps?.Map) return Promise.resolve();
  if (loading) return loading;
  loading = new Promise((resolve, reject) => {
    window.__gmapsReady = () => resolve();
    const s = document.createElement('script');
    s.src = 'https://maps.googleapis.com/maps/api/js?key=' + encodeURIComponent(key) + '&v=weekly&language=ko&callback=__gmapsReady';
    s.async = true; s.onerror = () => reject(new Error('Google 지도를 불러오지 못했습니다'));
    document.head.appendChild(s);
  });
  return loading;
}

export async function createGoogleView(el, cfg) {
  await loadGoogle(cfg.GOOGLE_MAPS_BROWSER_KEY);
  const g = window.google.maps;
  const map = new g.Map(el, { center: { lat: 37.7749, lng: -122.4194 }, zoom: 12, disableDefaultUI: true, zoomControl: true, clickableIcons: false, gestureHandling: 'greedy' });
  const markers = new Map(); let paths = [], onMarker = () => {}, onClick = null, me = null, selected = null;
  const icon = (m, hi) => ({
    path: g.SymbolPath.CIRCLE, scale: hi ? 17 : 14, fillColor: m.color, fillOpacity: 1,
    strokeColor: hi ? '#111827' : '#ffffff', strokeWeight: hi ? 3 : 2
  });
  map.addListener('click', e => { if (onClick) onClick({ lat: e.latLng.lat(), lng: e.latLng.lng() }); });
  return {
    kind: 'google',
    setMarkers(list) {
      markers.forEach(x => x.mk.setMap(null)); markers.clear();
      for (const m of list) {
        const mk = new g.Marker({ position: { lat: m.lat, lng: m.lng }, map, title: m.title, icon: icon(m, m.id === selected),
          label: { text: String(m.label), color: '#fff', fontWeight: '700', fontSize: '12px' }, zIndex: m.kind === 'parking' ? 1 : 10 });
        mk.addListener('click', () => onMarker(m.id));
        markers.set(m.id, { mk, m });
      }
    },
    setPaths(list) {
      paths.forEach(p => p.setMap(null)); paths = [];
      for (const p of list) {
        if (!p.points || p.points.length < 2) continue;
        const path = p.points.map(([lat, lng]) => ({ lat, lng }));
        paths.push(p.style === 'route'
          ? new g.Polyline({ path, map, strokeColor: p.color || '#0F766E', strokeWeight: 5, strokeOpacity: 0.85 })
          : new g.Polyline({ path, map, strokeOpacity: 0, icons: [{ icon: { path: 'M 0,-1 0,1', strokeOpacity: 0.8, strokeColor: p.color || '#64748B', scale: 3 }, offset: '0', repeat: '14px' }] }));
      }
    },
    highlight(id, pan = true) {
      const prev = markers.get(selected); if (prev) prev.mk.setIcon(icon(prev.m, false));
      selected = id; const cur = markers.get(id);
      if (cur) { cur.mk.setIcon(icon(cur.m, true)); cur.mk.setZIndex(100); if (pan) map.panTo(cur.mk.getPosition()); }
    },
    fit(points) {
      const pts = (points || []).filter(Boolean); if (!pts.length) return;
      if (pts.length === 1) { map.setCenter(pts[0]); map.setZoom(15); return; }
      const b = new g.LatLngBounds(); pts.forEach(p => b.extend(p)); map.fitBounds(b, 40);
    },
    showMe(pos) {
      if (me) me.setMap(null);
      me = new g.Marker({ position: pos, map, icon: { path: g.SymbolPath.CIRCLE, scale: 8, fillColor: '#2563EB', fillOpacity: 1, strokeColor: '#fff', strokeWeight: 3 } });
      map.setCenter(pos);
    },
    center() { const c = map.getCenter(); return { lat: c.lat(), lng: c.lng() }; },
    bounds() { const b = map.getBounds(); if (!b) return null; const ne = b.getNorthEast(), sw = b.getSouthWest(); return { south: sw.lat(), west: sw.lng(), north: ne.lat(), east: ne.lng() }; },
    onMarker(cb) { onMarker = cb; },
    onClick(cb) { onClick = cb; },
    resize() { g.event.trigger(map, 'resize'); },
    setBottomPadding() {}
  };
}
