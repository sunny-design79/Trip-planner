// 표준 JSON 형식(trip-planner-v1) 내보내기 · 검사 · 가져오기 계획
import { CATEGORIES, MODES, RES_STATUS, isDate, addDays, timeToMin, safeUrl } from './util.js';

export const FORMAT = 'trip-planner-v1';
const MAX_ITEMS = 2000;
const str = (v, n) => v == null || v === '' ? null : String(v).slice(0, n);
const num = (v, min = 0, max = 1e9) => { if (v == null || v === '') return null; const x = Number(v); return Number.isFinite(x) && x >= min && x <= max ? x : NaN; };
const hhmm = v => { if (v == null || v === '') return null; return timeToMin(v) == null ? NaN : String(v).slice(0, 5).padStart(5, '0'); };

export function exportTrip(b) {
  const parkingById = new Map(b.parking.map(p => [p.id, p]));
  const clean = it => {
    const o = {};
    for (const k of ['title', 'category', 'start_time', 'end_time', 'duration_minutes', 'is_time_fixed', 'is_order_fixed', 'latitude', 'longitude', 'address', 'transport_mode', 'travel_time_manual',
      'open_time', 'close_time', 'reservation_required', 'reservation_status', 'estimated_cost', 'actual_cost', 'currency', 'url', 'booking_url', 'memo']) if (it[k] != null && it[k] !== '') o[k] = it[k];
    const p = parkingById.get(it.parking_info_id);
    if (p) { o.parking = {}; for (const k of ['name', 'address', 'latitude', 'longitude', 'hourly_fee', 'daily_max_fee', 'currency', 'is_free', 'open_hours', 'height_limit', 'reservation_required', 'walk_minutes', 'caution', 'memo']) if (p[k] != null && p[k] !== '') o.parking[k] = p[k]; }
    return o;
  };
  const sorted = list => list.slice().sort((a, b) => a.sort_order - b.sort_order);
  const t = b.trip;
  return {
    format: FORMAT, exported_at: new Date().toISOString(),
    trip: { title: t.title, country: t.country, city: t.city, start_date: t.start_date, end_date: t.end_date, currency: t.currency, timezone: t.timezone,
      traveler_count: t.traveler_count, participants: t.participants, memo: t.memo, status: t.status, day_start_time: t.day_start_time },
    days: b.days.map(d => ({ date: d.day_date, title: d.title || undefined, start_time: d.start_time || undefined, items: sorted(b.items.filter(i => i.day_id === d.id)).map(clean) })),
    unscheduled: sorted(b.items.filter(i => !i.day_id)).map(clean)
  };
}

function normItem(raw, where, errors, warnings) {
  if (!raw || typeof raw !== 'object') { errors.push(where + ': 일정 형식이 아닙니다'); return null; }
  const title = str(raw.title ?? raw.name, 200);
  if (!title) { errors.push(where + ': 제목(title)이 없습니다'); return null; }
  const it = { title };
  let cat = raw.category || 'sight';
  if (!CATEGORIES[cat]) { warnings.push(`${where} "${title}": 알 수 없는 유형 "${cat}" → 기타`); cat = 'etc'; }
  it.category = cat;
  let mode = raw.transport_mode || 'car';
  if (!MODES[mode]) { warnings.push(`${where} "${title}": 알 수 없는 이동수단 "${mode}" → 렌터카`); mode = 'car'; }
  it.transport_mode = mode;
  const lat = num(raw.latitude ?? raw.lat, -90, 90), lng = num(raw.longitude ?? raw.lng, -180, 180);
  if (Number.isNaN(lat) || Number.isNaN(lng) || (lat == null) !== (lng == null)) { warnings.push(`${where} "${title}": 좌표가 올바르지 않아 위치 없이 가져옵니다`); it.latitude = null; it.longitude = null; }
  else { it.latitude = lat; it.longitude = lng; }
  for (const k of ['start_time', 'end_time', 'open_time', 'close_time']) {
    const v = hhmm(raw[k]); if (Number.isNaN(v)) { warnings.push(`${where} "${title}": ${k} 시간 형식 오류(HH:MM) → 비움`); it[k] = null; } else it[k] = v;
  }
  let dur = num(raw.duration_minutes, 0, 1440);
  if (Number.isNaN(dur)) { warnings.push(`${where} "${title}": 체류시간 오류 → 60분`); dur = null; }
  if (dur == null && it.start_time && it.end_time) dur = Math.max(0, timeToMin(it.end_time) - timeToMin(it.start_time));
  it.duration_minutes = dur ?? 60;
  it.is_time_fixed = raw.is_time_fixed != null ? !!raw.is_time_fixed : false;
  it.is_order_fixed = !!raw.is_order_fixed;
  it.reservation_required = !!raw.reservation_required;
  it.reservation_status = RES_STATUS[raw.reservation_status] ? raw.reservation_status : (it.reservation_required ? 'todo' : 'none');
  for (const k of ['estimated_cost', 'actual_cost']) { const v = num(raw[k], 0, 1e9); if (Number.isNaN(v)) { warnings.push(`${where} "${title}": ${k} 금액 오류 → 비움`); it[k] = null; } else it[k] = v; }
  const tm = num(raw.travel_time_manual, 0, 2880); it.travel_time_manual = Number.isNaN(tm) ? null : tm;
  it.currency = /^[A-Z]{3}$/.test(raw.currency || '') ? raw.currency : null;
  for (const k of ['url', 'booking_url']) { if (raw[k]) { const u = safeUrl(raw[k]); if (!u) warnings.push(`${where} "${title}": ${k} 주소가 http(s)가 아니라 제외`); it[k] = u ? u.slice(0, 500) : null; } else it[k] = null; }
  it.address = str(raw.address, 400);
  it.memo = str(raw.memo, 4000);
  if (raw.parking && typeof raw.parking === 'object' && raw.parking.name) {
    const p = raw.parking, pl = num(p.latitude, -90, 90), pg = num(p.longitude, -180, 180);
    it.parking = { name: str(p.name, 200), address: str(p.address, 400), latitude: Number.isNaN(pl) ? null : pl, longitude: Number.isNaN(pg) ? null : pg,
      hourly_fee: num(p.hourly_fee) || null, daily_max_fee: num(p.daily_max_fee) || null, currency: /^[A-Z]{3}$/.test(p.currency || '') ? p.currency : null,
      is_free: !!p.is_free, open_hours: str(p.open_hours, 200), height_limit: str(p.height_limit, 40), reservation_required: !!p.reservation_required,
      walk_minutes: Number.isFinite(+p.walk_minutes) ? Math.min(600, Math.max(0, Math.round(+p.walk_minutes))) : null, caution: str(p.caution, 1000), memo: str(p.memo, 1000) };
    if (it.parking.latitude == null || it.parking.longitude == null) { it.parking.latitude = null; it.parking.longitude = null; }
  }
  return it;
}

// 기존 가족여행 앱(v2.x) 파일 → 표준 형식
//  - family-us-trip-backup-v1 (전체 백업), family-us-trip-itinerary-v2 (일정 내보내기) 모두 지원
const RES_MAP = { '확정': ['done', true], '완료': ['done', true], '필요': ['todo', true], '권장': ['todo', true], '확인 필요': ['todo', true], '요청': ['requested', true] };
const NO_PARKING = /^([-—–·.]|없음|해당\s*없음|불필요|n\/a)?$/i;
export function guessCategory(title) {
  const t = String(title || '');
  if (/공항|airport|입국|출국|탑승/i.test(t)) return 'airport';
  if (/체크인|체크아웃|호텔|숙소|리조트|inn|hotel|lodge/i.test(t)) return 'hotel';
  if (/주차/.test(t)) return 'parking';
  if (/카페|커피|cafe|coffee/i.test(t)) return 'cafe';
  if (/아침|점심|저녁|식사|브런치|레스토랑|맛집|버거|restaurant/i.test(t)) return 'food';
  if (/쇼핑|아울렛|마켓|몰|outlet|mall|market/i.test(t)) return 'shopping';
  if (/렌터카|이동|출발|복귀|드라이브|주유|반납|인수/.test(t)) return 'move';
  if (/휴식|자유시간|취침/.test(t)) return 'rest';
  if (/역|터미널|station/i.test(t)) return 'station';
  return 'sight';
}
export function convertLegacy(json) {
  const items = Array.isArray(json.items) ? json.items : [];
  const sched = items.filter(x => x && (x.kind === 'schedule' || !x.kind) && isDate(x.day) && x.title && !x.private);
  const dates = sched.map(x => x.day).sort();
  const byDay = new Map(), themes = new Map();
  for (const x of sched) {
    if (!byDay.has(x.day)) byDay.set(x.day, []);
    if (x.day_theme && !themes.has(x.day)) themes.set(x.day, String(x.day_theme).slice(0, 100));
    const resText = String(x.reservation || '').trim();
    const [status, required] = RES_MAP[resText] || ['none', false];
    const st = x.time_local ? String(x.time_local).slice(0, 5) : null, et = x.time_end ? String(x.time_end).slice(0, 5) : null;
    const memo = [x.details, resText && resText !== '불필요' && !RES_MAP[resText] ? '예약: ' + resText : null, !x.address && x.city ? '도시: ' + x.city : null].filter(Boolean).join('\n');
    const park = String(x.parking || '').trim();
    byDay.get(x.day).push({ title: x.title, category: guessCategory(x.title), start_time: st, end_time: et,
      duration_minutes: st && et && timeToMin(et) > timeToMin(st) ? timeToMin(et) - timeToMin(st) : null,
      is_time_fixed: !!st, address: x.address || null, memo: memo || null, transport_mode: 'car',
      reservation_required: required, reservation_status: x.state === 'confirmed' && required ? 'done' : status,
      parking: park && !NO_PARKING.test(park) ? { name: park.slice(0, 200) } : undefined });
  }
  // 끝 시간이 없으면 다음 일정 시작까지(없으면 30분)
  for (const list of byDay.values()) {
    list.sort((a, b) => (a.start_time || '99').localeCompare(b.start_time || '99'));
    list.forEach((it, i) => {
      if (it.duration_minutes != null) return;
      const nx = list[i + 1];
      it.duration_minutes = it.start_time && nx?.start_time ? Math.max(0, Math.min(240, timeToMin(nx.start_time) - timeToMin(it.start_time))) : 30;
    });
  }
  const skipped = items.length - sched.length;
  const start = isDate(json.start_date) ? json.start_date : dates[0], end = isDate(json.end_date) ? json.end_date : dates[dates.length - 1];
  return {
    converted: { format: FORMAT, trip: { title: String(json.title || '가져온 여행').slice(0, 100), start_date: start, end_date: end, currency: 'USD', timezone: 'America/Los_Angeles' },
      days: [...byDay.keys()].sort().map(d => ({ date: d, title: themes.get(d) || null, items: byDay.get(d) })) },
    note: `기존 가족여행 앱 파일에서 일정 ${sched.length}개를 변환했습니다. 시간은 🔒 시간 고정, 예약(확정/필요/권장)과 주차 메모, 날짜별 테마를 그대로 옮깁니다. 기존 앱에는 좌표가 없어 지도에는 아직 안 나옵니다. 가져온 뒤 날짜마다 "📍 주소로 위치 찾기"를 누르세요.` + (skipped ? ` (일정이 아닌 항목·비공개 항목 ${skipped}개는 건너뜀)` : '')
  };
}

export function validateImport(json) {
  const errors = [], warnings = [];
  let note = null;
  if (Array.isArray(json) && json.some(x => x && x.kind === 'schedule')) json = { format: 'family-us-trip-itinerary-v1', items: json };
  if (json && /^family-us-trip-(backup-v1|itinerary-v\d+)$/.test(json.format || '')) { const c = convertLegacy(json); json = c.converted; note = c.note; }
  if (!json || typeof json !== 'object') return { ok: false, errors: ['JSON 파일이 아닙니다'], warnings };
  if (json.format && json.format !== FORMAT) warnings.push(`형식 이름이 "${json.format}"입니다. ${FORMAT} 형식으로 읽어 봅니다.`);
  const trip = json.trip || {};
  const t = { title: str(trip.title, 100) || '가져온 여행', country: str(trip.country, 60), city: str(trip.city, 120), start_date: trip.start_date, end_date: trip.end_date,
    currency: /^[A-Z]{3}$/.test(trip.currency || '') ? trip.currency : 'USD', timezone: str(trip.timezone, 60) || 'America/Los_Angeles',
    traveler_count: Math.min(50, Math.max(1, parseInt(trip.traveler_count) || 1)), participants: str(trip.participants, 500), memo: str(trip.memo, 4000),
    day_start_time: hhmm(trip.day_start_time) || '09:00' };
  if (Number.isNaN(t.day_start_time)) t.day_start_time = '09:00';
  if (!Array.isArray(json.days) && !Array.isArray(json.unscheduled)) errors.push('days 목록이 없습니다');
  const days = []; let count = 0;
  (json.days || []).forEach((d, di) => {
    let date = d?.date;
    if (!isDate(date) && Number.isInteger(d?.day) && isDate(t.start_date)) date = addDays(t.start_date, d.day - 1);
    if (!isDate(date)) { errors.push(`days[${di}]: 날짜(date: YYYY-MM-DD 또는 day 번호)가 없습니다`); return; }
    const items = [];
    (Array.isArray(d.items) ? d.items : []).forEach((raw, ii) => { if (++count > MAX_ITEMS) return; const it = normItem(raw, `${date} #${ii + 1}`, errors, warnings); if (it) items.push(it); });
    days.push({ date, title: str(d.title, 100), items });
  });
  const unscheduled = [];
  (json.unscheduled || []).forEach((raw, ii) => { if (++count > MAX_ITEMS) return; const it = normItem(raw, `날짜 미정 #${ii + 1}`, errors, warnings); if (it) unscheduled.push(it); });
  if (count > MAX_ITEMS) errors.push(`일정은 한 번에 ${MAX_ITEMS}개까지 가져올 수 있습니다`);
  const ds = days.map(d => d.date).sort();
  if (!isDate(t.start_date)) t.start_date = ds[0];
  if (!isDate(t.end_date)) t.end_date = ds[ds.length - 1];
  if (!isDate(t.start_date) || !isDate(t.end_date)) errors.push('여행 시작일/종료일을 알 수 없습니다');
  else if (t.end_date < t.start_date) errors.push('종료일이 시작일보다 빠릅니다');
  return { ok: errors.length === 0, errors: errors.slice(0, 50), warnings: warnings.slice(0, 100), trip: t, days, unscheduled, total: count, note };
}

const norm = s => String(s || '').trim().toLowerCase().replace(/\s+/g, ' ');
// 현재 여행에 가져올 때: 같은 날짜 + 같은 제목이면 중복
export function planImport(parsed, bundle) {
  const dayByDate = new Map(bundle.days.map(d => [d.day_date, d]));
  const rows = [];
  for (const d of parsed.days) {
    const day = dayByDate.get(d.date) || null;
    for (const it of d.items) {
      const dup = bundle.items.find(x => (x.day_id || null) === (day?.id || null) && norm(x.title) === norm(it.title)) || null;
      rows.push({ it, date: d.date, day, dup, outside: !day });
    }
  }
  for (const it of parsed.unscheduled) {
    const dup = bundle.items.find(x => !x.day_id && norm(x.title) === norm(it.title)) || null;
    rows.push({ it, date: null, day: null, dup, outside: false });
  }
  return { rows, newCount: rows.filter(r => !r.dup).length, dupCount: rows.filter(r => r.dup).length, outsideCount: rows.filter(r => r.outside).length };
}
// 중복 처리: overwrite=가져온 값으로 덮어쓰기, merge=비어 있는 칸만 채우기, skip=건너뛰기
export function mergeItem(existing, incoming, mode) {
  const out = { ...existing };
  for (const [k, v] of Object.entries(incoming)) {
    if (k === 'parking') continue;
    if (mode === 'overwrite') { if (v !== undefined) out[k] = v; }
    else if (mode === 'merge') { if ((out[k] == null || out[k] === '') && v != null && v !== '') out[k] = v; }
  }
  return out;
}
