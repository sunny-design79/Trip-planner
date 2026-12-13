// 하루 동선 최적화 (고정 일정은 그대로 두고 나머지 순서만 바꿈)
import { hasLoc } from './util.js';

export const CRITERIA = {
  distance: '최단 이동거리',
  time: '최소 이동시간',
  walk: '도보 이동 최소화',
  car: '차량 이동 최소화'
};
const EXACT_LIMIT = 7; // 한 구간에 7곳 이하면 모든 순서를 다 비교(정확), 넘으면 근사

function legScore(leg, criterion, mode) {
  if (!leg) return 0;
  if (criterion === 'time') return leg.min;
  if (criterion === 'walk') return mode === 'walk' ? leg.dist : leg.dist * 0.15;
  if (criterion === 'car') return (mode === 'car' || mode === 'taxi') ? leg.dist : leg.dist * 0.15;
  return leg.dist;
}

// 순서 전체의 이동 합계
export function routeTotals(seq, legCost) {
  let dist = 0, min = 0, real = 0, legs = 0, prev = null;
  for (const it of seq) {
    if (!hasLoc(it)) continue;
    if (prev) { const l = legCost(prev, it, it.transport_mode); dist += l.dist; min += l.min; legs += 1; if (l.real) real += 1; }
    prev = it;
  }
  return { dist, min, legs, realLegs: real };
}

function seqScore(seq, legCost, criterion) {
  let s = 0, prev = null;
  for (const it of seq) {
    if (!hasLoc(it)) continue;
    if (prev) s += legScore(legCost(prev, it, it.transport_mode), criterion, it.transport_mode);
    prev = it;
  }
  return s;
}

function* permutations(arr) {
  const a = arr.slice(), c = new Array(a.length).fill(0);
  yield a.slice();
  let i = 0;
  while (i < a.length) {
    if (c[i] < i) { const j = i % 2 ? c[i] : 0; [a[j], a[i]] = [a[i], a[j]]; yield a.slice(); c[i] += 1; i = 0; }
    else { c[i] = 0; i += 1; }
  }
}

// opts: {criterion, fixStart, fixEnd, respectTime}, legCost(a,b,mode)->{dist,min,real}, conflicts(seq)->number
export function optimizeDay(items, opts, legCost, conflicts = () => 0) {
  const n = items.length;
  const anchored = items.map((it, i) =>
    !hasLoc(it) || it.is_order_fixed || it.is_time_fixed || (opts.fixStart && i === 0) || (opts.fixEnd && i === n - 1));
  const seq = items.slice();
  let method = 'exact';
  const criterion = opts.criterion || 'distance';
  const blocks = [];
  for (let i = 0; i < n;) {
    if (anchored[i]) { i++; continue; }
    let j = i; while (j < n && !anchored[j]) j++;
    blocks.push([i, j]); i = j;
  }
  for (const [s, e] of blocks) {
    const block = seq.slice(s, e);
    if (block.length < 2 && !(block.length === 1)) continue;
    const evalBlock = cand => {
      const trial = seq.slice(0, s).concat(cand, seq.slice(e));
      const base = seqScore(trial, legCost, criterion);
      return opts.respectTime ? conflicts(trial) * 1e9 + base : base;
    };
    let best = block, bestScore = evalBlock(block);
    if (block.length <= EXACT_LIMIT) {
      for (const p of permutations(block)) { const sc = evalBlock(p); if (sc < bestScore - 1e-6) { best = p; bestScore = sc; } }
    } else {
      method = 'heuristic';
      // 1) 가장 가까운 곳부터 차례로 (Nearest Neighbor)
      let prev = null; for (let k = s - 1; k >= 0; k--) if (hasLoc(seq[k])) { prev = seq[k]; break; }
      const left = block.slice(), nn = [];
      while (left.length) {
        let bi = 0;
        if (prev) { let bd = Infinity; left.forEach((x, idx) => { const d = legScore(legCost(prev, x, x.transport_mode), criterion, x.transport_mode); if (d < bd) { bd = d; bi = idx; } }); }
        prev = left.splice(bi, 1)[0]; nn.push(prev);
      }
      let cur = nn, curScore = evalBlock(nn);
      if (curScore < bestScore) { best = cur; bestScore = curScore; }
      // 2) 2-opt: 구간을 뒤집어 보며 더 짧아지면 채택
      let improved = true, rounds = 0;
      while (improved && rounds++ < 50) {
        improved = false;
        for (let a = 0; a < cur.length - 1; a++) for (let b = a + 1; b < cur.length; b++) {
          const cand = cur.slice(0, a).concat(cur.slice(a, b + 1).reverse(), cur.slice(b + 1));
          const sc = evalBlock(cand);
          if (sc < curScore - 1e-6) { cur = cand; curScore = sc; improved = true; }
        }
      }
      if (curScore < bestScore) { best = cur; bestScore = curScore; }
    }
    for (let k = 0; k < best.length; k++) seq[s + k] = best[k];
  }
  const before = routeTotals(items, legCost), after = routeTotals(seq, legCost);
  return {
    ids: seq.map(x => x.id),
    changed: seq.some((x, i) => x.id !== items[i].id),
    method,
    criterion,
    movable: anchored.filter(a => !a).length,
    before, after,
    conflictsBefore: conflicts(items), conflictsAfter: conflicts(seq)
  };
}
