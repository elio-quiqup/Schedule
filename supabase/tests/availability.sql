-- SQL tests for the "few teammates left" warning. Runs in the test org and ALWAYS rolls back
-- (the last statement raises 'TESTS PASSED'). A failed check raises 'FAIL: …'.
do $$
declare
  ws uuid; cs uuid; lead people; ahmad people; b people; c people; j jsonb; d uuid; tk uuid; tk2 uuid; tpl uuid; n int; a_day uuid; b_day uuid; c_day uuid; maq uuid;
  today date := current_date;
begin
  select p.* into lead from people p join auth.users u on u.id = p.auth_user_id where u.email = 'lead@cadence.test';
  select p.* into ahmad from people p join auth.users u on u.id = p.auth_user_id where u.email = 'agent@cadence.test';
  ws := ahmad.workspace_id; cs := ahmad.team_id;
  select p.* into b from people p where p.team_id = cs and p.id <> ahmad.id and p.active and not p.off_rosters order by p.id limit 1;
  select p.* into c from people p where p.team_id = cs and p.id not in (ahmad.id, b.id) and p.active and not p.off_rosters order by p.id limit 1;
  if lead.id is null or c.id is null then raise exception 'FAIL: setup'; end if;
  update integrations set enabled = false where workspace_id = ws;
  delete from attendance_days where workspace_id = ws and (clock_out is null or date >= today - 1);
  update tasks set status = 'todo' where workspace_id = ws and status = 'in_progress';
  insert into attendance_days(workspace_id, person_id, date, clock_in) values (ws, ahmad.id, today, now() - interval '1 hour') returning id into a_day;
  insert into attendance_days(workspace_id, person_id, date, clock_in) values (ws, b.id, today, now() - interval '1 hour') returning id into b_day;
  insert into attendance_days(workspace_id, person_id, date, clock_in) values (ws, c.id, today, now() - interval '1 hour') returning id into c_day;
  perform set_config('request.jwt.claims', json_build_object('sub', ahmad.auth_user_id, 'role', 'authenticated')::text, true);

  -- 1. No rule: no warning. Limit 1 with two left: no warning, and no names. Limit 2: warning naming both.
  delete from team_rules where team_id = cs;
  if (availability_check()->>'warn')::boolean then raise exception 'FAIL: warned without a rule'; end if;
  insert into team_rules(team_id, warn_left) values (cs, 1);
  j := availability_check();
  if (j->>'warn')::boolean or j ? 'people' or (j->>'limit')::int <> 1 then raise exception 'FAIL: limit 1 %', j; end if;
  update team_rules set warn_left = 2 where team_id = cs;
  j := availability_check();
  if not (j->>'warn')::boolean or not (j->'people') ? b.display_name then raise exception 'FAIL: limit 2 %', j; end if;

  -- 2. A teammate on a break, or on an offline task, isn't left. On a task that stays online, they are.
  insert into attendance_breaks(day_id, started_at, kind) values (b_day, now(), 'break');
  if jsonb_array_length(availability_check()->'people') <> 1 then raise exception 'FAIL: break counted'; end if;
  insert into tasks(workspace_id, team_id, title, date, assignee_id, status, offline) values (ws, cs, 'T-off', today, c.id, 'in_progress', false) returning id into tk;
  if jsonb_array_length(availability_check()->'people') <> 1 then raise exception 'FAIL: online task excluded'; end if;
  update tasks set offline = true where id = tk;
  if jsonb_array_length(availability_check()->'people') <> 0 then raise exception 'FAIL: offline task counted'; end if;
  update tasks set status = 'todo' where id = tk;

  -- 3. A check-in forgotten two days ago doesn't count.
  update attendance_days set clock_in = now() - interval '30 hours' where id = c_day;
  if jsonb_array_length(availability_check()->'people') <> 0 then raise exception 'FAIL: old check-in counted'; end if;
  update attendance_days set clock_in = now() - interval '1 hour' where id = c_day;

  -- 4. Platforms: fresh "away" on the only platform = not left; stale = ignored; busy = still working the line.
  insert into integrations(workspace_id, provider, enabled, health, last_sync_at) values (ws, 'testline', true, 'ok', now()) returning id into maq;
  insert into integration_agents(integration_id, external_id, status_label, status_tone) values (maq, 'x', 'Away', 'away');
  insert into integration_links(integration_id, external_id, person_id) values (maq, 'x', c.id);
  if jsonb_array_length(availability_check()->'people') <> 0 then raise exception 'FAIL: away on platform counted'; end if;
  update integration_agents set status_tone = 'busy' where integration_id = maq;
  if jsonb_array_length(availability_check()->'people') <> 1 then raise exception 'FAIL: busy not counted'; end if;
  update integration_agents set status_tone = 'away' where integration_id = maq;
  update integrations set last_sync_at = now() - interval '10 minutes' where id = maq;
  if jsonb_array_length(availability_check()->'people') <> 1 then raise exception 'FAIL: stale status used'; end if;

  -- 5. Tasks: only my own, and only when it takes me offline.
  insert into tasks(workspace_id, team_id, title, date, assignee_id, offline) values (ws, cs, 'T-mine', today, ahmad.id, true) returning id into tk;
  if not (availability_check(tk)->>'warn')::boolean then raise exception 'FAIL: own task'; end if;
  update tasks set offline = false where id = tk;
  if (availability_check(tk)->>'warn')::boolean then raise exception 'FAIL: online task warned'; end if;
  update tasks set offline = true, assignee_id = b.id where id = tk;
  if (availability_check(tk)->>'warn')::boolean then raise exception 'FAIL: someone else''s task warned'; end if;
  update tasks set assignee_id = ahmad.id where id = tk;

  -- 6. Starting it anyway works and is on its history; a break after that isn't noted twice.
  perform task_action(tk, 'start');
  if (select (detail->>'left')::int from task_events where task_id = tk and action = 'started') is distinct from 1 then raise exception 'FAIL: task note'; end if;
  if (availability_check()->>'warn')::boolean then raise exception 'FAIL: warned while already offline'; end if;
  perform att_clock('break_start');
  if (select detail ? 'left' from attendance_events where day_id = a_day and action = 'break_start') then raise exception 'FAIL: noted a break that changed nothing'; end if;
  perform att_clock('break_end');
  delete from task_sessions where task_id = tk;   -- everything here happens at one now()
  perform att_clock('meeting_start');
  if (select (detail->>'left')::int from attendance_events where day_id = a_day and action = 'meeting_start') is distinct from 1 then raise exception 'FAIL: meeting note'; end if;
  perform att_clock('meeting_end');

  -- 7. An agent can't ask about others, change the rule, or call the inner functions.
  perform set_config('role', 'authenticated', true);
  begin perform team_left(b.id); raise exception 'FAIL: team_left open'; exception when insufficient_privilege then null; end;
  begin perform person_available(b.id); raise exception 'FAIL: person_available open'; exception when insufficient_privilege then null; end;
  update team_rules set warn_left = null where team_id = cs; get diagnostics n = row_count;
  if n > 0 then raise exception 'FAIL: agent changed the rule'; end if;
  perform set_config('role', 'postgres', true);
  -- Signed out: nothing at all.
  perform set_config('role', 'anon', true);
  begin perform availability_check(); raise exception 'FAIL: anon can check'; exception when insufficient_privilege then null; end;
  begin
    update team_rules set warn_left = 9 where team_id = cs; get diagnostics n = row_count;
    if n > 0 then raise exception 'FAIL: anon changed the rule'; end if;
  exception when insufficient_privilege then null; end;
  perform set_config('role', 'postgres', true);

  -- 8. The setting follows the template, survives a copy, and the forms save it.
  perform set_config('request.jwt.claims', json_build_object('sub', lead.auth_user_id, 'role', 'authenticated')::text, true);
  tpl := task_template_save(null, cs, 'T-tpl', null, 'normal', null, null, null, null, null, null, null, null, false);
  perform task_assign(ws, today + 20, array[tpl], array[ahmad.id], 'each');
  if (select offline from tasks where template_id = tpl) then raise exception 'FAIL: template setting lost'; end if;
  tk2 := task_create(ws, cs, today + 20, 'T-one', null, null, 'normal', null, null, null, null, false);
  if (select offline from tasks where id = tk2) then raise exception 'FAIL: one-off setting lost'; end if;
  perform task_copy_day(ws, today + 20, today + 21, null);
  if (select bool_or(offline) from tasks where date = today + 21 and title in ('T-one', 'T-tpl')) is not false then raise exception 'FAIL: copy lost it'; end if;
  perform task_update(tk2, 'T-one', null, 'normal', null, null, true);
  if not (select offline from tasks where id = tk2) then raise exception 'FAIL: edit lost it'; end if;
  perform task_update(tk2, 'T-one', null, 'normal', null, null);
  if not (select offline from tasks where id = tk2) then raise exception 'FAIL: edit without it changed it'; end if;

  raise exception 'TESTS PASSED';
end $$;
