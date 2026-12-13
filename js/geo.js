// 장소 검색 · 경로 계산 서비스 (교체 가능한 구조)
//  - osm   : Nominatim(검색) + OSRM FOSSGIS 서버(경로). 키 없음, 공정 사용 원칙(초당 1회 이하) 준수
//  - google: Supabase Edge Function(geo-proxy)을 거쳐 Places API(New)/Routes API 호출 → 서버 키가 브라우저에 노출되지 않음
import { MODES, haversine, hasLoc, encodePolyline, decodePolyline, thinPoints } from './util.js';

const OSM_TYPE_MAP = [
  [/^(restaurant|fast_food|food_court|bar|pub|biergarten|ice_cream)$/, 'food'],
  [/^(cafe|bakery)$/, 'cafe'],
  [/^(hotel|motel|hostel|guest_house|apartment|camp_site|resort)$/, 'hotel'],
  [/^(parking|parking_space|parking_entrance)$/, 'parking'],
  [/^(aerodrome|terminal|airport)$/, 'airport'],
  [/^(station|halt|bus_station|ferry_terminal|tram_stop|subway_entrance)$/, 'station'],
  [/^(mall|department_store|supermarket|marketplace|outlet|clothes|gift)$/, 'shopping'],
  [/^(theatre|cinema|theme_park|zoo|aquarium|stadium)$/, 'activity']
];
export const SEARCH_CHIPS = [
  { key: '', label: '전체', osm: '' },
  { key: 'sight', label: '관광명소', osm: 'tourist attraction', g: 'tourist_attraction' },
  { key: 'food', label: '음식점', osm: 'restaurant', g: 'restaurant' },
  { key: 'hotel', label: '호텔', osm: 'hotel', g: 'lodging' },
  { key: 'shopping', label: '쇼핑', osm: 'shopping mall', g: 'shopping_mall' },
  { key: 'parking', label: '주차장', osm: 'parking', g: 'parking' },
  { key: 'airport', label: '공항', osm: 'airport', g: 'airport' },
  { key: 'station', label: '역', osm: 'station', g: 'train_station' }
];

function osmCategory(r) {
  const t = r.type || '', c = r.category || '';
  for (const [re, cat] of OSM_TYPE_MAP) if (re.test(t)) return cat;
  if (c === 'tourism' || c === 'historic' || c === 'leisure' || c === 'natural') return 'sight';
  if (c === 'shop') return 'shopping';
  return 'etc';
}

// 초당 1회 제한 대기열 (Nominatim 이용 정책)
function rateLimited(minGapMs) {
  let last = 0, chain = Promise.resolve();
  return fn => (chain = chain.then(async () => {
    const wait = last + minGapMs - Date.now(); if (wait > 0) await new Promise(r => setTimeout(r, wait));
    last = Date.now(); return fn();
  }, async () => { last = Date.now(); return fn(); }));
}

async function getJson(url, opts = {}, timeoutMs = 12000) {
  const ctrl = new AbortController(); const tm = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const r = await fetch(url, { ...opts, signal: ctrl.signal });
    if (!r.ok) { const e = new Error('HTTP ' + r.status); e.status = r.status; throw e; }
    return await r.json();
  } finally { clearTimeout(tm); }
}

export function createOsmGeo(cfg) {
  const nomi = (cfg.NOMINATIM_URL || 'https://nominatim.openstreetmap.org').replace(/\/$/, '');
  const osrm = (cfg.OSRM_URL || 'https://routing.openstreetmap.de').replace(/\/$/, '');
  const q1 = rateLimited(1100), q2 = rateLimited(400);
  return {
    name: 'osm',
    label: 'OpenStreetMap',
    supportsMode: mode => !!MODES[mode]?.profile,
    async search(text, { chip = '', bounds = null } = {}) {
      const word = SEARCH_CHIPS.find(c => c.key === chip)?.osm || '';
      const q = [word, text].filter(Boolean).join(' ').trim();
      if (!q) return [];
      const u = new URL(nomi + '/search');
      u.search = new URLSearchParams({ format: 'jsonv2', q, limit: '10', extratags: '1', namedetails: '1', 'accept-language': 'ko,en' }).toString();
      if (bounds) { u.searchParams.set('viewbox', [bounds.west, bounds.north, bounds.east, bounds.south].map(x => x.toFixed(4)).join(',')); if (!text) u.searchParams.set('bounded', '1'); }
      const rows = await q1(() => getJson(u.href));
      return rows.map(r => ({
        provider: 'osm', provider_place_id: (r.osm_type || '') + '/' + r.osm_id,
        name: r.namedetails?.['name:ko'] || r.name || String(r.display_name).split(',')[0],
        address: r.display_name, latitude: +r.lat, longitude: +r.lon, category: osmCategory(r),
        phone: r.extratags?.phone || r.extratags?.['contact:phone'] || null,
        website: r.extratags?.website || r.extratags?.['contact:website'] || null,
        opening_hours: r.extratags?.opening_hours || null, rating: null, photo: null
      }));
    },
    async reverse(lat, lng) {
      const u = new URL(nomi + '/reverse');
      u.search = new URLSearchParams({ format: 'jsonv2', lat: String(lat), lon: String(lng), 'accept-language': 'ko,en', zoom: '18' }).toString();
      try { const r = await q1(() => getJson(u.href)); return { name: r.name || String(r.display_name || '').split(',')[0], address: r.display_name || '' }; }
      catch { return null; }
    },
    async route(from, to, mode, opt = {}) {
      const profile = MODES[mode]?.profile;
      if (!profile) return null;
      const base = `${osrm}/routed-${profile}/route/v1/driving/${(+from.longitude).toFixed(6)},${(+from.latitude).toFixed(6)};${(+to.longitude).toFixed(6)},${(+to.latitude).toFixed(6)}?overview=full&geometries=polyline`;
      const ex = profile === 'car' ? [opt.avoidTolls && 'toll', opt.avoidHighways && 'motorway'].filter(Boolean) : [];
      let r, avoidApplied = true;
      try { r = await q2(() => getJson(ex.length ? base + '&exclude=' + ex.join(',') : base)); }
      catch (e) { if (!ex.length) throw e; avoidApplied = false; r = await q2(() => getJson(base)); }
      const rt = r.routes?.[0];
      if (!rt) return null;
      const pts = thinPoints(decodePolyline(rt.geometry));
      return { distance_meters: Math.round(rt.distance), duration_seconds: Math.round(rt.duration), geometry: encodePolyline(pts), avoidApplied: ex.length ? avoidApplied : null };
    }
  };
}

export function createGoogleGeo(cfg, getToken) {
  const fn = (cfg.SUPABASE_URL || '').replace(/\/$/, '') + '/functions/v1/geo-proxy';
  const call = async body => {
    const token = await getToken();
    if (!token) throw new Error('Google 검색·경로는 로그인 후 사용할 수 있습니다');
    return getJson(fn, { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer ' + token, apikey: cfg.SUPABASE_ANON_KEY }, body: JSON.stringify(body) }, 15000);
  };
  return {
    name: 'google',
    label: 'Google',
    supportsMode: mode => ['car', 'taxi', 'walk', 'bike', 'transit', 'train'].includes(mode),
    async search(text, { chip = '', bounds = null } = {}) {
      const type = SEARCH_CHIPS.find(c => c.key === chip)?.g || null;
      if (!text && !type) return [];
      const r = await call({ action: 'search', q: text || SEARCH_CHIPS.find(c => c.key === chip)?.label, type, bounds });
      return (r.places || []).map(p => ({ ...p, provider: 'google' }));
    },
    async reverse() { return null; },
    async route(from, to, mode, opt = {}) {
      const r = await call({ action: 'route', mode, avoidTolls: !!opt.avoidTolls, avoidHighways: !!opt.avoidHighways,
        from: { lat: +from.latitude, lng: +from.longitude }, to: { lat: +to.latitude, lng: +to.longitude } });
      if (!r || r.distance_meters == null) return null;
      const geom = r.geometry ? encodePolyline(thinPoints(decodePolyline(r.geometry))) : null;
      return { distance_meters: r.distance_meters, duration_seconds: r.duration_seconds, geometry: geom, avoidApplied: true };
    }
  };
}

// 구간 경로 계산 + 캐시 (같은 두 지점·같은 수단은 다시 묻지 않음 → API 호출 최소화)
export function segmentKey(from, to, mode, opt = {}) {
  const r = v => (+v).toFixed(5);
  return `${mode}|${r(from.latitude)},${r(from.longitude)}|${r(to.latitude)},${r(to.longitude)}|${opt.avoidTolls ? 1 : 0}${opt.avoidHighways ? 1 : 0}`;
}

export class Router {
  constructor(geo, saveSegment) {
    this.geo = geo; this.save = saveSegment; this.cache = new Map(); this.failed = new Map(); this.pending = new Map();
  }
  load(segments) { for (const s of segments || []) this.cache.set(s.cache_key, s); }
  get(from, to, mode, opt) { const k = segmentKey(from, to, mode, opt); return this.cache.get(k) || this.failed.get(k) || null; }
  async compute(from, to, mode, opt = {}) {
    const key = segmentKey(from, to, mode, opt);
    if (this.cache.has(key)) return this.cache.get(key);
    if (this.pending.has(key)) return this.pending.get(key);
    const straight = Math.round(haversine({ lat: +from.latitude, lng: +from.longitude }, { lat: +to.latitude, lng: +to.longitude }));
    const job = (async () => {
      let seg;
      if (straight < 30) {
        seg = { cache_key: key, mode, provider: 'none', distance_meters: straight, duration_seconds: 0, straight_meters: straight, geometry: null, status: 'ok' };
      } else if (!this.geo.supportsMode(mode)) {
        seg = { cache_key: key, mode, provider: this.geo.name, distance_meters: null, duration_seconds: null, straight_meters: straight, geometry: null, status: 'unverified' };
      } else {
        if (typeof navigator !== 'undefined' && navigator.onLine === false) {
          const s = { cache_key: key, mode, status: 'offline', straight_meters: straight }; this.failed.set(key, s); return s;
        }
        try {
          const r = await this.geo.route(from, to, mode, opt);
          if (!r) throw new Error('no route');
          seg = { cache_key: key, mode, provider: this.geo.name, distance_meters: r.distance_meters, duration_seconds: r.duration_seconds, straight_meters: straight, geometry: r.geometry, status: 'ok', avoidApplied: r.avoidApplied };
        } catch (e) {
          const s = { cache_key: key, mode, status: 'failed', straight_meters: straight, error: String(e.message || e) };
          this.failed.set(key, s); return s;
        }
      }
      this.cache.set(key, seg);
      try { await this.save?.(seg); } catch { /* 저장 실패해도 화면은 계속 */ }
      return seg;
    })();
    this.pending.set(key, job);
    try { return await job; } finally { this.pending.delete(key); }
  }
  // 직선/추정 대신 실제 값이 있으면 사용 (최적화용 비용)
  legCost(from, to, mode, opt, estimate) {
    const s = this.cache.get(segmentKey(from, to, mode, opt));
    if (s && s.status === 'ok' && s.distance_meters != null) return { dist: s.distance_meters, min: (s.duration_seconds || 0) / 60, real: true };
    return { ...estimate(from, to, mode), real: false };
  }
  clearFailed() { this.failed.clear(); }
}
export { hasLoc };
