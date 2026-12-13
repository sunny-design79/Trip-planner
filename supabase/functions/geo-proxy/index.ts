// Supabase Edge Function: Google Places(New) 검색 / Routes 경로를 서버에서 대신 호출
// - Google 서버 키(GOOGLE_SERVER_KEY)는 Supabase 비밀값(Secrets)에만 저장 → 브라우저·GitHub에 노출되지 않음
// - 로그인한 사용자만 호출 가능, 사용자별 분당 호출 제한
// - 주의: 실제 Google 키가 없어 자동 테스트하지 못했습니다(3단계에서 점검).
import { createClient } from 'npm:@supabase/supabase-js@2';

const ALLOWED = (Deno.env.get('ALLOWED_ORIGIN') || '').split(',').map(s => s.trim()).filter(Boolean);
const KEY = Deno.env.get('GOOGLE_SERVER_KEY') || '';
const RICH = Deno.env.get('GOOGLE_PLACES_RICH') === '1'; // 평점·전화·영업시간까지(더 비싼 요금 단계)
const PER_MIN = Number(Deno.env.get('PER_USER_PER_MINUTE') || 30);
const hits = new Map<string, number[]>();

function cors(origin: string | null) {
  const ok = origin && (ALLOWED.length === 0 || ALLOWED.includes(origin));
  return { 'access-control-allow-origin': ok ? origin! : 'null', 'access-control-allow-headers': 'authorization, apikey, content-type', 'access-control-allow-methods': 'POST, OPTIONS', vary: 'origin' };
}
const json = (o: unknown, status: number, h: Record<string, string>) => new Response(JSON.stringify(o), { status, headers: { ...h, 'content-type': 'application/json' } });
const num = (v: unknown, lo: number, hi: number) => typeof v === 'number' && isFinite(v) && v >= lo && v <= hi;
const MODE: Record<string, string> = { car: 'DRIVE', taxi: 'DRIVE', walk: 'WALK', bike: 'BICYCLE', transit: 'TRANSIT', train: 'TRANSIT' };
const CAT: [RegExp, string][] = [[/restaurant|food|meal/, 'food'], [/cafe|bakery/, 'cafe'], [/lodging|hotel/, 'hotel'], [/parking/, 'parking'], [/airport/, 'airport'], [/station/, 'station'], [/shopping|store|mall/, 'shopping'], [/tourist|museum|park|landmark/, 'sight']];

Deno.serve(async req => {
  const h = cors(req.headers.get('origin'));
  if (req.method === 'OPTIONS') return new Response('ok', { headers: h });
  if (req.method !== 'POST') return json({ error: 'POST only' }, 405, h);
  if (ALLOWED.length && !ALLOWED.includes(req.headers.get('origin') || '')) return json({ error: 'origin' }, 403, h);
  if (!KEY) return json({ error: 'GOOGLE_SERVER_KEY 미설정' }, 500, h);
  const sb = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_ANON_KEY')!, { global: { headers: { Authorization: req.headers.get('authorization') || '' } } });
  const { data: { user } } = await sb.auth.getUser();
  if (!user) return json({ error: '로그인이 필요합니다' }, 401, h);
  const now = Date.now(), list = (hits.get(user.id) || []).filter(t => now - t < 60000);
  if (list.length >= PER_MIN) return json({ error: '요청이 너무 많습니다. 잠시 후 다시 시도하세요' }, 429, h);
  list.push(now); hits.set(user.id, list);

  let body: any; try { body = await req.json(); } catch { return json({ error: 'JSON' }, 400, h); }
  try {
    if (body.action === 'search') {
      const q = String(body.q || '').slice(0, 200).trim(); if (!q) return json({ places: [] }, 200, h);
      const req2: any = { textQuery: q, languageCode: 'ko', maxResultCount: 10 };
      if (typeof body.type === 'string' && /^[a-z_]{2,40}$/.test(body.type)) req2.includedType = body.type;
      const b = body.bounds;
      if (b && num(b.south, -90, 90) && num(b.north, -90, 90) && num(b.west, -180, 180) && num(b.east, -180, 180))
        req2.locationBias = { rectangle: { low: { latitude: b.south, longitude: b.west }, high: { latitude: b.north, longitude: b.east } } };
      const fields = ['places.id', 'places.displayName', 'places.formattedAddress', 'places.location', 'places.primaryType', 'places.types']
        .concat(RICH ? ['places.rating', 'places.nationalPhoneNumber', 'places.websiteUri', 'places.regularOpeningHours.weekdayDescriptions'] : []);
      const r = await fetch('https://places.googleapis.com/v1/places:searchText', { method: 'POST', headers: { 'content-type': 'application/json', 'X-Goog-Api-Key': KEY, 'X-Goog-FieldMask': fields.join(',') }, body: JSON.stringify(req2) });
      if (!r.ok) return json({ error: 'Google 검색 오류 ' + r.status }, 502, h);
      const d = await r.json();
      const places = (d.places || []).map((p: any) => {
        const t = [p.primaryType, ...(p.types || [])].join(' ');
        return { provider_place_id: p.id, name: p.displayName?.text || '', address: p.formattedAddress || null, latitude: p.location?.latitude, longitude: p.location?.longitude,
          category: CAT.find(([re]) => re.test(t))?.[1] || 'etc', rating: p.rating ?? null, phone: p.nationalPhoneNumber || null, website: p.websiteUri || null,
          opening_hours: p.regularOpeningHours?.weekdayDescriptions?.join(' / ') || null };
      }).filter((p: any) => num(p.latitude, -90, 90) && num(p.longitude, -180, 180));
      return json({ places }, 200, h);
    }
    if (body.action === 'route') {
      const m = MODE[body.mode]; const f = body.from, t = body.to;
      if (!m || !f || !t || !num(f.lat, -90, 90) || !num(f.lng, -180, 180) || !num(t.lat, -90, 90) || !num(t.lng, -180, 180)) return json({ error: '입력 오류' }, 400, h);
      const req2: any = { origin: { location: { latLng: { latitude: f.lat, longitude: f.lng } } }, destination: { location: { latLng: { latitude: t.lat, longitude: t.lng } } }, travelMode: m, languageCode: 'ko' };
      if (m === 'DRIVE') { req2.routingPreference = 'TRAFFIC_UNAWARE'; req2.routeModifiers = { avoidTolls: !!body.avoidTolls, avoidHighways: !!body.avoidHighways }; }
      const r = await fetch('https://routes.googleapis.com/directions/v2:computeRoutes', { method: 'POST', headers: { 'content-type': 'application/json', 'X-Goog-Api-Key': KEY, 'X-Goog-FieldMask': 'routes.distanceMeters,routes.duration,routes.polyline.encodedPolyline' }, body: JSON.stringify(req2) });
      if (!r.ok) return json({ error: 'Google 경로 오류 ' + r.status }, 502, h);
      const d = await r.json(); const rt = d.routes?.[0];
      if (!rt) return json({ distance_meters: null }, 200, h);
      return json({ distance_meters: rt.distanceMeters ?? null, duration_seconds: rt.duration ? parseInt(String(rt.duration)) : null, geometry: rt.polyline?.encodedPolyline || null }, 200, h);
    }
    return json({ error: 'unknown action' }, 400, h);
  } catch (_e) { return json({ error: '서버 오류' }, 500, h); }
});
