import assert from 'node:assert/strict';
import { parseMapLink, encodePolyline, decodePolyline, gmapsDirLinks, fmtDist, minToTime, timeToMin } from '../js/util.js';
import { computeDay } from '../js/schedule.js';
import { optimizeDay } from '../js/optimize.js';
let n = 0; const t = (name, fn) => { fn(); n++; console.log('ok -', name); };

t('지도 링크 해석', () => {
  assert.deepEqual(parseMapLink('37.7946, -122.3999'), { lat: 37.7946, lng: -122.3999 });
  const g = parseMapLink('https://www.google.com/maps/place/Ferry+Building/@37.7955,-122.3937,17z/data=!3d37.7955!4d-122.3934');
  assert.equal(g.lat, 37.7955); assert.equal(g.lng, -122.3934); assert.equal(g.name, 'Ferry Building');
  assert.deepEqual(parseMapLink('https://maps.google.com/?q=37.1,-122.2'), { lat: 37.1, lng: -122.2, name: null });
  assert.deepEqual(parseMapLink('https://www.openstreetmap.org/#map=16/37.80/-122.41'), { lat: 37.8, lng: -122.41 });
  assert.equal(parseMapLink('https://maps.app.goo.gl/abc'), null);
  assert.equal(parseMapLink('99.0, 10'), null);
});
t('폴리라인 왕복', () => {
  const pts = [[38.5, -120.2], [40.7, -120.95], [43.252, -126.453]];
  assert.equal(encodePolyline(pts), '_p~iF~ps|U_ulLnnqC_mqNvxq`@');
  assert.deepEqual(decodePolyline(encodePolyline(pts)), pts);
});
t('길찾기 링크 분할(경유지 9개 제한)', () => {
  const pts = Array.from({ length: 15 }, (_, i) => ({ lat: 37 + i / 100, lng: -122 }));
  const links = gmapsDirLinks(pts, 'walk');
  assert.equal(links.length, 2); assert.match(links[0], /travelmode=walking/);
  assert.equal(links[0].split('waypoints=')[1].split('%7C').length, 9);
});
t('형식', () => { assert.equal(fmtDist(619), '619m'); assert.equal(fmtDist(1340), '1.3km'); assert.equal(minToTime(1500), '01:00 (+1일)'); assert.equal(timeToMin('25:00'), null); });

const P = (id, lat, lng, extra = {}) => ({ id, title: id, latitude: lat, longitude: lng, duration_minutes: 60, transport_mode: 'walk', category: 'sight', ...extra });
const seg = { distance_meters: 1000, duration_seconds: 900, straight_meters: 800, status: 'ok' };
t('시간 재계산: 체류+이동 누적, 고정시간 유지', () => {
  const items = [P('a', 37.78, -122.40, { duration_minutes: 120 }), P('b', 37.79, -122.40, { duration_minutes: 30 }), { id: 'free', title: '자유시간', duration_minutes: 30, category: 'rest' }, P('c', 37.79, -122.41, { is_time_fixed: true, start_time: '12:35', duration_minutes: 65, category: 'food' })];
  const r = computeDay(items, () => seg, 9 * 60);
  assert.deepEqual(r.rows.map(x => [x.start, x.end]), [[540, 660], [675, 705], [705, 735], [755, 820]]);
  assert.equal(r.rows[3].wait, 5); assert.equal(r.rows[3].warnings.length, 0);
  assert.equal(r.totals.distance, 2000); assert.equal(r.totals.travel, 30); assert.ok(r.totals.distanceComplete);
  assert.equal(r.rows[2].leg, null, '장소 없는 일정은 경로에서 제외');
});
t('경고: 예약시간 도착 불가, 영업종료, 미확인 구간', () => {
  const items = [P('a', 37.78, -122.40, { duration_minutes: 200 }), P('b', 37.79, -122.40, { is_time_fixed: true, start_time: '11:00', reservation_required: true, reservation_status: 'done' }), P('c', 37.8, -122.4, { close_time: '13:00', duration_minutes: 120 })];
  const r = computeDay(items, (it) => it.id === 'c' ? null : seg, 540);
  assert.equal(r.rows[1].warnings[0].type, 'reservation');
  assert.ok(r.rows[2].warnings.some(w => w.type === 'closed'));
  assert.equal(r.totals.distanceComplete, false); assert.equal(r.totals.travelComplete, false);
});
t('최적화: 고정 일정 유지 + 순서 개선', () => {
  // 일직선 위 장소를 뒤섞어 둠. 호텔(시작)과 식당(시간고정)은 고정
  const items = [P('hotel', 0, 0), P('x3', 0, 0.03), P('x1', 0, 0.01), P('x2', 0, 0.02), P('lunch', 0, 0.04, { is_time_fixed: true, start_time: '12:00' }), P('y2', 0, 0.06), P('y1', 0, 0.05)];
  const leg = (a, b) => { const d = Math.abs(a.longitude - b.longitude) * 111000; return { dist: d, min: d / 75, real: false }; };
  const r = optimizeDay(items, { criterion: 'distance', fixStart: true }, leg);
  assert.deepEqual(r.ids, ['hotel', 'x1', 'x2', 'x3', 'lunch', 'y1', 'y2']);
  assert.ok(r.after.dist < r.before.dist); assert.equal(r.method, 'exact');
});
t('최적화: 8곳 이상은 근사(2-opt)', () => {
  const items = [P('s', 0, 0)].concat([5, 1, 8, 3, 9, 2, 7, 4, 6].map(k => P('p' + k, 0, k / 100)));
  const leg = (a, b) => { const d = Math.abs(a.longitude - b.longitude) * 111000; return { dist: d, min: d / 75, real: false }; };
  const r = optimizeDay(items, { criterion: 'distance', fixStart: true }, leg);
  assert.equal(r.method, 'heuristic'); assert.deepEqual(r.ids, ['s', 'p1', 'p2', 'p3', 'p4', 'p5', 'p6', 'p7', 'p8', 'p9']);
});
console.log(n + '개 통과');
