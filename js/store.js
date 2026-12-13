// 데이터 저장소: (1) 기기 저장 모드(로그인 없이 이 기기에만 저장)  (2) Supabase 모드(가족 공유)
import { uuid, addDays, daysBetween } from './util.js';

// ---------- IndexedDB 키-값 저장 ----------
const DB_NAME = 'trip-planner', STORE = 'kv';
let dbp = null;
function idb() {
  if (dbp) return dbp;
  dbp = new Promise((res, rej) => {
    if (!globalThis.indexedDB) return rej(new Error('no idb'));
    const r = indexedDB.open(DB_NAME, 1);
    r.onupgradeneeded = () => r.result.createObjectStore(STORE);
    r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error);
  });
  return dbp;
}
export const kv = {
  async get(k) {
    try { const db = await idb(); return await new Promise((res, rej) => { const q = db.transaction(STORE).objectStore(STORE).get(k); q.onsuccess = () => res(q.result); q.onerror = () => rej(q.error); }); }
    catch { try { return JSON.parse(localStorage.getItem('tp:' + k)); } catch { return undefined; } }
  },
  async set(k, v) {
    try { const db = await idb(); await new Promise((res, rej) => { const tx = db.transaction(STORE, 'readwrite'); tx.objectStore(STORE).put(v, k); tx.oncomplete = res; tx.onerror = () => rej(tx.error); }); }
    catch { localStorage.setItem('tp:' + k, JSON.stringify(v)); }
  },
  async del(k) {
    try { const db = await idb(); await new Promise((res) => { const tx = db.transaction(STORE, 'readwrite'); tx.objectStore(STORE).delete(k); tx.oncomplete = res; tx.onerror = res; }); }
    catch { localStorage.removeItem('tp:' + k); }
  }
};

export class ConflictError extends Error { constructor(latest) { super('다른 사람이 먼저 수정했습니다'); this.latest = latest; this.conflict = true; } }
export class OfflineError extends Error { constructor() { super('오프라인'); this.offline = true; } }

export const ITEM_FIELDS = ['day_id', 'place_id', 'parking_info_id', 'sort_order', 'title', 'category', 'latitude', 'longitude', 'address', 'start_time', 'end_time',
  'duration_minutes', 'transport_mode', 'distance_meters', 'straight_meters', 'travel_time_minutes', 'travel_time_manual', 'route_status', 'is_time_fixed', 'is_order_fixed',
  'open_time', 'close_time', 'reservation_required', 'reservation_status', 'estimated_cost', 'actual_cost', 'currency', 'url', 'booking_url', 'memo'];
export const TRIP_FIELDS = ['title', 'country', 'city', 'start_date', 'end_date', 'cover_url', 'traveler_count', 'participants', 'currency', 'timezone', 'memo', 'status', 'archived', 'day_start_time', 'avoid_tolls', 'avoid_highways'];
export const PARKING_FIELDS = ['name', 'address', 'latitude', 'longitude', 'hourly_fee', 'daily_max_fee', 'currency', 'is_free', 'open_hours', 'height_limit', 'reservation_required', 'walk_minutes', 'caution', 'memo'];
const PLACE_FIELDS = ['provider', 'provider_place_id', 'name', 'address', 'latitude', 'longitude', 'category', 'phone', 'website', 'rating', 'opening_hours'];
const pick = (o, keys) => Object.fromEntries(keys.filter(k => k in o).map(k => [k, o[k] === '' ? null : o[k]]));

// 기간에 맞춰 날짜 목록 맞추기 (일정이 있는 날짜는 지우지 않음)
export function syncDaysLocal(trip, days, items) {
  const out = days.filter(d => d.trip_id === trip.id);
  const have = new Set(out.map(d => d.day_date));
  const n = daysBetween(trip.start_date, trip.end_date);
  for (let i = 0; i <= n; i++) { const dt = addDays(trip.start_date, i); if (!have.has(dt)) out.push({ id: uuid(), trip_id: trip.id, day_date: dt, version: 1 }); }
  const used = new Set(items.filter(i => i.trip_id === trip.id).map(i => i.day_id));
  const kept = out.filter(d => (d.day_date >= trip.start_date && d.day_date <= trip.end_date) || used.has(d.id));
  for (const d of kept) {
    const inRange = d.day_date >= trip.start_date && d.day_date <= trip.end_date;
    d.out_of_range = !inRange; d.day_number = inRange ? daysBetween(trip.start_date, d.day_date) + 1 : null;
  }
  return kept.sort((a, b) => a.day_date.localeCompare(b.day_date));
}

// =====================================================================
// 1) 기기 저장 모드
// =====================================================================
export class LocalStore {
  constructor() { this.mode = 'local'; this.db = null; this.listeners = new Set(); }
  async init() {
    this.db = (await kv.get('localdb')) || { trips: [], days: [], items: [], places: [], parking: [], segments: [], logs: [] };
    return { user: { id: 'local', email: null, name: '나' } };
  }
  async persist() { await kv.set('localdb', this.db); }
  log(trip_id, table_name, row_id, action, summary) {
    this.db.logs.unshift({ id: uuid(), trip_id, table_name, row_id, action, summary, happened_at: new Date().toISOString(), actor_name: '나' });
    this.db.logs.length = Math.min(this.db.logs.length, 500);
  }
  async listTrips() { return this.db.trips.map(t => ({ ...t, my_role: 'admin' })); }
  async createTrip(data) {
    const now = new Date().toISOString();
    const t = { id: uuid(), version: 1, created_at: now, updated_at: now, status: 'planning', archived: false, currency: 'USD', timezone: 'America/Los_Angeles', traveler_count: 1, day_start_time: '09:00', avoid_tolls: false, avoid_highways: false, ...pick(data, TRIP_FIELDS) };
    this.db.trips.push(t);
    this.db.days = this.db.days.filter(d => d.trip_id !== t.id).concat(syncDaysLocal(t, [], []));
    this.log(t.id, 'trips', t.id, 'insert', t.title); await this.persist(); return t.id;
  }
  async updateTrip(trip) {
    const cur = this.db.trips.find(t => t.id === trip.id);
    if (!cur) throw new Error('여행이 없습니다');
    if (trip.version != null && cur.version !== trip.version) throw new ConflictError(cur);
    Object.assign(cur, pick(trip, TRIP_FIELDS), { version: cur.version + 1, updated_at: new Date().toISOString() });
    await this.syncDays(cur.id, true);
    this.log(cur.id, 'trips', cur.id, 'update', cur.title); await this.persist(); return { ...cur };
  }
  async syncDays(tripId, noPersist) {
    const t = this.db.trips.find(x => x.id === tripId);
    const synced = syncDaysLocal(t, this.db.days, this.db.items);
    this.db.days = this.db.days.filter(d => d.trip_id !== tripId).concat(synced);
    if (!noPersist) await this.persist();
  }
  async deleteTrip(id) {
    for (const k of ['days', 'items', 'places', 'parking', 'segments', 'logs']) this.db[k] = this.db[k].filter(x => x.trip_id !== id);
    this.db.trips = this.db.trips.filter(t => t.id !== id); await this.persist();
  }
  async duplicateTrip(id, title) {
    const src = this.db.trips.find(t => t.id === id);
    const nid = await this.createTrip({ ...src, title: (title || src.title + ' (복사본)').slice(0, 100) });
    const map = new Map();
    for (const d of this.db.days.filter(d => d.trip_id === id)) {
      let nd = this.db.days.find(x => x.trip_id === nid && x.day_date === d.day_date);
      if (!nd) { nd = { ...d, id: uuid(), trip_id: nid }; this.db.days.push(nd); }
      map.set(d.id, nd.id);
    }
    for (const k of ['places', 'parking']) for (const p of this.db[k].filter(x => x.trip_id === id)) { const n = { ...p, id: uuid(), trip_id: nid }; map.set(p.id, n.id); this.db[k].push(n); }
    for (const it of this.db.items.filter(x => x.trip_id === id)) {
      this.db.items.push({ ...it, id: uuid(), trip_id: nid, version: 1, day_id: map.get(it.day_id) ?? null, place_id: map.get(it.place_id) ?? null,
        parking_info_id: map.get(it.parking_info_id) ?? null, actual_cost: null, reservation_status: it.reservation_required ? 'todo' : 'none' });
    }
    for (const s of this.db.segments.filter(x => x.trip_id === id)) this.db.segments.push({ ...s, id: uuid(), trip_id: nid });
    await this.syncDays(nid); return nid;
  }
  async loadTrip(id) {
    const trip = this.db.trips.find(t => t.id === id);
    if (!trip) throw new Error('여행을 찾을 수 없습니다');
    const f = k => this.db[k].filter(x => x.trip_id === id).map(x => ({ ...x }));
    return { trip: { ...trip }, days: f('days').sort((a, b) => a.day_date.localeCompare(b.day_date)), items: f('items'), places: f('places'), parking: f('parking'), segments: f('segments'),
      members: [{ user_id: 'local', role: 'admin', display_name: '나 (이 기기)' }], myRole: 'admin', me: 'local' };
  }
  async insertItem(it) {
    const now = new Date().toISOString();
    const row = { id: it.id || uuid(), trip_id: it.trip_id, version: 1, created_at: now, updated_at: now, ...pick(it, ITEM_FIELDS) };
    this.db.items.push(row); this.log(row.trip_id, 'itinerary_items', row.id, 'insert', row.title); await this.persist(); this.emit(); return { ...row };
  }
  async updateItem(it) {
    const cur = this.db.items.find(x => x.id === it.id);
    if (!cur) throw new ConflictError(null);
    if (it.version != null && cur.version !== it.version) throw new ConflictError({ ...cur });
    Object.assign(cur, pick(it, ITEM_FIELDS), { version: cur.version + 1, updated_at: new Date().toISOString() });
    this.log(cur.trip_id, 'itinerary_items', cur.id, 'update', cur.title); await this.persist(); this.emit(); return { ...cur };
  }
  async deleteItem(id) {
    const cur = this.db.items.find(x => x.id === id);
    this.db.items = this.db.items.filter(x => x.id !== id);
    if (cur) this.log(cur.trip_id, 'itinerary_items', id, 'delete', cur.title);
    await this.persist(); this.emit();
  }
  async saveDayOrder(tripId, rows) {
    const out = [];
    for (const r of rows) {
      const cur = this.db.items.find(x => x.id === r.id && x.trip_id === tripId); if (!cur) continue;
      const patch = pick(r, ['day_id', 'sort_order', 'start_time', 'end_time', 'distance_meters', 'straight_meters', 'travel_time_minutes', 'route_status']);
      if (Object.keys(patch).some(k => (cur[k] ?? null) !== (patch[k] ?? null))) { Object.assign(cur, patch); cur.version += 1; out.push({ id: cur.id, version: cur.version }); }
    }
    await this.persist(); this.emit(); return out;
  }
  async updateDay(day) {
    const cur = this.db.days.find(d => d.id === day.id); Object.assign(cur, pick(day, ['title', 'start_time'])); cur.version = (cur.version || 1) + 1; await this.persist(); return { ...cur };
  }
  async insertPlace(p) { const row = { id: uuid(), trip_id: p.trip_id, ...pick(p, PLACE_FIELDS) }; this.db.places.push(row); await this.persist(); return { ...row }; }
  async saveParking(p) {
    let cur = p.id && this.db.parking.find(x => x.id === p.id);
    if (cur) { if (p.version != null && cur.version !== p.version) throw new ConflictError({ ...cur }); Object.assign(cur, pick(p, PARKING_FIELDS)); cur.version += 1; }
    else { cur = { id: uuid(), trip_id: p.trip_id, version: 1, ...pick(p, PARKING_FIELDS) }; this.db.parking.push(cur); }
    await this.persist(); return { ...cur };
  }
  async deleteParking(id) { this.db.parking = this.db.parking.filter(x => x.id !== id); for (const i of this.db.items) if (i.parking_info_id === id) i.parking_info_id = null; await this.persist(); }
  async saveSegment(tripId, seg) {
    if (this.db.segments.some(s => s.trip_id === tripId && s.cache_key === seg.cache_key)) return;
    this.db.segments.push({ id: uuid(), trip_id: tripId, ...pick(seg, ['cache_key', 'mode', 'provider', 'distance_meters', 'duration_seconds', 'straight_meters', 'geometry', 'status']) });
    if (this.db.segments.length > 5000) this.db.segments.splice(0, 1000);
    await this.persist();
  }
  async listLogs(tripId) { return this.db.logs.filter(l => l.trip_id === tripId).slice(0, 100); }
  async createInvite() { throw new Error('기기 저장 모드에서는 공유할 수 없습니다. Supabase를 연결하세요.'); }
  async joinTrip() { throw new Error('기기 저장 모드에서는 초대 코드를 쓸 수 없습니다.'); }
  subscribe() { return () => {}; }
  emit() {}
  async flush() { return { done: 0, conflicts: 0 }; }
  async pendingCount() { return 0; }
}

// =====================================================================
// 2) Supabase 모드
// =====================================================================
const isNetErr = e => (typeof navigator !== 'undefined' && navigator.onLine === false) || /fetch|network|load failed|timeout/i.test(String(e?.message || e || ''));

export class SupabaseStore {
  constructor(cfg) {
    this.mode = 'supabase';
    this.recovering = /type=recovery/.test(location.hash);
    this.sb = window.supabase.createClient(cfg.SUPABASE_URL, cfg.SUPABASE_ANON_KEY, { auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true } });
    this.user = null; this.onConflict = () => {}; this.onFlush = () => {};
  }
  async init() {
    const { data } = await this.sb.auth.getSession();
    this.user = data.session?.user || null;
    this.sb.auth.onAuthStateChange((e, s) => { this.user = s?.user || null; if (e === 'PASSWORD_RECOVERY') { this.recovering = true; this.onRecovery?.(); } });
    if (this.user) { let name = null; try { const p = await this.sb.from('profiles').select('display_name').eq('id', this.user.id).maybeSingle(); name = p.data?.display_name; } catch { /* 오프라인 */ } this.user.name = name || this.user.email; }
    return { user: this.user };
  }
  async token() { const { data } = await this.sb.auth.getSession(); return data.session?.access_token || null; }
  async signIn(email, password) { const { error } = await this.sb.auth.signInWithPassword({ email, password }); if (error) throw error; return this.init(); }
  async signUp(email, password, name) {
    const { data, error } = await this.sb.auth.signUp({ email, password, options: { data: { display_name: name }, emailRedirectTo: location.origin + location.pathname } });
    if (error) throw error; return data;
  }
  async magicLink(email) { const { error } = await this.sb.auth.signInWithOtp({ email, options: { emailRedirectTo: location.origin + location.pathname, shouldCreateUser: true } }); if (error) throw error; }
  async resetPassword(email) { const { error } = await this.sb.auth.resetPasswordForEmail(email, { redirectTo: location.origin + location.pathname }); if (error) throw error; }
  async updatePassword(pw) { const { error } = await this.sb.auth.updateUser({ password: pw }); if (error) throw error; this.recovering = false; }
  async signOut() { await this.sb.auth.signOut(); await kv.del('outbox'); for (const k of (await kv.get('cachekeys')) || []) await kv.del(k); await kv.del('cachekeys'); }
  async updateProfile(name) { const { error } = await this.sb.from('profiles').update({ display_name: name }).eq('id', this.user.id); if (error) throw error; }
  async cacheSet(k, v) { await kv.set(k, v); const keys = new Set((await kv.get('cachekeys')) || []); keys.add(k); await kv.set('cachekeys', [...keys]); }
  async q(p) { const { data, error } = await p; if (error) throw error; return data; }

  async listTrips() {
    try {
      const trips = await this.q(this.sb.from('trips').select('*').order('start_date', { ascending: false }));
      const roles = await this.q(this.sb.from('trip_members').select('trip_id,role').eq('user_id', this.user.id));
      const rm = new Map(roles.map(r => [r.trip_id, r.role]));
      const list = trips.map(t => ({ ...t, my_role: rm.get(t.id) }));
      await this.cacheSet('cache:trips:' + this.user.id, list);
      return list;
    } catch (e) {
      if (!isNetErr(e)) throw e;
      const c = await kv.get('cache:trips:' + this.user.id); if (c) { c.offline = true; return c; } throw new OfflineError();
    }
  }
  async createTrip(data) { return this.q(this.sb.rpc('create_trip', { p: pick(data, TRIP_FIELDS) })); }
  async updateTrip(trip) {
    const data = await this.q(this.sb.from('trips').update(pick(trip, TRIP_FIELDS)).eq('id', trip.id).eq('version', trip.version).select().maybeSingle());
    if (!data) { const latest = await this.q(this.sb.from('trips').select('*').eq('id', trip.id).maybeSingle()); throw new ConflictError(latest); }
    await this.syncDays(trip.id); return data;
  }
  async syncDays(tripId) { await this.q(this.sb.rpc('sync_trip_days', { p_trip: tripId })); }
  async deleteTrip(id) { await this.q(this.sb.from('trips').delete().eq('id', id)); await kv.del('cache:trip:' + id); }
  async duplicateTrip(id, title) { return this.q(this.sb.rpc('duplicate_trip', { p_trip: id, p_title: title || null })); }
  async loadTrip(id) {
    try {
      const [trip, days, items, places, parking, segments, members] = await Promise.all([
        this.q(this.sb.from('trips').select('*').eq('id', id).single()),
        this.q(this.sb.from('trip_days').select('*').eq('trip_id', id).order('day_date')),
        this.q(this.sb.from('itinerary_items').select('*').eq('trip_id', id).order('sort_order')),
        this.q(this.sb.from('places').select('*').eq('trip_id', id)),
        this.q(this.sb.from('parking_info').select('*').eq('trip_id', id)),
        this.q(this.sb.from('route_segments').select('*').eq('trip_id', id).limit(3000)),
        this.q(this.sb.from('trip_members').select('user_id,role,joined_at').eq('trip_id', id))
      ]);
      const profs = await this.q(this.sb.from('profiles').select('id,display_name').in('id', members.map(m => m.user_id)));
      const pn = new Map(profs.map(p => [p.id, p.display_name]));
      const ms = members.map(m => ({ ...m, display_name: pn.get(m.user_id) || '참여자' }));
      const bundle = { trip, days, items, places, parking, segments, members: ms, myRole: ms.find(m => m.user_id === this.user.id)?.role || 'viewer', me: this.user.id };
      await this.applyOutboxTo(bundle);
      await this.cacheSet('cache:trip:' + id, bundle);
      return bundle;
    } catch (e) {
      if (!isNetErr(e)) throw e;
      const c = await kv.get('cache:trip:' + id); if (!c) throw new OfflineError();
      await this.applyOutboxTo(c); c.offline = true; return c;
    }
  }
  // ---- 오프라인 대기열 ----
  async outbox() { return (await kv.get('outbox')) || []; }
  async queue(op) { const ob = await this.outbox(); ob.push({ ...op, qid: uuid(), at: Date.now() }); await kv.set('outbox', ob); }
  async pendingCount() { return (await this.outbox()).length; }
  async applyOutboxTo(bundle) {
    for (const op of await this.outbox()) {
      if (op.trip_id !== bundle.trip.id) continue;
      if (op.kind === 'insert') { if (!bundle.items.some(i => i.id === op.row.id)) bundle.items.push({ ...op.row }); }
      else if (op.kind === 'update') { const i = bundle.items.find(x => x.id === op.row.id); if (i) Object.assign(i, pick(op.row, ITEM_FIELDS)); }
      else if (op.kind === 'delete') bundle.items = bundle.items.filter(x => x.id !== op.id);
      else if (op.kind === 'order') for (const r of op.rows) { const i = bundle.items.find(x => x.id === r.id); if (i) Object.assign(i, r); }
    }
  }
  async flush() {
    const ob = await this.outbox(); if (!ob.length) return { done: 0, conflicts: 0 };
    let done = 0, conflicts = 0; const rest = [];
    for (let k = 0; k < ob.length; k++) {
      const op = ob[k];
      try {
        if (op.kind === 'insert') await this.q(this.sb.from('itinerary_items').upsert({ id: op.row.id, trip_id: op.trip_id, ...pick(op.row, ITEM_FIELDS) }, { onConflict: 'id', ignoreDuplicates: true }));
        else if (op.kind === 'update') {
          const d = await this.q(this.sb.from('itinerary_items').update(pick(op.row, ITEM_FIELDS)).eq('id', op.row.id).eq('version', op.row.version).select('id').maybeSingle());
          if (!d) { conflicts++; const cs = (await kv.get('conflicts')) || []; cs.unshift({ at: new Date().toISOString(), mine: op.row }); await kv.set('conflicts', cs.slice(0, 50)); }
        } else if (op.kind === 'delete') await this.q(this.sb.from('itinerary_items').delete().eq('id', op.id));
        else if (op.kind === 'order') await this.q(this.sb.rpc('save_day_order', { p_trip: op.trip_id, p_rows: op.rows }));
        done++;
      } catch (e) { if (isNetErr(e)) { rest.push(...ob.slice(k)); break; } conflicts++; }
    }
    await kv.set('outbox', rest);
    return { done, conflicts };
  }
  // ---- 일정 ----
  async insertItem(it) {
    const row = { id: it.id || uuid(), trip_id: it.trip_id, ...pick(it, ITEM_FIELDS) };
    try { return await this.q(this.sb.from('itinerary_items').insert(row).select().single()); }
    catch (e) { if (!isNetErr(e)) throw e; await this.queue({ kind: 'insert', trip_id: it.trip_id, row }); return { ...row, version: 1, _queued: true }; }
  }
  async updateItem(it) {
    try {
      const data = await this.q(this.sb.from('itinerary_items').update(pick(it, ITEM_FIELDS)).eq('id', it.id).eq('version', it.version).select().maybeSingle());
      if (!data) { const latest = await this.q(this.sb.from('itinerary_items').select('*').eq('id', it.id).maybeSingle()); throw new ConflictError(latest); }
      return data;
    } catch (e) { if (e.conflict || !isNetErr(e)) throw e; await this.queue({ kind: 'update', trip_id: it.trip_id, row: { ...it } }); return { ...it, _queued: true }; }
  }
  async deleteItem(id, tripId) {
    try { await this.q(this.sb.from('itinerary_items').delete().eq('id', id)); }
    catch (e) { if (!isNetErr(e)) throw e; await this.queue({ kind: 'delete', trip_id: tripId, id }); }
  }
  async saveDayOrder(tripId, rows) {
    if (!rows.length) return [];
    try { return await this.q(this.sb.rpc('save_day_order', { p_trip: tripId, p_rows: rows })); }
    catch (e) { if (!isNetErr(e)) throw e; await this.queue({ kind: 'order', trip_id: tripId, rows }); return []; }
  }
  async updateDay(day) { return this.q(this.sb.from('trip_days').update(pick(day, ['title', 'start_time'])).eq('id', day.id).select().single()); }
  async insertPlace(p) { return this.q(this.sb.from('places').insert({ trip_id: p.trip_id, ...pick(p, PLACE_FIELDS) }).select().single()); }
  async saveParking(p) {
    if (p.id) {
      const d = await this.q(this.sb.from('parking_info').update(pick(p, PARKING_FIELDS)).eq('id', p.id).eq('version', p.version).select().maybeSingle());
      if (!d) throw new ConflictError(await this.q(this.sb.from('parking_info').select('*').eq('id', p.id).maybeSingle()));
      return d;
    }
    return this.q(this.sb.from('parking_info').insert({ trip_id: p.trip_id, ...pick(p, PARKING_FIELDS) }).select().single());
  }
  async deleteParking(id) { await this.q(this.sb.from('parking_info').delete().eq('id', id)); }
  async saveSegment(tripId, seg) {
    await this.q(this.sb.from('route_segments').upsert({ trip_id: tripId, ...pick(seg, ['cache_key', 'mode', 'provider', 'distance_meters', 'duration_seconds', 'straight_meters', 'geometry', 'status']) }, { onConflict: 'trip_id,cache_key', ignoreDuplicates: true }));
  }
  async listLogs(tripId) {
    const logs = await this.q(this.sb.from('change_logs').select('*').eq('trip_id', tripId).order('happened_at', { ascending: false }).limit(100));
    const ids = [...new Set(logs.map(l => l.actor).filter(Boolean))];
    const profs = ids.length ? await this.q(this.sb.from('profiles').select('id,display_name').in('id', ids)) : [];
    const pn = new Map(profs.map(p => [p.id, p.display_name]));
    return logs.map(l => ({ ...l, actor_name: pn.get(l.actor) || '알 수 없음' }));
  }
  // ---- 공유 ----
  async createInvite(tripId, role) { return this.q(this.sb.rpc('create_invite', { p_trip: tripId, p_role: role })); }
  async listInvites(tripId) { return this.q(this.sb.from('trip_invites').select('*').eq('trip_id', tripId).eq('revoked', false).gt('expires_at', new Date().toISOString()).order('created_at', { ascending: false })); }
  async revokeInvite(id) { await this.q(this.sb.from('trip_invites').update({ revoked: true }).eq('id', id)); }
  async joinTrip(code) { return this.q(this.sb.rpc('join_trip', { p_code: code })); }
  async setMemberRole(tripId, userId, role) { await this.q(this.sb.from('trip_members').update({ role }).eq('trip_id', tripId).eq('user_id', userId)); }
  async removeMember(tripId, userId) { await this.q(this.sb.from('trip_members').delete().eq('trip_id', tripId).eq('user_id', userId)); }
  // ---- 실시간 ----
  subscribe(tripId, cb) {
    const ch = this.sb.channel('trip-' + tripId);
    for (const table of ['itinerary_items', 'trip_days', 'places', 'parking_info', 'trip_members']) {
      ch.on('postgres_changes', { event: '*', schema: 'public', table, filter: 'trip_id=eq.' + tripId }, p => cb({ table, ...p }));
    }
    ch.on('postgres_changes', { event: '*', schema: 'public', table: 'trips', filter: 'id=eq.' + tripId }, p => cb({ table: 'trips', ...p }));
    ch.subscribe();
    return () => { this.sb.removeChannel(ch); };
  }
}
