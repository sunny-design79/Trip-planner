// 여행 플래너 메인 화면
import { CATEGORIES, MODES, RES_STATUS, esc, safeUrl, uuid, hasLoc, fmtDist, fmtDur, timeToMin, minToTime, addDays, daysBetween, dateLabel, isDate,
  decodePolyline, parseMapLink, isShortMapLink, gmapsDirLinks, debounce } from './util.js';
import { computeDay, scheduleUpdates, estimateLeg } from './schedule.js';
import { optimizeDay, CRITERIA } from './optimize.js';
import { createOsmGeo, createGoogleGeo, Router, SEARCH_CHIPS } from './geo.js';
import { LocalStore, SupabaseStore, ConflictError, ITEM_FIELDS, kv } from './store.js';
import { exportTrip, validateImport, planImport, mergeItem } from './importexport.js';
import { createLeafletView } from './map/leaflet-view.js';

const CFG = window.APP_CONFIG || {};
const $app = document.getElementById('app');
const DAY_COLORS = ['#0F766E', '#E4572E', '#5B5BD6', '#C2410C', '#2563EB', '#9333EA', '#65A30D', '#B5651D', '#DB2777', '#0891B2'];
const S = { store: null, user: null, trips: [], tripFilter: 'active', b: null, dayKey: null, map: null, geo: null, router: null,
  undo: [], redo: [], sel: null, edit: false, sheet: 'mid', pick: null, unsub: null, offline: !navigator.onLine, lastOwnWrite: 0 };

// ---------------------------------------------------------------- 공통 UI
function toast(msg, ms = 2600) {
  document.querySelector('.toast')?.remove();
  const t = document.createElement('div'); t.className = 'toast'; t.setAttribute('role', 'status'); t.textContent = msg;
  document.body.appendChild(t); setTimeout(() => t.remove(), ms);
}
function modal({ title, body, foot = '', onMount, wide }) {
  const back = document.createElement('div'); back.className = 'modal-back';
  back.innerHTML = `<div class="modal" role="dialog" aria-modal="true" aria-label="${esc(title)}" ${wide ? 'style="max-width:820px"' : ''}>
    <header><h3>${esc(title)}</h3><button class="icon-btn" data-close aria-label="닫기">✕</button></header>
    <div class="mbody">${body}</div>${foot ? `<footer>${foot}</footer>` : ''}</div>`;
  document.body.appendChild(back);
  const close = () => { back.remove(); document.removeEventListener('keydown', onKey); };
  const onKey = e => { if (e.key === 'Escape') close(); };
  document.addEventListener('keydown', onKey);
  back.addEventListener('click', e => { if (e.target === back || e.target.closest('[data-close]')) close(); });
  const m = { el: back.querySelector('.modal'), close };
  onMount?.(m.el, m);
  return m;
}
function ask(text, ok = '확인', danger = false) {
  return new Promise(res => {
    let answered = false;
    const m = modal({ title: '확인', body: `<p style="white-space:pre-wrap">${esc(text)}</p>`, foot: `<button class="btn ghost" data-no>취소</button><button class="btn ${danger ? 'danger' : ''}" data-yes>${esc(ok)}</button>`,
      onMount: (el, mm) => {
        el.querySelector('[data-no]').onclick = () => { answered = true; mm.close(); res(false); };
        el.querySelector('[data-yes]').onclick = () => { answered = true; mm.close(); res(true); };
      } });
    const obs = new MutationObserver(() => { if (!document.body.contains(m.el)) { obs.disconnect(); if (!answered) res(false); } });
    obs.observe(document.body, { childList: true });
  });
}
function errMsg(e) { const m = String(e?.message || e || '오류'); if (/JWT|session/i.test(m)) return '로그인이 만료되었습니다. 다시 로그인하세요.'; return m.replace(/^.*?ERROR:\s*/, ''); }
function canEdit() { return S.b && (S.b.myRole === 'admin' || S.b.myRole === 'editor'); }
function isAdmin() { return S.b && S.b.myRole === 'admin'; }
function download(name, text, type = 'application/json') {
  const a = document.createElement('a'); const url = URL.createObjectURL(new Blob([text], { type }));
  a.href = url; a.download = name; document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(url), 1000);
}
function formData(el) {
  const o = {};
  el.querySelectorAll('[name]').forEach(f => {
    if (f.type === 'checkbox') o[f.name] = f.checked;
    else if (f.type === 'number') o[f.name] = f.value === '' ? null : Number(f.value);
    else o[f.name] = f.value.trim() === '' ? null : f.value.trim();
  });
  return o;
}
const opt = (v, label, cur) => `<option value="${esc(v)}" ${String(v) === String(cur ?? '') ? 'selected' : ''}>${esc(label)}</option>`;
const catOptions = cur => Object.entries(CATEGORIES).map(([k, c]) => opt(k, c.label, cur)).join('');
const modeOptions = cur => Object.entries(MODES).map(([k, m]) => opt(k, m.icon + ' ' + m.label, cur)).join('');

// ---------------------------------------------------------------- 시작
async function boot() {
  if ('serviceWorker' in navigator && location.protocol !== 'file:') navigator.serviceWorker.register('sw.js').catch(() => {});
  window.addEventListener('online', onOnline); window.addEventListener('offline', () => { S.offline = true; renderOfflineBar(); });
  CFG.SUPABASE_URL = normalizeSupabaseUrl(CFG.SUPABASE_URL);
  CFG.SUPABASE_ANON_KEY = String(CFG.SUPABASE_ANON_KEY || '').trim();
  if (/^https:\/\/abcdefgh\.supabase\.co$|^https:\/\/xxxx\.supabase\.co$/.test(CFG.SUPABASE_URL) || /여기에/.test(CFG.SUPABASE_ANON_KEY)) {
    $app.innerHTML = '<div class="auth"><h1>설정 확인 필요</h1><p>js/config.js 에 안내서의 <b>예시 값</b>이 그대로 들어 있습니다. Supabase 프로젝트의 실제 Project URL과 publishable(anon) 키로 바꿔 주세요.</p></div>'; return;
  }
  try {
    S.store = CFG.SUPABASE_URL && CFG.SUPABASE_ANON_KEY && window.supabase ? new SupabaseStore(CFG) : new LocalStore();
    const r = await S.store.init(); S.user = r.user;
    S.store.onRecovery = () => newPasswordForm();
    if (S.store.recovering) newPasswordForm();
  } catch (e) { $app.innerHTML = `<div class="auth"><h1>시작 오류</h1><p>${esc(errMsg(e))}</p></div>`; return; }
  const join = new URLSearchParams(location.search).get('join');
  if (join) sessionStorage.setItem('pendingJoin', join.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 8));
  window.addEventListener('hashchange', route);
  window.addEventListener('resize', debounce(() => S.map?.resize(), 200));
  route();
}
// 붙여 넣은 주소 정리: 끝의 /, /rest/v1 같은 경로, 대시보드 주소를 프로젝트 주소로 바꿈
export function normalizeSupabaseUrl(u) {
  let s = String(u || '').trim().replace(/^['"]|['"]$/g, '');
  if (!s) return '';
  const dash = /supabase\.com\/dashboard\/project\/([a-z0-9]{10,40})/i.exec(s);
  if (dash) return 'https://' + dash[1].toLowerCase() + '.supabase.co';
  if (!/^https?:\/\//i.test(s)) s = 'https://' + s;
  try { const x = new URL(s); return x.protocol + '//' + x.host; } catch { return s.replace(/\/+$/, ''); }
}
async function onOnline() {
  S.offline = false; renderOfflineBar(); S.router?.clearFailed();
  try { const r = await S.store.flush(); if (r.done) toast(`오프라인 중 수정한 ${r.done}건을 저장했습니다` + (r.conflicts ? ` (충돌 ${r.conflicts}건은 보관함에 남김)` : '')); } catch { /* 다음 기회 */ }
  if (S.b) reloadTrip();
}
function route() {
  if (S.store.mode === 'supabase' && !S.user) return renderAuth();
  const pj = sessionStorage.getItem('pendingJoin');
  if (pj) { sessionStorage.removeItem('pendingJoin'); history.replaceState(null, '', location.pathname + location.hash); joinWithCode(pj); return; }
  const m = /^#\/trip\/([0-9a-f-]{36})(?:\/([\w-]+))?/.exec(location.hash);
  if (m) openTrip(m[1], m[2]); else { closeTrip(); renderTrips(); }
}

// ---------------------------------------------------------------- 로그인
function renderAuth() {
  $app.innerHTML = `<div class="auth">
    <h1>🧭 여행 플래너</h1><p class="note">가족과 함께 보는 지도 여행 일정. 이메일로 로그인하세요.</p>
    <div class="tabs" role="tablist"><button class="on" data-t="in">로그인</button><button data-t="up">회원가입</button><button data-t="link">메일 링크</button></div>
    <form id="authf">
      <label class="field" data-for="up"><span>이름(가족에게 보일 이름)</span><input name="name" maxlength="40" autocomplete="nickname"></label>
      <label class="field"><span>이메일</span><input name="email" type="email" required autocomplete="username" autocapitalize="none" spellcheck="false" inputmode="email"></label>
      <label class="field" data-for="in up"><span>비밀번호 (8자 이상)</span>
        <span style="display:flex;gap:6px"><input name="pw" type="password" minlength="8" autocomplete="current-password" autocapitalize="none" spellcheck="false" style="flex:1">
        <button type="button" class="btn soft sm" id="pwshow" style="min-height:44px" aria-label="비밀번호 보기">👁 보기</button></span></label>
      <button class="btn" style="width:100%;margin-top:8px" type="submit">로그인</button>
    </form><p class="note" id="authmsg"></p>
    <button class="btn ghost sm" id="pwreset" style="width:100%;margin-top:6px">비밀번호를 잊었어요 (재설정 메일 받기)</button>
    <p class="note">휴대폰 Chrome이 예전에 저장한 비밀번호를 자동으로 채울 수 있습니다(같은 github.io 주소의 다른 앱 비밀번호 포함). 👁 보기로 실제 입력된 값을 확인하세요.</p></div>`;
  let mode = 'in';
  const f = $app.querySelector('#authf'), sub = f.querySelector('[type=submit]');
  const sync = () => {
    $app.querySelectorAll('.tabs button').forEach(b => b.classList.toggle('on', b.dataset.t === mode));
    f.querySelectorAll('[data-for]').forEach(x => x.classList.toggle('hidden', !x.dataset.for.split(' ').includes(mode)));
    sub.textContent = { in: '로그인', up: '가입하기', link: '로그인 링크 받기' }[mode];
    f.pw.required = mode !== 'link';
    f.pw.autocomplete = mode === 'up' ? 'new-password' : 'current-password';
  };
  $app.querySelector('#pwshow').onclick = e => { const show = f.pw.type === 'password'; f.pw.type = show ? 'text' : 'password'; e.target.textContent = show ? '🙈 숨김' : '👁 보기'; };
  $app.querySelector('#pwreset').onclick = async () => {
    const msg = $app.querySelector('#authmsg'), email = f.email.value.trim().toLowerCase();
    if (!email) { msg.textContent = '먼저 이메일을 입력하세요.'; f.email.focus(); return; }
    try { await S.store.resetPassword(email); msg.textContent = '비밀번호 재설정 메일을 보냈습니다. 이 휴대폰에서 메일의 링크를 누르면 새 비밀번호를 정하는 창이 나옵니다.'; }
    catch (err) { msg.textContent = errMsg(err); }
  };
  $app.querySelectorAll('.tabs button').forEach(b => b.onclick = () => { mode = b.dataset.t; sync(); });
  sync();
  f.onsubmit = async e => {
    e.preventDefault(); sub.disabled = true; const msg = $app.querySelector('#authmsg');
    try {
      const email = f.email.value.trim().toLowerCase();
      if (mode === 'in') { const r = await S.store.signIn(email, f.pw.value); S.user = r.user; route(); }
      else if (mode === 'up') { const r = await S.store.signUp(email, f.pw.value, f.name.value.trim()); if (r.session) { const x = await S.store.init(); S.user = x.user; route(); } else msg.textContent = '확인 메일을 보냈습니다. 메일의 링크를 누른 뒤 로그인하세요.'; }
      else { await S.store.magicLink(email); msg.textContent = '로그인 링크를 메일로 보냈습니다. 이 휴대폰에서 메일을 열어 링크를 누르세요.'; }
    } catch (err) {
      msg.textContent = /invalid login credentials/i.test(String(err?.message)) ? '이메일 또는 비밀번호가 맞지 않습니다. 👁 보기로 입력값을 확인하거나, 아래 "비밀번호를 잊었어요"로 새 비밀번호를 정하세요.'
        : /email not confirmed/i.test(String(err?.message)) ? '아직 메일 확인을 하지 않았습니다. 가입할 때 받은 메일의 링크를 먼저 누르세요.' : errMsg(err);
    } finally { sub.disabled = false; }
  };
}
// 재설정 메일 링크로 들어왔을 때 새 비밀번호 정하기
function newPasswordForm() {
  modal({ title: '새 비밀번호 정하기', body: `<label class="field"><span>새 비밀번호 (8자 이상)</span><input id="np" type="text" minlength="8" autocomplete="new-password" autocapitalize="none" spellcheck="false"></label>
    <p class="note">보이는 글자 그대로 저장됩니다. 저장한 뒤 휴대폰과 PC 모두 이 비밀번호로 로그인하세요.</p>`,
    foot: '<button class="btn" data-ok>저장</button>', onMount: (el, m) => el.querySelector('[data-ok]').onclick = async () => {
      const v = el.querySelector('#np').value; if (v.length < 8) return toast('8자 이상 입력하세요');
      try { await S.store.updatePassword(v); m.close(); toast('새 비밀번호를 저장했습니다'); } catch (e) { toast(errMsg(e)); }
    } });
}

// ---------------------------------------------------------------- 여행 목록
function dday(t) {
  const today = new Date().toISOString().slice(0, 10);
  if (t.end_date < today) return '다녀옴';
  if (t.start_date <= today) return '여행 중';
  const n = daysBetween(today, t.start_date); return 'D-' + n;
}
async function renderTrips() {
  document.title = '여행 플래너';
  $app.innerHTML = `<div class="topbar"><div class="ttl" style="padding-left:12px"><h1>🧭 내 여행</h1><div class="dates">${S.store.mode === 'local' ? '기기 저장 모드 · 이 휴대폰에만 저장' : esc(S.user?.name || S.user?.email || '')}</div></div>
    <button class="icon-btn" data-act="account" aria-label="설정">⚙️</button></div>
    <div class="page"><div class="seg-tabs"><button class="chip ${S.tripFilter === 'active' ? 'on' : ''}" data-f="active">진행·예정</button><button class="chip ${S.tripFilter === 'archived' ? 'on' : ''}" data-f="archived">보관함</button></div>
    <div id="tl" class="trip-list"><div class="empty">불러오는 중…</div></div>
    <div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:16px"><button class="btn soft sm" data-act="join">🔑 초대코드로 참여</button><button class="btn soft sm" data-act="import-new">📥 JSON 파일로 새 여행</button></div>
    ${S.store.mode === 'local' ? '<div class="mode-note">지금은 로그인 없이 이 기기에만 저장합니다. 가족과 공유하려면 배포 안내의 "Supabase 연결"을 따라 설정하세요.</div>' : ''}</div>
    <button class="fab" data-act="new" aria-label="새 여행 만들기">+</button>`;
  $app.querySelectorAll('[data-f]').forEach(b => b.onclick = () => { S.tripFilter = b.dataset.f; renderTrips(); });
  $app.querySelector('[data-act=new]').onclick = () => tripForm(null);
  $app.querySelector('[data-act=join]').onclick = () => joinPrompt();
  $app.querySelector('[data-act=import-new]').onclick = () => importFlow(null);
  $app.querySelector('[data-act=account]').onclick = accountMenu;
  try { S.trips = await S.store.listTrips(); } catch (e) { $app.querySelector('#tl').innerHTML = `<div class="empty">${esc(errMsg(e))}</div>`; return; }
  const list = S.trips.filter(t => S.tripFilter === 'archived' ? t.archived : !t.archived);
  const tl = $app.querySelector('#tl');
  if (!list.length) { tl.innerHTML = `<div class="empty">${S.tripFilter === 'archived' ? '보관한 여행이 없습니다.' : '아직 여행이 없습니다.<br>오른쪽 아래 + 버튼으로 첫 여행을 만들어 보세요.'}</div>`; return; }
  tl.innerHTML = (S.trips.offline ? '<div class="mode-note">오프라인: 마지막으로 저장된 목록입니다.</div>' : '') + list.map(t => `
    <div class="trip-card"><button style="text-align:left;padding:0" data-open="${t.id}">
      <div class="cover" ${safeUrl(t.cover_url) ? `style="background-image:url('${esc(safeUrl(t.cover_url))}')"` : ''}></div>
      <span class="dday">${dday(t)}</span>
      <div class="info"><h3>${esc(t.title)}</h3><div class="meta">${esc(t.start_date.replaceAll('-', '.'))} – ${esc(t.end_date.slice(5).replace('-', '.'))} · ${daysBetween(t.start_date, t.end_date) + 1}일
      ${t.city || t.country ? ' · ' + esc([t.city, t.country].filter(Boolean).join(', ')) : ''}</div>
      <div class="meta">${{ planning: '계획 중', ongoing: '여행 중', done: '완료' }[t.status] || ''} · ${{ admin: '관리자', editor: '편집자', viewer: '열람자' }[t.my_role] || ''} · 👥 ${t.traveler_count}명</div></div></button>
      <button class="icon-btn menu" data-menu="${t.id}" aria-label="여행 메뉴">⋯</button></div>`).join('');
  tl.querySelectorAll('[data-open]').forEach(b => b.onclick = () => { location.hash = '#/trip/' + b.dataset.open; });
  tl.querySelectorAll('[data-menu]').forEach(b => b.onclick = () => tripMenu(S.trips.find(t => t.id === b.dataset.menu)));
}
function accountMenu() {
  const local = S.store.mode === 'local';
  modal({ title: '설정', body: `<div class="list-act">
    ${local ? '' : `<button data-a="name"><span class="ic">🙂</span>이름 바꾸기 (${esc(S.user?.name || '')})</button>`}
    <button data-a="about"><span class="ic">🗺️</span>지도 서비스: ${CFG.MAP_PROVIDER === 'google' ? 'Google' : 'OpenStreetMap(무료)'}</button>
    <button data-a="conflicts"><span class="ic">🗂️</span>충돌 보관함 (오프라인 수정이 겹친 기록)</button>
    ${local ? '' : '<button data-a="out"><span class="ic">🚪</span>로그아웃 (이 기기의 저장본도 지움)</button>'}</div>`,
    onMount: (el, m) => {
      el.querySelector('[data-a=name]')?.addEventListener('click', async () => { const n = prompt('가족에게 보일 이름', S.user?.name || ''); if (n) { try { await S.store.updateProfile(n.slice(0, 40)); S.user.name = n; toast('바꿨습니다'); m.close(); renderTrips(); } catch (e) { toast(errMsg(e)); } } });
      el.querySelector('[data-a=out]')?.addEventListener('click', async () => { await S.store.signOut(); S.user = null; m.close(); location.hash = ''; route(); });
      el.querySelector('[data-a=about]').onclick = () => { m.close(); mapInfo(); };
      el.querySelector('[data-a=conflicts]').onclick = async () => {
        const cs = (await kv.get('conflicts')) || []; m.close();
        modal({ title: '충돌 보관함', body: cs.length ? cs.map(c => `<div class="log"><b>${esc(c.mine.title)}</b><br><small>${esc(c.at)} · 내 수정이 다른 사람 수정과 겹쳐 저장되지 않았습니다. 필요한 내용은 다시 입력하세요.</small><pre style="white-space:pre-wrap;font-size:12px">${esc(c.mine.memo || '')}</pre></div>`).join('') : '<div class="empty">없습니다</div>' });
      };
    } });
}
function mapInfo() {
  modal({ title: '지도 서비스 안내', body: `<p class="note"><b>지금 사용 중:</b> ${CFG.MAP_PROVIDER === 'google' ? 'Google 지도 + Places/Routes (서버 함수 경유)' : 'OpenStreetMap 지도 + Nominatim 검색 + OSRM 경로'}</p>
    <p class="note"><b>무료 지도(OSM)</b>: 키 없이 쓸 수 있지만 공개 서버를 함께 쓰므로 검색은 1초에 1번 이하로 보내고(자동 조절), 경로는 렌터카·도보·자전거만 계산합니다. 대중교통·기차·항공·페리는 "미확인"으로 표시하고 직선거리만 보여 줍니다.</p>
    <p class="note"><b>Google</b>: 검색 결과(평점·영업시간·사진)와 대중교통 경로가 좋아지지만 사용량에 따라 요금이 나옵니다. 키 발급·제한·예산 알림 설정은 배포 안내를 보세요.</p>
    <p class="note">한 번 계산한 구간은 저장해 두고 다시 묻지 않습니다. 순서만 바꾸면 새로 생긴 구간만 계산합니다.</p>` });
}
function tripMenu(t) {
  const admin = t.my_role === 'admin';
  modal({ title: t.title, body: `<div class="list-act">
    <button data-a="open"><span class="ic">🗺️</span>열기</button>
    ${admin ? '<button data-a="edit"><span class="ic">✏️</span>여행 정보 수정</button>' : ''}
    <button data-a="dup"><span class="ic">📄</span>복제 (일정·장소만, 예약·경비 제외)</button>
    ${admin ? `<button data-a="arch"><span class="ic">🗄️</span>${t.archived ? '보관 해제' : '보관하기'}</button>` : ''}
    <button data-a="export"><span class="ic">💾</span>JSON 백업 내려받기</button>
    ${admin ? '<button data-a="del" style="color:var(--bad)"><span class="ic">🗑️</span>삭제</button>' : ''}</div>`,
    onMount: (el, m) => {
      const on = (a, fn) => el.querySelector(`[data-a=${a}]`)?.addEventListener('click', () => { m.close(); fn(); });
      on('open', () => { location.hash = '#/trip/' + t.id; });
      on('edit', () => tripForm(t));
      on('dup', async () => { const title = prompt('복제할 여행 이름', t.title + ' (복사본)'); if (title === null) return; try { const id = await S.store.duplicateTrip(t.id, title.slice(0, 100)); toast('복제했습니다'); location.hash = '#/trip/' + id; } catch (e) { toast(errMsg(e)); } });
      on('arch', async () => { try { await S.store.updateTrip({ ...t, archived: !t.archived }); toast(t.archived ? '보관 해제했습니다' : '보관했습니다'); renderTrips(); } catch (e) { toast(errMsg(e)); } });
      on('export', async () => { try { const b = await S.store.loadTrip(t.id); download(fileName(t.title) + '.json', JSON.stringify(exportTrip(b), null, 2)); } catch (e) { toast(errMsg(e)); } });
      on('del', async () => {
        const typed = prompt(`정말 삭제할까요? 일정·장소·경로가 모두 지워지고 되돌릴 수 없습니다.\n삭제하려면 여행 이름을 그대로 입력하세요:\n${t.title}`);
        if (typed !== t.title) { if (typed !== null) toast('이름이 달라 삭제하지 않았습니다'); return; }
        try { await S.store.deleteTrip(t.id); toast('삭제했습니다'); renderTrips(); } catch (e) { toast(errMsg(e)); }
      });
    } });
}
const destLink = (lat, lng, mode) => 'https://www.google.com/maps/dir/?api=1&destination=' + (+lat).toFixed(6) + ',' + (+lng).toFixed(6) + '&travelmode=' + (MODES[mode]?.gmaps || 'driving');
const fileName = s => String(s).replace(/[\\/:*?"<>|]+/g, '_').slice(0, 60) + '_' + new Date().toISOString().slice(0, 10);
const TZ = ['America/Los_Angeles', 'America/Denver', 'America/Phoenix', 'America/Chicago', 'America/New_York', 'Pacific/Honolulu', 'Asia/Seoul', 'Asia/Tokyo', 'Asia/Shanghai', 'Asia/Bangkok', 'Europe/London', 'Europe/Paris', 'Australia/Sydney'];
function tripForm(t) {
  const x = t || { title: '', start_date: new Date().toISOString().slice(0, 10), end_date: addDays(new Date().toISOString().slice(0, 10), 3), currency: 'USD', timezone: 'America/Los_Angeles', traveler_count: 2, status: 'planning', day_start_time: '09:00' };
  modal({ title: t ? '여행 정보 수정' : '새 여행', body: `<form id="tf">
    <label class="field"><span>여행 제목 *</span><input name="title" required maxlength="100" value="${esc(x.title)}" placeholder="예: 2027년 제주도 여행"></label>
    <div class="row2"><label class="field"><span>국가</span><input name="country" maxlength="60" value="${esc(x.country || '')}" placeholder="미국"></label>
    <label class="field"><span>도시</span><input name="city" maxlength="120" value="${esc(x.city || '')}" placeholder="샌프란시스코, LA"></label></div>
    <div class="row2"><label class="field"><span>시작일 *</span><input name="start_date" type="date" required value="${esc(x.start_date)}"></label>
    <label class="field"><span>종료일 *</span><input name="end_date" type="date" required value="${esc(x.end_date)}"></label></div>
    <div class="row3"><label class="field"><span>인원</span><input name="traveler_count" type="number" min="1" max="50" value="${esc(x.traveler_count)}"></label>
    <label class="field"><span>기본 통화</span><input name="currency" maxlength="3" value="${esc(x.currency)}" style="text-transform:uppercase"></label>
    <label class="field"><span>하루 출발</span><input name="day_start_time" type="time" value="${esc(String(x.day_start_time || '09:00').slice(0, 5))}"></label></div>
    <label class="field"><span>여행지 시간대</span><select name="timezone">${[...new Set([x.timezone, ...TZ])].map(z => opt(z, z, x.timezone)).join('')}</select></label>
    <label class="field"><span>참여자 (쉼표로 구분)</span><input name="participants" maxlength="500" value="${esc(x.participants || '')}" placeholder="아빠, 엄마, 첫째"></label>
    <label class="field"><span>대표 이미지 주소 (https)</span><input name="cover_url" type="url" maxlength="500" value="${esc(x.cover_url || '')}"></label>
    <label class="field"><span>진행 상태</span><select name="status">${opt('planning', '계획 중', x.status)}${opt('ongoing', '여행 중', x.status)}${opt('done', '완료', x.status)}</select></label>
    <div class="row2"><label class="check"><input type="checkbox" name="avoid_tolls" ${x.avoid_tolls ? 'checked' : ''}>유료도로 피하기</label><label class="check"><input type="checkbox" name="avoid_highways" ${x.avoid_highways ? 'checked' : ''}>고속도로 피하기</label></div>
    <label class="field"><span>메모</span><textarea name="memo" maxlength="4000">${esc(x.memo || '')}</textarea></label>
    ${t ? '<p class="note">기간을 줄여도 일정이 있는 날짜는 지우지 않고 "기간 밖" 탭에 남겨 둡니다.</p>' : '<p class="note">기간을 넣으면 Day 1부터 마지막 날까지 자동으로 만들어집니다.</p>'}
    </form>`, foot: `<button class="btn ghost" data-close>취소</button><button class="btn" data-save>${t ? '저장' : '만들기'}</button>`,
    onMount: (el, m) => {
      el.querySelector('[data-save]').onclick = async () => {
        const f = el.querySelector('#tf'); if (!f.reportValidity()) return;
        const d = formData(f); d.currency = (d.currency || 'USD').toUpperCase();
        if (!/^[A-Z]{3}$/.test(d.currency)) return toast('통화는 USD, KRW처럼 영문 3글자');
        if (d.end_date < d.start_date) return toast('종료일이 시작일보다 빠릅니다');
        if (daysBetween(d.start_date, d.end_date) > 180) return toast('여행 기간은 180일까지');
        if (d.cover_url && !safeUrl(d.cover_url).startsWith('https://')) return toast('대표 이미지는 https 주소만');
        try {
          if (t) { await S.store.updateTrip({ ...t, ...d }); toast('저장했습니다'); m.close(); if (S.b) reloadTrip(); else renderTrips(); }
          else { const id = await S.store.createTrip(d); m.close(); location.hash = '#/trip/' + id; }
        } catch (e) { if (e.conflict) { toast('다른 사람이 먼저 수정했습니다. 최신 내용으로 다시 열어 주세요'); m.close(); if (S.b) reloadTrip(); } else toast(errMsg(e)); }
      };
    } });
}
function joinPrompt() {
  modal({ title: '초대코드로 참여', body: `<label class="field"><span>초대코드 8자리</span><input id="jc" maxlength="8" style="text-transform:uppercase;font-size:20px;letter-spacing:3px" autocomplete="off"></label>`,
    foot: '<button class="btn" data-j>참여하기</button>', onMount: (el, m) => { el.querySelector('[data-j]').onclick = () => { const c = el.querySelector('#jc').value.trim(); if (c) { m.close(); joinWithCode(c); } }; } });
}
async function joinWithCode(code) {
  try { const id = await S.store.joinTrip(code); toast('여행에 참여했습니다'); location.hash = '#/trip/' + id; }
  catch (e) { toast(errMsg(e)); renderTrips(); }
}

// ---------------------------------------------------------------- 여행 화면
function closeTrip() { S.unsub?.(); S.unsub = null; S.b = null; S.map = null; S.undo = []; S.redo = []; S.sel = null; S.edit = false; }
async function openTrip(id, dayKey) {
  if (S.b && S.b.trip.id === id) { if (dayKey && dayKey !== S.dayKey) { S.dayKey = dayKey; render(); fitDay(); } return; }
  closeTrip();
  $app.innerHTML = '<div class="empty">여행을 불러오는 중…</div>';
  let b;
  try { b = await S.store.loadTrip(id); } catch (e) { $app.innerHTML = `<div class="page"><div class="empty">${esc(e.offline ? '오프라인이고 이 여행의 저장본이 없습니다.' : errMsg(e))}<br><br><a href="#/">← 목록으로</a></div></div>`; return; }
  S.b = b; savedState.clear(); markSaved(b.items);
  S.dayKey = dayKey || pickInitialDay(b);
  buildTripShell();
  S.geo = CFG.MAP_PROVIDER === 'google' && S.store.mode === 'supabase' ? createGoogleGeo(CFG, () => S.store.token()) : createOsmGeo(CFG);
  S.router = new Router(S.geo, seg => S.store.saveSegment(S.b.trip.id, seg));
  S.router.load(b.segments);
  await initMap();
  render(); fitDay();
  ensureRoutes();
  S.unsub = S.store.subscribe(id, onRemoteChange);
}
function pickInitialDay(b) {
  const today = new Date().toISOString().slice(0, 10);
  const d = b.days.find(x => x.day_date === today) || b.days.find(x => !x.out_of_range);
  return d ? d.id : 'all';
}
async function reloadTrip() {
  if (!S.b) return;
  try {
    const b = await S.store.loadTrip(S.b.trip.id);
    S.b = b; savedState.clear(); markSaved(b.items); S.router.load(b.segments);
    if (S.dayKey !== 'all' && S.dayKey !== 'none' && !b.days.some(d => d.id === S.dayKey)) S.dayKey = pickInitialDay(b);
    buildHeader(); render(); ensureRoutes();
  } catch (e) { toast(errMsg(e)); }
}
const onRemoteChange = debounce(p => {
  const row = p.new || {};
  if (row.updated_by === S.b?.me || (p.eventType === 'INSERT' && row.created_by === S.b?.me)) return;
  if (p.eventType === 'DELETE' && Date.now() - S.lastOwnWrite < 3000) return;
  if (p.table === 'trip_members' && p.eventType === 'DELETE' && p.old?.user_id === S.b?.me) { toast('이 여행에서 빠지게 되었습니다'); location.hash = ''; return; }
  toast('다른 참여자가 일정을 수정해서 새로 불러왔습니다'); reloadTrip();
}, 600);

function buildTripShell() {
  $app.innerHTML = `<div class="trip-screen" id="ts">
    <div class="topbar" id="tbar"></div>
    <div id="offbar"></div>
    <div class="map-wrap" id="mapwrap"><div id="map" role="application" aria-label="여행 지도"></div>
      <div class="map-tools"><button data-m="fit" title="전체 장소 보기" aria-label="전체 장소 보기">⤢</button><button data-m="me" title="현재 위치" aria-label="현재 위치">◎</button><button data-m="full" title="지도 크게" aria-label="지도 전체 화면">⛶</button></div>
      <div id="pickbar"></div></div>
    <section class="sheet" id="sheet" aria-label="일정 목록"><div class="grab" id="grab" role="slider" aria-label="목록 크기 조절" tabindex="0"></div>
      <nav class="days" id="days" aria-label="날짜 선택"></nav><div class="sheet-body" id="sbody"></div></section>
    <button class="fab" id="fab" aria-label="일정 추가">+</button></div>`;
  buildHeader(); renderOfflineBar(); setupSheet();
  document.getElementById('fab').onclick = () => addFlow();
  document.querySelectorAll('[data-m]').forEach(b => b.onclick = () => mapTool(b.dataset.m, b));
}
function buildHeader() {
  const t = S.b.trip, el = document.getElementById('tbar'); if (!el) return;
  el.innerHTML = `<button class="icon-btn" aria-label="뒤로" id="back">‹</button>
    <div class="ttl"><h1>${esc(t.title)}</h1><div class="dates">${esc(t.start_date.replaceAll('-', '.'))}–${esc(t.end_date.slice(5).replace('-', '.'))} ${S.b.offline ? '· 오프라인 저장본' : ''}</div></div>
    ${isAdmin() ? '<button class="icon-btn" id="tedit" aria-label="여행 정보 수정">✏️</button>' : ''}
    <button class="icon-btn" id="tshare" aria-label="공유">👥</button><button class="icon-btn" id="tmore" aria-label="더보기">⋯</button>`;
  document.title = t.title + ' · 여행 플래너';
  el.querySelector('#back').onclick = () => { location.hash = '#/'; };
  el.querySelector('#tedit')?.addEventListener('click', () => tripForm({ ...S.b.trip, my_role: S.b.myRole }));
  el.querySelector('#tshare').onclick = shareSheet;
  el.querySelector('#tmore').onclick = moreMenu;
  document.getElementById('fab')?.classList.toggle('hidden', !canEdit());
}
async function renderOfflineBar() {
  const el = document.getElementById('offbar'); if (!el) return;
  const n = await S.store.pendingCount();
  el.innerHTML = S.offline ? `<div class="offline-bar">오프라인 · 저장된 일정을 보는 중 · 새 경로는 계산할 수 없습니다${n ? ` · 저장 대기 ${n}건` : ''}</div>` : (n ? `<div class="offline-bar">저장 대기 ${n}건 · 연결되면 자동 저장</div>` : '');
}
async function initMap() {
  const el = document.getElementById('map');
  try {
    if (CFG.MAP_PROVIDER === 'google' && CFG.GOOGLE_MAPS_BROWSER_KEY) { const { createGoogleView } = await import('./map/google-view.js'); S.map = await createGoogleView(el, CFG); }
    else S.map = createLeafletView(el, CFG);
  } catch (e) {
    toast('Google 지도를 불러오지 못해 무료 지도로 바꿨습니다'); S.map = createLeafletView(el, CFG);
  }
  S.map.onMarker(id => selectItem(id, 'map'));
  S.map.onClick(pos => { if (S.pick) { const cb = S.pick; endPick(); cb(pos); } });
}
function mapTool(k, btn) {
  if (k === 'fit') { const pts = S.b.items.filter(hasLoc).map(i => ({ lat: +i.latitude, lng: +i.longitude })); S.map.fit(pts); }
  else if (k === 'me') {
    if (!navigator.geolocation) return toast('이 기기에서는 위치를 알 수 없습니다');
    navigator.geolocation.getCurrentPosition(p => S.map.showMe({ lat: p.coords.latitude, lng: p.coords.longitude }), () => toast('위치 권한을 허용해 주세요'), { enableHighAccuracy: true, timeout: 10000 });
  } else if (k === 'full') { const ts = document.getElementById('ts'); ts.classList.toggle('map-full'); btn.classList.toggle('on'); setTimeout(() => S.map.resize(), 250); }
}
function setupSheet() {
  const grab = document.getElementById('grab'), root = document.documentElement;
  const tops = { low: 0.72, mid: 0.44, high: 0.14 };
  const apply = () => { root.style.setProperty('--sheet-top', (tops[S.sheet] * 100) + 'vh'); setTimeout(() => S.map?.resize(), 220); };
  apply();
  let y0 = null, h0 = 0;
  grab.addEventListener('pointerdown', e => { y0 = e.clientY; h0 = window.innerHeight * tops[S.sheet]; grab.setPointerCapture(e.pointerId); });
  grab.addEventListener('pointermove', e => { if (y0 == null) return; const top = Math.min(window.innerHeight * 0.8, Math.max(window.innerHeight * 0.1, h0 + e.clientY - y0)); root.style.setProperty('--sheet-top', top + 'px'); });
  grab.addEventListener('pointerup', e => {
    if (y0 == null) return; const dy = e.clientY - y0; y0 = null;
    if (Math.abs(dy) < 6) S.sheet = S.sheet === 'high' ? 'mid' : S.sheet === 'mid' ? 'high' : 'mid';
    else { const frac = (h0 + dy) / window.innerHeight; S.sheet = Object.entries(tops).sort((a, b) => Math.abs(a[1] - frac) - Math.abs(b[1] - frac))[0][0]; }
    apply();
  });
  grab.addEventListener('keydown', e => { if (e.key === 'ArrowUp') { S.sheet = S.sheet === 'low' ? 'mid' : 'high'; apply(); } if (e.key === 'ArrowDown') { S.sheet = S.sheet === 'high' ? 'mid' : 'low'; apply(); } });
}

// ---------------------------------------------------------------- 데이터 도우미
const routeOpt = () => ({ avoidTolls: !!S.b.trip.avoid_tolls, avoidHighways: !!S.b.trip.avoid_highways });
const dayItems = dayId => S.b.items.filter(i => (i.day_id || null) === (dayId === 'none' ? null : dayId)).sort((a, b) => a.sort_order - b.sort_order || String(a.created_at).localeCompare(String(b.created_at)));
const dayById = id => S.b.days.find(d => d.id === id);
const dayStart = day => timeToMin(day?.start_time) ?? timeToMin(S.b.trip.day_start_time) ?? 540;
const segOf = (it, prev) => S.router.get(prev, it, it.transport_mode || 'car', routeOpt());
function calc(dayId) { return computeDay(dayItems(dayId), segOf, dayStart(dayById(dayId))); }
function dayTitle(d) { return d.out_of_range ? '기간 밖' : 'Day ' + d.day_number; }

// 경로가 없는 구간만 계산 (API 호출 최소화)
let routing = 0;
async function ensureRoutes() {
  if (!S.b) return;
  const days = S.dayKey === 'all' ? S.b.days.map(d => d.id) : [S.dayKey];
  const jobs = [];
  for (const dId of days) {
    let prev = null;
    for (const it of dayItems(dId)) {
      if (!hasLoc(it)) continue;
      if (prev && !S.router.get(prev, it, it.transport_mode || 'car', routeOpt())) jobs.push([prev, it, dId]);
      prev = it;
    }
  }
  if (!jobs.length) { persistTimesSoon(days); return; }
  routing++; renderRouteState();
  const touched = new Set();
  for (const [a, b, dId] of jobs) {
    if (!S.b) break;
    await S.router.compute(a, b, b.transport_mode || 'car', routeOpt());
    touched.add(dId); renderSoon();
  }
  routing--; renderRouteState(); renderSoon();
  persistTimesSoon([...touched]);
}
const renderSoon = debounce(() => { if (S.b) render(); }, 150);
function renderRouteState() { const el = document.getElementById('rstate'); if (el) el.textContent = routing ? '경로 계산 중…' : ''; }

// 순서·시간·이동정보를 DB에 저장 (바뀐 것만)
const pendingDays = new Set();
const persistTimesSoon = (days) => { (days || []).forEach(d => pendingDays.add(d)); persistLater(); };
const persistLater = debounce(() => { const ds = [...pendingDays]; pendingDays.clear(); persistDays(ds); }, 800);
async function persistDays(dayIds) {
  if (!S.b || !canEdit()) return;
  const rows = [];
  for (const dId of dayIds) {
    if (dId === 'all') continue;
    const items = dayItems(dId), res = dId === 'none' ? null : calc(dId);
    const ups = res ? scheduleUpdates(items, res) : items.map(i => ({ id: i.id }));
    items.forEach((it, idx) => {
      const u = { ...ups[idx], day_id: dId === 'none' ? null : dId, sort_order: idx + 1 };
      if (!res) Object.assign(u, { start_time: it.start_time, end_time: it.end_time, distance_meters: it.distance_meters, straight_meters: it.straight_meters, travel_time_minutes: it.travel_time_minutes, route_status: it.route_status });
      const base = savedState.get(it.id) || {};
      const changed = Object.keys(u).some(k => k !== 'id' && (base[k] ?? null) !== norm(u[k]));
      if (changed) rows.push(u);
    });
  }
  if (!rows.length) return;
  try {
    S.lastOwnWrite = Date.now();
    const out = await S.store.saveDayOrder(S.b.trip.id, rows);
    const ver = new Map((out || []).map(r => [r.id, r.version]));
    for (const r of rows) { const it = S.b.items.find(i => i.id === r.id); if (it) { Object.assign(it, r); if (ver.has(r.id)) it.version = ver.get(r.id); } }
    markSaved(rows);
    renderOfflineBar();
  } catch (e) { toast('저장 실패: ' + errMsg(e)); reloadTrip(); }
}
// 마지막으로 저장된 값 (화면에서 먼저 바꾼 뒤 저장할 때 비교용)
const ORDER_FIELDS = ['day_id', 'sort_order', 'start_time', 'end_time', 'distance_meters', 'straight_meters', 'travel_time_minutes', 'route_status'];
const savedState = new Map();
function markSaved(rows) { for (const r of rows) { const o = savedState.get(r.id) || {}; for (const k of ORDER_FIELDS) if (k in r) o[k] = norm(r[k]); savedState.set(r.id, o); } }
const norm = v => v == null || v === '' ? null : (typeof v === 'string' && /^\d{2}:\d{2}:\d{2}$/.test(v) ? v.slice(0, 5) : v);

// ---------------------------------------------------------------- 그리기
function render() {
  if (!S.b || !document.getElementById('sbody')) return;
  renderDays(); renderList(); renderMap();
}
function renderDays() {
  const el = document.getElementById('days');
  const none = S.b.items.some(i => !i.day_id);
  el.innerHTML = `<button class="day-tab ${S.dayKey === 'all' ? 'on' : ''}" data-day="all"><b>전체</b><small>${S.b.days.filter(d => !d.out_of_range).length}일</small></button>` +
    S.b.days.map(d => `<button class="day-tab ${d.out_of_range ? 'out' : ''} ${S.dayKey === d.id ? 'on' : ''}" data-day="${d.id}"><b>${dayTitle(d)}</b><small>${dateLabel(d.day_date)}</small></button>`).join('') +
    (none || S.dayKey === 'none' ? `<button class="day-tab ${S.dayKey === 'none' ? 'on' : ''}" data-day="none"><b>날짜 미정</b><small>보관함</small></button>` : '');
  el.querySelectorAll('[data-day]').forEach(b => b.onclick = () => {
    S.dayKey = b.dataset.day; S.sel = null; S.edit = false; history.replaceState(null, '', '#/trip/' + S.b.trip.id + '/' + S.dayKey);
    render(); fitDay(); ensureRoutes();
  });
  el.querySelector('.on')?.scrollIntoView({ inline: 'center', block: 'nearest' });
}
function legHtml(row, it) {
  const l = row.leg; if (!l) return '';
  const m = MODES[l.mode] || MODES.car;
  let txt;
  if (l.distKnown && l.timeKnown) txt = `${fmtDist(l.dist)} · ${fmtDur(l.min)}`;
  else if (l.manual) txt = `${l.distKnown ? fmtDist(l.dist) : '직선 ' + fmtDist(l.straight)} · ${fmtDur(l.min)}(직접 입력)`;
  else if (l.status === 'pending') txt = `<span class="est">직선 ${fmtDist(l.straight)} · 계산 중</span>`;
  else if (l.status === 'unverified') txt = `<span class="unk">직선 ${fmtDist(l.straight)} · 시간 미확인(약 ${fmtDur(l.min)})</span>`;
  else if (l.status === 'offline') txt = `<span class="unk">직선 ${fmtDist(l.straight)} · 오프라인이라 계산 못 함</span>`;
  else txt = `<span class="unk">직선 ${fmtDist(l.straight)} · 경로 계산 실패(약 ${fmtDur(l.min)})</span>`;
  return `<div class="leg"><button data-leg="${it.id}" aria-label="이동수단과 경로">${m.icon} ${txt}</button></div>`;
}
function cardHtml(it, row, color, editable) {
  const c = CATEGORIES[it.category] || CATEGORIES.etc;
  const t = row ? `${it.is_time_fixed ? '<span class="fx" title="시간 고정">🔒</span> ' : ''}${minToTime(row.start)}–${minToTime(row.end)}${row.wait >= 5 ? ` <span class="wait">· 대기 ${fmtDur(row.wait)}</span>` : ''}` : (it.start_time ? String(it.start_time).slice(0, 5) : '');
  const park = S.b.parking.find(p => p.id === it.parking_info_id);
  const res = it.reservation_required ? `<span class="badge ${it.reservation_status === 'done' ? 'res-done' : 'res-todo'}">${esc(RES_STATUS[it.reservation_status] || '예약 필요')}</span>` : '';
  return `<div class="card ${S.sel === it.id ? 'sel' : ''}" data-card="${it.id}" tabindex="0">
    <span class="num ${hasLoc(it) ? '' : 'free'}" style="--c:${color || c.color}">${row ? row.number : '·'}</span>
    <div class="body"><div class="time">${t}${it.is_order_fixed ? ' <span title="순서 고정">📌</span>' : ''}</div>
      <h4>${esc(it.title)}</h4>
      <div class="sub"><span>${esc(c.label)}</span><span>· ${fmtDur(+it.duration_minutes || 0)}</span>${res}
        ${park ? `<span class="badge">🅿️ ${esc(park.name)}${park.is_free ? ' 무료' : park.hourly_fee != null ? ' $' + park.hourly_fee + '/h' : ''}</span>` : ''}
        ${!hasLoc(it) ? '<span class="badge">위치 없음</span>' : ''}${(it.estimated_cost ?? it.actual_cost) != null ? `<span>· ${esc(it.actual_cost ?? it.estimated_cost)} ${esc(it.currency || S.b.trip.currency)}</span>` : ''}</div>
      ${it.memo ? `<div class="memo">${esc(it.memo)}</div>` : ''}
      ${row?.warnings?.length ? `<div class="warns">${row.warnings.map(w => `<div>⚠ ${esc(w.text)}</div>`).join('')}</div>` : ''}</div>
    ${editable ? `<div class="acts"><button data-up="${it.id}" aria-label="위로">▲</button><span class="handle" aria-hidden="true">≡</span><button data-down="${it.id}" aria-label="아래로">▼</button></div>`
      : `<div class="acts"><button data-more="${it.id}" aria-label="일정 메뉴">⋯</button></div>`}</div>`;
}
function summaryHtml(tot) {
  const inc = tot.distanceComplete ? '' : '+';
  return `<div class="summary">
    <span class="chip">📍 ${tot.places}곳</span>
    <span class="chip ${tot.distanceComplete ? '' : 'warn'}" title="${tot.distanceComplete ? '' : '일부 구간은 거리가 확인되지 않아 합계가 불완전합니다'}">🛣️ ${fmtDist(tot.distance)}${inc}${tot.distanceComplete ? '' : ' (미확인 포함)'}</span>
    <span class="chip ${tot.travelComplete ? '' : 'warn'}">⏱️ 이동 ${fmtDur(tot.travel)}${tot.travelComplete ? '' : ' (추정 포함)'}</span>
    <span class="chip">🏛️ 관광 ${fmtDur(tot.sightMin)}</span><span class="chip">🍽️ 식사 ${fmtDur(tot.mealMin)}</span>
    ${tot.cost ? `<span class="chip">💵 ${Math.round(tot.cost).toLocaleString()} ${esc(tot.currency || S.b.trip.currency)}${tot.costCurrencyMixed ? ' (통화 섞임)' : ''}</span>` : ''}
    ${tot.resNeeded ? `<span class="chip ${tot.todo ? 'warn' : 'ok'}">🎫 예약 ${tot.resDone}/${tot.resNeeded}${tot.todo ? ` · 미완료 ${tot.todo}` : ''}</span>` : ''}
    ${tot.dayStart != null ? `<span class="chip">🕘 ${minToTime(tot.dayStart)}–${minToTime(tot.dayEnd)}</span>` : ''}</div>`;
}
function renderList() {
  const el = document.getElementById('sbody'), ed = canEdit();
  if (S.dayKey === 'all') {
    el.innerHTML = `<div class="day-head"><h2>전체 일정</h2><span class="sp"></span><span class="sync-dot" id="rstate"></span></div>` +
      `<ol class="cards">${S.b.days.map((d, di) => {
        const items = dayItems(d.id); if (!items.length) return `<li class="group-head">${dayTitle(d)} · ${dateLabel(d.day_date)} <small style="color:var(--sub);font-weight:400">일정 없음</small></li>`;
        const r = calc(d.id); const color = DAY_COLORS[di % DAY_COLORS.length];
        return `<li class="group-head">${dayTitle(d)} · ${dateLabel(d.day_date)} <small style="color:var(--sub);font-weight:400">${r.totals.places}곳 · ${fmtDist(r.totals.distance)}${r.totals.distanceComplete ? '' : '+'}</small></li>` +
          items.map((it, k) => `<li>${legHtml(r.rows[k], it)}${cardHtml(it, r.rows[k], color, false)}</li>`).join('');
      }).join('')}</ol>`;
  } else if (S.dayKey === 'none') {
    const items = dayItems('none');
    el.innerHTML = `<div class="day-head"><h2>날짜 미정 <small>보관함</small></h2></div><p class="note">가보고 싶은 곳이나 날짜를 정하지 않은 일정입니다. ⋯ 메뉴로 날짜를 정하세요.</p>
      <ol class="cards">${items.map((it, k) => `<li>${cardHtml(it, { number: k + 1, start: null, end: null, warnings: [] }, null, false).replace(/<div class="time">.*?<\/div>/, '<div class="time"></div>')}</li>`).join('') || '<div class="empty">비어 있습니다</div>'}</ol>`;
  } else {
    const d = dayById(S.dayKey); if (!d) { S.dayKey = 'all'; return renderList(); }
    const items = dayItems(d.id), r = calc(d.id);
    el.innerHTML = `<div class="day-head"><h2>${dayTitle(d)}<small>${dateLabel(d.day_date)}</small></h2>${d.title ? `<span class="badge">${esc(d.title)}</span>` : ''}<span class="sp"></span>
        <span class="sync-dot" id="rstate"></span>${ed ? `<button class="btn soft sm" data-dayset>출발 ${minToTime(dayStart(d))}</button>` : ''}</div>
      ${d.out_of_range ? '<div class="day-warn">여행 기간 밖의 날짜입니다. 일정을 다른 날로 옮기거나 여행 기간을 늘리세요.</div>' : ''}
      ${items.length ? summaryHtml(r.totals) : ''}
      ${r.dayWarnings.map(w => `<div class="day-warn">⚠ ${esc(w.text)}</div>`).join('')}
      <div class="toolbar">${ed ? `<button class="btn sm ${S.edit ? '' : 'soft'}" data-tool="edit">${S.edit ? '✓ 편집 끝' : '↕ 순서 편집'}</button><button class="btn soft sm" data-tool="opt">✨ 동선 최적화</button>` : ''}
        ${ed && items.some(i => !hasLoc(i) && i.address) ? `<button class="btn sm" data-tool="geocode">📍 주소로 위치 찾기 (${items.filter(i => !hasLoc(i) && i.address).length})</button>` : ''}
        <button class="btn soft sm" data-tool="gmaps">🧭 하루 경로 길찾기</button>
        ${ed ? `<button class="btn soft sm" data-tool="undo" ${S.undo.length ? '' : 'disabled'} aria-label="실행 취소">↶</button><button class="btn soft sm" data-tool="redo" ${S.redo.length ? '' : 'disabled'} aria-label="다시 실행">↷</button>` : ''}</div>
      ${S.edit ? '<p class="note">카드를 길게 누른 채 끌어서 옮기거나 ▲▼ 버튼을 누르세요. 바꾸면 지도·번호·거리·시간이 바로 바뀌고 자동 저장됩니다.</p>' : ''}
      <ol class="cards" id="cards">${items.map((it, k) => `<li data-id="${it.id}">${legHtml(r.rows[k], it)}${cardHtml(it, r.rows[k], null, S.edit && ed)}</li>`).join('')}</ol>
      ${items.length ? '' : `<div class="empty">아직 일정이 없습니다.${ed ? '<br>+ 버튼으로 장소를 추가하세요.' : ''}</div>`}`;
    if (S.edit && ed && window.Sortable) {
      window.Sortable.create(document.getElementById('cards'), {
        animation: 160, delay: 250, delayOnTouchOnly: true, touchStartThreshold: 6, forceFallback: true, fallbackTolerance: 4, scroll: true, bubbleScroll: true, ghostClass: 'sortable-ghost', chosenClass: 'sortable-chosen',
        onEnd: ev => { if (ev.oldIndex !== ev.newIndex) { const ids = [...document.querySelectorAll('#cards > li')].map(li => li.dataset.id); applyOrder(d.id, ids, '순서 변경'); } }
      });
    }
  }
  renderRouteState();
  el.querySelectorAll('[data-card]').forEach(c => c.addEventListener('click', e => { if (e.target.closest('button')) return; selectItem(c.dataset.card, 'list'); }));
  el.querySelectorAll('[data-card]').forEach(c => c.addEventListener('keydown', e => { if (e.key === 'Enter') itemActions(c.dataset.card); }));
  el.querySelectorAll('[data-more]').forEach(b => b.onclick = () => itemActions(b.dataset.more));
  el.querySelectorAll('[data-leg]').forEach(b => b.onclick = () => legSheet(b.dataset.leg));
  el.querySelectorAll('[data-up]').forEach(b => b.onclick = () => moveBy(b.dataset.up, -1));
  el.querySelectorAll('[data-down]').forEach(b => b.onclick = () => moveBy(b.dataset.down, 1));
  el.querySelector('[data-dayset]')?.addEventListener('click', () => daySettings(dayById(S.dayKey)));
  el.querySelectorAll('[data-tool]').forEach(b => b.onclick = () => ({ edit: () => { S.edit = !S.edit; renderList(); }, opt: optimizeSheet, gmaps: dayDirections, geocode: () => geocodeDay(S.dayKey), undo: undoOp, redo: redoOp })[b.dataset.tool]());
}
function renderMap() {
  if (!S.map) return;
  const markers = [], paths = [];
  const addDay = (dId, color) => {
    const items = dayItems(dId); const r = calc(dId); let prev = null;
    items.forEach((it, k) => {
      if (!hasLoc(it)) return;
      markers.push({ id: it.id, lat: +it.latitude, lng: +it.longitude, label: String(r.rows[k].number), color: color || (CATEGORIES[it.category] || CATEGORIES.etc).color, title: it.title });
      if (prev) {
        const s = segOf(it, prev);
        if (s?.status === 'ok' && s.geometry) paths.push({ points: decodePolyline(s.geometry), style: 'route', color: color || '#0F766E' });
        else paths.push({ points: [[+prev.latitude, +prev.longitude], [+it.latitude, +it.longitude]], style: 'estimate', color: color || '#64748B' });
      }
      prev = it;
    });
    for (const it of items) {
      const p = S.b.parking.find(x => x.id === it.parking_info_id);
      if (p && p.latitude != null && !markers.some(m => m.id === 'p:' + p.id)) markers.push({ id: 'p:' + p.id, lat: +p.latitude, lng: +p.longitude, label: 'P', color: '#2563EB', kind: 'parking', title: '주차: ' + p.name });
    }
  };
  if (S.dayKey === 'all') S.b.days.forEach((d, i) => addDay(d.id, DAY_COLORS[i % DAY_COLORS.length]));
  else if (S.dayKey === 'none') dayItems('none').filter(hasLoc).forEach((it, k) => markers.push({ id: it.id, lat: +it.latitude, lng: +it.longitude, label: String(k + 1), color: '#71717A', title: it.title }));
  else addDay(S.dayKey, null);
  S.map.setMarkers(markers); S.map.setPaths(paths);
  if (S.sel) S.map.highlight(S.sel, false);
}
function fitDay() {
  if (!S.map) return;
  const items = S.dayKey === 'all' ? S.b.items.filter(i => i.day_id) : dayItems(S.dayKey);
  const pts = items.filter(hasLoc).map(i => ({ lat: +i.latitude, lng: +i.longitude }));
  if (pts.length) S.map.fit(pts);
  else { const any = S.b.items.filter(hasLoc).map(i => ({ lat: +i.latitude, lng: +i.longitude })); if (any.length) S.map.fit(any); }
}
function selectItem(id, from) {
  if (id.startsWith('p:')) { const p = S.b.parking.find(x => 'p:' + x.id === id); if (p) parkingSheet(p); return; }
  S.sel = id;
  document.querySelectorAll('.card.sel').forEach(c => c.classList.remove('sel'));
  const card = document.querySelector(`[data-card="${id}"]`);
  if (card) { card.classList.add('sel'); if (from === 'map') { if (S.sheet === 'low') { S.sheet = 'mid'; document.documentElement.style.setProperty('--sheet-top', '44vh'); } card.scrollIntoView({ behavior: 'smooth', block: 'center' }); } }
  S.map.highlight(id, true);
  if (from === 'list' && card && card.dataset.tapped === '1') itemActions(id);
  if (card) { card.dataset.tapped = '1'; setTimeout(() => { if (card) card.dataset.tapped = ''; }, 600); }
}

// ---------------------------------------------------------------- 실행 취소 / 다시 실행
const snap = () => S.b.items.map(i => ({ ...i }));
function pushUndo(label) { S.undo.push({ label, items: snap() }); if (S.undo.length > 30) S.undo.shift(); S.redo = []; }
async function restore(target) {
  const cur = new Map(S.b.items.map(i => [i.id, i])), tgt = new Map(target.map(i => [i.id, i]));
  S.lastOwnWrite = Date.now();
  try {
    for (const [id, t] of tgt) if (!cur.has(id)) { const row = await S.store.insertItem({ ...t, id }); cur.set(id, row); }
    for (const [id] of cur) if (!tgt.has(id)) { await S.store.deleteItem(id, S.b.trip.id); cur.delete(id); }
    for (const [id, t] of tgt) {
      const c = cur.get(id); if (!c) continue;
      if (ITEM_FIELDS.some(k => norm(c[k]) !== norm(t[k]))) { const up = await S.store.updateItem({ ...t, version: c.version, trip_id: S.b.trip.id }); cur.set(id, up); }
    }
  } catch (e) { toast(e.conflict ? '다른 사람이 수정한 일정이 있어 일부를 되돌리지 못했습니다' : errMsg(e)); }
  await reloadTrip();
}
async function undoOp() { const u = S.undo.pop(); if (!u) return; S.redo.push({ label: u.label, items: snap() }); await restore(u.items); toast('실행 취소: ' + u.label); }
async function redoOp() { const r = S.redo.pop(); if (!r) return; S.undo.push({ label: r.label, items: snap() }); await restore(r.items); toast('다시 실행: ' + r.label); }

// ---------------------------------------------------------------- 순서 바꾸기 · 이동 · 복사
function applyOrder(dayId, ids, label, extra = {}) {
  pushUndo(label);
  ids.forEach((id, i) => { const it = S.b.items.find(x => x.id === id); if (it) { it.sort_order = i + 1; it.day_id = dayId === 'none' ? null : dayId; Object.assign(it, extra[id] || {}); } });
  render(); persistDays([dayId]); ensureRoutes();
}
function moveBy(id, delta) {
  const it = S.b.items.find(x => x.id === id); const key = it.day_id || 'none';
  const ids = dayItems(key).map(x => x.id); const i = ids.indexOf(id), j = i + delta;
  if (j < 0 || j >= ids.length) return;
  [ids[i], ids[j]] = [ids[j], ids[i]]; applyOrder(key, ids, delta < 0 ? '위로 이동' : '아래로 이동');
}
function moveTo(id, pos) {
  const it = S.b.items.find(x => x.id === id); const key = it.day_id || 'none';
  const ids = dayItems(key).map(x => x.id).filter(x => x !== id);
  ids.splice(Math.max(0, Math.min(ids.length, pos - 1)), 0, id); applyOrder(key, ids, pos + '번째로 이동');
}
function moveToDay(id, targetKey) {
  const it = S.b.items.find(x => x.id === id); const from = it.day_id || 'none';
  if (from === targetKey) return;
  pushUndo('다른 날로 이동');
  const ids = dayItems(targetKey).map(x => x.id).concat(id);
  ids.forEach((x, i) => { const r = S.b.items.find(y => y.id === x); r.sort_order = i + 1; r.day_id = targetKey === 'none' ? null : targetKey; });
  dayItems(from).forEach((x, i) => { x.sort_order = i + 1; });
  render(); persistDays([from, targetKey]); ensureRoutes();
  toast('옮겼습니다');
}
async function copyToDay(id, targetKey) {
  const it = S.b.items.find(x => x.id === id);
  pushUndo('다른 날로 복사');
  const row = { ...it, id: uuid(), day_id: targetKey === 'none' ? null : targetKey, sort_order: dayItems(targetKey).length + 1, actual_cost: null };
  if (row.is_time_fixed) row.is_time_fixed = false;
  try { S.lastOwnWrite = Date.now(); const saved = await S.store.insertItem(row); S.b.items.push(saved); markSaved([saved]); render(); ensureRoutes(); persistTimesSoon([targetKey]); toast('복사했습니다'); }
  catch (e) { S.undo.pop(); toast(errMsg(e)); }
}
async function deleteItem(id) {
  const it = S.b.items.find(x => x.id === id);
  if (!await ask(`"${it.title}" 일정을 삭제할까요?\n(실행 취소 ↶ 로 되돌릴 수 있습니다)`, '삭제', true)) return;
  pushUndo('삭제');
  try { S.lastOwnWrite = Date.now(); await S.store.deleteItem(id, S.b.trip.id); S.b.items = S.b.items.filter(x => x.id !== id); const key = it.day_id || 'none'; dayItems(key).forEach((x, i) => { x.sort_order = i + 1; }); render(); ensureRoutes(); persistTimesSoon([key]); }
  catch (e) { S.undo.pop(); toast(errMsg(e)); }
}
function dayPicker(title, cb, excludeKey) {
  modal({ title, body: `<div class="list-act">${S.b.days.filter(d => d.id !== excludeKey).map(d => `<button data-k="${d.id}"><span class="ic">📅</span>${dayTitle(d)} · ${dateLabel(d.day_date)} <small style="color:var(--sub)">(${dayItems(d.id).length}개)</small></button>`).join('')}
    ${excludeKey !== 'none' ? '<button data-k="none"><span class="ic">🗂️</span>날짜 미정(보관함)</button>' : ''}</div>`,
    onMount: (el, m) => el.querySelectorAll('[data-k]').forEach(b => b.onclick = () => { m.close(); cb(b.dataset.k); }) });
}
function itemActions(id) {
  const it = S.b.items.find(x => x.id === id); if (!it) return;
  const ed = canEdit(), key = it.day_id || 'none', list = dayItems(key), idx = list.findIndex(x => x.id === id);
  const next = list.slice(idx + 1).find(hasLoc);
  modal({ title: it.title, body: `<div class="list-act">
    <button data-a="detail"><span class="ic">${ed ? '✏️' : '📄'}</span>${ed ? '상세 보기·수정' : '상세 보기'}</button>
    ${ed ? `<button data-a="up" ${idx === 0 ? 'disabled' : ''}><span class="ic">▲</span>위로 이동</button>
    <button data-a="down" ${idx === list.length - 1 ? 'disabled' : ''}><span class="ic">▼</span>아래로 이동</button>
    <button data-a="pos"><span class="ic">#</span>특정 순서로 이동 (지금 ${idx + 1}번)</button>
    <button data-a="mv"><span class="ic">📅</span>다른 날로 이동</button>
    <button data-a="cp"><span class="ic">📄</span>다른 날로 복사</button>` : ''}
    ${hasLoc(it) ? `<a class="btn ghost sm" style="margin:8px 0;width:100%" target="_blank" rel="noopener" href="${esc(destLink(it.latitude, it.longitude, it.transport_mode))}">🧭 여기로 길찾기 (Google 지도)</a>` : ''}
    ${next ? `<a class="btn ghost sm" style="margin:0 0 8px;width:100%" target="_blank" rel="noopener" href="${esc(gmapsDirLinks([{ lat: +it.latitude, lng: +it.longitude }, { lat: +next.latitude, lng: +next.longitude }], next.transport_mode)[0] || '#')}">➡️ 다음 장소(${esc(next.title)})로 길찾기</a>` : ''}
    ${ed ? '<button data-a="del" style="color:var(--bad)"><span class="ic">🗑️</span>삭제</button>' : ''}</div>`,
    onMount: (el, m) => {
      const on = (a, fn) => el.querySelector(`[data-a=${a}]`)?.addEventListener('click', () => { m.close(); fn(); });
      on('detail', () => itemForm(it)); on('up', () => moveBy(id, -1)); on('down', () => moveBy(id, 1));
      on('pos', () => { const p = parseInt(prompt(`몇 번째로 옮길까요? (1~${list.length})`, String(idx + 1))); if (p >= 1 && p <= list.length) moveTo(id, p); });
      on('mv', () => dayPicker('어느 날로 옮길까요?', k => moveToDay(id, k), key));
      on('cp', () => dayPicker('어느 날로 복사할까요?', k => copyToDay(id, k)));
      on('del', () => deleteItem(id));
    } });
}
function legSheet(id) {
  const it = S.b.items.find(x => x.id === id); const key = it.day_id || 'none';
  const list = dayItems(key), idx = list.findIndex(x => x.id === id);
  const prev = list.slice(0, idx).reverse().find(hasLoc); if (!prev) return;
  const s = segOf(it, prev), est = estimateLeg(prev, it, it.transport_mode);
  const ed = canEdit();
  modal({ title: `${prev.title} → ${it.title}`, body: `
    <p class="note">직선거리 ${fmtDist(s?.straight_meters ?? est.straight)} · ${s?.status === 'ok' ? `실제 경로 ${fmtDist(s.distance_meters)}, ${fmtDur((s.duration_seconds || 0) / 60)}` : s?.status === 'unverified' ? `${MODES[it.transport_mode].label}은(는) ${S.geo.label} 경로 계산을 지원하지 않아 미확인입니다.` : '경로를 아직 확인하지 못했습니다.'}
    ${s?.avoidApplied === false ? '<br>⚠ 이 경로 서버가 회피 옵션을 지원하지 않아 일반 경로로 계산했습니다.' : ''}</p>
    ${ed ? `<label class="field"><span>이동수단</span><select id="lm">${modeOptions(it.transport_mode)}</select></label>
    <label class="field"><span>이동시간 직접 입력(분) — 비우면 자동 계산</span><input id="lt" type="number" min="0" max="2880" value="${esc(it.travel_time_manual ?? '')}"></label>` : ''}
    <a class="btn ghost" style="width:100%;margin-top:8px" target="_blank" rel="noopener" href="${esc(gmapsDirLinks([{ lat: +prev.latitude, lng: +prev.longitude }, { lat: +it.latitude, lng: +it.longitude }], it.transport_mode)[0] || '#')}">🧭 Google 지도에서 이 구간 길찾기</a>
    ${s && s.status !== 'ok' && !S.offline ? '<button class="btn soft" style="width:100%;margin-top:8px" data-retry>↻ 경로 다시 계산</button>' : ''}`,
    foot: ed ? '<button class="btn" data-save>저장</button>' : '',
    onMount: (el, m) => {
      el.querySelector('[data-retry]')?.addEventListener('click', () => { S.router.clearFailed(); m.close(); ensureRoutes(); });
      el.querySelector('[data-save]')?.addEventListener('click', async () => {
        const mode = el.querySelector('#lm').value, tv = el.querySelector('#lt').value;
        await saveItem({ ...it, transport_mode: mode, travel_time_manual: tv === '' ? null : Math.max(0, Math.min(2880, parseInt(tv))) }, '이동수단 변경');
        m.close();
      });
    } });
}
function daySettings(d) {
  modal({ title: `${dayTitle(d)} 설정`, body: `<label class="field"><span>이 날의 출발 시간</span><input id="ds" type="time" value="${esc(minToTime(dayStart(d)).slice(0, 5))}"></label>
    <label class="field"><span>이 날의 제목 (예: 요세미티 이동)</span><input id="dt" maxlength="100" value="${esc(d.title || '')}"></label>`,
    foot: '<button class="btn" data-s>저장</button>', onMount: (el, m) => el.querySelector('[data-s]').onclick = async () => {
      try { const up = await S.store.updateDay({ id: d.id, start_time: el.querySelector('#ds').value || null, title: el.querySelector('#dt').value.trim() || null }); Object.assign(d, up); m.close(); render(); persistTimesSoon([d.id]); }
      catch (e) { toast(errMsg(e)); }
    } });
}
function dayDirections() {
  const pts = dayItems(S.dayKey).filter(hasLoc);
  if (pts.length < 2) return toast('장소가 2곳 이상 있어야 합니다');
  const mode = pts[1].transport_mode || 'car';
  const links = gmapsDirLinks(pts.map(i => ({ lat: +i.latitude, lng: +i.longitude })), mode);
  if (links.length === 1) { window.open(links[0], '_blank', 'noopener'); return; }
  modal({ title: '하루 경로 길찾기', body: `<p class="note">Google 지도 링크는 경유지를 9곳까지만 넣을 수 있어 ${links.length}개로 나눴습니다. 차례대로 여세요. 이동수단은 두 번째 장소의 수단(${MODES[mode].label})을 씁니다.</p>
    ${links.map((u, i) => `<a class="btn ghost" style="width:100%;margin:6px 0" target="_blank" rel="noopener" href="${esc(u)}">🧭 경로 ${i + 1} / ${links.length}</a>`).join('')}` });
}

// 주소만 있고 좌표가 없는 일정(기존 앱에서 가져온 것 등)에 위치 넣기
async function geocodeDay(dayId) {
  const list = dayItems(dayId).filter(i => !hasLoc(i) && i.address);
  if (!list.length) return;
  if (S.offline) return toast('오프라인에서는 위치를 찾을 수 없습니다');
  if (!await ask(`주소가 있는 일정 ${list.length}개의 위치를 찾습니다 (약 ${Math.ceil(list.length * 1.2)}초).\n첫 번째 검색 결과를 쓰므로 틀릴 수 있습니다. 끝난 뒤 지도에서 확인하고, 틀리면 일정 ⋯ → 상세 → 위치 바꾸기로 고치세요.`, '위치 찾기')) return;
  pushUndo('주소로 위치 찾기');
  let ok = 0; const fail = [];
  for (const [k, it] of list.entries()) {
    toast(`위치 찾는 중 ${k + 1}/${list.length}: ${it.title}`, 4000);
    try {
      let r = (await S.geo.search(it.address, {}))[0];
      if (!r) r = (await S.geo.search(it.title, { bounds: S.map.bounds?.() }))[0];
      if (!r) { fail.push(it.title); continue; }
      const cur = S.b.items.find(x => x.id === it.id);
      S.lastOwnWrite = Date.now();
      const saved = await S.store.updateItem({ ...cur, trip_id: S.b.trip.id, latitude: r.latitude, longitude: r.longitude });
      Object.assign(cur, saved); markSaved([saved]); ok++;
      renderSoon();
    } catch (e) { fail.push(it.title); if (e.status === 429) break; }
  }
  render(); fitDay(); ensureRoutes(); persistTimesSoon([dayId]);
  modal({ title: '위치 찾기 결과', body: `<p>${ok}개 찾음${fail.length ? `, ${fail.length}개 못 찾음` : ''}.</p>${fail.length ? `<p class="note">못 찾은 일정: ${fail.map(esc).join(', ')}<br>일정 ⋯ → 상세 → "📍 위치 찾기"로 직접 검색하거나, 위치가 필요 없으면 그대로 두세요.</p>` : ''}<p class="note">지도에서 번호 위치가 맞는지 꼭 확인하세요.</p>` });
}

// ---------------------------------------------------------------- 일정 저장
async function saveItem(it, label) {
  const old = S.b.items.find(x => x.id === it.id);
  if (old) pushUndo(label || '수정');
  try {
    S.lastOwnWrite = Date.now();
    let saved;
    if (old) saved = await S.store.updateItem({ ...it, trip_id: S.b.trip.id, version: old.version });
    else saved = await S.store.insertItem({ ...it, trip_id: S.b.trip.id });
    if (old) Object.assign(old, saved); else S.b.items.push(saved);
    markSaved([saved]);
    const key = saved.day_id || 'none';
    render(); ensureRoutes(); persistTimesSoon([key, old ? (old.day_id || 'none') : key]);
    renderOfflineBar();
    if (saved._queued) toast('오프라인이라 이 기기에 먼저 저장했습니다. 연결되면 올립니다');
    return saved;
  } catch (e) {
    if (old) S.undo.pop();
    if (e instanceof ConflictError || e.conflict) {
      const latest = e.latest;
      const ok = await ask('다른 참여자가 이 일정을 먼저 수정했습니다.\n\n[내 내용으로 저장] 을 누르면 내 내용으로 덮어씁니다.\n[취소] 를 누르면 다른 사람의 최신 내용을 불러옵니다(내 수정은 버려짐).', '내 내용으로 저장');
      if (ok && latest) { return saveItemForce({ ...it, version: latest.version }); }
      await reloadTrip(); return null;
    }
    toast('저장 실패: ' + errMsg(e)); return null;
  }
}
async function saveItemForce(it) {
  try { const saved = await S.store.updateItem({ ...it, trip_id: S.b.trip.id }); const old = S.b.items.find(x => x.id === it.id); Object.assign(old, saved); render(); ensureRoutes(); return saved; }
  catch (e) { toast(errMsg(e)); await reloadTrip(); return null; }
}

// ---------------------------------------------------------------- 장소 추가
function addFlow(targetItem = null) {
  const dayKey = S.dayKey === 'all' ? (S.b.days.find(d => !d.out_of_range)?.id || 'none') : S.dayKey;
  let tab = 'search', chip = '';
  const m = modal({ title: targetItem ? '위치 정하기' : '일정 추가', body: `
    <div class="tabs"><button data-t="search" class="on">검색</button><button data-t="map">지도에서</button><button data-t="link">좌표·링크</button>${targetItem ? '' : '<button data-t="free">장소 없이</button>'}</div>
    <div data-p="search"><form id="sf" style="display:flex;gap:6px"><input class="inp" id="sq" placeholder="장소·주소 (한글/영어)" enterkeyhint="search" autocomplete="off" value="${esc(targetItem ? (targetItem.address || targetItem.title) : '')}"><button class="btn" type="submit">검색</button></form>
      <div class="chips">${SEARCH_CHIPS.map(c => `<button class="chip ${c.key === '' ? 'on' : ''}" data-chip="${c.key}">${c.label}</button>`).join('')}</div>
      <p class="note" style="margin:6px 0 0">${S.geo.name === 'osm' ? 'OpenStreetMap 검색: 검색 버튼을 누를 때만 찾습니다(무료 서버 보호). 지도에 보이는 지역 근처를 먼저 찾습니다.' : 'Google 장소 검색'}</p>
      <div class="results" id="sr"></div></div>
    <div data-p="map" class="hidden"><p class="note">아래 버튼을 누른 뒤 지도에서 위치를 누르세요.</p><button class="btn" style="width:100%" id="pickb">📍 지도에서 고르기</button></div>
    <div data-p="link" class="hidden"><label class="field"><span>위도, 경도 또는 지도 공유 링크</span><textarea id="lk" placeholder="37.7955, -122.3937&#10;또는 https://www.google.com/maps/place/...@37.79,-122.39,17z"></textarea></label>
      <p class="note">Google 지도의 "공유" 짧은 링크(maps.app.goo.gl)는 브라우저에서 풀 수 없습니다. 브라우저에서 링크를 연 뒤 주소창의 긴 주소를 복사하거나, 장소를 길게 눌러 나오는 좌표를 붙여 넣으세요.</p>
      <button class="btn" style="width:100%" id="lkb">이 위치로</button></div>
    <div data-p="free" class="hidden"><p class="note">호텔 휴식, 자유시간, 이동 준비처럼 장소 없는 일정입니다. 지도 경로 계산에서 빠집니다.</p>
      <div class="chips">${['호텔 휴식', '자유시간', '이동 준비', '체크아웃', '점심 (미정)'].map(x => `<button class="chip" data-free="${x}">${x}</button>`).join('')}</div>
      <button class="btn" style="width:100%;margin-top:10px" id="freeb">직접 입력</button></div>`,
    onMount: (el, mm) => {
      el.querySelectorAll('[data-t]').forEach(b => b.onclick = () => { tab = b.dataset.t; el.querySelectorAll('[data-t]').forEach(x => x.classList.toggle('on', x === b)); el.querySelectorAll('[data-p]').forEach(p => p.classList.toggle('hidden', p.dataset.p !== tab)); });
      const sr = el.querySelector('#sr');
      const doSearch = async () => {
        const q = el.querySelector('#sq').value.trim();
        if (!q && !chip) return;
        if (S.offline) { sr.innerHTML = '<div class="empty">오프라인에서는 검색할 수 없습니다. 좌표·링크로 넣거나 장소 없이 추가하세요.</div>'; return; }
        sr.innerHTML = '<div class="empty">찾는 중…</div>';
        try {
          const rows = await S.geo.search(q, { chip, bounds: S.map.bounds?.() });
          if (!rows.length) { sr.innerHTML = '<div class="empty">결과가 없습니다. 영어 이름이나 도시 이름을 붙여 보세요.</div>'; return; }
          sr.innerHTML = rows.map((r, i) => `<button class="result" data-r="${i}"><b>${esc(r.name)}</b><small>${esc((CATEGORIES[r.category] || CATEGORIES.etc).label)}${r.rating != null ? ' · ★ ' + esc(r.rating) : ''}</small>
            <small>${esc(r.address || '')}</small>${r.opening_hours ? `<small>🕘 ${esc(String(r.opening_hours).slice(0, 120))}</small>` : ''}${r.phone ? `<small>☎ ${esc(r.phone)}</small>` : ''}${r.website ? `<small>🔗 ${esc(r.website.slice(0, 60))}</small>` : ''}</button>`).join('');
          sr.querySelectorAll('[data-r]').forEach(b => b.onclick = () => { mm.close(); placeChosen(rows[+b.dataset.r], dayKey, targetItem); });
        } catch (e) { sr.innerHTML = `<div class="empty">검색 실패: ${esc(errMsg(e))}${e.status === 429 ? '<br>잠시 후 다시 시도하세요(요청이 많음).' : ''}</div>`; }
      };
      el.querySelector('#sf').onsubmit = e => { e.preventDefault(); doSearch(); };
      el.querySelectorAll('[data-chip]').forEach(b => b.onclick = () => { chip = b.dataset.chip; el.querySelectorAll('[data-chip]').forEach(x => x.classList.toggle('on', x === b)); if (chip) doSearch(); });
      el.querySelector('#pickb').onclick = () => { mm.close(); startPick(async pos => { const rv = S.geo.reverse && !S.offline ? await S.geo.reverse(pos.lat, pos.lng) : null; placeChosen({ provider: 'manual', name: rv?.name || '선택한 위치', address: rv?.address || null, latitude: pos.lat, longitude: pos.lng, category: 'sight' }, dayKey, targetItem); }); };
      el.querySelector('#lkb').onclick = async () => {
        const txt = el.querySelector('#lk').value;
        if (isShortMapLink(txt)) return toast('짧은 공유 링크는 풀 수 없습니다. 긴 주소나 좌표를 넣어 주세요');
        const p = parseMapLink(txt); if (!p) return toast('좌표를 찾지 못했습니다. 예: 37.7955, -122.3937');
        mm.close();
        const rv = !p.name && S.geo.reverse && !S.offline ? await S.geo.reverse(p.lat, p.lng) : null;
        placeChosen({ provider: 'link', name: p.name || rv?.name || '링크 위치', address: rv?.address || null, latitude: p.lat, longitude: p.lng, category: 'sight' }, dayKey, targetItem);
      };
      el.querySelectorAll('[data-free]').forEach(b => b.onclick = () => { mm.close(); itemForm(null, { title: b.dataset.free, category: /호텔|체크/.test(b.dataset.free) ? 'hotel' : /점심/.test(b.dataset.free) ? 'food' : /이동/.test(b.dataset.free) ? 'move' : 'rest', duration_minutes: 60, day_id: dayKey === 'none' ? null : dayKey }); });
      el.querySelector('#freeb')?.addEventListener('click', () => { mm.close(); itemForm(null, { title: '', category: 'rest', day_id: dayKey === 'none' ? null : dayKey }); });
      if (targetItem) setTimeout(() => el.querySelector('#sq')?.focus(), 50);
    } });
  return m;
}
function startPick(cb) {
  S.pick = cb; if (S.sheet !== 'low') { S.sheet = 'low'; document.documentElement.style.setProperty('--sheet-top', '72vh'); setTimeout(() => S.map.resize(), 220); }
  document.getElementById('pickbar').innerHTML = '<div class="pick-banner">지도를 눌러 위치를 고르세요 <button id="pickx">취소</button></div>';
  document.getElementById('pickx').onclick = endPick;
}
function endPick() { S.pick = null; const pb = document.getElementById('pickbar'); if (pb) pb.innerHTML = ''; }
function placeChosen(p, dayKey, targetItem) {
  const base = { title: p.name, category: p.category || 'sight', latitude: p.latitude, longitude: p.longitude, address: p.address, _place: p };
  if (p.website && !base.url) base.url = safeUrl(p.website) || null;
  if (targetItem) { itemForm(targetItem, { latitude: p.latitude, longitude: p.longitude, address: p.address || targetItem.address, _place: p }); return; }
  itemForm(null, { ...base, day_id: dayKey === 'none' ? null : dayKey, duration_minutes: p.category === 'food' ? 60 : p.category === 'hotel' ? 30 : 90 });
}

// ---------------------------------------------------------------- 일정 상세 입력
function itemForm(existing, preset = {}) {
  const ed = canEdit();
  const x = { transport_mode: 'car', duration_minutes: 60, reservation_status: 'none', category: 'sight', ...(existing || {}), ...preset };
  const dayKey = x.day_id || 'none';
  const parkOpts = `<option value="">주차 정보 없음</option>${S.b.parking.map(p => opt(p.id, '🅿️ ' + p.name, x.parking_info_id)).join('')}<option value="__new">+ 새 주차장 입력</option>`;
  const dis = ed ? '' : 'disabled';
  const m = modal({ title: existing ? (ed ? '일정 수정' : '일정 보기') : '일정 추가', body: `<form id="itf">
    <label class="field"><span>제목 *</span><input name="title" required maxlength="200" value="${esc(x.title || '')}" ${dis}></label>
    <div class="row2"><label class="field"><span>유형</span><select name="category" ${dis}>${catOptions(x.category)}</select></label>
    <label class="field"><span>날짜</span><select name="day_id" ${dis}>${S.b.days.map(d => opt(d.id, dayTitle(d) + ' ' + dateLabel(d.day_date), dayKey)).join('')}${opt('none', '날짜 미정', dayKey)}</select></label></div>
    <div class="row3"><label class="field"><span>시작</span><input name="start_time" type="time" value="${esc(String(x.start_time || '').slice(0, 5))}" ${dis}></label>
    <label class="field"><span>종료</span><input name="end_time" type="time" value="${esc(String(x.end_time || '').slice(0, 5))}" ${dis}></label>
    <label class="field"><span>체류(분)</span><input name="duration_minutes" type="number" min="0" max="1440" step="5" value="${esc(x.duration_minutes)}" ${dis}></label></div>
    <label class="check"><input type="checkbox" name="is_time_fixed" ${x.is_time_fixed ? 'checked' : ''} ${dis}>시간 고정 (예약 시간 등 · 자동 계산이 바꾸지 않음)</label>
    <label class="check"><input type="checkbox" name="is_order_fixed" ${x.is_order_fixed ? 'checked' : ''} ${dis}>순서 고정 (동선 최적화에서 움직이지 않음)</label>
    <p class="note">시간 고정이 아니면 시작·종료 시간은 앞 일정과 이동시간으로 자동 계산됩니다.</p>
    <div class="sect">위치</div>
    <div class="note" id="locinfo">${hasLoc(x) ? `📍 ${(+x.latitude).toFixed(5)}, ${(+x.longitude).toFixed(5)}` : '위치 없음 (지도·경로에서 제외)'}</div>
    <label class="field"><span>주소</span><input name="address" maxlength="400" value="${esc(x.address || '')}" ${dis}></label>
    ${ed ? `<div style="display:flex;gap:6px"><button type="button" class="btn soft sm" id="setloc">📍 위치 ${hasLoc(x) ? '바꾸기' : '찾기'}</button>${hasLoc(x) ? '<button type="button" class="btn ghost sm" id="clrloc">위치 지우기</button>' : ''}</div>` : ''}
    <div class="row2"><label class="field"><span>여기까지 이동수단</span><select name="transport_mode" ${dis}>${modeOptions(x.transport_mode)}</select></label>
    <label class="field"><span>이동시간 직접(분)</span><input name="travel_time_manual" type="number" min="0" max="2880" value="${esc(x.travel_time_manual ?? '')}" placeholder="자동" ${dis}></label></div>
    <div class="row2"><label class="field"><span>영업 시작</span><input name="open_time" type="time" value="${esc(String(x.open_time || '').slice(0, 5))}" ${dis}></label>
    <label class="field"><span>영업 종료</span><input name="close_time" type="time" value="${esc(String(x.close_time || '').slice(0, 5))}" ${dis}></label></div>
    <div class="sect">예약 · 비용</div>
    <div class="row2"><label class="check"><input type="checkbox" name="reservation_required" ${x.reservation_required ? 'checked' : ''} ${dis}>예약 필요</label>
    <label class="field"><span>예약 상태</span><select name="reservation_status" ${dis}>${Object.entries(RES_STATUS).map(([k, v]) => opt(k, v, x.reservation_status)).join('')}</select></label></div>
    <div class="row3"><label class="field"><span>예상 비용</span><input name="estimated_cost" type="number" min="0" step="0.01" value="${esc(x.estimated_cost ?? '')}" ${dis}></label>
    <label class="field"><span>실제 비용</span><input name="actual_cost" type="number" min="0" step="0.01" value="${esc(x.actual_cost ?? '')}" ${dis}></label>
    <label class="field"><span>통화</span><input name="currency" maxlength="3" value="${esc(x.currency || S.b.trip.currency)}" style="text-transform:uppercase" ${dis}></label></div>
    <label class="field"><span>홈페이지</span><input name="url" type="url" maxlength="500" value="${esc(x.url || '')}" ${dis}></label>
    <label class="field"><span>예약 링크</span><input name="booking_url" type="url" maxlength="500" value="${esc(x.booking_url || '')}" ${dis}></label>
    <p class="note">예약번호·여권번호 같은 민감한 정보는 메모에 적지 마세요(참여자 모두가 봅니다). 예약번호 칸은 2단계 "예약 관리"에서 관리자·편집자만 보이게 제공합니다.</p>
    <div class="sect">주차</div>
    <label class="field"><span>주차장</span><select name="parking_info_id" id="pk" ${dis}>${parkOpts}</select></label>
    ${ed && x.parking_info_id ? '<button type="button" class="btn soft sm" id="pkedit">주차장 정보 수정</button>' : ''}
    <div class="sect">메모</div>
    <label class="field"><textarea name="memo" maxlength="4000" ${dis}>${esc(x.memo || '')}</textarea></label>
    ${safeUrl(x.url) ? `<a href="${esc(safeUrl(x.url))}" target="_blank" rel="noopener">🔗 홈페이지 열기</a> ` : ''}${safeUrl(x.booking_url) ? `<a href="${esc(safeUrl(x.booking_url))}" target="_blank" rel="noopener">🎫 예약 페이지 열기</a>` : ''}
    <p class="note">사진·첨부파일은 2단계에서 비공개 저장소로 추가됩니다.</p>
    ${existing && x.updated_at ? `<p class="note">마지막 수정 ${esc(new Date(x.updated_at).toLocaleString('ko-KR'))} · 버전 ${esc(x.version)}</p>` : ''}
    </form>`, foot: ed ? `<button class="btn ghost" data-close>취소</button><button class="btn" data-save>저장</button>` : '',
    onMount: (el, mm) => {
      let loc = { latitude: x.latitude ?? null, longitude: x.longitude ?? null, _place: x._place || null };
      el.querySelector('#setloc')?.addEventListener('click', () => { const cur = { ...x, ...formData(el.querySelector('#itf')), id: existing?.id }; mm.close(); addFlow(existing ? { ...existing, ...cur } : { ...cur, _new: true }); });
      el.querySelector('#clrloc')?.addEventListener('click', () => { loc = { latitude: null, longitude: null, _place: null }; el.querySelector('#locinfo').textContent = '위치 없음 (저장하면 지도에서 빠짐)'; });
      el.querySelector('#pk')?.addEventListener('change', e => { if (e.target.value === '__new') { parkingSheet(null, p => { const o = document.createElement('option'); o.value = p.id; o.textContent = '🅿️ ' + p.name; e.target.insertBefore(o, e.target.lastElementChild); e.target.value = p.id; }); } });
      el.querySelector('#pkedit')?.addEventListener('click', () => { const p = S.b.parking.find(q => q.id === x.parking_info_id); if (p) parkingSheet(p); });
      el.querySelector('[data-save]')?.addEventListener('click', async () => {
        const f = el.querySelector('#itf'); if (!f.reportValidity()) return;
        const d = formData(f);
        if (d.parking_info_id === '__new') d.parking_info_id = null;
        d.day_id = d.day_id === 'none' ? null : d.day_id;
        d.currency = d.currency ? d.currency.toUpperCase() : null;
        if (d.currency && !/^[A-Z]{3}$/.test(d.currency)) return toast('통화는 영문 3글자');
        for (const k of ['url', 'booking_url']) if (d[k] && !safeUrl(d[k])) return toast('링크는 http(s) 주소만 됩니다');
        if (d.is_time_fixed && !d.start_time) return toast('시간 고정이면 시작 시간을 넣어 주세요');
        // 종료시간은 직접 바꾼 경우에만 체류시간 계산에 사용 (자동 계산된 예전 값 무시)
        const endTouched = d.end_time && d.end_time !== String(x.end_time || '').slice(0, 5);
        if (!endTouched) d.end_time = null;
        if (d.start_time && d.end_time && timeToMin(d.end_time) > timeToMin(d.start_time)) d.duration_minutes = timeToMin(d.end_time) - timeToMin(d.start_time);
        if (d.reservation_required && d.reservation_status === 'none') d.reservation_status = 'todo';
        d.duration_minutes = Math.max(0, Math.min(1440, d.duration_minutes ?? 60));
        d.latitude = loc.latitude; d.longitude = loc.longitude;
        // 검색으로 고른 장소는 places 에도 저장 (장소 식별자 보관)
        if (loc._place && loc.latitude != null && loc._place.provider !== 'manual') {
          try { const pl = await S.store.insertPlace({ trip_id: S.b.trip.id, provider: loc._place.provider === 'link' ? 'link' : loc._place.provider, provider_place_id: loc._place.provider_place_id || null, name: String(loc._place.name || d.title).slice(0, 200), address: loc._place.address || null, latitude: loc.latitude, longitude: loc.longitude, category: loc._place.category || null, phone: loc._place.phone ? String(loc._place.phone).slice(0, 60) : null, website: safeUrl(loc._place.website) || null, rating: loc._place.rating ?? null, opening_hours: loc._place.opening_hours ? String(loc._place.opening_hours).slice(0, 1000) : null }); d.place_id = pl.id; S.b.places.push(pl); }
          catch { /* 오프라인 등: 일정은 좌표로 저장 */ }
        } else if (loc.latitude == null) d.place_id = null;
        const key = d.day_id || 'none';
        const row = existing ? { ...existing, ...d } : { id: uuid(), ...d, sort_order: dayItems(key).length + 1 };
        if (existing && (existing.day_id || null) !== d.day_id) row.sort_order = dayItems(key).length + 1;
        if (!existing) pushUndo('추가');
        const saved = await saveItem(row, existing ? '수정' : '추가');
        if (saved) { mm.close(); if (!existing) { S.sel = saved.id; if (S.dayKey !== key && S.dayKey !== 'all') { S.dayKey = key; render(); } fitDay(); } }
        else if (!existing) S.undo.pop();
      });
    } });
  return m;
}
function parkingSheet(p, onSaved) {
  const ed = canEdit(), x = p || { is_free: false, reservation_required: false, currency: S.b.trip.currency }, dis = ed ? '' : 'disabled';
  modal({ title: p ? '주차장: ' + p.name : '새 주차장', body: `<form id="pf">
    <label class="field"><span>주차장 이름 *</span><input name="name" required maxlength="200" value="${esc(x.name || '')}" ${dis}></label>
    <label class="field"><span>주소</span><input name="address" maxlength="400" value="${esc(x.address || '')}" ${dis}></label>
    <div class="row2"><label class="field"><span>위도</span><input name="latitude" type="number" step="any" min="-90" max="90" value="${esc(x.latitude ?? '')}" ${dis}></label>
    <label class="field"><span>경도</span><input name="longitude" type="number" step="any" min="-180" max="180" value="${esc(x.longitude ?? '')}" ${dis}></label></div>
    ${ed ? '<button type="button" class="btn soft sm" id="pkpick">📍 지도에서 고르기 / 링크 붙여넣기</button>' : ''}
    <div class="row3"><label class="field"><span>시간당</span><input name="hourly_fee" type="number" min="0" step="0.01" value="${esc(x.hourly_fee ?? '')}" ${dis}></label>
    <label class="field"><span>하루 최대</span><input name="daily_max_fee" type="number" min="0" step="0.01" value="${esc(x.daily_max_fee ?? '')}" ${dis}></label>
    <label class="field"><span>통화</span><input name="currency" maxlength="3" value="${esc(x.currency || '')}" ${dis}></label></div>
    <div class="row2"><label class="check"><input type="checkbox" name="is_free" ${x.is_free ? 'checked' : ''} ${dis}>무료 주차</label><label class="check"><input type="checkbox" name="reservation_required" ${x.reservation_required ? 'checked' : ''} ${dis}>예약 필요</label></div>
    <div class="row3"><label class="field"><span>운영시간</span><input name="open_hours" maxlength="200" value="${esc(x.open_hours || '')}" placeholder="24시간" ${dis}></label>
    <label class="field"><span>높이 제한</span><input name="height_limit" maxlength="40" value="${esc(x.height_limit || '')}" placeholder="6'8&quot; / 2.0m" ${dis}></label>
    <label class="field"><span>도보(분)</span><input name="walk_minutes" type="number" min="0" max="600" value="${esc(x.walk_minutes ?? '')}" ${dis}></label></div>
    <label class="field"><span>도난 등 주의사항</span><textarea name="caution" maxlength="1000" placeholder="차 안에 가방·물건을 보이게 두지 않기" ${dis}>${esc(x.caution || '')}</textarea></label>
    <label class="field"><span>메모</span><textarea name="memo" maxlength="1000" ${dis}>${esc(x.memo || '')}</textarea></label>
    ${p && p.latitude != null ? `<a class="btn ghost sm" target="_blank" rel="noopener" href="${esc(destLink(p.latitude, p.longitude, 'car'))}">🧭 주차장으로 길찾기</a>` : ''}
    </form>`, foot: ed ? `${p ? '<button class="btn danger" data-del>삭제</button>' : ''}<button class="btn" data-save>저장</button>` : '',
    onMount: (el, mm) => {
      el.querySelector('#pkpick')?.addEventListener('click', () => {
        const txt = prompt('위도,경도 또는 지도 링크를 붙여 넣으세요.\n비워 두고 확인을 누르면 지도에서 직접 고릅니다.');
        if (txt === null) return;
        const set = pos => { el.querySelector('[name=latitude]').value = pos.lat.toFixed(6); el.querySelector('[name=longitude]').value = pos.lng.toFixed(6); };
        if (txt.trim()) { const r = parseMapLink(txt); if (r) set(r); else toast('좌표를 찾지 못했습니다'); }
        else { const back = el.closest('.modal-back'); back.style.display = 'none'; startPick(pos => { set(pos); back.style.display = ''; }); }
      });
      el.querySelector('[data-del]')?.addEventListener('click', async () => { if (!await ask('이 주차장을 지울까요? 연결된 일정에서는 주차 정보만 빠집니다.', '삭제', true)) return; try { await S.store.deleteParking(p.id); S.b.parking = S.b.parking.filter(q => q.id !== p.id); S.b.items.forEach(i => { if (i.parking_info_id === p.id) i.parking_info_id = null; }); mm.close(); render(); } catch (e) { toast(errMsg(e)); } });
      el.querySelector('[data-save]')?.addEventListener('click', async () => {
        const f = el.querySelector('#pf'); if (!f.reportValidity()) return;
        const d = formData(f); d.currency = d.currency ? d.currency.toUpperCase() : null;
        if (d.currency && !/^[A-Z]{3}$/.test(d.currency)) return toast('통화는 영문 3글자');
        if ((d.latitude == null) !== (d.longitude == null)) return toast('위도와 경도를 함께 넣어 주세요');
        try {
          const saved = await S.store.saveParking({ ...(p || {}), ...d, trip_id: S.b.trip.id });
          if (p) Object.assign(p, saved); else S.b.parking.push(saved);
          mm.close(); render(); onSaved?.(saved);
        } catch (e) { toast(e.conflict ? '다른 사람이 먼저 수정했습니다. 다시 열어 주세요' : errMsg(e)); }
      });
    } });
}

// ---------------------------------------------------------------- 동선 최적화
function optimizeSheet() {
  const d = dayById(S.dayKey); const items = dayItems(d.id);
  if (items.filter(hasLoc).length < 3) return toast('장소가 3곳 이상일 때 최적화할 수 있습니다');
  const lastHotel = items[items.length - 1]?.category === 'hotel';
  modal({ title: `${dayTitle(d)} 동선 최적화`, body: `
    <div class="field"><span>기준</span>${Object.entries(CRITERIA).map(([k, v], i) => `<label class="check"><input type="radio" name="cr" value="${k}" ${i === 0 ? 'checked' : ''}>${v}</label>`).join('')}</div>
    <label class="check"><input type="checkbox" id="fs" checked>첫 일정(출발지) 고정</label>
    <label class="check"><input type="checkbox" id="fe" ${lastHotel ? 'checked' : ''}>마지막 일정(도착지) 고정</label>
    <label class="check"><input type="checkbox" id="rt" checked>예약시간·영업시간 고려 (충돌이 적은 순서 우선)</label>
    <p class="note">🔒 시간 고정, 📌 순서 고정, 장소 없는 일정은 제자리에 두고 그 사이의 장소만 순서를 바꿉니다.</p>
    <button class="btn" style="width:100%" id="go">추천 순서 계산</button><div id="optres"></div>`,
    onMount: (el, mm) => {
      el.querySelector('#go').onclick = () => {
        const criterion = el.querySelector('[name=cr]:checked').value;
        const legCost = (a, b, mode) => S.router.legCost(a, b, mode || 'car', routeOpt(), (x, y, m) => { const e = estimateLeg(x, y, m); return { dist: e.dist, min: e.min }; });
        const conflicts = seq => { const r = computeDay(seq, (it, prev) => { const c = legCost(prev, it, it.transport_mode); return { status: 'ok', distance_meters: c.dist, duration_seconds: c.min * 60 }; }, dayStart(d)); return r.rows.reduce((n, row) => n + row.warnings.filter(w => ['reservation', 'closed', 'overlap', 'travel'].includes(w.type)).length, 0); };
        const res = optimizeDay(items, { criterion, fixStart: el.querySelector('#fs').checked, fixEnd: el.querySelector('#fe').checked, respectTime: el.querySelector('#rt').checked }, legCost, conflicts);
        const byId = new Map(items.map(i => [i.id, i]));
        const real = res.after.realLegs, legs = res.after.legs;
        const row = (label, a, b, f) => { const diff = a - b; return `<tr><td>${label}</td><td>${f(a)}</td><td>${f(b)}</td><td class="${diff > 0.5 ? 'good' : ''}">${diff > 0.5 ? '−' + f(diff) : diff < -0.5 ? '+' + f(-diff) : '같음'}</td></tr>`; };
        el.querySelector('#optres').innerHTML = `<div class="sect">결과 ${res.method === 'exact' ? '(모든 순서 비교 · 최적)' : '(근사 최적화)'}</div>
          ${res.movable < 2 ? '<p class="note">움직일 수 있는 장소가 2곳 미만이라 바꿀 것이 없습니다.</p>' : ''}
          <table class="cmp"><tr><th></th><th>지금</th><th>추천</th><th>절약</th></tr>
          ${row('이동거리', res.before.dist, res.after.dist, fmtDist)}${row('이동시간', res.before.min, res.after.min, fmtDur)}
          <tr><td>시간 충돌</td><td>${res.conflictsBefore}건</td><td>${res.conflictsAfter}건</td><td>${res.conflictsAfter > res.conflictsBefore ? '⚠ 늘어남' : ''}</td></tr></table>
          <ol class="olist">${res.ids.map(id => { const it = byId.get(id); return `<li>${esc(it.title)} ${it.is_time_fixed ? '🔒' : ''}${it.is_order_fixed ? '📌' : ''}${!hasLoc(it) ? ' (장소 없음)' : ''}</li>`; }).join('')}</ol>
          <p class="note">비교 기준: ${legs ? `${legs}구간 중 ${real}구간은 저장된 실제 경로, 나머지는 직선거리×보정값으로 추정` : '-'}. 추천을 계산할 때는 지도 API를 부르지 않고, 적용한 뒤 새로 생긴 구간만 실제 경로를 계산합니다.
          ${res.method === 'exact' ? '한 구간에 7곳 이하라 가능한 순서를 모두 비교했습니다.' : '장소가 많아 "가까운 곳 먼저(Nearest Neighbor)" 뒤 "2-opt 개선"으로 찾은 근사 결과입니다. 가장 좋은 답이 아닐 수 있습니다.'}
          영업시간·예약시간은 입력한 값만 확인합니다.</p>
          <div style="display:flex;gap:8px"><button class="btn ghost" style="flex:1" data-close>그대로 두기</button><button class="btn" style="flex:1" id="apply" ${res.changed ? '' : 'disabled'}>${res.changed ? '이 순서 적용' : '이미 최적'}</button></div>`;
        el.querySelector('#apply')?.addEventListener('click', () => { mm.close(); applyOrder(d.id, res.ids, '동선 최적화'); toast('적용했습니다. ↶ 로 되돌릴 수 있습니다'); });
      };
    } });
}

// ---------------------------------------------------------------- 공유
async function shareSheet() {
  const admin = isAdmin(), local = S.store.mode === 'local';
  const roleName = { admin: '관리자', editor: '편집자', viewer: '열람자' };
  const m = modal({ title: '여행 공유', body: `
    ${local ? '<div class="mode-note">기기 저장 모드에서는 공유할 수 없습니다. 배포 안내의 "Supabase 연결"을 마치면 초대코드로 가족을 초대할 수 있습니다. 지금은 ⋯ → JSON 내보내기로 파일을 보낼 수 있습니다.</div>' : ''}
    <div class="sect" style="border:0;margin-top:0">참여자</div><div id="mem">${S.b.members.map(x => `<div class="member"><span class="nm">${esc(x.display_name)}${x.user_id === S.b.me ? ' (나)' : ''}</span>
      ${admin && !local && x.user_id !== S.b.me ? `<select data-role="${x.user_id}" class="inp" style="width:auto;min-height:36px">${['admin', 'editor', 'viewer'].map(r => opt(r, roleName[r], x.role)).join('')}</select><button class="btn danger sm" data-kick="${x.user_id}">내보내기</button>` : `<span class="badge">${roleName[x.role]}</span>`}</div>`).join('')}</div>
    <p class="note">관리자: 여행 정보·참여자 관리 / 편집자: 일정 추가·수정 / 열람자: 보기만</p>
    ${admin && !local ? `<div class="sect">초대하기</div><div style="display:flex;gap:6px"><select id="ir" class="inp">${opt('editor', '편집자로 초대')}${opt('viewer', '열람자로 초대')}${opt('admin', '관리자로 초대')}</select><button class="btn" id="mk">코드 만들기</button></div>
      <div id="inv"></div><div id="invs"></div><p class="note">초대코드는 7일 동안, 최대 10명까지 쓸 수 있습니다. 가족 단톡방처럼 믿을 수 있는 곳에만 보내세요.</p>` : ''}
    ${!local && !admin ? '<button class="btn ghost" id="leave" style="width:100%;margin-top:12px">이 여행에서 나가기</button>' : ''}`,
    onMount: async (el, mm) => {
      el.querySelectorAll('[data-role]').forEach(s => s.onchange = async () => { try { await S.store.setMemberRole(S.b.trip.id, s.dataset.role, s.value); toast('권한을 바꿨습니다'); } catch (e) { toast(errMsg(e)); mm.close(); } });
      el.querySelectorAll('[data-kick]').forEach(b => b.onclick = async () => { if (!await ask('이 참여자를 내보낼까요?', '내보내기', true)) return; try { await S.store.removeMember(S.b.trip.id, b.dataset.kick); mm.close(); reloadTrip(); } catch (e) { toast(errMsg(e)); } });
      el.querySelector('#leave')?.addEventListener('click', async () => { if (!await ask('이 여행에서 나갈까요? 다시 들어오려면 새 초대코드가 필요합니다.', '나가기', true)) return; try { await S.store.removeMember(S.b.trip.id, S.b.me); location.hash = ''; } catch (e) { toast(errMsg(e)); } });
      const showInvites = async () => {
        if (!el.querySelector('#invs')) return;
        try { const list = await S.store.listInvites(S.b.trip.id); el.querySelector('#invs').innerHTML = list.length ? '<div class="sect">사용 중인 코드</div>' + list.map(i => `<div class="member"><span class="nm"><b>${esc(i.code)}</b> · ${roleName[i.role]} · ${i.use_count}/${i.max_uses}명 · ${esc(i.expires_at.slice(0, 10))}까지</span><button class="btn ghost sm" data-rv="${i.id}">중지</button></div>`).join('') : '';
          el.querySelectorAll('[data-rv]').forEach(b => b.onclick = async () => { await S.store.revokeInvite(b.dataset.rv); showInvites(); }); } catch { /* 무시 */ }
      };
      showInvites();
      el.querySelector('#mk')?.addEventListener('click', async () => {
        try {
          const code = await S.store.createInvite(S.b.trip.id, el.querySelector('#ir').value);
          const link = location.origin + location.pathname + '?join=' + code;
          el.querySelector('#inv').innerHTML = `<div class="code-box" style="margin-top:10px">${esc(code)}</div><div style="display:flex;gap:6px;margin-top:8px"><button class="btn soft sm" style="flex:1" id="cp">링크 복사</button>${navigator.share ? '<button class="btn sm" style="flex:1" id="sh">보내기</button>' : ''}</div>`;
          el.querySelector('#cp').onclick = async () => { try { await navigator.clipboard.writeText(link); toast('복사했습니다'); } catch { prompt('복사하세요', link); } };
          el.querySelector('#sh')?.addEventListener('click', () => navigator.share({ title: S.b.trip.title, text: `"${S.b.trip.title}" 여행 일정에 초대합니다. 초대코드: ${code}`, url: link }).catch(() => {}));
          showInvites();
        } catch (e) { toast(errMsg(e)); }
      });
    } });
  return m;
}

// ---------------------------------------------------------------- 더보기: 내보내기 · 가져오기 · 인쇄 · 이력
function moreMenu() {
  modal({ title: '더보기', body: `<div class="list-act">
    <button data-a="exp"><span class="ic">💾</span>JSON 백업 내려받기 (이 여행 전체)</button>
    ${canEdit() ? '<button data-a="imp"><span class="ic">📥</span>JSON 일정 가져오기 (이 여행에 추가)</button>' : ''}
    <button data-a="printd"><span class="ic">🖨️</span>${S.dayKey === 'all' || S.dayKey === 'none' ? '전체 일정 인쇄 / PDF 저장' : '이 날 인쇄 / PDF 저장'}</button>
    <button data-a="printa"><span class="ic">📚</span>전체 일정 인쇄 / PDF 저장</button>
    <button data-a="sample"><span class="ic">📄</span>표준 JSON 형식·샘플 파일 받기 (다른 AI용)</button>
    <button data-a="log"><span class="ic">🕘</span>수정 이력</button>
    <button data-a="info"><span class="ic">🗺️</span>지도 서비스 안내</button></div>`,
    onMount: (el, m) => {
      const on = (a, fn) => el.querySelector(`[data-a=${a}]`)?.addEventListener('click', () => { m.close(); fn(); });
      on('exp', () => download(fileName(S.b.trip.title) + '.json', JSON.stringify(exportTrip(S.b), null, 2)));
      on('imp', () => importFlow(S.b));
      on('printd', () => printDays(S.dayKey === 'all' || S.dayKey === 'none' ? S.b.days.map(d => d.id) : [S.dayKey]));
      on('printa', () => printDays(S.b.days.map(d => d.id)));
      on('sample', () => modal({ title: '표준 JSON 형식', body: `<p class="note">다른 AI가 만든 일정을 넣을 때 쓰는 형식(trip-planner-v1)입니다. 기존 가족여행 앱의 백업 파일도 가져올 수 있습니다.</p><a class="btn ghost" style="width:100%;margin:6px 0" href="sample/sample-trip.json" download>📄 샘플 파일 받기</a><a class="btn ghost" style="width:100%;margin:6px 0" href="sample/README.md" target="_blank" rel="noopener">📘 형식 설명 보기</a>` }));
      on('log', showLogs); on('info', mapInfo);
    } });
}
async function showLogs() {
  const m = modal({ title: '수정 이력', body: '<div id="lg" class="empty">불러오는 중…</div>' });
  try {
    const logs = await S.store.listLogs(S.b.trip.id);
    const names = { itinerary_items: '일정', trips: '여행 정보', trip_members: '참여자', parking_info: '주차장', bookings: '예약', checklists: '체크리스트', expenses: '경비' };
    const act = { insert: '추가', update: '수정', delete: '삭제' };
    m.el.querySelector('#lg').outerHTML = logs.length ? logs.map(l => `<div class="log"><b>${esc(l.actor_name || '')}</b> · ${esc(names[l.table_name] || l.table_name)} ${act[l.action]} · ${esc(l.summary || '')}<br><small>${esc(new Date(l.happened_at).toLocaleString('ko-KR'))}${l.changed_fields?.length ? ' · 바뀐 칸: ' + esc(l.changed_fields.join(', ')) : ''}</small></div>`).join('') : '<div class="empty">이력이 없습니다</div>';
  } catch (e) { m.el.querySelector('#lg').textContent = errMsg(e); }
}
function printDays(dayIds) {
  const t = S.b.trip;
  const html = `<h1>${esc(t.title)}</h1><div>${esc(t.start_date)} ~ ${esc(t.end_date)} · ${esc([t.city, t.country].filter(Boolean).join(', '))}</div>` + dayIds.map((id, k) => {
    const d = dayById(id); const items = dayItems(id); const r = calc(id);
    return `<h2 class="${k && dayIds.length > 1 ? '' : ''}">${dayTitle(d)} · ${esc(d.day_date)} (${dateLabel(d.day_date).split('/')[1]})${d.title ? ' · ' + esc(d.title) : ''}</h2>
      <div>장소 ${r.totals.places}곳 · 이동 ${fmtDist(r.totals.distance)}${r.totals.distanceComplete ? '' : '+(미확인 포함)'} · ${fmtDur(r.totals.travel)}</div>
      <table><tr><th>#</th><th>시간</th><th>일정</th><th>이동</th><th>예약·주차·메모</th></tr>${items.map((it, i) => { const row = r.rows[i]; const p = S.b.parking.find(x => x.id === it.parking_info_id);
        return `<tr><td>${row.number}</td><td>${minToTime(row.start)}–${minToTime(row.end)}${it.is_time_fixed ? ' 🔒' : ''}</td><td><b>${esc(it.title)}</b><br>${esc(it.address || '')}</td>
        <td>${row.leg ? `${MODES[row.leg.mode].label} ${row.leg.distKnown ? fmtDist(row.leg.dist) : '직선 ' + fmtDist(row.leg.straight)} · ${fmtDur(row.leg.min)}${row.leg.timeKnown ? '' : '(추정)'}` : ''}</td>
        <td>${it.reservation_required ? esc(RES_STATUS[it.reservation_status]) + '<br>' : ''}${p ? '주차: ' + esc(p.name) + '<br>' : ''}${esc(it.memo || '')}${row.warnings.map(w => '<br>⚠ ' + esc(w.text)).join('')}</td></tr>`; }).join('')}</table>`;
  }).join('');
  document.getElementById('print').innerHTML = html;
  setTimeout(() => window.print(), 50);
}
function importFlow(bundle) {
  const inp = document.createElement('input'); inp.type = 'file'; inp.accept = 'application/json,.json';
  inp.onchange = async () => {
    const f = inp.files[0]; if (!f) return;
    if (f.size > 5 * 1024 * 1024) return toast('5MB 이하 파일만 가져올 수 있습니다');
    let json; try { json = JSON.parse(await f.text()); } catch { return toast('JSON 형식이 아닙니다'); }
    const v = validateImport(json);
    const plan = bundle && v.ok ? planImport(v, bundle) : null;
    let dupMode = 'skip';
    modal({ title: '가져오기 미리보기', wide: true, body: `
      ${v.note ? `<div class="mode-note">${esc(v.note)}</div>` : ''}
      ${v.errors.length ? `<div class="errs"><b>오류 ${v.errors.length}건 — 고친 뒤 다시 시도하세요</b><ul>${v.errors.map(e => `<li>${esc(e)}</li>`).join('')}</ul></div>` : ''}
      <p><b>${esc(v.trip.title)}</b> · ${esc(v.trip.start_date || '?')} ~ ${esc(v.trip.end_date || '?')} · 일정 ${v.total}개</p>
      ${v.warnings.length ? `<div class="warns-list"><b>확인할 점 ${v.warnings.length}건</b><br>${v.warnings.map(esc).join('<br>')}</div>` : ''}
      ${plan ? `<p>새 일정 <b>${plan.newCount}</b>개 · 이미 있는 일정(같은 날짜·같은 제목) <b>${plan.dupCount}</b>개${plan.outsideCount ? ` · 여행 기간 밖 ${plan.outsideCount}개(날짜 미정으로 넣음)` : ''}</p>
        ${plan.dupCount ? `<div class="field"><span>이미 있는 일정은</span><label class="check"><input type="radio" name="dm" value="skip" checked>건너뛰기 (기존 그대로)</label><label class="check"><input type="radio" name="dm" value="merge">합치기 (기존의 빈 칸만 채움)</label><label class="check"><input type="radio" name="dm" value="overwrite">덮어쓰기 (가져온 내용으로 바꿈)</label></div>` : ''}` : ''}
      <table class="preview-tbl">${v.days.map(d => `<tr><td colspan="3"><b>${esc(d.date)}</b> ${esc(d.title || '')}</td></tr>` + d.items.slice(0, 30).map(it => `<tr><td>${esc(it.start_time || '')}</td><td>${esc(it.title)}</td><td>${hasLoc(it) ? '📍' : '위치 없음'}</td></tr>`).join('')).join('')}</table>
      <p class="note">가져오기는 기존 일정을 지우지 않습니다. 잘못 가져오면 ↶ 실행 취소하거나 일정을 지우세요.</p>`,
      foot: v.ok ? `<button class="btn ghost" data-close>취소</button><button class="btn" data-go>${bundle ? '이 여행에 가져오기' : '새 여행으로 만들기'}</button>` : '<button class="btn ghost" data-close>닫기</button>',
      onMount: (el, mm) => {
        el.querySelectorAll('[name=dm]').forEach(r => r.onchange = () => { dupMode = r.value; });
        el.querySelector('[data-go]')?.addEventListener('click', async e => {
          e.target.disabled = true;
          try {
            if (!bundle) { const id = await S.store.createTrip(v.trip); const b = await S.store.loadTrip(id); await runImport(v, b, 'skip'); mm.close(); toast('새 여행을 만들었습니다'); location.hash = '#/trip/' + id; }
            else { pushUndo('가져오기'); const n = await runImport(v, S.b, dupMode); mm.close(); toast(`${n}개를 가져왔습니다`); await reloadTrip(); }
          } catch (err) { toast('가져오기 실패: ' + errMsg(err)); e.target.disabled = false; }
        });
      } });
  };
  inp.click();
}
async function runImport(v, b, dupMode) {
  const plan = planImport(v, b); let n = 0;
  for (const d of v.days) {
    const day = b.days.find(x => x.day_date === d.date);
    if (day && d.title && !day.title) { try { Object.assign(day, await S.store.updateDay({ id: day.id, title: d.title, start_time: day.start_time || null })); } catch { /* 제목은 선택 */ } }
  }
  const parkingMap = new Map();
  const counters = new Map();
  for (const r of plan.rows) {
    const key = r.day?.id || 'none';
    const base = counters.get(key) ?? b.items.filter(i => (i.day_id || 'none') === key).length;
    const { parking, ...it } = r.it;
    if (parking && !(r.dup && dupMode === 'skip')) {
      const pk = parking.name + '|' + parking.latitude + '|' + parking.longitude;
      if (!parkingMap.has(pk)) { const saved = await S.store.saveParking({ ...parking, trip_id: b.trip.id }); parkingMap.set(pk, saved.id); b.parking.push(saved); }
      it.parking_info_id = parkingMap.get(pk);
    }
    if (r.dup) {
      if (dupMode === 'skip') continue;
      const merged = mergeItem(r.dup, it, dupMode);
      await S.store.updateItem({ ...merged, trip_id: b.trip.id, version: r.dup.version }); n++;
    } else {
      counters.set(key, base + 1);
      await S.store.insertItem({ ...it, id: uuid(), trip_id: b.trip.id, day_id: r.day?.id || null, sort_order: base + 1 }); n++;
    }
  }
  return n;
}

boot();
// 테스트용 (자동 테스트에서 상태 확인)
window.__tp = S;
void isDate;
