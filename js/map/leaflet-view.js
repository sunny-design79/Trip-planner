// 무료 지도: Leaflet + OpenStreetMap 타일 (키 필요 없음)
import { esc } from '../util.js';

export function createLeafletView(el, cfg) {
  const L = window.L;
  const map = L.map(el, { zoomControl: false, attributionControl: true, tap: true }).setView([37.7749, -122.4194], 12);
  L.tileLayer(cfg.OSM_TILE_URL || 'https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
    maxZoom: 19,
    attribution: '&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a>'
  }).addTo(map);
  L.control.zoom({ position: 'topright' }).addTo(map);
  const markerLayer = L.layerGroup().addTo(map), pathLayer = L.layerGroup().addTo(map);
  const markers = new Map();
  let onMarker = () => {}, onClick = null, meMarker = null, selected = null;

  const icon = (m, hi) => L.divIcon({
    className: 'mk-wrap',
    html: `<div class="mk ${m.kind === 'parking' ? 'mk-p' : ''} ${hi ? 'mk-hi' : ''}" style="--c:${esc(m.color)}">${esc(m.label)}</div>`,
    iconSize: [30, 30], iconAnchor: [15, 15]
  });

  map.on('click', e => { if (onClick) onClick({ lat: e.latlng.lat, lng: e.latlng.lng }); });

  return {
    kind: 'leaflet',
    setMarkers(list) {
      markerLayer.clearLayers(); markers.clear();
      for (const m of list) {
        const mk = L.marker([m.lat, m.lng], { icon: icon(m, m.id === selected), title: m.title, zIndexOffset: m.kind === 'parking' ? 0 : 100, keyboard: true });
        mk.on('click', () => onMarker(m.id));
        mk.addTo(markerLayer); markers.set(m.id, { mk, m });
      }
    },
    setPaths(list) {
      pathLayer.clearLayers();
      for (const p of list) {
        if (!p.points || p.points.length < 2) continue;
        L.polyline(p.points, p.style === 'route'
          ? { color: p.color || '#0F766E', weight: 5, opacity: 0.85 }
          : { color: p.color || '#64748B', weight: 3, opacity: 0.8, dashArray: '6 8' }).addTo(pathLayer);
      }
    },
    highlight(id, pan = true) {
      const prev = markers.get(selected); if (prev) prev.mk.setIcon(icon(prev.m, false));
      selected = id;
      const cur = markers.get(id);
      if (cur) { cur.mk.setIcon(icon(cur.m, true)); cur.mk.setZIndexOffset(1000); if (pan) map.panTo(cur.mk.getLatLng(), { animate: true }); }
    },
    fit(points, pad = 40) {
      const pts = (points || []).filter(Boolean);
      if (!pts.length) return;
      if (pts.length === 1) { map.setView([pts[0].lat, pts[0].lng], 15); return; }
      map.fitBounds(L.latLngBounds(pts.map(p => [p.lat, p.lng])), { padding: [pad, pad], maxZoom: 16 });
    },
    showMe(pos) {
      if (meMarker) meMarker.remove();
      meMarker = L.circleMarker([pos.lat, pos.lng], { radius: 8, color: '#fff', weight: 3, fillColor: '#2563EB', fillOpacity: 1 }).addTo(map);
      map.setView([pos.lat, pos.lng], Math.max(map.getZoom(), 14));
    },
    center() { const c = map.getCenter(); return { lat: c.lat, lng: c.lng }; },
    bounds() { const b = map.getBounds(); return { south: b.getSouth(), west: b.getWest(), north: b.getNorth(), east: b.getEast() }; },
    onMarker(cb) { onMarker = cb; },
    onClick(cb) { onClick = cb; },
    resize() { map.invalidateSize(); },
    setBottomPadding() {}
  };
}
