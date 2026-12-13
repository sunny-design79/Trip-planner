// ===== 앱 설정 (이 파일만 고치면 됩니다) =====
// 여기에는 "공개해도 되는 값"만 넣습니다.
//  - SUPABASE_ANON_KEY 는 공개용(anon/publishable) 키입니다. service_role / secret 키는 절대 넣지 마세요.
//  - Google 브라우저 키는 Google Cloud 콘솔에서 "웹사이트 제한(내 GitHub Pages 주소)"과 "API 제한(Maps JavaScript API)"을 꼭 거세요.
window.APP_CONFIG = {
  // 비워 두면 "기기 저장 모드"(로그인·공유 없이 이 휴대폰에만 저장)로 동작합니다.
  SUPABASE_URL: 'https://hfkpccklrdzbqcboihdh.supabase.co/rest/v1/',
  SUPABASE_ANON_KEY: 'sb_publishable_ArY8tXaMJR017zmwiRslyA_gcoIUYtv',

  // 지도 서비스: 'osm' (무료, 키 없음) 또는 'google'
  MAP_PROVIDER: 'osm',
  GOOGLE_MAPS_BROWSER_KEY: '',

  // 무료 지도 서비스 주소 (보통 바꿀 필요 없음)
  OSM_TILE_URL: 'https://tile.openstreetmap.org/{z}/{x}/{y}.png',
  NOMINATIM_URL: 'https://nominatim.openstreetmap.org',
  OSRM_URL: 'https://routing.openstreetmap.de'
};
