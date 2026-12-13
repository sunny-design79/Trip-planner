# 여행 일정 표준 JSON 형식 (trip-planner-v1)

다른 AI(ChatGPT, Gemini 등)가 만든 일정을 이 앱에 넣을 때 쓰는 형식입니다.
앱: 여행 화면 ⋯ → "JSON 일정 가져오기" 또는 목록 화면 "JSON 파일로 새 여행".
가져오기 전에 검사와 미리보기를 보여 주고, 같은 날짜·같은 제목의 일정은 건너뛰기/합치기/덮어쓰기 중에 고를 수 있습니다. 기존 일정은 지우지 않습니다.

## 구조
```
{
  "format": "trip-planner-v1",
  "trip": { "title", "country", "city", "start_date": "YYYY-MM-DD", "end_date", "currency": "USD", "timezone": "America/Los_Angeles", "traveler_count", "day_start_time": "09:00", "memo" },
  "days": [ { "date": "YYYY-MM-DD" (또는 "day": 1), "title", "items": [ 일정, ... ] } ],
  "unscheduled": [ 일정, ... ]          // 날짜 미정(가보고 싶은 곳)
}
```

## 일정 칸
| 칸 | 뜻 | 값 |
|---|---|---|
| title | 제목 (필수) | 200자 이내 |
| category | 유형 | sight, food, cafe, hotel, shopping, parking, airport, station, activity, rest, move, etc |
| latitude, longitude | 위치 | 숫자. 없으면 "장소 없는 일정" |
| address | 주소 | |
| start_time, end_time | 시간 | "HH:MM" |
| duration_minutes | 체류시간(분) | 0~1440 |
| is_time_fixed | 시간 고정(예약 등) | true/false |
| is_order_fixed | 순서 고정 | true/false |
| transport_mode | 이 장소까지 이동수단 | car, walk, transit, taxi, bike, train, flight, ferry |
| open_time, close_time | 영업시간 | "HH:MM" |
| reservation_required | 예약 필요 | true/false |
| reservation_status | 예약 상태 | none, todo, requested, done, cancelled |
| estimated_cost, actual_cost, currency | 비용 | 숫자, "USD" |
| url, booking_url | 홈페이지/예약 링크 | https:// 로 시작 |
| memo | 메모 | |
| parking | 주차장 | { name, address, latitude, longitude, hourly_fee, daily_max_fee, currency, is_free, open_hours, height_limit, reservation_required, walk_minutes, caution } |

## 다른 AI에게 부탁할 때 쓰는 문장 (복사해서 사용)
> 아래 형식(trip-planner-v1)의 JSON으로만 답해 줘. 좌표(latitude, longitude)는 확실한 경우에만 넣고, 모르면 빼 줘. 예약번호·여권번호 같은 개인정보는 넣지 마. 형식: (sample-trip.json 내용을 붙여 넣기)

주의: AI가 만든 좌표·영업시간은 틀릴 수 있습니다. 가져온 뒤 지도에서 위치를 확인하세요.

## 기존 가족여행 앱(v2.x) 백업 파일
기존 앱의 "전체 백업" 파일(family-us-trip-backup-v1)도 그대로 가져올 수 있습니다. 일정(schedule)만 변환하고, 좌표가 없으므로 일정마다 "위치 찾기"로 지정하세요.
