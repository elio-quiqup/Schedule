-- SQL tests for closing unfinished repeating tasks at the end of their day (tasks_close_day).
-- Runs against the Beirut test org by lending one login inside a single transaction, and ALWAYS
-- rolls back: the last statement raises 'TESTS PASSED …'. A failed check raises 'FAIL: …'.
do $$
declare
  ws uuid := 'e40f784b-033d-4c35-a846-662076a9a245'; cs uuid := '07a71c2e-8f6e-4683-aa6c-562e37751edd';
  login uuid; ahmad uuid; lead uuid; tz text; d date; mid timestamptz; n int; notif int; err text;
  todo uuid; prog uuid; blk uuid; done uuid; hand uuid; open_t uuid; late uuid; r jsonb; log text[] := '{}';
  sh_end timestamptz;
begin
  select id, auth_user_id into ahmad, login from people where display_name = 'Ahmad' and workspace_id = ws;
  select id into lead from people where display_name = 'Elio' and workspace_id = ws;
  if login is null or lead is null then raise exception 'FAIL: fixtures missing'; end if;
  select timezone into tz from workspaces where id = ws;
  d := (now() at time zone tz)::date - 1; mid := (d + 1)::timestamp at time zone tz;
  delete from tasks where workspace_id = ws;
  delete from published_assignments where person_id = ahmad and date = d;   -- no shift that day

  insert into tasks(workspace_id, team_id, title, date, assignee_id, status, source) values (ws, cs, 'todo', d, ahmad, 'todo', 'recurring') returning id into todo;
  insert into tasks(workspace_id, team_id, title, date, assignee_id, status, source, started_at) values (ws, cs, 'prog', d, ahmad, 'in_progress', 'recurring', mid - interval '2 hours') returning id into prog;
  insert into task_sessions(task_id, workspace_id, person_id, started_at) values (prog, ws, ahmad, mid - interval '2 hours');
  insert into tasks(workspace_id, team_id, title, date, assignee_id, status, source, blocked_reason) values (ws, cs, 'blk', d, ahmad, 'blocked', 'recurring', 'Waiting') returning id into blk;
  insert into task_events(task_id, workspace_id, actor_id, action, detail, at) values (blk, ws, ahmad, 'blocked', '{"reason":"Waiting"}', mid - interval '3 hours');
  insert into tasks(workspace_id, team_id, title, date, assignee_id, status, source, completed_at) values (ws, cs, 'done', d, ahmad, 'done', 'recurring', mid - interval '1 hour') returning id into done;
  insert into tasks(workspace_id, team_id, title, date, assignee_id, status, source) values (ws, cs, 'hand', d, ahmad, 'todo', 'one_off') returning id into hand;
  insert into tasks(workspace_id, team_id, title, date, assignee_id, status, source) values (ws, cs, 'open', d, null, 'todo', 'recurring') returning id into open_t;
  select count(*) into notif from notifications;

  -- before midnight nothing closes
  n := tasks_close_day(mid - interval '1 minute');
  if n <> 0 then raise exception 'FAIL: closed % before the day ended', n; end if;
  -- after midnight: repeating ones close; in progress waits; done and by-hand ones stay
  n := tasks_close_day(mid + interval '2 minutes');
  if n <> 3 then raise exception 'FAIL: closed %, expected 3', n; end if;
  if (select count(*) from tasks where id in (todo, blk, open_t) and status = 'not_done') <> 3
     or (select status from tasks where id = prog) <> 'in_progress' or (select status from tasks where id = done) <> 'done'
     or (select status from tasks where id = hand) <> 'todo' then raise exception 'FAIL: wrong tasks closed'; end if;
  if (select blocked_reason from tasks where id = blk) <> 'Waiting' then raise exception 'FAIL: block reason lost'; end if;
  -- six hours later the forgotten timer stops at midnight
  n := tasks_close_day(mid + interval '6 hours 2 minutes');
  if n <> 1 or (select status from tasks where id = prog) <> 'not_done' then raise exception 'FAIL: task in progress not closed'; end if;
  if (select ended_at from task_sessions where task_id = prog) <> mid then raise exception 'FAIL: timer ran past the day'; end if;
  if tasks_close_day(mid + interval '7 hours') <> 0 then raise exception 'FAIL: closed twice'; end if;
  if (select count(*) from notifications) <> notif then raise exception 'FAIL: it sent notifications'; end if;
  log := log || 'closes repeating tasks only, once, quietly; timer stops at midnight'::text;

  -- a broken timezone in another workspace doesn't stop this one; work started after midnight keeps its time
  declare bad uuid; aft uuid; begin
    insert into workspaces(org_id, name, timezone) select org_id, 'Broken', 'Not/AZone' from workspaces where id = ws returning id into bad;
    insert into tasks(workspace_id, title, date, status, source) values (bad, 'bad', d, 'todo', 'recurring');
    insert into tasks(workspace_id, team_id, title, date, assignee_id, status, source) values (ws, cs, 'after', d, ahmad, 'in_progress', 'recurring') returning id into aft;
    insert into task_sessions(task_id, workspace_id, person_id, started_at) values (aft, ws, ahmad, mid + interval '5 hours');
    if tasks_close_day(mid + interval '7 hours') <> 1 then raise exception 'FAIL: a broken workspace stopped the closing'; end if;
    if (select ended_at - started_at from task_sessions where task_id = aft) <> interval '2 hours' then raise exception 'FAIL: time after midnight lost'; end if;
    delete from tasks where id = aft; delete from workspaces where id = bad;
  end;
  log := log || 'one broken workspace doesn''t stop the rest'::text;

  -- a shift that runs past midnight holds its tasks until it ends
  declare wk uuid; v int; begin
    select id, version into wk, v from schedule_weeks where workspace_id = ws and version > 0 order by (week_start = d - (extract(isodow from d)::int - 1)) desc limit 1;
    insert into published_assignments(week_id, person_id, date, version, data)
      values (wk, ahmad, d, v, jsonb_build_object('kind', 'shift', 'segments', '[{"start":"18:00","end":"02:00"}]'::jsonb));
    sh_end := (att_shift(ahmad, d)->>'end')::timestamptz;
    if sh_end is distinct from mid + interval '2 hours' then raise exception 'FAIL: fixture shift ends %', sh_end; end if;
    insert into tasks(workspace_id, team_id, title, date, assignee_id, status, source) values (ws, cs, 'late', d, ahmad, 'todo', 'recurring') returning id into late;
    if tasks_close_day(mid + interval '1 hour') <> 0 then raise exception 'FAIL: closed during a late shift'; end if;
    if tasks_close_day(mid + interval '2 hours 2 minutes') <> 1 then raise exception 'FAIL: not closed after the late shift'; end if;
  end;
  log := log || 'waits for a shift that ends after midnight'::text;

  -- the person who has it
  update people set auth_user_id = null where auth_user_id = login;
  update people set auth_user_id = login where id = ahmad;
  perform set_config('request.jwt.claims', json_build_object('sub', login, 'role', 'authenticated')::text, true);
  set local role authenticated;
  begin perform tasks_close_day(); raise exception 'FAIL: an agent ran the closing';
  exception when insufficient_privilege then null; end;
  begin perform task_action(todo, 'start'); err := null; exception when others then err := sqlerrm; end;
  if err is distinct from 'This task is already closed as not done.' then raise exception 'FAIL start message: %', err; end if;
  begin perform task_action(open_t, 'claim'); err := null; exception when others then err := sqlerrm; end;
  if err is distinct from 'This task is already closed as not done.' then raise exception 'FAIL claim message: %', err; end if;
  begin perform task_action(open_t, 'complete'); err := null; exception when others then err := sqlerrm; end;
  if err is distinct from 'Not allowed' then raise exception 'FAIL: agent completed someone else''s: %', err; end if;
  r := task_action(todo, 'complete');
  if r->>'status' <> 'done' or r->>'completed_by' <> ahmad::text then raise exception 'FAIL: late complete %', r; end if;
  r := task_action(blk, 'reopen');
  if r->>'status' <> 'todo' or r->>'blocked_reason' is not null then raise exception 'FAIL: reopen %', r; end if;
  if (select count(*) from jsonb_array_elements(task_backlog(ws, d + 1))) <> 2 then raise exception 'FAIL: earlier days should list the by-hand and the reopened task'; end if;
  reset role;
  if tasks_close_day(now()) <> 0 or (select status from tasks where id = blk) <> 'todo' then raise exception 'FAIL: closed a task reopened on purpose'; end if;
  log := log || 'the owner can complete or reopen it; a reopened one stays open; agents can''t run it'::text;

  -- a manager: steps and people are locked, remove and undo keeps Not done, the report counts it
  update people set auth_user_id = null where auth_user_id = login;
  update people set auth_user_id = login where id = lead;
  begin perform task_reassign(prog, lead, null); err := null; exception when others then err := sqlerrm; end;
  if err is distinct from 'Reopen the task first.' then raise exception 'FAIL reassign message: %', err; end if;
  perform task_action(prog, 'cancel'); r := task_restore(prog);
  if r->>'status' <> 'not_done' then raise exception 'FAIL: undo gave %', r->>'status'; end if;
  r := task_report(ws, d, d);
  if (select count(*) from jsonb_array_elements(r->'tasks') x where x->>'status' = 'not_done') <> 3 then raise exception 'FAIL: report %', r->'tasks'; end if;
  if (select x->>'ended_at' from jsonb_array_elements(r->'blocks') x where x->>'task_id' = blk::text) is null then raise exception 'FAIL: block still running'; end if;
  log := log || 'undo and reports keep it'::text;

  raise exception 'TESTS PASSED: %', array_to_string(log, ' · ');
end $$;
