-- SQL tests for the check-out rules. Signs in as Ahmad inside one transaction and ALWAYS
-- rolls back: the last statement raises 'TESTS PASSED …'; a failed check raises 'FAIL: …'.
do $$
declare
  ws uuid := 'e40f784b-033d-4c35-a846-662076a9a245';
  login uuid; ahmad uuid; err text; d record; log text[] := '{}';
begin
  select auth_user_id, id into login, ahmad from people where display_name = 'Ahmad' and workspace_id = ws;
  perform set_config('request.jwt.claims', json_build_object('sub', login, 'role', 'authenticated')::text, true);
  update attendance_settings set allow_unscheduled = true, clock_in_early_min = 1440, undo_checkout_min = 10 where workspace_id = ws;
  delete from attendance_days where person_id = ahmad;

  perform att_clock('in');
  perform att_clock('break_start');
  begin perform att_clock('out'); raise exception 'FAIL: checked out during a break';
  exception when others then err := sqlerrm; end;
  if err not like 'End your break first%' then raise exception 'FAIL break message: %', err; end if;
  log := log || 'check-out refused during a break'::text;

  perform att_clock('break_end');
  perform att_clock('meeting_start');
  begin perform att_clock('out'); raise exception 'FAIL: checked out during a meeting';
  exception when others then err := sqlerrm; end;
  if err not like 'End your meeting first%' then raise exception 'FAIL meeting message: %', err; end if;
  perform att_clock('meeting_end');
  log := log || 'check-out refused during a meeting'::text;

  perform att_clock('out');
  begin perform att_clock('in'); raise exception 'FAIL: checked in twice';
  exception when others then err := sqlerrm; end;
  if err not like 'You already checked out%Undo check-out%' then raise exception 'FAIL second check-in message: %', err; end if;
  log := log || 'second check-in refused, points to Undo'::text;

  perform att_clock('undo_out');
  select * into d from attendance_days where person_id = ahmad;
  if d.clock_out is not null then raise exception 'FAIL: undo left clock_out'; end if;
  begin perform att_clock('undo_out'); raise exception 'FAIL: undo while checked in';
  exception when others then err := sqlerrm; end;
  if err <> 'You are already checked in' then raise exception 'FAIL undo-while-in message: %', err; end if;
  if not exists (select 1 from attendance_events where day_id = d.id and action = 'clock_out_undone') then raise exception 'FAIL: no undo event'; end if;
  log := log || 'undo within 10 min reopens the day and is logged'::text;

  perform att_clock('out');
  update attendance_days set clock_out = now() - interval '11 minutes', clock_in = now() - interval '5 hours' where person_id = ahmad;
  begin perform att_clock('undo_out'); raise exception 'FAIL: undo after the window';
  exception when others then err := sqlerrm; end;
  if err not like 'It''s too late%' then raise exception 'FAIL late undo message: %', err; end if;
  log := log || 'undo refused after 10 min'::text;

  raise exception 'TESTS PASSED: %', array_to_string(log, ' · ');
end $$;
