-- =====================================================================
-- 여행 플래너 (지도 연동형) 데이터베이스 v1
-- 반드시 "새 Supabase 프로젝트"의 SQL Editor에서 한 번 실행하세요.
-- 운영 중인 가족여행 앱(v2.x)의 Supabase 프로젝트에서는 실행하지 마세요.
-- (같은 이름의 테이블 change_logs 등이 있어 충돌합니다.)
-- =====================================================================
begin;

-- ---------------------------------------------------------------------
-- 1. 사용자 정보
-- ---------------------------------------------------------------------
create table public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  display_name text not null default '' check (char_length(display_name) <= 40),
  created_at timestamptz not null default now()
);

create function public.handle_new_user() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  insert into public.profiles(id, display_name)
  values (new.id, left(coalesce(new.raw_user_meta_data->>'display_name', split_part(new.email, '@', 1), ''), 40))
  on conflict (id) do nothing;
  return new;
end $$;
create trigger on_auth_user_created after insert on auth.users
  for each row execute function public.handle_new_user();

-- ---------------------------------------------------------------------
-- 2. 여행 프로젝트 / 참여자 / 초대
-- ---------------------------------------------------------------------
create table public.trips (
  id uuid primary key default gen_random_uuid(),
  title text not null check (char_length(title) between 1 and 100),
  country text check (char_length(country) <= 60),
  city text check (char_length(city) <= 120),
  start_date date not null,
  end_date date not null,
  cover_url text check (cover_url is null or (cover_url ~ '^https://' and char_length(cover_url) <= 500)),
  traveler_count int not null default 1 check (traveler_count between 1 and 50),
  participants text check (char_length(participants) <= 500),
  currency text not null default 'USD' check (currency ~ '^[A-Z]{3}$'),
  timezone text not null default 'America/Los_Angeles' check (char_length(timezone) <= 60),
  memo text check (char_length(memo) <= 4000),
  status text not null default 'planning' check (status in ('planning', 'ongoing', 'done')),
  archived boolean not null default false,
  day_start_time time not null default '09:00',
  avoid_tolls boolean not null default false,
  avoid_highways boolean not null default false,
  version int not null default 1,
  created_by uuid references auth.users(id) on delete set null,
  updated_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint trips_dates_ok check (end_date >= start_date and end_date - start_date <= 180)
);

create table public.trip_members (
  trip_id uuid not null references public.trips(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  role text not null check (role in ('admin', 'editor', 'viewer')),
  joined_at timestamptz not null default now(),
  primary key (trip_id, user_id)
);
create index trip_members_user_idx on public.trip_members(user_id);

create table public.trip_invites (
  id uuid primary key default gen_random_uuid(),
  trip_id uuid not null references public.trips(id) on delete cascade,
  code text not null unique check (code ~ '^[A-Z0-9]{8}$'),
  role text not null check (role in ('admin', 'editor', 'viewer')),
  expires_at timestamptz not null default now() + interval '7 days',
  max_uses int not null default 10 check (max_uses between 1 and 50),
  use_count int not null default 0,
  revoked boolean not null default false,
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now()
);
create index trip_invites_trip_idx on public.trip_invites(trip_id);

-- 권한 확인 함수 (RLS에서 사용)
create function public.trip_role(p_trip uuid) returns text
language sql stable security definer set search_path = '' as $$
  select role from public.trip_members where trip_id = p_trip and user_id = auth.uid()
$$;
create function public.can_edit(p_trip uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select coalesce(public.trip_role(p_trip) in ('admin', 'editor'), false)
$$;
create function public.is_trip_admin(p_trip uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select coalesce(public.trip_role(p_trip) = 'admin', false)
$$;

-- ---------------------------------------------------------------------
-- 3. 날짜 / 장소 / 주차 / 일정 / 경로
-- ---------------------------------------------------------------------
create table public.trip_days (
  id uuid primary key default gen_random_uuid(),
  trip_id uuid not null references public.trips(id) on delete cascade,
  day_date date not null,
  day_number int,                       -- 여행 기간 밖이면 null
  out_of_range boolean not null default false,
  title text check (char_length(title) <= 100),
  start_time time,                      -- null이면 여행 기본 출발시간 사용
  version int not null default 1,
  updated_at timestamptz not null default now(),
  updated_by uuid references auth.users(id) on delete set null,
  unique (trip_id, day_date)
);

create table public.places (
  id uuid primary key default gen_random_uuid(),
  trip_id uuid not null references public.trips(id) on delete cascade,
  provider text not null default 'manual' check (provider in ('manual', 'osm', 'google', 'link', 'import')),
  provider_place_id text check (char_length(provider_place_id) <= 300),
  name text not null check (char_length(name) between 1 and 200),
  address text check (char_length(address) <= 400),
  latitude double precision not null check (latitude between -90 and 90),
  longitude double precision not null check (longitude between -180 and 180),
  category text check (char_length(category) <= 40),
  phone text check (char_length(phone) <= 60),
  website text check (website is null or (website ~* '^https?://' and char_length(website) <= 500)),
  rating numeric(2,1) check (rating is null or rating between 0 and 5),
  opening_hours text check (char_length(opening_hours) <= 1000),
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now()
);
create index places_trip_idx on public.places(trip_id);

create table public.parking_info (
  id uuid primary key default gen_random_uuid(),
  trip_id uuid not null references public.trips(id) on delete cascade,
  name text not null check (char_length(name) between 1 and 200),
  address text check (char_length(address) <= 400),
  latitude double precision check (latitude between -90 and 90),
  longitude double precision check (longitude between -180 and 180),
  hourly_fee numeric(10,2) check (hourly_fee >= 0),
  daily_max_fee numeric(10,2) check (daily_max_fee >= 0),
  currency text check (currency ~ '^[A-Z]{3}$'),
  is_free boolean not null default false,
  open_hours text check (char_length(open_hours) <= 200),
  height_limit text check (char_length(height_limit) <= 40),
  reservation_required boolean not null default false,
  walk_minutes int check (walk_minutes between 0 and 600),
  caution text check (char_length(caution) <= 1000),
  memo text check (char_length(memo) <= 1000),
  version int not null default 1,
  created_by uuid references auth.users(id) on delete set null,
  updated_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index parking_trip_idx on public.parking_info(trip_id);

create table public.itinerary_items (
  id uuid primary key default gen_random_uuid(),
  trip_id uuid not null references public.trips(id) on delete cascade,
  day_id uuid references public.trip_days(id) on delete set null,   -- null = 날짜 미정(보관함)
  place_id uuid references public.places(id) on delete set null,
  parking_info_id uuid references public.parking_info(id) on delete set null,
  sort_order int not null default 0,
  title text not null check (char_length(title) between 1 and 200),
  category text not null default 'sight' check (category in ('sight','food','cafe','hotel','shopping','parking','airport','station','activity','rest','move','etc')),
  latitude double precision check (latitude between -90 and 90),
  longitude double precision check (longitude between -180 and 180),
  address text check (char_length(address) <= 400),
  start_time time,
  end_time time,
  duration_minutes int not null default 60 check (duration_minutes between 0 and 1440),
  transport_mode text not null default 'car' check (transport_mode in ('walk','car','transit','taxi','bike','train','flight','ferry')),
  distance_meters int check (distance_meters >= 0),
  straight_meters int check (straight_meters >= 0),
  travel_time_minutes int check (travel_time_minutes >= 0),
  travel_time_manual int check (travel_time_manual between 0 and 2880),
  route_status text check (route_status in ('ok','straight','unverified','none')),
  is_time_fixed boolean not null default false,
  is_order_fixed boolean not null default false,
  open_time time,
  close_time time,
  reservation_required boolean not null default false,
  reservation_status text not null default 'none' check (reservation_status in ('none','todo','requested','done','cancelled')),
  estimated_cost numeric(12,2) check (estimated_cost >= 0),
  actual_cost numeric(12,2) check (actual_cost >= 0),
  currency text check (currency ~ '^[A-Z]{3}$'),
  url text check (url is null or (url ~* '^https?://' and char_length(url) <= 500)),
  booking_url text check (booking_url is null or (booking_url ~* '^https?://' and char_length(booking_url) <= 500)),
  memo text check (char_length(memo) <= 4000),
  version int not null default 1,
  created_by uuid references auth.users(id) on delete set null,
  updated_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint items_latlng_pair check ((latitude is null) = (longitude is null))
);
create index items_trip_idx on public.itinerary_items(trip_id);
create index items_day_order_idx on public.itinerary_items(day_id, sort_order);

create table public.route_segments (
  id uuid primary key default gen_random_uuid(),
  trip_id uuid not null references public.trips(id) on delete cascade,
  cache_key text not null check (char_length(cache_key) <= 200),
  mode text not null,
  provider text not null,
  distance_meters int,
  duration_seconds int,
  straight_meters int,
  geometry text check (char_length(geometry) <= 200000),   -- 인코딩된 폴리라인
  status text not null check (status in ('ok','straight','unverified')),
  computed_at timestamptz not null default now(),
  unique (trip_id, cache_key)
);

-- ---------------------------------------------------------------------
-- 4. 예약 / 체크리스트 / 경비 / 첨부 (2단계 화면에서 사용, 테이블은 미리 생성)
-- ---------------------------------------------------------------------
create table public.bookings (
  id uuid primary key default gen_random_uuid(),
  trip_id uuid not null references public.trips(id) on delete cascade,
  item_id uuid references public.itinerary_items(id) on delete set null,
  kind text not null check (kind in ('flight','hotel','car','ticket','restaurant','etc')),
  title text not null check (char_length(title) between 1 and 200),
  provider text check (char_length(provider) <= 200),
  start_at timestamptz, end_at timestamptz,
  status text not null default 'todo' check (status in ('todo','requested','done','cancelled')),
  confirmation_code text check (char_length(confirmation_code) <= 100),  -- 관리자만 조회(아래 정책)
  amount numeric(12,2) check (amount >= 0), currency text check (currency ~ '^[A-Z]{3}$'),
  memo text check (char_length(memo) <= 4000),
  version int not null default 1,
  created_by uuid references auth.users(id) on delete set null,
  updated_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(), updated_at timestamptz not null default now()
);
create table public.checklists (
  id uuid primary key default gen_random_uuid(),
  trip_id uuid not null references public.trips(id) on delete cascade,
  title text not null check (char_length(title) between 1 and 200),
  is_done boolean not null default false,
  priority text not null default 'normal' check (priority in ('urgent','normal')),
  assignee text check (char_length(assignee) <= 40),
  sort_order int not null default 0,
  version int not null default 1,
  created_by uuid references auth.users(id) on delete set null,
  updated_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(), updated_at timestamptz not null default now()
);
create table public.expenses (
  id uuid primary key default gen_random_uuid(),
  trip_id uuid not null references public.trips(id) on delete cascade,
  item_id uuid references public.itinerary_items(id) on delete set null,
  spent_on date, title text not null check (char_length(title) between 1 and 200),
  category text check (char_length(category) <= 40),
  amount numeric(12,2) not null check (amount >= 0), currency text not null check (currency ~ '^[A-Z]{3}$'),
  paid_by text check (char_length(paid_by) <= 40),
  version int not null default 1,
  created_by uuid references auth.users(id) on delete set null,
  updated_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(), updated_at timestamptz not null default now()
);
create table public.attachments (
  id uuid primary key default gen_random_uuid(),
  trip_id uuid not null references public.trips(id) on delete cascade,
  item_id uuid references public.itinerary_items(id) on delete cascade,
  storage_path text not null unique check (char_length(storage_path) <= 400),
  file_name text not null check (char_length(file_name) <= 200),
  mime_type text check (char_length(mime_type) <= 100),
  size_bytes int check (size_bytes between 0 and 10485760),
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now()
);
create index bookings_trip_idx on public.bookings(trip_id);
create index checklists_trip_idx on public.checklists(trip_id);
create index expenses_trip_idx on public.expenses(trip_id);
create index attachments_trip_idx on public.attachments(trip_id);

-- ---------------------------------------------------------------------
-- 5. 수정 이력
-- ---------------------------------------------------------------------
create table public.change_logs (
  id bigint generated always as identity primary key,
  trip_id uuid not null references public.trips(id) on delete cascade,
  table_name text not null,
  row_id uuid,
  action text not null check (action in ('insert','update','delete')),
  actor uuid references auth.users(id) on delete set null,
  changed_fields text[],
  summary text,
  happened_at timestamptz not null default now()
);
create index change_logs_trip_idx on public.change_logs(trip_id, happened_at desc);

-- ---------------------------------------------------------------------
-- 6. 트리거: 버전 증가 · 수정자 기록 · 같은 여행 소속 검사 · 이력
-- ---------------------------------------------------------------------
create function public.touch_row() returns trigger
language plpgsql set search_path = '' as $$
begin
  if tg_op = 'INSERT' then
    new.version := 1;
    if to_jsonb(new) ? 'created_by' then new := jsonb_populate_record(new, jsonb_build_object('created_by', auth.uid())); end if;
  else
    if new.trip_id is distinct from old.trip_id then raise exception '여행을 바꿀 수 없습니다'; end if;
    new.version := old.version + 1;
    new := jsonb_populate_record(new, jsonb_build_object('updated_by', auth.uid(), 'updated_at', now()));
    if to_jsonb(new) ? 'created_by' then new := jsonb_populate_record(new, jsonb_build_object('created_by', old.created_by)); end if;
  end if;
  return new;
end $$;

create function public.touch_trip() returns trigger
language plpgsql set search_path = '' as $$
begin
  new.version := old.version + 1; new.updated_by := auth.uid(); new.updated_at := now();
  new.created_by := old.created_by;
  return new;
end $$;
create trigger trips_touch before update on public.trips for each row execute function public.touch_trip();

create trigger days_touch before insert or update on public.trip_days for each row execute function public.touch_row();
create trigger parking_touch before insert or update on public.parking_info for each row execute function public.touch_row();
create trigger items_touch before insert or update on public.itinerary_items for each row execute function public.touch_row();
create trigger bookings_touch before insert or update on public.bookings for each row execute function public.touch_row();
create trigger checklists_touch before insert or update on public.checklists for each row execute function public.touch_row();
create trigger expenses_touch before insert or update on public.expenses for each row execute function public.touch_row();

create function public.set_creator() returns trigger
language plpgsql set search_path = '' as $$
begin new.created_by := auth.uid(); return new; end $$;
create trigger places_creator before insert on public.places for each row execute function public.set_creator();
create trigger attachments_creator before insert on public.attachments for each row execute function public.set_creator();
create function public.no_trip_move() returns trigger
language plpgsql set search_path = '' as $$
begin if new.trip_id is distinct from old.trip_id then raise exception '여행을 바꿀 수 없습니다'; end if; return new; end $$;
create trigger places_no_move before update on public.places for each row execute function public.no_trip_move();
create trigger segments_no_move before update on public.route_segments for each row execute function public.no_trip_move();
create trigger attachments_no_move before update on public.attachments for each row execute function public.no_trip_move();
create trigger members_no_move before update on public.trip_members for each row execute function public.no_trip_move();

-- 일정이 가리키는 날짜/장소/주차장이 같은 여행 것인지 확인
create function public.check_item_refs() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if new.day_id is not null and not exists (select 1 from public.trip_days where id = new.day_id and trip_id = new.trip_id) then
    raise exception '다른 여행의 날짜입니다'; end if;
  if new.place_id is not null and not exists (select 1 from public.places where id = new.place_id and trip_id = new.trip_id) then
    raise exception '다른 여행의 장소입니다'; end if;
  if new.parking_info_id is not null and not exists (select 1 from public.parking_info where id = new.parking_info_id and trip_id = new.trip_id) then
    raise exception '다른 여행의 주차장입니다'; end if;
  return new;
end $$;
create trigger items_refs before insert or update on public.itinerary_items for each row execute function public.check_item_refs();

create function public.check_child_item_ref() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if new.item_id is not null and not exists (select 1 from public.itinerary_items where id = new.item_id and trip_id = new.trip_id) then
    raise exception '다른 여행의 일정입니다'; end if;
  return new;
end $$;
create trigger bookings_refs before insert or update on public.bookings for each row execute function public.check_child_item_ref();
create trigger expenses_refs before insert or update on public.expenses for each row execute function public.check_child_item_ref();
create trigger attachments_refs before insert or update on public.attachments for each row execute function public.check_child_item_ref();

-- 마지막 관리자 보호
create function public.keep_last_admin() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if old.role = 'admin' and (tg_op = 'DELETE' or new.role <> 'admin')
     and exists (select 1 from public.trips where id = old.trip_id)
     and not exists (select 1 from public.trip_members where trip_id = old.trip_id and role = 'admin' and user_id <> old.user_id) then
    raise exception '마지막 관리자는 내보내거나 권한을 낮출 수 없습니다';
  end if;
  return coalesce(new, old);
end $$;
create trigger members_last_admin before update or delete on public.trip_members for each row execute function public.keep_last_admin();

-- 이력 기록 (비밀번호·예약번호 같은 값은 기록하지 않고 바뀐 칸 이름만 기록)
create function public.log_change() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  v_new jsonb := case when tg_op <> 'DELETE' then to_jsonb(new) end;
  v_old jsonb := case when tg_op <> 'INSERT' then to_jsonb(old) end;
  v_row jsonb := coalesce(v_new, v_old);
  v_fields text[];
  v_trip uuid := case when tg_table_name = 'trips' then (v_row->>'id')::uuid else (v_row->>'trip_id')::uuid end;
begin
  if tg_op = 'UPDATE' then
    select array_agg(k order by k) into v_fields from jsonb_object_keys(v_new) k
     where k not in ('version','updated_at','updated_by') and v_new->k is distinct from v_old->k;
    if v_fields is null then return null; end if;
  end if;
  if tg_op = 'DELETE' and tg_table_name <> 'trips' and not exists (select 1 from public.trips where id = v_trip) then
    return null;  -- 여행 전체 삭제 중
  end if;
  if tg_table_name = 'trips' and tg_op = 'DELETE' then return null; end if;
  insert into public.change_logs(trip_id, table_name, row_id, action, actor, changed_fields, summary)
  values (v_trip, tg_table_name,
          case when tg_table_name = 'trip_members' then (v_row->>'user_id')::uuid else (v_row->>'id')::uuid end,
          lower(tg_op), auth.uid(), v_fields,
          left(coalesce(v_row->>'title', v_row->>'name', v_row->>'role', ''), 120));
  return null;
end $$;
create trigger trips_log after insert or update on public.trips for each row execute function public.log_change();
create trigger members_log after insert or update or delete on public.trip_members for each row execute function public.log_change();
create trigger items_log after insert or update or delete on public.itinerary_items for each row execute function public.log_change();
create trigger parking_log after insert or update or delete on public.parking_info for each row execute function public.log_change();
create trigger bookings_log after insert or update or delete on public.bookings for each row execute function public.log_change();
create trigger checklists_log after insert or update or delete on public.checklists for each row execute function public.log_change();
create trigger expenses_log after insert or update or delete on public.expenses for each row execute function public.log_change();

-- ---------------------------------------------------------------------
-- 7. 기능 함수 (RPC)
-- ---------------------------------------------------------------------
-- 날짜 맞추기: 기간 안 날짜는 만들고, 기간 밖 날짜는 일정이 있으면 남겨 두고(기간 밖 표시) 없으면 지움
create function public.sync_trip_days(p_trip uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare t public.trips;
begin
  if not public.can_edit(p_trip) then raise exception '권한이 없습니다'; end if;
  select * into t from public.trips where id = p_trip;
  insert into public.trip_days(trip_id, day_date)
    select p_trip, d::date from generate_series(t.start_date, t.end_date, interval '1 day') d
  on conflict (trip_id, day_date) do nothing;
  delete from public.trip_days d where d.trip_id = p_trip
    and (d.day_date < t.start_date or d.day_date > t.end_date)
    and not exists (select 1 from public.itinerary_items i where i.day_id = d.id);
  update public.trip_days d set
    out_of_range = (d.day_date < t.start_date or d.day_date > t.end_date),
    day_number = case when d.day_date between t.start_date and t.end_date then (d.day_date - t.start_date) + 1 end
  where d.trip_id = p_trip
    and (d.out_of_range is distinct from (d.day_date < t.start_date or d.day_date > t.end_date)
         or d.day_number is distinct from case when d.day_date between t.start_date and t.end_date then (d.day_date - t.start_date) + 1 end);
end $$;

create function public.create_trip(p jsonb) returns uuid
language plpgsql security definer set search_path = '' as $$
declare v_id uuid;
begin
  if auth.uid() is null then raise exception '로그인이 필요합니다'; end if;
  if (select count(*) from public.trip_members where user_id = auth.uid()) >= 100 then raise exception '여행은 100개까지 만들 수 있습니다'; end if;
  insert into public.trips(title, country, city, start_date, end_date, cover_url, traveler_count, participants, currency, timezone, memo, status, day_start_time, created_by, updated_by)
  values (p->>'title', p->>'country', p->>'city', (p->>'start_date')::date, (p->>'end_date')::date, nullif(p->>'cover_url',''),
          coalesce((p->>'traveler_count')::int, 1), p->>'participants', coalesce(p->>'currency','USD'),
          coalesce(p->>'timezone','America/Los_Angeles'), p->>'memo', coalesce(p->>'status','planning'),
          coalesce((p->>'day_start_time')::time, '09:00'), auth.uid(), auth.uid())
  returning id into v_id;
  insert into public.trip_members(trip_id, user_id, role) values (v_id, auth.uid(), 'admin');
  perform public.sync_trip_days(v_id);
  return v_id;
end $$;

-- 여행 복제: 날짜·장소·주차장·일정·경로만 복사 (예약·경비·첨부·참여자는 복사하지 않음)
create function public.duplicate_trip(p_trip uuid, p_title text) returns uuid
language plpgsql security definer set search_path = '' as $$
declare v_new uuid; t public.trips;
begin
  if public.trip_role(p_trip) is null then raise exception '권한이 없습니다'; end if;
  select * into t from public.trips where id = p_trip;
  v_new := public.create_trip(jsonb_build_object('title', left(coalesce(nullif(p_title,''), t.title || ' (복사본)'), 100),
     'country', t.country, 'city', t.city, 'start_date', t.start_date, 'end_date', t.end_date, 'cover_url', t.cover_url,
     'traveler_count', t.traveler_count, 'participants', t.participants, 'currency', t.currency, 'timezone', t.timezone,
     'memo', t.memo, 'day_start_time', t.day_start_time));
  create temp table _map(old_id uuid, new_id uuid, kind text) on commit drop;
  insert into public.trip_days(trip_id, day_date) select v_new, day_date from public.trip_days where trip_id = p_trip on conflict do nothing;
  perform public.sync_trip_days(v_new);
  insert into _map select o.id, n.id, 'day' from public.trip_days o join public.trip_days n on n.day_date = o.day_date and n.trip_id = v_new where o.trip_id = p_trip;
  insert into _map select id, gen_random_uuid(), 'place' from public.places where trip_id = p_trip;
  insert into public.places(id, trip_id, provider, provider_place_id, name, address, latitude, longitude, category, phone, website, rating, opening_hours)
    select m.new_id, v_new, p.provider, p.provider_place_id, p.name, p.address, p.latitude, p.longitude, p.category, p.phone, p.website, p.rating, p.opening_hours
    from public.places p join _map m on m.old_id = p.id;
  insert into _map select id, gen_random_uuid(), 'parking' from public.parking_info where trip_id = p_trip;
  insert into public.parking_info(id, trip_id, name, address, latitude, longitude, hourly_fee, daily_max_fee, currency, is_free, open_hours, height_limit, reservation_required, walk_minutes, caution, memo)
    select m.new_id, v_new, k.name, k.address, k.latitude, k.longitude, k.hourly_fee, k.daily_max_fee, k.currency, k.is_free, k.open_hours, k.height_limit, k.reservation_required, k.walk_minutes, k.caution, k.memo
    from public.parking_info k join _map m on m.old_id = k.id;
  insert into public.itinerary_items(trip_id, day_id, place_id, parking_info_id, sort_order, title, category, latitude, longitude, address, start_time, end_time,
      duration_minutes, transport_mode, distance_meters, straight_meters, travel_time_minutes, travel_time_manual, route_status, is_time_fixed, is_order_fixed,
      open_time, close_time, reservation_required, reservation_status, estimated_cost, currency, url, booking_url, memo)
    select v_new, md.new_id, mp.new_id, mk.new_id, i.sort_order, i.title, i.category, i.latitude, i.longitude, i.address, i.start_time, i.end_time,
      i.duration_minutes, i.transport_mode, i.distance_meters, i.straight_meters, i.travel_time_minutes, i.travel_time_manual, i.route_status, i.is_time_fixed, i.is_order_fixed,
      i.open_time, i.close_time, i.reservation_required, case when i.reservation_required then 'todo' else 'none' end, i.estimated_cost, i.currency, i.url, i.booking_url, i.memo
    from public.itinerary_items i
    left join _map md on md.old_id = i.day_id and md.kind = 'day'
    left join _map mp on mp.old_id = i.place_id and mp.kind = 'place'
    left join _map mk on mk.old_id = i.parking_info_id and mk.kind = 'parking'
    where i.trip_id = p_trip;
  insert into public.route_segments(trip_id, cache_key, mode, provider, distance_meters, duration_seconds, straight_meters, geometry, status, computed_at)
    select v_new, cache_key, mode, provider, distance_meters, duration_seconds, straight_meters, geometry, status, computed_at from public.route_segments where trip_id = p_trip;
  insert into public.checklists(trip_id, title, priority, sort_order) select v_new, title, priority, sort_order from public.checklists where trip_id = p_trip;
  return v_new;
end $$;

-- 하루 순서·시간·이동정보 한 번에 저장 (보내 준 칸만, 바뀐 행만 수정)
create function public.save_day_order(p_trip uuid, p_rows jsonb) returns table(id uuid, version int)
language plpgsql security invoker set search_path = '' as $$
begin
  if not public.can_edit(p_trip) then raise exception '권한이 없습니다'; end if;
  if jsonb_array_length(p_rows) > 300 then raise exception '한 번에 300개까지 저장할 수 있습니다'; end if;
  return query
  update public.itinerary_items i set
    day_id = r.day_id, sort_order = r.sort_order,
    start_time = r.start_time, end_time = r.end_time,
    distance_meters = r.distance_meters, straight_meters = r.straight_meters,
    travel_time_minutes = r.travel_time_minutes, route_status = r.route_status
  from jsonb_to_recordset(p_rows) as r(id uuid, day_id uuid, sort_order int, start_time time, end_time time,
       distance_meters int, straight_meters int, travel_time_minutes int, route_status text)
  where i.id = r.id and i.trip_id = p_trip
    and (i.day_id, i.sort_order, i.start_time, i.end_time, i.distance_meters, i.straight_meters, i.travel_time_minutes, i.route_status)
        is distinct from (r.day_id, r.sort_order, r.start_time, r.end_time, r.distance_meters, r.straight_meters, r.travel_time_minutes, r.route_status)
  returning i.id, i.version;
end $$;

create function public.create_invite(p_trip uuid, p_role text) returns text
language plpgsql security definer set search_path = '' as $$
declare v_code text; i int := 0;
begin
  if not public.is_trip_admin(p_trip) then raise exception '관리자만 초대할 수 있습니다'; end if;
  if p_role not in ('admin','editor','viewer') then raise exception '권한 값이 올바르지 않습니다'; end if;
  loop
    v_code := upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 8));
    exit when char_length(v_code) = 8 and not exists (select 1 from public.trip_invites where code = v_code);
    i := i + 1; if i > 10 then raise exception '코드 생성 실패'; end if;
  end loop;
  insert into public.trip_invites(trip_id, code, role, created_by) values (p_trip, v_code, p_role, auth.uid());
  return v_code;
end $$;

create function public.join_trip(p_code text) returns uuid
language plpgsql security definer set search_path = '' as $$
declare v public.trip_invites;
begin
  if auth.uid() is null then raise exception '로그인이 필요합니다'; end if;
  select * into v from public.trip_invites where code = upper(trim(p_code)) for update;
  if v.id is null or v.revoked or v.expires_at < now() or v.use_count >= v.max_uses then
    raise exception '초대 코드가 없거나 만료되었습니다'; end if;
  if exists (select 1 from public.trip_members where trip_id = v.trip_id and user_id = auth.uid()) then
    return v.trip_id; end if;
  insert into public.trip_members(trip_id, user_id, role) values (v.trip_id, auth.uid(), v.role);
  update public.trip_invites set use_count = use_count + 1 where id = v.id;
  return v.trip_id;
end $$;

-- ---------------------------------------------------------------------
-- 8. 권한(RLS)
-- ---------------------------------------------------------------------
alter table public.profiles enable row level security;
alter table public.trips enable row level security;
alter table public.trip_members enable row level security;
alter table public.trip_invites enable row level security;
alter table public.trip_days enable row level security;
alter table public.places enable row level security;
alter table public.parking_info enable row level security;
alter table public.itinerary_items enable row level security;
alter table public.route_segments enable row level security;
alter table public.bookings enable row level security;
alter table public.checklists enable row level security;
alter table public.expenses enable row level security;
alter table public.attachments enable row level security;
alter table public.change_logs enable row level security;

revoke all on all tables in schema public from anon;
revoke all on all tables in schema public from authenticated;
revoke all on all functions in schema public from public, anon;

grant select, update on public.profiles to authenticated;
grant select, update, delete on public.trips to authenticated;
grant select, update, delete on public.trip_members to authenticated;
grant select, update on public.trip_invites to authenticated;
grant select, update on public.trip_days to authenticated;
grant select, insert, update, delete on public.places, public.parking_info, public.itinerary_items,
  public.route_segments, public.bookings, public.checklists, public.expenses, public.attachments to authenticated;
grant select on public.change_logs to authenticated;
grant execute on function public.trip_role(uuid), public.can_edit(uuid), public.is_trip_admin(uuid),
  public.sync_trip_days(uuid), public.create_trip(jsonb), public.duplicate_trip(uuid, text),
  public.save_day_order(uuid, jsonb), public.create_invite(uuid, text), public.join_trip(text) to authenticated;

create policy profiles_read on public.profiles for select to authenticated using (
  id = auth.uid() or exists (select 1 from public.trip_members a join public.trip_members b on a.trip_id = b.trip_id
                             where a.user_id = auth.uid() and b.user_id = profiles.id));
create policy profiles_update on public.profiles for update to authenticated using (id = auth.uid()) with check (id = auth.uid());

create policy trips_read on public.trips for select to authenticated using (public.trip_role(id) is not null);
create policy trips_update on public.trips for update to authenticated using (public.is_trip_admin(id)) with check (public.is_trip_admin(id));
create policy trips_delete on public.trips for delete to authenticated using (public.is_trip_admin(id));

create policy members_read on public.trip_members for select to authenticated using (public.trip_role(trip_id) is not null);
create policy members_update on public.trip_members for update to authenticated using (public.is_trip_admin(trip_id)) with check (public.is_trip_admin(trip_id));
create policy members_delete on public.trip_members for delete to authenticated using (public.is_trip_admin(trip_id) or user_id = auth.uid());

create policy invites_read on public.trip_invites for select to authenticated using (public.is_trip_admin(trip_id));
create policy invites_revoke on public.trip_invites for update to authenticated using (public.is_trip_admin(trip_id)) with check (public.is_trip_admin(trip_id));

create policy days_read on public.trip_days for select to authenticated using (public.trip_role(trip_id) is not null);
create policy days_update on public.trip_days for update to authenticated using (public.can_edit(trip_id)) with check (public.can_edit(trip_id));

-- 일정·장소·주차·경로·체크리스트·경비·첨부: 참여자 모두 조회, 관리자·편집자만 수정
do $$
declare t text;
begin
  foreach t in array array['places','parking_info','itinerary_items','route_segments','checklists','expenses','attachments'] loop
    execute format('create policy %1$s_read on public.%1$s for select to authenticated using (public.trip_role(trip_id) is not null)', t);
    execute format('create policy %1$s_insert on public.%1$s for insert to authenticated with check (public.can_edit(trip_id))', t);
    execute format('create policy %1$s_update on public.%1$s for update to authenticated using (public.can_edit(trip_id)) with check (public.can_edit(trip_id))', t);
    execute format('create policy %1$s_delete on public.%1$s for delete to authenticated using (public.can_edit(trip_id))', t);
  end loop;
end $$;

-- 예약: 예약번호가 있으므로 조회도 관리자·편집자만
create policy bookings_read on public.bookings for select to authenticated using (public.can_edit(trip_id));
create policy bookings_insert on public.bookings for insert to authenticated with check (public.can_edit(trip_id));
create policy bookings_update on public.bookings for update to authenticated using (public.can_edit(trip_id)) with check (public.can_edit(trip_id));
create policy bookings_delete on public.bookings for delete to authenticated using (public.can_edit(trip_id));

create policy logs_read on public.change_logs for select to authenticated using (public.trip_role(trip_id) is not null);

-- ---------------------------------------------------------------------
-- 9. 비공개 첨부파일 저장소: 경로 맨 앞 폴더가 여행 id ( {trip_id}/파일명 )
-- ---------------------------------------------------------------------
create function public.path_trip(p_name text) returns uuid
language plpgsql immutable set search_path = '' as $$
begin return split_part(p_name, '/', 1)::uuid; exception when others then return null; end $$;
grant execute on function public.path_trip(text) to authenticated;

insert into storage.buckets(id, name, public, file_size_limit)
values ('trip-files', 'trip-files', false, 10485760) on conflict (id) do nothing;
create policy trip_files_read on storage.objects for select to authenticated
  using (bucket_id = 'trip-files' and public.trip_role(public.path_trip(name)) is not null);
create policy trip_files_insert on storage.objects for insert to authenticated
  with check (bucket_id = 'trip-files' and public.can_edit(public.path_trip(name)));
create policy trip_files_delete on storage.objects for delete to authenticated
  using (bucket_id = 'trip-files' and public.can_edit(public.path_trip(name)));

commit;

-- ---------------------------------------------------------------------
-- 10. 실시간 반영 (따로 실행해도 됨)
-- ---------------------------------------------------------------------
alter publication supabase_realtime add table public.trips, public.trip_days, public.itinerary_items,
  public.places, public.parking_info, public.trip_members;
