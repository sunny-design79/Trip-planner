\set ON_ERROR_STOP 1
insert into auth.users(id,email) values
 ('00000000-0000-0000-0000-00000000000a','a@test.local'),('00000000-0000-0000-0000-00000000000b','b@test.local'),
 ('00000000-0000-0000-0000-00000000000c','c@test.local'),('00000000-0000-0000-0000-00000000000d','d@test.local');
create table public._t(k text primary key, v text); grant all on public._t to authenticated;
create function pg_temp.as_user(u text) returns void language sql as $$ select set_config('request.jwt.claim.sub', u, false) $$;

-- A creates a trip
set role authenticated;
select pg_temp.as_user('00000000-0000-0000-0000-00000000000a');
insert into public._t values('trip', public.create_trip('{"title":"테스트 여행","start_date":"2027-03-01","end_date":"2027-03-03"}'));
do $$ begin assert (select count(*) from public.trip_days where trip_id=(select v::uuid from public._t where k='trip'))=3, 'days=3'; end $$;
insert into public._t values('ed', public.create_invite((select v::uuid from public._t where k='trip'),'editor'));
insert into public._t values('vw', public.create_invite((select v::uuid from public._t where k='trip'),'viewer'));
insert into public.places(trip_id,name,latitude,longitude) select v::uuid,'장소',37.7,-122.4 from public._t where k='trip';
insert into public.itinerary_items(trip_id,day_id,title,sort_order)
  select t.v::uuid, d.id, '일정'||n, n from public._t t, public.trip_days d, generate_series(1,3) n where t.k='trip' and d.trip_id=t.v::uuid and d.day_number=1;

-- D outsider sees nothing and cannot write
select pg_temp.as_user('00000000-0000-0000-0000-00000000000d');
do $$ begin assert (select count(*) from public.trips)=0,'outsider trips'; assert (select count(*) from public.itinerary_items)=0,'outsider items'; end $$;
do $$ begin
  begin insert into public.itinerary_items(trip_id,title) select v::uuid,'x' from public._t where k='trip'; raise exception 'outsider insert allowed';
  exception when insufficient_privilege then null; end;
  begin perform public.sync_trip_days((select v::uuid from public._t where k='trip')); raise exception 'outsider sync allowed';
  exception when raise_exception then if sqlerrm like 'outsider%' then raise; end if; end;
end $$;
do $$ begin assert (select count(*) from public.trip_invites)=0,'outsider invites'; end $$;

-- B joins as editor, C as viewer
select pg_temp.as_user('00000000-0000-0000-0000-00000000000b');
select public.join_trip(lower((select v from public._t where k='ed'))) is not null as joined_b;
select pg_temp.as_user('00000000-0000-0000-0000-00000000000c');
select public.join_trip((select v from public._t where k='vw')) is not null as joined_c;
-- viewer: can read, cannot edit
do $$ begin assert (select count(*) from public.itinerary_items)=3,'viewer read';
  update public.itinerary_items set title='해킹' ; assert (select count(*) from public.itinerary_items where title='해킹')=0,'viewer update';
  begin perform public.save_day_order((select v::uuid from public._t where k='trip'),'[]'); raise exception 'viewer save allowed';
  exception when raise_exception then if sqlerrm like 'viewer%' then raise; end if; end;
  assert (select count(*) from public.bookings)=0,'viewer bookings';
  begin perform public.create_invite((select v::uuid from public._t where k='trip'),'admin'); raise exception 'viewer invite allowed';
  exception when raise_exception then if sqlerrm like 'viewer%' then raise; end if; end;
  update public.trip_members set role='admin' where user_id=auth.uid();
  assert (select role from public.trip_members where user_id=auth.uid())='viewer','viewer self-promote';
end $$;
-- editor: can edit items, version increments, cannot change trip info or roles
select pg_temp.as_user('00000000-0000-0000-0000-00000000000b');
do $$ declare v int; begin
  update public.itinerary_items set title='수정됨' where title='일정1';
  select version into v from public.itinerary_items where title='수정됨'; assert v=2,'version bump '||v;
  assert (select updated_by from public.itinerary_items where title='수정됨')='00000000-0000-0000-0000-00000000000b','updated_by';
  -- optimistic lock: stale version updates nothing
  update public.itinerary_items set title='충돌' where title='수정됨' and version=1;
  assert (select count(*) from public.itinerary_items where title='충돌')=0,'stale update';
  update public.trips set title='편집자변경'; assert (select title from public.trips)='테스트 여행','editor trip update';
  update public.trip_members set role='admin'; assert (select count(*) from public.trip_members where role='admin')=1,'editor promote';
  assert (select count(*) from public.change_logs where action='update' and table_name='itinerary_items')>=1,'log';
end $$;
-- save_day_order reorders
do $$ declare d uuid; r jsonb; begin
  select id into d from public.trip_days where day_number=2;
  select jsonb_agg(jsonb_build_object('id',id,'day_id',d,'sort_order',10-sort_order,'start_time','10:00')) into r from public.itinerary_items;
  perform public.save_day_order((select v::uuid from public._t where k='trip'), r);
  assert (select count(*) from public.itinerary_items where day_id=d)=3,'moved';
end $$;
-- cross-trip reference rejected
select pg_temp.as_user('00000000-0000-0000-0000-00000000000d');
insert into public._t values('trip2', public.create_trip('{"title":"D 여행","start_date":"2027-01-01","end_date":"2027-01-01"}'));
select pg_temp.as_user('00000000-0000-0000-0000-00000000000b');
do $$ begin
  begin update public.itinerary_items set day_id=(select id from public.trip_days where trip_id=(select v::uuid from public._t where k='trip2')) where title='수정됨';
  -- B is not member of trip2 so the day is invisible -> subquery null; try direct id via definer check instead
  exception when others then null; end;
end $$;
reset role;
do $$ declare d2 uuid; begin select id into d2 from public.trip_days where trip_id=(select v::uuid from public._t where k='trip2');
  begin update public.itinerary_items set day_id=d2 where title='수정됨'; raise exception 'cross ref allowed';
  exception when raise_exception then if sqlerrm like 'cross%' then raise; end if; end; end $$;
set role authenticated;
-- date change keeps items: shrink trip so that day 2,3 drop; items on day2 must stay (out_of_range)
select pg_temp.as_user('00000000-0000-0000-0000-00000000000a');
update public.trips set end_date='2027-03-01';
select public.sync_trip_days((select v::uuid from public._t where k='trip'));
do $$ begin assert (select count(*) from public.itinerary_items)=3,'items kept';
  assert (select count(*) from public.trip_days where out_of_range)=1,'one out-of-range day kept';
  assert (select count(*) from public.trip_days)=2,'empty day3 removed'; end $$;
-- last admin protection
do $$ begin begin delete from public.trip_members where user_id=auth.uid(); raise exception 'last admin removed';
  exception when raise_exception then if sqlerrm like 'last admin%' then raise; end if; end; end $$;
-- duplicate
do $$ declare n uuid; begin n := public.duplicate_trip((select v::uuid from public._t where k='trip'), null);
  assert (select count(*) from public.itinerary_items where trip_id=n)=3,'dup items';
  assert (select count(*) from public.trip_members where trip_id=n)=1,'dup members only me'; end $$;
-- storage policy
insert into storage.objects(bucket_id,name) select 'trip-files', v||'/a.jpg' from public._t where k='trip';
select pg_temp.as_user('00000000-0000-0000-0000-00000000000d');
do $$ begin assert (select count(*) from storage.objects)=0,'outsider file';
  begin insert into storage.objects(bucket_id,name) select 'trip-files', v||'/b.jpg' from public._t where k='trip'; raise exception 'outsider upload';
  exception when insufficient_privilege then null; end;
  begin insert into storage.objects(bucket_id,name) values('trip-files','not-a-uuid/b.jpg'); raise exception 'bad path upload';
  exception when insufficient_privilege then null; end;
end $$;
-- trip delete by admin cascades
select pg_temp.as_user('00000000-0000-0000-0000-00000000000a');
delete from public.trips where id=(select v::uuid from public._t where k='trip');
do $$ begin assert (select count(*) from public.trips where id=(select v::uuid from public._t where k='trip'))=0,'deleted'; end $$;
reset role;
select 'RLS TEST OK' as result;
