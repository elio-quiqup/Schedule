-- SQL tests for announcements, overtime and half-day requests. Runs in the test org and ALWAYS rolls back
-- (the last statement raises 'TESTS PASSED'). A failed check raises 'FAIL: …'.
do $$
declare
  ws uuid; cs uuid; lead people; ahmad people; b people; c people; wk uuid; tpl uuid; t2 uuid; lt uuid; a1 uuid; ot uuid; hd uuid; j jsonb; n int; org2 uuid; ws2 uuid;
  mon date := date_trunc('week', current_date)::date + 14; d date := date_trunc('week', current_date)::date + 15; ends timestamptz; starts timestamptz;
  as_who text := 'select set_config(''request.jwt.claims'', json_build_object(''sub'', %L, ''role'', ''authenticated'')::text, true)';
begin
  select p.* into lead from people p join auth.users u on u.id = p.auth_user_id where u.email = 'lead@cadence.test';
  select p.* into ahmad from people p join auth.users u on u.id = p.auth_user_id where u.email = 'agent@cadence.test';
  ws := ahmad.workspace_id; cs := ahmad.team_id;
  select p.* into b from people p where p.team_id = cs and p.id <> ahmad.id and p.active and not p.off_rosters order by p.id limit 1;
  select p.* into c from people p where p.team_id = cs and p.id not in (ahmad.id, b.id) and p.active and not p.off_rosters order by p.id limit 1;
  select id into lt from leave_types where org_id = lead.org_id and kind <> 'sick' and not archived order by sort limit 1;
  insert into shift_templates(workspace_id, name, segments, color) values (ws, 'T-six', '[{"start":"06:00","end":"15:00"}]', '#888888') returning id into tpl;
  insert into shift_templates(workspace_id, name, segments, color) values (ws, 'T-ten', '[{"start":"10:00","end":"19:00"}]', '#888888') returning id into t2;
  starts := (d + time '15:00') at time zone 'Asia/Beirut'; ends := (d + time '05:00') at time zone 'Asia/Beirut';
  delete from assignments where workspace_id = ws and date = d;
  insert into assignments(workspace_id, person_id, date, kind, shift_template_id) values (ws, ahmad.id, d, 'shift', tpl), (ws, b.id, d, 'shift', tpl), (ws, c.id, d, 'shift', t2);
  update schedule_weeks set status = 'published', version = 1, has_unpublished_changes = false where workspace_id = ws and week_start = mon returning id into wk;
  delete from published_assignments where week_id = wk;
  insert into published_assignments(week_id, version, person_id, date, data)
    select wk, 1, x.person_id, x.date, to_jsonb(x) - 'updated_by' - 'updated_at' from assignments x where x.workspace_id = ws and x.date = d;

  -- 1. Agents can't send, look at the board or change the tables. Signed out: nothing.
  execute format(as_who, ahmad.auth_user_id);
  perform set_config('role', 'authenticated', true);
  begin perform announcement_send(ws, 'announcement', 'x', null, '{}', '{}', null, null, null, null, null, null, now() + interval '1 hour'); raise exception 'FAIL: agent sent'; exception when raise_exception then if sqlerrm like 'FAIL%' then raise; end if; end;
  begin perform announcements_board(ws); raise exception 'FAIL: agent board'; exception when raise_exception then if sqlerrm like 'FAIL%' then raise; end if; end;
  begin perform request_apply(null, ahmad.id, 'ot_add'); raise exception 'FAIL: inner open'; exception when insufficient_privilege then null; end;
  begin insert into announcement_people(announcement_id, person_id, workspace_id) values (gen_random_uuid(), ahmad.id, ws); raise exception 'FAIL: insert open'; exception when insufficient_privilege then null; end;
  perform set_config('role', 'anon', true);
  begin perform announcements_mine(); raise exception 'FAIL: anon'; exception when insufficient_privilege then null; end;
  perform set_config('role', 'postgres', true);

  -- 2. An announcement to one team: that team without the sender, a notification each, seen and got it.
  execute format(as_who, lead.auth_user_id);
  a1 := announcement_send(ws, 'announcement', 'T-hello', 'Body', array[cs], '{}', null, null, null, null, null, null, now() + interval '1 hour');
  if (select count(*) from announcement_people where announcement_id = a1) <> (select count(*) from people where team_id = cs and active and not off_rosters) then raise exception 'FAIL: audience'; end if;
  if not exists (select 1 from notifications where person_id = ahmad.id and title = 'T-hello') then raise exception 'FAIL: not told'; end if;
  execute format(as_who, ahmad.auth_user_id);
  perform announcement_seen(array[a1]); perform announcement_got_it(a1);
  if not exists (select 1 from announcement_people where announcement_id = a1 and person_id = ahmad.id and seen_at is not null and got_it_at is not null) then raise exception 'FAIL: got it'; end if;
  if exists (select 1 from announcement_people where announcement_id = a1 and person_id <> ahmad.id and seen_at is not null) then raise exception 'FAIL: seen for others'; end if;
  perform set_config('role', 'authenticated', true);
  select count(*) into n from announcement_people; if n <> (select jsonb_array_length(announcements_mine()->'items')) then raise exception 'FAIL: agent sees others'; end if;
  perform set_config('role', 'postgres', true);

  -- 3. Set for later: not visible and not told until it starts; the clock sends it once.
  execute format(as_who, lead.auth_user_id);
  a1 := announcement_send(ws, 'announcement', 'T-later', null, array[cs], '{}', null, null, null, null, null, now() + interval '1 hour', now() + interval '2 hours');
  if exists (select 1 from notifications where title = 'T-later') then raise exception 'FAIL: told early'; end if;
  execute format(as_who, ahmad.auth_user_id);
  if announcements_mine()->'items' @> '[{"title":"T-later"}]' or announcements_mine()->>'next_at' is null then raise exception 'FAIL: shown early'; end if;
  perform set_config('role', 'authenticated', true);
  if exists (select 1 from announcements where id = a1) then raise exception 'FAIL: readable early'; end if;
  perform set_config('role', 'postgres', true);
  update announcements set starts_at = now() - interval '1 minute' where id = a1;
  perform set_config('request.jwt.claims', '{}', true);   -- the clock isn't anyone
  perform announcements_tick(); perform announcements_tick();
  if (select count(*) from notifications where title = 'T-later' and person_id = ahmad.id) <> 1 then raise exception 'FAIL: clock'; end if;

  -- 4. Bad requests are refused.
  execute format(as_who, lead.auth_user_id);
  begin perform announcement_send(ws, 'overtime', null, null, array[cs], '{}', d, '15:00', '16:00', 1, null, null, starts + interval '1 hour'); raise exception 'FAIL: ends after the hours start'; exception when raise_exception then if sqlerrm not like 'It has to stop%' then raise; end if; end;
  begin perform announcement_send(ws, 'overtime', null, null, array[cs], array[tpl], d, '08:00', '09:00', 1, null, null, ends); raise exception 'FAIL: inside their hours'; exception when raise_exception then if sqlerrm not like 'Nobody%' then raise; end if; end;
  begin perform announcement_send(ws, 'half_day', null, null, array[cs], array[tpl], d, '11:00', '15:00', 1, (select id from leave_types where org_id = lead.org_id and kind = 'sick' limit 1), null, ends); raise exception 'FAIL: sick as half day'; exception when raise_exception then if sqlerrm not like 'Pick a leave%' then raise; end if; end;
  begin perform announcement_send(ws, 'announcement', 'x', null, array[gen_random_uuid()], '{}', null, null, null, null, null, null, now() + interval '1 hour'); raise exception 'FAIL: unknown team'; exception when raise_exception then if sqlerrm like 'FAIL%' then raise; end if; end;

  -- 5. Overtime for the 6–3 shift only, one place: Ahmad takes it, the schedule has it, B comes too late.
  j := announcement_preview(ws, 'overtime', array[cs], array[tpl], d, '15:00', '16:00');
  if jsonb_array_length(j->'people') <> 2 or not (j->>'published')::boolean then raise exception 'FAIL: preview %', j; end if;
  ot := announcement_send(ws, 'overtime', null, null, array[cs], array[tpl], d, '15:00', '16:00', 1, null, null, ends);
  if (select count(*) from announcement_people where announcement_id = ot) <> 2 then raise exception 'FAIL: overtime audience'; end if;
  insert into announcement_people(announcement_id, person_id, workspace_id) values (ot, c.id, ws);   -- C's shift changed after it was sent
  execute format(as_who, ahmad.auth_user_id);
  if announcement_answer(ot, false) <> 'declined' then raise exception 'FAIL: decline'; end if;
  if announcement_answer(ot, true) <> 'approved' then raise exception 'FAIL: accept'; end if;
  if (select data->'overtime_segments'->0->>'start' from published_assignments where week_id = wk and person_id = ahmad.id and date = d) is distinct from '15:00' then raise exception 'FAIL: published overtime'; end if;
  if (select overtime_segments->0->>'request' from assignments where person_id = ahmad.id and date = d) is distinct from ot::text then raise exception 'FAIL: draft overtime'; end if;
  if (select has_unpublished_changes from schedule_weeks where id = wk) then raise exception 'FAIL: week marked unpublished'; end if;
  if (select source from schedule_changes where week_id = wk and person_id = ahmad.id order by id desc limit 1) is distinct from 'request' then raise exception 'FAIL: change source'; end if;
  if not exists (select 1 from notifications where person_id = lead.id and title like '%accepted your overtime%') then raise exception 'FAIL: lead not told'; end if;
  begin perform announcement_answer(ot, false); raise exception 'FAIL: changed their mind'; exception when raise_exception then if sqlerrm like 'FAIL%' then raise; end if; end;
  begin perform announcement_decide(ot, ahmad.id, false); raise exception 'FAIL: agent decided'; exception when raise_exception then if sqlerrm like 'FAIL%' then raise; end if; end;
  -- Someone else can't take a filled one; nor can someone on the wrong shift once it is open again.
  update people set auth_user_id = null where id = ahmad.id;
  update people set auth_user_id = ahmad.auth_user_id where id = b.id;
  begin perform announcement_answer(ot, true); raise exception 'FAIL: overfilled'; exception when raise_exception then if sqlerrm not like '%places are taken%' then raise; end if; end;
  update people set auth_user_id = null where id = b.id;
  -- The lead takes Ahmad off: overtime gone from both, place open.
  execute format(as_who, lead.auth_user_id);
  perform announcement_decide(ot, ahmad.id, false, 'Not needed');
  if (select nullif(data->'overtime_segments', 'null') from published_assignments where week_id = wk and person_id = ahmad.id and date = d) is not null
     or (select overtime_segments from assignments where person_id = ahmad.id and date = d) is not null then raise exception 'FAIL: overtime left behind'; end if;
  update people set auth_user_id = ahmad.auth_user_id where id = c.id;
  execute format(as_who, ahmad.auth_user_id);
  begin perform announcement_answer(ot, true); raise exception 'FAIL: wrong shift'; exception when raise_exception then if sqlerrm not like '%another shift%' then raise; end if; end;
  update people set auth_user_id = null where id = c.id;
  update people set auth_user_id = ahmad.auth_user_id where id = ahmad.id;

  -- 6. Half day: pending keeps the hours; the lead confirms and the hours go; taking it back restores them.
  execute format(as_who, lead.auth_user_id);
  hd := announcement_send(ws, 'half_day', null, null, array[cs], array[tpl], d, '11:00', '15:00', 2, lt, null, ends);
  insert into announcement_people(announcement_id, person_id, workspace_id) values (hd, lead.id, ws);
  execute format(as_who, ahmad.auth_user_id);
  if announcement_answer(hd, true) <> 'pending' then raise exception 'FAIL: half pending'; end if;
  select data into j from published_assignments where week_id = wk and person_id = ahmad.id and date = d;
  if j->'partial_leave'->>'status' <> 'pending' or cell_segments(j) <> '[{"start":"06:00","end":"15:00"}]' then raise exception 'FAIL: pending %', j; end if;
  if exists (select 1 from schedule_changes where week_id = wk and person_id = ahmad.id and (after->>'partial_leave' is not null)) then raise exception 'FAIL: pending in the history everyone reads'; end if;
  begin perform swap_request(b.id, array[d]); raise exception 'FAIL: swapped a half day'; exception when raise_exception then if sqlerrm not like '%half day of leave%' then raise; end if; end;
  begin perform announcement_decide(hd, ahmad.id, true); raise exception 'FAIL: own approval'; exception when raise_exception then if sqlerrm like 'FAIL%' then raise; end if; end;
  execute format(as_who, lead.auth_user_id);
  begin update announcement_people set status = 'pending', answer = 'accepted' where announcement_id = hd and person_id = lead.id;
    perform announcement_decide(hd, lead.id, true); raise exception 'FAIL: lead approved own'; exception when raise_exception then if sqlerrm not like 'Someone else%' then raise; end if; end;
  perform announcement_decide(hd, ahmad.id, true);
  select data into j from published_assignments where week_id = wk and person_id = ahmad.id and date = d;
  if j->'segments' <> '[{"start":"06:00","end":"11:00"}]' or j->'partial_leave'->>'status' <> 'approved' then raise exception 'FAIL: approved %', j; end if;
  if (select segments from assignments where person_id = ahmad.id and date = d) <> '[{"start":"06:00","end":"11:00"}]' then raise exception 'FAIL: draft half'; end if;
  if (select has_unpublished_changes from schedule_weeks where id = wk) then raise exception 'FAIL: week marked after half day'; end if;
  perform announcement_decide(hd, ahmad.id, false);
  select data into j from published_assignments where week_id = wk and person_id = ahmad.id and date = d;
  if cell_segments(j) <> '[{"start":"06:00","end":"15:00"}]' or jsonb_typeof(j->'partial_leave') = 'object' then raise exception 'FAIL: not restored %', j; end if;
  if exists (select 1 from assignments where person_id = ahmad.id and date = d and (segments is not null or partial_leave is not null)) then raise exception 'FAIL: draft not restored'; end if;

  if exists (select 1 from schedule_changes where week_id = wk and after->'partial_leave'->>'status' = 'pending') then raise exception 'FAIL: pending logged'; end if;

  -- The draft matters too: a day being changed can't be accepted, and a day changed since can't be confirmed.
  hd := announcement_send(ws, 'half_day', null, null, array[cs], array[tpl], d, '11:00', '15:00', 2, lt, null, ends);
  execute format(as_who, ahmad.auth_user_id);
  update assignments set kind = 'off', shift_template_id = null where person_id = ahmad.id and date = d;
  begin perform announcement_answer(hd, true); raise exception 'FAIL: accepted over a changed draft'; exception when raise_exception then if sqlerrm not like 'Your lead is changing%' then raise; end if; end;
  update assignments set kind = 'shift', shift_template_id = tpl where person_id = ahmad.id and date = d;
  perform announcement_answer(hd, true);
  execute format(as_who, lead.auth_user_id);
  update assignments set partial_leave = null, segments = '[{"start":"06:00","end":"12:00"}]' where person_id = ahmad.id and date = d;
  begin perform announcement_decide(hd, ahmad.id, true); raise exception 'FAIL: confirmed a changed day'; exception when raise_exception then if sqlerrm not like 'That day changed%' then raise; end if; end;
  if not announcement_decide(hd, ahmad.id, false) then raise exception 'FAIL: turned down'; end if;
  update assignments set segments = null where person_id = ahmad.id and date = d;

  -- Stopped before it started: never readable.
  a1 := announcement_send(ws, 'announcement', 'T-cancelled', null, array[cs], '{}', null, null, null, null, null, now() + interval '1 hour', now() + interval '2 hours');
  perform announcement_stop(a1);
  update announcements set stopped_at = now() - interval '2 hours', starts_at = now() - interval '1 hour' where id = a1;
  execute format(as_who, ahmad.auth_user_id);
  if announcements_mine()->'items' @> '[{"title":"T-cancelled"}]' then raise exception 'FAIL: cancelled one shown'; end if;
  perform set_config('role', 'authenticated', true);
  if exists (select 1 from announcement_people where announcement_id = a1) or exists (select 1 from announcements) then raise exception 'FAIL: agent reads the table'; end if;
  perform set_config('role', 'postgres', true);

  -- Another organization: refused, and its people never join the audience.
  insert into organizations(name, slug, is_test) values ('T-other', 't-other', true) returning id into org2;
  insert into workspaces(org_id, name) values (org2, 'T-other') returning id into ws2;
  execute format(as_who, lead.auth_user_id);
  begin perform announcement_send(ws2, 'announcement', 'x', null, '{}', '{}', null, null, null, null, null, null, now() + interval '1 hour'); raise exception 'FAIL: other organization'; exception when raise_exception then if sqlerrm <> 'Not allowed' then raise; end if; end;
  begin insert into people(org_id, workspace_id, full_name, display_name, color) values (org2, ws, 'T-x', 'T-x', '#888888'); raise exception 'FAIL: person in another organization''s workspace'; exception when raise_exception then if sqlerrm like 'FAIL%' then raise; end if; end;

  -- A lead of one organization can't touch or read another's.
  insert into announcements(workspace_id, kind, title, date, start_time, end_time, needed, ends_at) values (ws2, 'overtime', 'T-theirs', d, '15:00', '16:00', 1, ends) returning id into a1;
  insert into announcement_people(announcement_id, person_id, workspace_id, answer, status) values (a1, ahmad.id, ws2, 'accepted', 'approved');
  begin perform announcement_stop(a1); raise exception 'FAIL: stopped theirs'; exception when raise_exception then if sqlerrm <> 'Not allowed' then raise; end if; end;
  begin perform announcement_decide(a1, ahmad.id, false); raise exception 'FAIL: decided theirs'; exception when raise_exception then if sqlerrm <> 'Not allowed' then raise; end if; end;
  begin perform announcements_board(ws2); raise exception 'FAIL: board of theirs'; exception when raise_exception then if sqlerrm <> 'Not allowed' then raise; end if; end;
  begin perform announcement_preview(ws2, 'announcement', '{}', '{}', null, null, null); raise exception 'FAIL: preview of theirs'; exception when raise_exception then if sqlerrm <> 'Not allowed' then raise; end if; end;
  perform set_config('role', 'authenticated', true);
  if exists (select 1 from announcements where id = a1) or exists (select 1 from announcement_people where announcement_id = a1) then raise exception 'FAIL: reads theirs'; end if;
  perform set_config('role', 'postgres', true);
  delete from announcements where id = a1;
  begin perform announcement_send(ws, 'announcement', repeat('x', 121), null, '{}', '{}', null, null, null, null, null, null, now() + interval '1 hour'); raise exception 'FAIL: long title'; exception when raise_exception then if sqlerrm not like 'That is too long%' then raise; end if; end;
  -- Deleting a workspace with people in its teams still works.
  insert into teams(workspace_id, name) values (ws2, 'T-team') returning id into t2;
  insert into people(org_id, workspace_id, team_id, full_name, display_name, color) values (org2, ws2, t2, 'T-y', 'T-y', '#888888');
  delete from workspaces where id = ws2;

  -- 7. Stopped or over: no more answers.
  execute format(as_who, lead.auth_user_id);
  insert into announcements(workspace_id, kind, title, date, start_time, end_time, needed, ends_at, created_by) values (ws, 'overtime', 'T-stop', d, '15:00', '16:00', 1, ends, lead.id) returning id into ot;
  insert into announcement_people(announcement_id, person_id, workspace_id) values (ot, ahmad.id, ws);
  perform announcement_stop(ot);
  execute format(as_who, ahmad.auth_user_id);
  begin perform announcement_answer(ot, true); raise exception 'FAIL: answered a stopped one'; exception when raise_exception then if sqlerrm not like '%has ended%' then raise; end if; end;

  -- 8. The hours left, in the shapes that matter.
  if half_day_left('[{"start":"06:00","end":"15:00"}]', '09:00', '12:00') <> '[{"start":"06:00","end":"09:00"},{"start":"12:00","end":"15:00"}]' then raise exception 'FAIL: middle'; end if;
  if half_day_left('[{"start":"18:00","end":"03:00"}]', '23:00', '03:00') <> '[{"start":"18:00","end":"23:00"}]' then raise exception 'FAIL: overnight end'; end if;
  if half_day_left('[{"start":"18:00","end":"03:00"}]', '00:00', '03:00') <> '[{"start":"18:00","end":"00:00"}]' then raise exception 'FAIL: after midnight'; end if;
  if half_day_left('[{"start":"08:00","end":"12:00"},{"start":"14:00","end":"18:00"}]', '14:00', '18:00') <> '[{"start":"08:00","end":"12:00"}]' then raise exception 'FAIL: split'; end if;
  if half_day_left('[{"start":"06:00","end":"15:00"}]', '06:00', '15:00') is not null or half_day_left('[{"start":"06:00","end":"15:00"}]', '14:00', '16:00') is not null then raise exception 'FAIL: whole or outside'; end if;

  raise exception 'TESTS PASSED';
end $$;
