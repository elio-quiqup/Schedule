-- SQL tests for notifications, published changes and "Got it".
-- Runs against the test org as real people (auth.uid() is switched inside one transaction) and
-- ALWAYS rolls back: the last statement raises 'TESTS PASSED'. A failed check raises 'FAIL: …'.
do $$
declare
  ws uuid; org uuid; lead people; ahmad people; mate people; tpl uuid; tpl2 uuid; wk date := '2027-03-01'; wid uuid; pv jsonb; n int; s text; v bigint; sr uuid; t notifications;
begin
  select p.* into lead from people p join auth.users u on u.id = p.auth_user_id where u.email = 'lead@cadence.test';
  select p.* into ahmad from people p join auth.users u on u.id = p.auth_user_id where u.email = 'agent@cadence.test';
  ws := ahmad.workspace_id; org := ahmad.org_id;
  select p.* into mate from people p where p.team_id = ahmad.team_id and p.id <> ahmad.id and p.active and p.auth_user_id is null and not p.off_rosters limit 1;
  select id into tpl from shift_templates where workspace_id = ws and not archived order by sort limit 1;
  select id into tpl2 from shift_templates where workspace_id = ws and not archived and segments <> (select segments from shift_templates where id = tpl) order by sort limit 1;
  if lead.id is null or mate.id is null or tpl2 is null then raise exception 'FAIL: setup'; end if;
  delete from assignments where workspace_id = ws and date between wk and wk + 6;
  delete from notifications;
  insert into assignments(workspace_id, person_id, date, kind, shift_template_id) select ws, p, wk + d, 'shift', tpl from unnest(array[ahmad.id, mate.id]) p, generate_series(0, 4) d;

  -- 1. An agent can't publish or preview.
  perform set_config('request.jwt.claims', json_build_object('sub', ahmad.auth_user_id, 'role', 'authenticated')::text, true);
  begin perform publish_week(ws, wk); raise exception 'FAIL: agent published'; exception when others then if sqlerrm like 'FAIL%' then raise; end if; end;
  begin perform publish_preview(ws, wk); raise exception 'FAIL: agent previewed'; exception when others then if sqlerrm like 'FAIL%' then raise; end if; end;

  -- 2. First publish tells everyone on it, once, and saves no changes.
  perform set_config('request.jwt.claims', json_build_object('sub', lead.auth_user_id, 'role', 'authenticated')::text, true);
  pv := publish_preview(ws, wk);
  if not (pv->>'first')::boolean or (pv->>'people')::int <> 2 then raise exception 'FAIL: first preview %', pv; end if;
  perform publish_week(ws, wk);
  select id into wid from schedule_weeks where workspace_id = ws and week_start = wk;
  select count(*) into n from notifications where kind = 'schedule_published';
  if n <> 2 then raise exception 'FAIL: first publish told %', n; end if;
  if exists (select 1 from schedule_changes where week_id = wid) then raise exception 'FAIL: changes on first publish'; end if;

  -- 3. An update tells only the person affected, with old → new.
  update assignments set shift_template_id = tpl2 where person_id = ahmad.id and date = wk + 1;
  pv := publish_preview(ws, wk);
  if jsonb_array_length(pv->'changes') <> 1 then raise exception 'FAIL: update preview %', pv; end if;
  perform publish_week(ws, wk);
  select count(*), max(body) into n, s from notifications where kind = 'schedule_changed';
  if n <> 1 or s not like 'Tue 2 Mar: % → %' then raise exception 'FAIL: update told %, %', n, s; end if;
  if not exists (select 1 from notifications where kind = 'schedule_changed' and person_id = ahmad.id) then raise exception 'FAIL: wrong person'; end if;

  -- 4. Publishing again with nothing changed tells nobody; publishing quietly keeps the change but tells nobody.
  perform publish_week(ws, wk);
  delete from assignments where person_id = mate.id and date = wk + 2;
  perform publish_week(ws, wk, false);
  select count(*) into n from notifications where kind = 'schedule_changed';
  if n <> 1 then raise exception 'FAIL: quiet publish told someone'; end if;
  if not exists (select 1 from schedule_changes where week_id = wid and person_id = mate.id and after is null and before->>'kind' = 'shift') then raise exception 'FAIL: removed day not saved'; end if;

  -- 5. A broken time never blocks a publish.
  update assignments set segments = '[{"start":"","end":"9"}]' where person_id = mate.id and date = wk + 3;
  perform publish_week(ws, wk);

  -- 6. "Got it" is per person, only moves forward, and can't run past what exists.
  perform set_config('request.jwt.claims', json_build_object('sub', ahmad.auth_user_id, 'role', 'authenticated')::text, true);
  select max(id) into v from schedule_changes where week_id = wid;
  perform schedule_ack(wid, 9223372036854775807);
  if (select last_change_id from schedule_seen where week_id = wid and person_id = ahmad.id) <> v then raise exception 'FAIL: ack'; end if;
  perform schedule_ack(wid, v - 1);
  if (select last_change_id from schedule_seen where week_id = wid and person_id = ahmad.id) <> v then raise exception 'FAIL: ack went back'; end if;

  -- 7. Row rules, as the agent: only their own notifications; no direct writes; internals closed.
  set local role authenticated;
  if exists (select 1 from notifications where person_id <> ahmad.id) then raise exception 'FAIL: reads others'; end if;
  select count(*) into n from notifications; if n < 2 then raise exception 'FAIL: cannot read own (%)', n; end if;
  begin insert into notifications(person_id, kind, title) values (mate.id, 'x', 'x'); raise exception 'FAIL: wrote'; exception when insufficient_privilege then null; end;
  begin perform notify_person(mate.id, 'x', 'x', 'x', '/x'); raise exception 'FAIL: notify_person open'; exception when insufficient_privilege then null; end;
  begin perform push_claim(); raise exception 'FAIL: push_claim open'; exception when insufficient_privilege then null; end;
  begin perform 1 from push_subscriptions; raise exception 'FAIL: subscriptions open'; exception when insufficient_privilege then null; end;
  begin perform push_subscribe('https://evil.example/x', repeat('a', 87), repeat('a', 22)); raise exception 'FAIL: bad address'; exception when raise_exception then if sqlerrm like 'FAIL%' then raise; end if; end;
  begin perform push_subscribe('https://fcm.googleapis.com.evil.example/x', repeat('a', 87), repeat('a', 22)); raise exception 'FAIL: lookalike address'; exception when raise_exception then if sqlerrm like 'FAIL%' then raise; end if; end;
  perform notifications_read(null);
  reset role;
  if exists (select 1 from notifications where person_id = ahmad.id and read_at is null) or not exists (select 1 from notifications where person_id = mate.id and read_at is null) then raise exception 'FAIL: read marks'; end if;

  -- 8. A swap: partner, then approvers, then both. The published change is kept as a swap.
  delete from notifications;
  update assignments set segments = null where person_id = mate.id;
  perform set_config('request.jwt.claims', json_build_object('sub', ahmad.auth_user_id, 'role', 'authenticated')::text, true);
  sr := swap_request(mate.id, array[wk + 1]);
  if not exists (select 1 from notifications where person_id = mate.id and kind = 'swap') then raise exception 'FAIL: partner not told'; end if;
  update swap_requests set status = 'pending_approval' where id = sr;  -- the partner has no login here
  if not exists (select 1 from notifications where person_id = lead.id and kind = 'swap') then raise exception 'FAIL: approver not told'; end if;
  perform set_config('request.jwt.claims', json_build_object('sub', lead.auth_user_id, 'role', 'authenticated')::text, true);
  perform swap_decide(sr, true);
  select count(*) into n from notifications where title like '%was approved'; if n <> 2 then raise exception 'FAIL: swap result told %', n; end if;
  select count(*) into n from schedule_changes where week_id = wid and source = 'swap'; if n <> 2 then raise exception 'FAIL: swap changes %', n; end if;

  -- 9. Tasks: one notification for several, none for your own or for recurring ones.
  delete from notifications;
  insert into tasks(workspace_id, team_id, title, date, assignee_id, status, priority, source, created_by) select ws, ahmad.team_id, 'T' || i, wk, ahmad.id, 'todo', 'normal', 'one_off', lead.id from generate_series(1, 3) i;
  insert into tasks(workspace_id, team_id, title, date, assignee_id, status, priority, source, created_by) values (ws, mate.team_id, 'R', wk, mate.id, 'todo', 'normal', 'recurring', lead.id), (ws, ahmad.team_id, 'mine', wk, lead.id, 'todo', 'normal', 'one_off', lead.id);
  select count(*) into n from notifications; select * into t from notifications limit 1;
  if n <> 1 or t.title <> '3 new tasks' then raise exception 'FAIL: tasks %, %', n, t.title; end if;

  -- 10. Corrections: managers are told, then the person.
  perform set_config('request.jwt.claims', json_build_object('sub', ahmad.auth_user_id, 'role', 'authenticated')::text, true);
  insert into attendance_corrections(workspace_id, person_id, date, want_clock_in, reason, status) values (ws, ahmad.id, current_date - 1, now() - interval '1 day', 'test', 'pending') returning id into sr;
  if not exists (select 1 from notifications where person_id = lead.id and kind = 'correction') then raise exception 'FAIL: manager not told'; end if;
  perform set_config('request.jwt.claims', json_build_object('sub', lead.auth_user_id, 'role', 'authenticated')::text, true);
  update attendance_corrections set status = 'rejected', decision_note = 'no' where id = sr;
  if not exists (select 1 from notifications where person_id = ahmad.id and title like 'Your correction for % was rejected') then raise exception 'FAIL: person not told'; end if;

  -- 11. The hourly job tells each person once.
  update fixed_off_settings set enabled = true, days_per_month = 1, opens_days_before = 60, closes_days_before = 0 where workspace_id = ws;
  perform notifications_tick(); select count(*) into n from notifications where kind = 'fixed_off';
  perform notifications_tick();
  if n = 0 or n <> (select count(*) from notifications where kind = 'fixed_off') then raise exception 'FAIL: tick %', n; end if;

  raise exception 'TESTS PASSED (rolled back). Update text: %', s;
end $$;
