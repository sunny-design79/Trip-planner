// 공통 도구 (브라우저와 Node 테스트에서 함께 사용)
export const CATEGORIES = {
  sight: { label: '관광명소', color: '#0F766E' },
  food: { label: '음식점', color: '#E4572E' },
  cafe: { label: '카페', color: '#B5651D' },
  hotel: { label: '숙소', color: '#5B5BD6' },
  shopping: { label: '쇼핑', color: '#C2410C' },
  parking: { label: '주차장', color: '#2563EB' },
  airport: { label: '공항', color: '#334155' },
  station: { label: '역/터미널', color: '#475569' },
  activity: { label: '체험/공연', color: '#9333EA' },
  rest: { label: '휴식', color: '#65A30D' },
  move: { label: '이동 준비', color: '#64748B' },
  etc: { label: '기타', color: '#71717A' }
};

// speed: 경로 API가 없을 때 쓰는 추정 속도(km/h), profile: 무료 경로 서버 지원 여부
export const MODES = {
  car: { label: '렌터카', icon: '🚗', speed: 45, profile: 'car', gmaps: 'driving' },
  walk: { label: '도보', icon: '🚶', speed: 4.5, profile: 'foot', gmaps: 'walking' },
  transit: { label: '대중교통', icon: '🚌', speed: 20, profile: null, gmaps: 'transit' },
  taxi: { label: '택시/우버', icon: '🚕', speed: 40, profile: 'car', gmaps: 'driving' },
  bike: { label: '자전거', icon: '🚲', speed: 14, profile: 'bike', gmaps: 'bicycling' },
  train: { label: '기차', icon: '🚆', speed: 80, profile: null, gmaps: 'transit' },
  flight: { label: '항공편', icon: '✈️', speed: 700, profile: null, gmaps: null },
  ferry: { label: '페리', icon: '⛴️', speed: 25, profile: null, gmaps: null }
};

export const RES_STATUS = { none: '예약 불필요', todo: '예약 필요', requested: '예약 요청함', done: '예약 완료', cancelled: '예약 취소' };

export function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
export function safeUrl(u) {
  try { const x = new URL(String(u)); return (x.protocol === 'https:' || x.protocol === 'http:') ? x.href : ''; } catch { return ''; }
}
export function uuid() {
  if (globalThis.crypto?.randomUUID) return crypto.randomUUID();
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, c => { const r = Math.random() * 16 | 0; return (c === 'x' ? r : (r & 3 | 8)).toString(16); });
}
export function hasLoc(it) { return it && Number.isFinite(+it.latitude) && Number.isFinite(+it.longitude) && it.latitude !== null && it.longitude !== null; }

export function haversine(a, b) {
  const R = 6371008.8, rad = x => x * Math.PI / 180;
  const dLat = rad(b.lat - a.lat), dLng = rad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)));
}
export function fmtDist(m) {
  if (m == null || !Number.isFinite(m)) return '?';
  if (m < 1000) return Math.round(m) + 'm';
  return (m < 10000 ? (m / 1000).toFixed(1) : Math.round(m / 1000)) + 'km';
}
export function fmtDur(min) {
  if (min == null || !Number.isFinite(min)) return '?';
  min = Math.round(min);
  if (min < 60) return min + '분';
  const h = Math.floor(min / 60), m = min % 60;
  return h + '시간' + (m ? ' ' + m + '분' : '');
}
export function timeToMin(t) {
  if (!t) return null;
  const m = /^(\d{1,2}):(\d{2})/.exec(String(t));
  if (!m) return null;
  const h = +m[1], mi = +m[2];
  if (h > 23 || mi > 59) return null;
  return h * 60 + mi;
}
export function minToTime(min) {
  if (min == null) return '';
  const d = Math.floor(min / 1440), r = ((Math.round(min) % 1440) + 1440) % 1440;
  return String(Math.floor(r / 60)).padStart(2, '0') + ':' + String(r % 60).padStart(2, '0') + (d > 0 ? ' (+' + d + '일)' : '');
}
export function dbTime(min) { // DB 저장용 HH:MM (자정 넘으면 null)
  if (min == null || min >= 1440 || min < 0) return null;
  return String(Math.floor(min / 60)).padStart(2, '0') + ':' + String(Math.round(min) % 60).padStart(2, '0');
}
export function addDays(dateStr, n) {
  const d = new Date(dateStr + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10);
}
export function daysBetween(a, b) { return Math.round((Date.parse(b + 'T00:00:00Z') - Date.parse(a + 'T00:00:00Z')) / 86400000); }
export function dateLabel(dateStr) {
  const d = new Date(dateStr + 'T00:00:00Z');
  return (d.getUTCMonth() + 1) + '.' + d.getUTCDate() + '/' + '일월화수목금토'[d.getUTCDay()];
}
export function isDate(s) { return /^\d{4}-\d{2}-\d{2}$/.test(s || '') && !isNaN(Date.parse(s + 'T00:00:00Z')); }

// Google 인코딩 폴리라인 (정밀도 1e5)
export function encodePolyline(points) {
  let out = '', pl = 0, pg = 0;
  const enc = v => { v = v < 0 ? ~(v << 1) : v << 1; let s = ''; while (v >= 0x20) { s += String.fromCharCode((0x20 | (v & 0x1f)) + 63); v >>= 5; } return s + String.fromCharCode(v + 63); };
  for (const [lat, lng] of points) {
    const a = Math.round(lat * 1e5), b = Math.round(lng * 1e5);
    out += enc(a - pl) + enc(b - pg); pl = a; pg = b;
  }
  return out;
}
export function decodePolyline(str) {
  const pts = []; let i = 0, lat = 0, lng = 0;
  while (i < (str || '').length) {
    for (const k of [0, 1]) {
      let shift = 0, res = 0, b;
      do { b = str.charCodeAt(i++) - 63; res |= (b & 0x1f) << shift; shift += 5; } while (b >= 0x20 && i < str.length);
      const d = (res & 1) ? ~(res >> 1) : (res >> 1);
      if (k === 0) lat += d; else lng += d;
    }
    pts.push([lat / 1e5, lng / 1e5]);
  }
  return pts;
}
// 점이 너무 많으면 줄이기 (저장 용량 절약)
export function thinPoints(points, max = 400) {
  if (points.length <= max) return points;
  const step = (points.length - 1) / (max - 1), out = [];
  for (let i = 0; i < max; i++) out.push(points[Math.round(i * step)]);
  return out;
}

// 지도 공유 링크에서 좌표 꺼내기 (짧은 링크 maps.app.goo.gl 은 브라우저에서 풀 수 없음)
export function parseMapLink(text) {
  const s = String(text || '').trim();
  const num = '(-?\\d{1,3}(?:\\.\\d+)?)';
  const ok = (lat, lng) => { lat = +lat; lng = +lng; return Math.abs(lat) <= 90 && Math.abs(lng) <= 180 ? { lat, lng } : null; };
  let m;
  // 좌표만 입력: "37.79, -122.40"
  if ((m = new RegExp('^' + num + '\\s*,\\s*' + num + '$').exec(s))) return ok(m[1], m[2]);
  let name = null;
  const place = /\/maps\/place\/([^/@?]+)/.exec(s);
  if (place) { try { name = decodeURIComponent(place[1].replace(/\+/g, ' ')); } catch { name = null; } }
  if ((m = new RegExp('!3d' + num + '!4d' + num).exec(s))) { const r = ok(m[1], m[2]); if (r) return { ...r, name }; }
  if ((m = new RegExp('@' + num + ',' + num).exec(s))) { const r = ok(m[1], m[2]); if (r) return { ...r, name }; }
  if ((m = new RegExp('[?&](?:q|query|ll|destination|daddr|center|sll)=' + num + '(?:,|%2C)\\s*' + num, 'i').exec(s))) { const r = ok(m[1], m[2]); if (r) return { ...r, name }; }
  if ((m = new RegExp('mlat=' + num + '&mlon=' + num).exec(s))) return ok(m[1], m[2]);
  if ((m = new RegExp('#map=\\d+/' + num + '/' + num).exec(s))) return ok(m[1], m[2]);
  if ((m = new RegExp('geo:' + num + ',' + num).exec(s))) return ok(m[1], m[2]);
  return null;
}
export function isShortMapLink(text) { return /(maps\.app\.goo\.gl|goo\.gl\/maps)/i.test(text || ''); }

// Google 지도 길찾기 링크 (경유지는 최대 9개라서 넘으면 나눔)
export function gmapsDirLinks(points, mode = 'car') {
  const travelmode = MODES[mode]?.gmaps || 'driving';
  const p = points.filter(Boolean), out = [];
  if (p.length < 2) return out;
  const chunk = 11; // 출발 + 경유 9 + 도착
  for (let i = 0; i < p.length - 1; i += chunk - 1) {
    const part = p.slice(i, i + chunk);
    if (part.length < 2) break;
    const ll = x => x.lat.toFixed(6) + ',' + x.lng.toFixed(6);
    let u = 'https://www.google.com/maps/dir/?api=1&origin=' + ll(part[0]) + '&destination=' + ll(part[part.length - 1]) + '&travelmode=' + travelmode;
    if (part.length > 2) u += '&waypoints=' + part.slice(1, -1).map(ll).join('%7C');
    out.push(u);
  }
  return out;
}
export function debounce(fn, ms) { let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; }
