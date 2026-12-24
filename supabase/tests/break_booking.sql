-- SQL tests for booked breaks. Runs in the test org on tomorrow's published schedule and ALWAYS rolls
-- back: the last statement raises 'TESTS PASSED'. A failed check raises 'FAIL: …'.
do $$
declare lead people; ahmad people; mates uuid[]; tz text; d date; tpl uuid; j jsonb; b1 uuid; b2 uuid; b3 uuid; err text; n int; o regprocedure; o2 uuid; w2 uuid; p2 uuid; bx uuid;
  function_list text[] := array['break_slots', 'break_text', 'breaks_tick'];
begin
  select p.* into lead from people p join auth.users u on u.id = p.auth_user_id where u.email = 'lead@cadence.test';
  select p.* into ahmad from people p join auth.users u on u.id = p.auth_user_id where u.email = 'agent@cadence.test';
  select timezone into tz from workspaces where id = ahmad.workspace_id;
  d := (now() at time zone tz)::date + 1;
  delete from break_bookings where workspace_id = ahmad.workspace_id;
  select array_agg(id order by display_name) into mates from people where team_id = ahmad.team_id and active and id <> ahmad.id;
  insert into shift_templates(workspace_id, name, segments, break_minutes) values (ahmad.workspace_id, 'T-day', '[{"start":"06:00","end":"15:00"}]', 60) returning id into tpl;
  update published_assignments pa set data = jsonb_build_object('kind', 'shift', 'shift_template_id', tpl)
    from schedule_weeks w where w.id = pa.week_id and w.version = pa.version and pa.date = d and pa.person_id = any(mates || ahmad.id);
  if lead.id is null or att_shift(ahmad.id, d) is null or att_shift(mates[1], d) is null or att_shift(mates[2], d) is null then raise exception 'FAIL: setup (is tomorrow published?)'; end if;
  insert into team_rules(team_id, max_breaks) values (ahmad.team_id, 2) on conflict (team_id) do update set max_breaks = 2;

  -- 1. The 6 AM shift can book from 8 AM, and be back by 1 PM.
  perform set_config('request.jwt.claims', json_build_object('sub', ahmad.auth_user_id, 'role', 'authenticated')::text, true);
  j := break_day(d);
  if jsonb_array_length(j->'slots') <> 10 or (j->'slots'->0->>'at')::timestamptz <> (d + time '08:00') at time zone tz
     or (j->'slots'->9->>'at')::timestamptz <> (d + time '12:30') at time zone tz or (j->>'max')::int <> 2 then raise exception 'FAIL: window %', j; end if;

  -- 2. Own booking; no overlap, no more than the allowance, a move keeps it at one.
  b1 := break_book(d, (d + time '12:00') at time zone tz, 30);
  for n in 1..8 loop
    begin
      if n = 1 then perform break_book(d, (d + time '12:00') at time zone tz, 30);
      elsif n = 2 then perform break_book(d, (d + time '09:00') at time zone tz, 60);
      elsif n = 3 then perform break_book(d, (d + time '13:00') at time zone tz, 30);
      elsif n = 4 then perform break_book(d, (d + time '09:10') at time zone tz, 30);
      elsif n = 5 then perform break_book(d, (d + time '09:00') at time zone tz, 45);
      elsif n = 6 then perform break_book(d - 1, now() - interval '1 minute', 30);
      elsif n = 7 then perform break_book(d + 1, (d + 1 + time '09:00') at time zone tz, 30);
      else perform break_book(d, (d + time '09:00') at time zone tz, 30, mates[1]); end if;
      err := null;
    exception when others then err := sqlerrm; end;
    if err is distinct from (array['You already have a break booked then.', 'That is more than the shift''s 60 minutes of break.', 'Breaks on this shift can be booked between 8 AM and 1 PM.',
      'Breaks on this shift can be booked between 8 AM and 1 PM.', 'A booked break is 30 or 60 minutes.', 'That time has already passed.', 'Breaks can be booked for today and tomorrow.', 'Not allowed'])[n]
      then raise exception 'FAIL: refusal % %', n, err; end if;
  end loop;
  b2 := break_book(d, (d + time '10:00') at time zone tz, 60, null, b1);
  if (select count(*) from break_bookings where person_id = ahmad.id) <> 1 then raise exception 'FAIL: move'; end if;
  perform break_cancel(b2);

  -- 3. Two at once, then it is full for the agent, but a lead can still add someone. The person hears about it, in the app.
  perform set_config('request.jwt.claims', json_build_object('sub', lead.auth_user_id, 'role', 'authenticated')::text, true);
  perform break_book(d, (d + time '10:00') at time zone tz, 60, mates[1]);
  b3 := break_book(d, (d + time '10:30') at time zone tz, 30, mates[2]);
  perform set_config('request.jwt.claims', json_build_object('sub', ahmad.auth_user_id, 'role', 'authenticated')::text, true);
  begin perform break_book(d, (d + time '10:00') at time zone tz, 60); err := null; exception when others then err := sqlerrm; end;
  if err is distinct from 'That time is full. Pick another one.' then raise exception 'FAIL: full %', err; end if;
  b1 := break_book(d, (d + time '10:00') at time zone tz, 30);   -- one place left in that half hour
  perform break_cancel(b1);
  begin perform break_cancel(b3); err := null; exception when others then err := sqlerrm; end;
  if err is distinct from 'Not allowed' then raise exception 'FAIL: cancel someone else %', err; end if;
  perform set_config('request.jwt.claims', json_build_object('sub', lead.auth_user_id, 'role', 'authenticated')::text, true);
  b1 := break_book(d, (d + time '10:00') at time zone tz, 60, ahmad.id);
  if not exists (select 1 from notifications where person_id = ahmad.id and kind = 'break' and body like '%10 AM to 11 AM') then raise exception 'FAIL: told'; end if;

  -- 4. Allowed times set on the shift; a split shift has nothing in its gap; a night shift runs past midnight.
  update shift_templates set break_from = '11:00', break_until = '12:00' where id = tpl;
  if jsonb_array_length(break_day(d, mates[3])->'slots') <> 2 then raise exception 'FAIL: own times'; end if;
  update shift_templates set break_from = null, break_until = null, segments = '[{"start":"06:00","end":"10:00"},{"start":"14:00","end":"19:00"}]' where id = tpl;
  j := break_day(d, mates[3]);
  if jsonb_array_length(j->'slots') <> 10 or j::text like '%' || to_char((d + time '12:00') at time zone tz at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI') || '%' then raise exception 'FAIL: split %', j; end if;
  update shift_templates set segments = '[{"start":"22:00","end":"06:00"}]' where id = tpl;
  j := break_day(d, mates[3]);
  if jsonb_array_length(j->'slots') <> 8 or (j->'slots'->0->>'at')::timestamptz <> (d + 1)::timestamp at time zone tz then raise exception 'FAIL: night %', j; end if;

  -- 5. The shift changed, so bookings that no longer fit go, and the person is told once.
  perform set_config('request.jwt.claims', '', true);
  perform breaks_tick(); perform breaks_tick();
  if exists (select 1 from break_bookings where date = d) or (select count(*) from notifications where person_id = ahmad.id and title = 'Your booked break was removed') <> 1 then raise exception 'FAIL: stale'; end if;

  -- 6. The reminder: once, within five minutes.
  update published_assignments pa set data = jsonb_build_object('kind', 'shift', 'shift_template_id', tpl) from schedule_weeks w
    where w.id = pa.week_id and w.version = pa.version and pa.date = d - 1 and pa.person_id = ahmad.id;
  update shift_templates set segments = jsonb_build_array(jsonb_build_object('start', '00:00', 'end', '00:00')) where id = tpl;
  insert into break_bookings(workspace_id, person_id, date, starts_at, minutes) values (ahmad.workspace_id, ahmad.id, (now() at time zone tz)::date, now() + interval '4 minutes', 30);
  perform breaks_tick(); perform breaks_tick();
  if (select count(*) from notifications where person_id = ahmad.id and title like 'Your break is at %') <> 1 then raise exception 'FAIL: reminder'; end if;

  -- 7. Who can call what.
  for o in select p.oid::regprocedure from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname in ('break_slots', 'break_text', 'breaks_tick', 'break_day', 'break_book', 'break_cancel') loop
    if has_function_privilege('anon', o, 'execute') then raise exception 'FAIL: anon %', o; end if;
    if has_function_privilege('authenticated', o, 'execute') <> (split_part(o::text, '(', 1) <> all(function_list)) then raise exception 'FAIL: signed in %', o; end if;
  end loop;
  if has_table_privilege('anon', 'break_bookings', 'select') or has_table_privilege('authenticated', 'break_bookings', 'insert') or has_table_privilege('authenticated', 'break_bookings', 'delete')
     or has_table_privilege('authenticated', 'break_bookings', 'update') then raise exception 'FAIL: table rights'; end if;
  begin perform break_day(d); err := null; exception when others then err := sqlerrm; end;
  if err is distinct from 'Not allowed' then raise exception 'FAIL: nobody signed in %', err; end if;

  -- 8. Another organization's people and bookings are out of reach, also for a lead. An agent reads teammates' coming breaks, not their past ones.
  insert into organizations(name, slug, is_test) values ('T-other', 't-other', true) returning id into o2;
  insert into workspaces(org_id, name) values (o2, 'T-other') returning id into w2;
  insert into people(org_id, workspace_id, full_name, display_name) values (o2, w2, 'P2', 'P2') returning id into p2;
  insert into break_bookings(workspace_id, person_id, date, starts_at, minutes) values (w2, p2, d, (d + time '10:00') at time zone tz, 30) returning id into bx;
  insert into break_bookings(workspace_id, person_id, date, starts_at, minutes) values (ahmad.workspace_id, mates[1], d, (d + time '10:00') at time zone tz, 30), (ahmad.workspace_id, mates[1], d - 9, (d - 9 + time '10:00') at time zone tz, 30);
  perform set_config('request.jwt.claims', json_build_object('sub', lead.auth_user_id, 'role', 'authenticated')::text, true);
  for n in 1..3 loop
    begin
      if n = 1 then perform break_day(d, p2); elsif n = 2 then perform break_book(d, (d + time '11:00') at time zone tz, 30, p2); else perform break_cancel(bx); end if;
      err := null;
    exception when others then err := sqlerrm; end;
    if err is distinct from 'Not allowed' then raise exception 'FAIL: other organization % %', n, err; end if;
  end loop;
  perform set_config('role', 'authenticated', true);
  if (select count(*) from break_bookings where person_id = mates[1]) <> 2 or exists (select 1 from break_bookings where id = bx) then raise exception 'FAIL: lead reads'; end if;
  perform set_config('request.jwt.claims', json_build_object('sub', ahmad.auth_user_id, 'role', 'authenticated')::text, true);
  if (select count(*) from break_bookings where person_id = mates[1]) <> 1 or exists (select 1 from break_bookings where id = bx) then raise exception 'FAIL: agent reads'; end if;
  perform set_config('role', 'postgres', true);
  raise exception 'TESTS PASSED';
end $$;
