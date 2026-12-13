# 브라우저 자동 테스트 (기기 저장 모드, 외부 지도 서버는 가짜 응답으로 대체)
# 실행: python3 tests/browser_test.py  (프로젝트 폴더에서)
import json, math, os, sys, threading, http.server, functools, base64, re
from playwright.sync_api import sync_playwright, expect

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT = os.environ.get('SHOT_DIR', os.path.join(ROOT, 'tests', 'shots'))
os.makedirs(OUT, exist_ok=True)
PNG = base64.b64decode('iVBORw0KGgoAAAANSUhEUgAAAQAAAAEACAIAAADTED8xAAACwElEQVR4nO3TMQ0AIADAMMC/SsKBDGRwrFWwZ3PfM6Bq/Q6AnwxAmgFIMwBpBiDNAKQZgDQDkGYA0gxAmgFIMwBpBiDNAKQZgDQDkGYA0gxAmgFIMwBpBiDNAKQZgDQDkGYA0gxAmgFIMwBpBiDNAKQZgDQDkGYA0gxAmgFIMwBpBiDNAKQZgDQDkGYA0gxAmgFIMwBpBiDNAKQZgDQDkGYA0gxAmgFIMwBpBiDNAKQZgDQDkGYA0gxAmgFIMwBpBiDNAKQZgDQDkGYA0gxAmgFIMwBpBiDNAKQZgDQDkGYA0gxAmgFIMwBpBiDNAKQZgDQDkGYA0gxAmgFIMwBpBiDNAKQZgDQDkGYA0gxAmgFIMwBpBiDNAKQZgDQDkGYA0gxAmgFIMwBpBiDNAKQZgDQDkGYA0gxAmgFIMwBpBiDNAKQZgDQDkGYA0gxAmgFIMwBpBiDNAKQZgDQDkGYA0gxAmgFIMwBpBiDNAKQZgDQDkGYA0gxAmgFIMwBpBiDNAKQZgDQDkGYA0gxAmgFIMwBpBiDNAKQZgDQDkGYA0gxAmgFIMwBpBiDNAKQZgDQDkGYA0gxAmgFIMwBpBiDNAKQZgDQDkGYA0gxAmgFIMwBpBiDNAKQZgDQDkGYA0gxAmgFIMwBpBiDNAKQZgDQDkGYA0gxAmgFIMwBpBiDNAKQZgDQDkGYA0gxAmgFIMwBpBiDNAKQZgDQDkGYA0gxAmgFIMwBpBiDNAKQZgDQDkGYA0gxAmgFIMwBpBiDNAKQZgDQDkGYA0gxAmgFIMwBpBiDNAKQZgDQDkGYA0gxAmgFIMwBpBiDNAKQZgDQDkGYA0gxAmgFIMwBpBiDNAKQZgDQDkGYA0gxAmgFIMwBpBiDNAKQZgDQDkGYA0gxAmgFIMwBpBiDNAKQZgDQDkGYA0gxAmgFIMwBpBiDNAKQZgLQHT6EErmGw+eUAAAAASUVORK5CYII=')
PLACES = {
  'ferry': ('Ferry Building Marketplace', 37.7955, -122.3937, 'marketplace', 'amenity'),
  'sfmoma': ('San Francisco Museum of Modern Art', 37.7857, -122.4011, 'museum', 'tourism'),
  'union': ('Union Square', 37.7880, -122.4075, 'attraction', 'tourism'),
  'pier': ('Pier 39', 37.8087, -122.4098, 'attraction', 'tourism'),
  'burger': ('Super Duper Burgers', 37.7869, -122.4058, 'fast_food', 'amenity'),
}
def enc(points):
    out=''; pl=pg=0
    def e(v):
        v = ~(v<<1) if v<0 else v<<1; s=''
        while v>=0x20: s+=chr((0x20|(v&0x1f))+63); v>>=5
        return s+chr(v+63)
    for la,lo in points:
        a=round(la*1e5); b=round(lo*1e5); out+=e(a-pl)+e(b-pg); pl,pg=a,b
    return out
def hav(a,b,c,d):
    R=6371008.8; r=math.radians; x=math.sin(r(c-a)/2)**2+math.cos(r(a))*math.cos(r(c))*math.sin(r(d-b)/2)**2
    return 2*R*math.asin(math.sqrt(x))
calls={'nominatim':0,'osrm':0}
def handle(route):
    u=route.request.url
    if 'tile.openstreetmap.org' in u: return route.fulfill(status=200, body=PNG, content_type='image/png')
    if 'nominatim' in u:
        calls['nominatim']+=1
        q=re.search(r'[?&]q=([^&]*)',u); q=(q.group(1) if q else '').lower()
        res=[]
        for k,(n,la,lo,t,c) in PLACES.items():
            if k in q: res.append({'name':n,'display_name':n+', San Francisco, CA, USA','lat':str(la),'lon':str(lo),'type':t,'category':c,'osm_type':'way','osm_id':hash(k)%100000,'extratags':{'website':'https://example.com/'+k,'opening_hours':'Mo-Su 10:00-18:00'},'namedetails':{}})
        if '/reverse' in u: return route.fulfill(status=200, body=json.dumps({'name':'Picked Spot','display_name':'Picked Spot, SF'}), content_type='application/json', headers={'access-control-allow-origin':'*'})
        return route.fulfill(status=200, body=json.dumps(res), content_type='application/json', headers={'access-control-allow-origin':'*'})
    if 'routing.openstreetmap.de' in u:
        calls['osrm']+=1
        m=re.search(r'/routed-(\w+)/route/v1/driving/([-\d.]+),([-\d.]+);([-\d.]+),([-\d.]+)',u)
        prof,lo1,la1,lo2,la2=m.group(1),*map(float,m.groups()[1:])
        d=hav(la1,lo1,la2,lo2)*1.3; v={'car':10,'foot':1.3,'bike':4}[prof]
        body={'code':'Ok','routes':[{'distance':d,'duration':d/v,'geometry':enc([(la1,lo1),((la1+la2)/2+0.001,(lo1+lo2)/2),(la2,lo2)])}]}
        return route.fulfill(status=200, body=json.dumps(body), content_type='application/json', headers={'access-control-allow-origin':'*'})
    if u.startswith('http://127.0.0.1'): return route.continue_()
    return route.fulfill(status=404, body='')

class Q(http.server.SimpleHTTPRequestHandler):
    def log_message(self,*a): pass
srv=http.server.ThreadingHTTPServer(('127.0.0.1',0), functools.partial(Q, directory=ROOT))
threading.Thread(target=srv.serve_forever, daemon=True).start()
BASE=f'http://127.0.0.1:{srv.server_port}/'
errors=[]; passed=[]
def ok(name): passed.append(name); print('ok -', name)

with sync_playwright() as p:
    b=p.chromium.launch(executable_path=os.environ.get('CHROME_PATH','/usr/bin/google-chrome'), args=['--no-sandbox'])
    ctx=b.new_context(viewport={'width':412,'height':915}, device_scale_factor=2, is_mobile=True, has_touch=True, locale='ko-KR', service_workers='block', bypass_csp=True)
    ctx.route('**/*', handle)
    pg=ctx.new_page()
    pg.on('pageerror', lambda e: errors.append(str(e)))
    pg.on('console', lambda m: errors.append(m.text) if m.type=='error' and 'favicon' not in m.text else None)
    pg.goto(BASE); pg.wait_for_selector('text=내 여행')
    ok('목록 화면 열림 (기기 저장 모드)')
    pg.screenshot(path=f'{OUT}/0-빈목록.png')
    # 새 여행
    pg.click('[data-act=new]')
    pg.fill('[name=title]','테스트 샌프란시스코 여행'); pg.fill('[name=start_date]','2027-05-01'); pg.fill('[name=end_date]','2027-05-04')
    pg.fill('[name=city]','San Francisco')
    pg.click('[data-save]')
    pg.wait_for_selector('#days .day-tab')
    tabs=pg.locator('#days .day-tab').all_inner_texts()
    assert any('Day 4' in t for t in tabs) and not any('Day 5' in t for t in tabs), tabs
    ok('기간 입력 → Day 1~4 자동 생성')
    # 장소 4곳 추가 (검색)
    def add(q, idx=0, edit=None):
        pg.click('#fab'); pg.fill('#sq', q); pg.click('#sf button[type=submit]')
        pg.wait_for_selector('[data-r]'); pg.locator('[data-r]').nth(idx).click()
        pg.wait_for_selector('#itf')
        if edit: edit()
        pg.click('[data-save]'); pg.wait_for_selector('#itf', state='detached')
    add('union')
    add('sfmoma', edit=lambda: (pg.select_option('[name=transport_mode]','walk')))
    add('ferry')
    add('pier')
    pg.wait_for_function('document.querySelectorAll("#cards > li").length===4')
    pg.wait_for_function('!document.getElementById("rstate").textContent', timeout=15000)
    pg.wait_for_timeout(500)
    legs=pg.locator('[data-leg]').all_inner_texts()
    assert len(legs)==3 and all(re.search(r'\d(\.\d)?(m|km) · \d+분', l) for l in legs), legs
    ok('장소 검색 추가 → 카드 4개, 구간 3개 실제 경로 거리·시간 표시')
    nmk=pg.locator('.mk:not(.mk-p)').count(); assert nmk==4, nmk
    labels=pg.locator('.mk').all_inner_texts(); assert sorted(labels)==['1','2','3','4'], labels
    ok('지도 마커 4개, 번호 1~4')
    assert pg.locator('path.leaflet-interactive').count()==3
    ok('지도 경로선 3개')
    summ=pg.locator('.summary').inner_text(); assert '4곳' in summ and '미확인' not in summ, summ
    ok('일별 요약 (장소 수, 거리 완전)')
    pg.screenshot(path=f'{OUT}/1-일정-휴대폰.png')
    # 카드 ↔ 지도
    first=pg.locator('[data-card]').nth(2); cid=first.get_attribute('data-card'); first.click()
    expect(pg.locator('.mk.mk-hi')).to_have_count(1); assert pg.locator('.mk.mk-hi').inner_text()=='3'
    ok('카드 누르면 지도 마커 강조')
    pg.locator('.mk').filter(has_text='1').first.click(); pg.wait_for_timeout(300)
    assert pg.locator('.card.sel h4').inner_text().startswith('Union'), pg.locator('.card.sel h4').inner_text()
    ok('마커 누르면 해당 카드 강조')
    # 순서 편집: 4번(pier)을 위로
    before=pg.locator('#cards h4').all_inner_texts()
    osrm_before=calls['osrm']
    pg.click('[data-tool=edit]'); pg.locator('[data-up]').nth(3).click(); pg.wait_for_timeout(300)
    after=pg.locator('#cards h4').all_inner_texts()
    assert after[2]==before[3] and after[3]==before[2], (before, after)
    pg.wait_for_function('!document.getElementById("rstate").textContent', timeout=15000); pg.wait_for_timeout(1200)
    mk3=pg.evaluate("[...document.querySelectorAll('.mk')].map(e=>e.textContent)")
    ok(f'▲ 버튼 순서 변경 → 목록·번호 갱신 (새 구간만 계산: 경로 요청 {calls["osrm"]-osrm_before}회)')
    dragged=after
    # 휴대폰 터치: 길게 누른 뒤 끌기 (CDP 터치 이벤트)
    cdp=ctx.new_cdp_session(pg)
    src=pg.locator('#cards > li').nth(3).locator('h4').bounding_box(); dst=pg.locator('#cards > li').nth(0).locator('h4').bounding_box()
    x,y=src['x']+20,src['y']+5
    cdp.send('Input.dispatchTouchEvent',{'type':'touchStart','touchPoints':[{'x':x,'y':y}]}); pg.wait_for_timeout(450)
    for i in range(1,16):
        cdp.send('Input.dispatchTouchEvent',{'type':'touchMove','touchPoints':[{'x':x,'y':y+(dst['y']-6-y)*i/15}]}); pg.wait_for_timeout(30)
    cdp.send('Input.dispatchTouchEvent',{'type':'touchEnd','touchPoints':[]}); pg.wait_for_timeout(600)
    touched=pg.locator('#cards h4').all_inner_texts()
    assert touched.index(dragged[3])<3 and sorted(touched)==sorted(dragged), (dragged, touched)
    ok('휴대폰 터치: 길게 눌러 드래그로 순서 변경')
    dragged=touched
    # 실행 취소
    pg.click('[data-tool=undo]'); pg.wait_for_timeout(800)
    assert pg.locator('#cards h4').all_inner_texts()==after
    ok('실행 취소 → 이전 순서 복원')
    pg.click('[data-tool=redo]'); pg.wait_for_timeout(800)
    assert pg.locator('#cards h4').all_inner_texts()==dragged
    ok('다시 실행')
    pg.click('[data-tool=edit]')
    # 자유 일정
    pg.click('#fab'); pg.click('[data-t=free]'); pg.click('[data-free="자유시간"]'); pg.wait_for_selector('#itf'); pg.click('[data-save]'); pg.wait_for_selector('#itf', state='detached')
    assert pg.locator('#cards > li').count()==5 and pg.locator('.mk:not(.mk-p)').count()==4
    ok('장소 없는 일정 추가 (지도·경로 제외)')
    # 시간 고정 + 예약 경고: 마지막 카드(pier 혹은 다른) 를 10:00 고정 예약으로
    pg.locator('[data-more]').nth(3).click(); pg.click('[data-a=detail]'); pg.wait_for_selector('#itf')
    pg.check('[name=is_time_fixed]'); pg.fill('[name=start_time]','09:30'); pg.check('[name=reservation_required]'); pg.select_option('[name=reservation_status]','done')
    pg.click('[data-save]'); pg.wait_for_selector('#itf', state='detached'); pg.wait_for_timeout(500)
    w=pg.locator('.warns').all_inner_texts(); assert any('예약시간 도착 불가' in x for x in w), w
    ok('예약시간 도착 불가 경고')
    # 최적화
    pg.click('[data-tool=opt]'); pg.click('#go'); pg.wait_for_selector('.cmp')
    txt=pg.locator('#optres').inner_text(); assert '이동거리' in txt and ('최적' in txt or '근사' in txt), txt
    pg.screenshot(path=f'{OUT}/3-최적화.png')
    order_before=pg.locator('#cards h4').all_inner_texts()
    if pg.locator('#apply:not([disabled])').count():
        pg.click('#apply'); pg.wait_for_timeout(800)
        fixed_title=[t for t in order_before][3]
        assert pg.locator('#cards h4').all_inner_texts()[3]==fixed_title, '시간 고정 일정 위치 유지'
        ok('동선 최적화 비교 후 적용 (고정 일정 제자리)')
    else:
        pg.click('[data-close]'); ok('동선 최적화 비교 (이미 최적)')
    # 다른 날로 이동
    pg.locator('[data-more]').nth(0).click(); pg.click('[data-a=mv]'); pg.locator('[data-k]').nth(0).click(); pg.wait_for_timeout(500)
    assert pg.locator('#cards > li').count()==4
    pg.locator('#days .day-tab').nth(2).click(); pg.wait_for_timeout(300)
    assert pg.locator('#cards > li').count()==1
    ok('다른 날로 이동')
    pg.locator('#days .day-tab').nth(0).click(); pg.wait_for_timeout(500)
    assert pg.locator('.group-head').count()==4
    ok('전체 보기 탭 (날짜별 묶음)')
    # 새로고침 후 유지
    pg.reload(); pg.wait_for_selector('#days .day-tab')
    pg.locator('#days .day-tab').nth(1).click(); pg.wait_for_timeout(500)
    assert pg.locator('#cards > li').count()==4, (pg.locator('#days').inner_text(), pg.locator('#sbody').inner_text()[:500])
    ok('앱을 다시 열어도 순서·일정 유지')
    # 좌표 링크로 추가
    pg.click('#fab'); pg.click('[data-t=link]'); pg.fill('#lk','https://www.google.com/maps/place/Coit+Tower/@37.8024,-122.4058,17z'); pg.click('#lkb'); pg.wait_for_selector('#itf')
    assert pg.input_value('[name=title]')=='Coit Tower'; pg.click('[data-save]'); pg.wait_for_selector('#itf', state='detached')
    ok('지도 공유 링크로 장소 등록')
    # 주차장
    pg.locator('[data-more]').nth(1).click(); pg.click('[data-a=detail]'); pg.wait_for_selector('#itf')
    pg.select_option('#pk','__new'); pg.wait_for_selector('#pf')
    pg.fill('#pf [name=name]','Test Garage'); pg.fill('#pf [name=latitude]','37.7950'); pg.fill('#pf [name=longitude]','-122.3990'); pg.fill('#pf [name=hourly_fee]','6')
    pg.locator('.modal').last.locator('[data-save]').click(); pg.wait_for_timeout(300)
    pg.locator('.modal').last.locator('[data-save]').click(); pg.wait_for_timeout(600)
    assert pg.locator('.mk.mk-p').count()==1 and '🅿️' in pg.locator('#cards').inner_text()
    ok('주차장 등록 → 카드 표시 + 지도 P 마커')
    pg.screenshot(path=f'{OUT}/2-주차-경고.png')
    # 내보내기 → 새 여행으로 가져오기
    pg.click('#tmore')
    with pg.expect_download() as dl: pg.click('[data-a=exp]')
    data=json.load(open(dl.value.path())); assert data['format']=='trip-planner-v1' and sum(len(d['items']) for d in data['days'])==6, data
    ok('JSON 백업 내보내기')
    pg.click('#back'); pg.wait_for_selector('.trip-card')
    with pg.expect_file_chooser() as fc: pg.click('[data-act=import-new]')
    fc.value.set_files(os.path.join(ROOT,'sample','sample-trip.json')); pg.wait_for_selector('.preview-tbl')
    pg.screenshot(path=f'{OUT}/4-가져오기-미리보기.png')
    pg.click('[data-go]'); pg.wait_for_selector('#days .day-tab'); pg.wait_for_timeout(800)
    pg.locator('#days .day-tab').nth(1).click(); pg.wait_for_timeout(300)
    assert pg.locator('#cards > li').count()==7
    ok('샘플 JSON → 새 여행 가져오기 (검사·미리보기)')
    pg.wait_for_function('!document.getElementById("rstate")?.textContent', timeout=20000); pg.wait_for_timeout(800)
    pg.screenshot(path=f'{OUT}/5-샘플여행.png')
    # 같은 파일 다시 가져오기 → 중복 건너뛰기
    pg.click('#tmore')
    with pg.expect_file_chooser() as fc: pg.click('[data-a=imp]')
    fc.value.set_files(os.path.join(ROOT,'sample','sample-trip.json')); pg.wait_for_selector('.preview-tbl')
    assert '이미 있는 일정(같은 날짜·같은 제목) 9' in pg.locator('.modal').inner_text()
    pg.click('[data-go]'); pg.wait_for_timeout(800)
    assert pg.locator('#cards > li').count()==7
    ok('중복 일정 감지 → 건너뛰기 (기존 데이터 유지)')
    # 기존 앱 백업 변환
    legacy={'format':'family-us-trip-backup-v1','items':[{'kind':'schedule','title':'샌디에이고 동물원','day':'2027-05-01','time_local':'10:00:00','time_end':'13:00:00','address':'Zoo Dr'},{'kind':'flight','title':'항공','day':'2027-05-01'}]}
    open('/tmp/legacy.json','w').write(json.dumps(legacy))
    pg.click('#back'); pg.wait_for_selector('.trip-card')
    with pg.expect_file_chooser() as fc: pg.click('[data-act=import-new]')
    fc.value.set_files('/tmp/legacy.json'); pg.wait_for_selector('.preview-tbl')
    assert '일정 1개를 변환' in pg.locator('.modal').inner_text()
    pg.click('[data-close]')
    ok('기존 가족여행 앱 백업 파일 변환 미리보기')
    # 복제 / 보관
    pg.locator('[data-menu]').first.click(); pg.on('dialog', lambda d: d.accept('복제본 여행')); pg.click('[data-a=dup]'); pg.wait_for_selector('#days .day-tab'); pg.wait_for_timeout(300)
    assert '복제본 여행' in pg.locator('#tbar h1').inner_text()
    ok('여행 복제')
    pg.click('#back'); pg.wait_for_selector('.trip-card')
    n=pg.locator('.trip-card').count()
    pg.locator('[data-menu]').last.click(); pg.click('[data-a=arch]'); pg.wait_for_timeout(500)
    assert pg.locator('.trip-card').count()==n-1
    ok('여행 보관')
    # 기간 줄이기 → 일정 있는 날 유지
    pg.locator('[data-open]').filter(has_text='테스트 샌프란시스코').first.click(); pg.wait_for_selector('#days .day-tab')
    pg.click('#tedit'); pg.fill('[name=end_date]','2027-05-01'); pg.click('[data-save]'); pg.wait_for_timeout(800)
    tabs=pg.locator('#days .day-tab').all_inner_texts()
    assert any('기간 밖' in t for t in tabs), tabs
    ok('여행 기간 줄여도 일정 있는 날짜는 "기간 밖"으로 유지')
    # PC 화면
    pg.set_viewport_size({'width':1366,'height':860}); pg.locator('#days .day-tab').nth(1).click(); pg.wait_for_timeout(800)
    pg.screenshot(path=f'{OUT}/6-PC.png')
    ok('PC 화면')
    b.close()
srv.shutdown()
bad=[e for e in errors if 'Failed to load resource' not in e]
print('\n통과', len(passed), '개 · 브라우저 오류', len(bad), '개'); [print('  !', e) for e in bad]
print('검색 요청', calls['nominatim'], '회, 경로 요청', calls['osrm'], '회')
sys.exit(1 if bad else 0)
