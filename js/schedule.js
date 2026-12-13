// 하루 일정 시간 계산 · 경고 · 요약 (화면과 분리된 순수 계산)
import { MODES, haversine, hasLoc, timeToMin, minToTime } from './util.js';

export const ROAD_FACTOR = { car: 1.3, taxi: 1.3, walk: 1.25, bike: 1.25, transit: 1.4, train: 1.2, flight: 1.05, ferry: 1.1 };

// 경로 결과가 없을 때 직선거리로 추정
export function estimateLeg(from, to, mode) {
  const straight = haversine({ lat: +from.latitude, lng: +from.longitude }, { lat: +to.latitude, lng: +to.longitude });
  const dist = straight * (ROAD_FACTOR[mode] || 1.3);
  const speed = MODES[mode]?.speed || 40;
  let min = dist / 1000 / speed * 60;
  if (mode === 'flight') min += 120; // 공항 수속 등
  return { straight, dist, min };
}

// segOf(item) => {distance_meters, duration_seconds, straight_meters, status} | null  (이 장소로 오는 구간)
export function computeDay(items, segOf, dayStartMin = 540, now = null) {
  const rows = [];
  let cursor = null, prevLoc = null, prevEnd = null, number = 0;
  const totals = { places: 0, distance: 0, distanceComplete: true, travel: 0, travelComplete: true, stayMin: 0, sightMin: 0, mealMin: 0,
    cost: 0, costCurrencyMixed: false, currency: null, resNeeded: 0, resDone: 0, todo: 0, straightOnly: 0 };
  const dayWarnings = [];
  let activeSince = null; // 휴식 없이 이어진 시작 시각

  for (const it of items) {
    number += 1;
    const row = { id: it.id, number, warnings: [], leg: null };
    const fixedStart = it.is_time_fixed ? timeToMin(it.start_time) : null;
    if (cursor === null) cursor = fixedStart ?? dayStartMin;

    // 이동 구간
    let travel = 0;
    if (hasLoc(it) && prevLoc) {
      const mode = it.transport_mode || 'car';
      const seg = segOf(it, prevLoc);
      const est = estimateLeg(prevLoc, it, mode);
      const leg = { mode, from: prevLoc.id, straight: Math.round(seg?.straight_meters ?? est.straight) };
      if (it.travel_time_manual != null) {
        leg.min = +it.travel_time_manual; leg.timeKnown = true; leg.manual = true;
      } else if (seg && seg.status === 'ok' && seg.duration_seconds != null) {
        leg.min = Math.round(seg.duration_seconds / 60); leg.timeKnown = true;
      } else { leg.min = Math.round(est.min); leg.timeKnown = false; }
      if (seg && seg.status === 'ok' && seg.distance_meters != null) { leg.dist = seg.distance_meters; leg.distKnown = true; }
      else { leg.dist = null; leg.distKnown = false; }
      leg.status = seg?.status || 'pending';
      travel = leg.min;
      row.leg = leg;
      totals.travel += leg.min; if (!leg.timeKnown) totals.travelComplete = false;
      if (leg.distKnown) totals.distance += leg.dist; else { totals.distanceComplete = false; totals.straightOnly += leg.straight; }
    }

    const arrive = cursor + travel;
    let start = arrive;
    if (fixedStart != null) {
      start = fixedStart;
      if (arrive > fixedStart + 1) {
        const late = Math.round(arrive - fixedStart);
        const prevOverlap = prevEnd != null && prevEnd > fixedStart;
        if (it.reservation_required || it.reservation_status === 'done') row.warnings.push({ type: 'reservation', text: '예약시간 도착 불가 (' + late + '분 늦음)' });
        else if (prevOverlap) row.warnings.push({ type: 'overlap', text: '앞 일정과 시간이 겹침 (' + late + '분)' });
        else row.warnings.push({ type: 'travel', text: '이동시간 부족 (' + late + '분 늦음)' });
      }
    } else {
      const open = timeToMin(it.open_time);
      if (open != null && arrive < open && hasLoc(it)) start = open; // 문 열 때까지 대기
    }
    const dur = Math.max(0, +it.duration_minutes || 0);
    let end = start + dur;
    const fixedEnd = it.is_time_fixed ? timeToMin(it.end_time) : null;
    if (fixedEnd != null && fixedEnd > start) end = fixedEnd;
    const close = timeToMin(it.close_time);
    if (close != null && hasLoc(it) && end > close && close > (timeToMin(it.open_time) ?? 0)) row.warnings.push({ type: 'closed', text: '영업 종료(' + minToTime(close) + ') 후까지 머무름' });
    const open = timeToMin(it.open_time);
    if (open != null && hasLoc(it) && start < open) row.warnings.push({ type: 'closed', text: '영업 시작(' + minToTime(open) + ') 전 방문' });

    row.arrive = arrive; row.start = start; row.end = end; row.wait = Math.max(0, start - arrive);
    rows.push(row);

    // 휴식 부족 검사
    const restful = ['food', 'cafe', 'rest', 'hotel'].includes(it.category);
    if (restful || row.wait >= 30) activeSince = null;
    else { if (activeSince === null) activeSince = arrive - travel; if (end - activeSince > 300 && !row.warnings.some(w => w.type === 'rest')) { row.warnings.push({ type: 'rest', text: '5시간 넘게 쉬는 시간 없음' }); activeSince = end; } }

    totals.stayMin += dur;
    if (it.category === 'food' || it.category === 'cafe') totals.mealMin += dur;
    else if (!['hotel', 'rest', 'move', 'parking'].includes(it.category)) totals.sightMin += dur;
    if (hasLoc(it)) totals.places += 1;
    const cost = it.actual_cost ?? it.estimated_cost;
    if (cost != null && cost !== '') {
      totals.cost += +cost;
      if (totals.currency && it.currency && it.currency !== totals.currency) totals.costCurrencyMixed = true;
      totals.currency = totals.currency || it.currency || null;
    }
    if (it.reservation_required) { totals.resNeeded += 1; if (it.reservation_status === 'done') totals.resDone += 1; else totals.todo += 1; }

    cursor = end; prevEnd = end;
    if (hasLoc(it)) prevLoc = it;
  }
  if (rows.length) {
    const first = rows[0].start, last = rows[rows.length - 1].end;
    totals.dayStart = first; totals.dayEnd = last;
    if (last - first > 14 * 60) dayWarnings.push({ type: 'busy', text: '하루 일정이 ' + Math.round((last - first) / 60) + '시간으로 너무 깁니다' });
    else if (last > 23 * 60) dayWarnings.push({ type: 'busy', text: '일정이 밤 11시 넘어 끝납니다' });
    if (totals.travel > 6 * 60) dayWarnings.push({ type: 'busy', text: '이동시간이 6시간을 넘습니다' });
  }
  return { rows, totals, dayWarnings };
}

// 계산 결과를 저장용 값으로 (고정 일정 시간은 바꾸지 않음)
export function scheduleUpdates(items, result) {
  const byId = new Map(result.rows.map(r => [r.id, r]));
  return items.map(it => {
    const r = byId.get(it.id);
    const fixed = it.is_time_fixed;
    const toT = m => (m == null || m >= 1440) ? null : String(Math.floor(m / 60)).padStart(2, '0') + ':' + String(Math.round(m) % 60).padStart(2, '0');
    return {
      id: it.id,
      start_time: fixed ? (it.start_time || null) : toT(r?.start),
      end_time: fixed ? (it.end_time || toT(r?.end)) : toT(r?.end),
      distance_meters: r?.leg?.distKnown ? Math.round(r.leg.dist) : null,
      straight_meters: r?.leg ? Math.round(r.leg.straight) : null,
      travel_time_minutes: r?.leg?.timeKnown ? Math.round(r.leg.min) : null,
      route_status: r?.leg ? (r.leg.status === 'ok' ? 'ok' : r.leg.status === 'straight' ? 'straight' : 'unverified') : 'none'
    };
  });
}
