-- SQL tests for task reports (Reports → Tasks): what task_report returns and who may call it.
-- Runs against the Beirut test org by lending one login inside a single transaction, and ALWAYS
-- rolls back: the last statement raises 'TESTS PASSED …'. Any failed check raises 'FAIL: …'.
do $$
declare
  ws uuid := 'e40f784b-033d-4c35-a846-662076a9a245';
  cs uuid := '07a71c2e-8f6e-4683-aa6c-562e37751edd';
  login uuid; ids jsonb; elio uuid; ahmad uuid; farah uuid;
  tz text; dp date; tpl uuid; ta uuid; tb uuid; tc uuid; td uuid; te uuid;
  at9 timestamptz; r jsonb; x jsonb; err text; log text[] := '{}';
begin
  select auth_user_id into login from people where display_name = 'Ahmad' and workspace_id = ws;
  select jsonb_object_agg(display_name, id) into ids from people where workspace_id = ws and active;
  elio := (ids->>'Elio')::uuid; ahmad := (ids->>'Ahmad')::uuid; farah := (ids->>'Farah')::uuid;
  select timezone into tz from workspaces where id = ws;
  dp := (now() at time zone tz)::date - 2;
  if login is null or elio is null or ahmad is null or farah is null then raise exception 'FAIL: fixtures missing'; end if;
  at9 := (dp + time '09:00') at time zone tz;

  -- a clean slate (rolled back at the end)
  delete from tasks where workspace_id = ws;
  delete from task_templates where workspace_id = ws;

  insert into task_templates (workspace_id, team_id, title, est_minutes) values (ws, cs, 'Report test template', 20) returning id into tpl;
  -- A: Ahmad, done on time, 30 min, Farah assisting
  insert into tasks (workspace_id, team_id, template_id, title, date, assignee_id, status, due_at, est_minutes, started_at, completed_at, completed_by)
    values (ws, cs, tpl, 'A on time', dp, ahmad, 'done', at9 + interval '3 hours', 20, at9, at9 + interval '2 hours', ahmad) returning id into ta;
  insert into task_sessions (task_id, workspace_id, person_id, started_at, ended_at) values (ta, ws, ahmad, at9, at9 + interval '30 minutes');
  insert into task_assistants (task_id, person_id, workspace_id) values (ta, farah, ws);
  -- B: done late, blocked 45 min, handed from Ahmad (20 min) to Farah (10 min)
  insert into tasks (workspace_id, team_id, template_id, title, date, assignee_id, status, due_at, started_at, completed_at, completed_by)
    values (ws, cs, tpl, 'B late', dp, farah, 'done', at9 + interval '1 hour', at9, at9 + interval '150 minutes', farah) returning id into tb;
  insert into task_events (task_id, workspace_id, actor_id, action, at, detail) values
    (tb, ws, ahmad, 'blocked', at9, jsonb_build_object('reason', 'Waiting on warehouse')),
    (tb, ws, ahmad, 'unblocked', at9 + interval '45 minutes', jsonb_build_object('to', 'todo'));
  insert into task_sessions (task_id, workspace_id, person_id, started_at, ended_at) values
    (tb, ws, ahmad, at9 + interval '50 minutes', at9 + interval '70 minutes'),
    (tb, ws, farah, at9 + interval '80 minutes', at9 + interval '90 minutes');
  -- C: still blocked
  insert into tasks (workspace_id, team_id, title, date, assignee_id, status, blocked_reason)
    values (ws, cs, 'C blocked', dp, ahmad, 'blocked', 'No access') returning id into tc;
  insert into task_events (task_id, workspace_id, actor_id, action, at, detail)
    values (tc, ws, ahmad, 'blocked', at9 + interval '1 hour', jsonb_build_object('reason', 'No access'));
  -- D: removed, E: outside the period — both left out
  insert into tasks (workspace_id, team_id, title, date, assignee_id, status) values (ws, cs, 'D removed', dp, ahmad, 'cancelled') returning id into td;
  insert into task_events (task_id, workspace_id, actor_id, action, at, detail)
    values (td, ws, ahmad, 'blocked', at9, jsonb_build_object('reason', 'Should not show'));
  insert into tasks (workspace_id, team_id, title, date, assignee_id, status) values (ws, cs, 'E earlier', dp - 10, ahmad, 'todo') returning id into te;

  -- ── 1. A manager (Elio) gets the period ──
  update people set auth_user_id = null where auth_user_id = login;
  update people set auth_user_id = login where id = elio;
  perform set_config('request.jwt.claims', json_build_object('sub', login, 'role', 'authenticated')::text, true);
  r := task_report(ws, dp, dp);
  if jsonb_array_length(r->'tasks') <> 3 then raise exception 'FAIL: % tasks, expected 3 (removed and out-of-period left out)', jsonb_array_length(r->'tasks'); end if;
  select e into x from jsonb_array_elements(r->'tasks') e where e->>'id' = ta::text;
  if (x->>'spent_sec')::int <> 1800 or x->'assistant_ids' <> jsonb_build_array(farah) or (x->>'times_blocked')::int <> 0 then
    raise exception 'FAIL task A: %', x;
  end if;
  select e into x from jsonb_array_elements(r->'tasks') e where e->>'id' = tb::text;
  if (x->>'spent_sec')::int <> 1800 or (x->'spent_by'->>ahmad::text)::int <> 1200 or (x->'spent_by'->>farah::text)::int <> 600
     or (x->>'times_blocked')::int <> 1 or x->>'template_id' <> tpl::text then
    raise exception 'FAIL task B: %', x;
  end if;
  select e into x from jsonb_array_elements(r->'tasks') e where e->>'id' = tc::text;
  if (x->>'spent_sec')::int <> 0 or x->'spent_by' <> '{}'::jsonb or x->>'blocked_reason' <> 'No access' then raise exception 'FAIL task C: %', x; end if;
  log := log || 'tasks: 3 of the period (removed and earlier left out); time 30m, split 20m Ahmad + 10m Farah; assisting listed'::text;

  if jsonb_array_length(r->'blocks') <> 2 then raise exception 'FAIL: % blocks, expected 2', jsonb_array_length(r->'blocks'); end if;
  x := r->'blocks'->0;
  if x->>'task_id' <> tb::text or x->>'reason' <> 'Waiting on warehouse' or (x->>'ended_at')::timestamptz <> at9 + interval '45 minutes' then
    raise exception 'FAIL block 1: %', x;
  end if;
  x := r->'blocks'->1;
  if x->>'task_id' <> tc::text or x->>'reason' <> 'No access' or x->'ended_at' <> 'null'::jsonb or x->>'person_id' <> ahmad::text then
    raise exception 'FAIL block 2: %', x;
  end if;
  log := log || 'blocked log: B blocked 45m then unblocked; C still blocked; the removed task''s block left out'::text;

  -- a running timer counts up to now
  insert into task_sessions (task_id, workspace_id, person_id, started_at) values (tc, ws, ahmad, now() - interval '5 minutes');
  select e into x from jsonb_array_elements(task_report(ws, dp, dp)->'tasks') e where e->>'id' = tc::text;
  if (x->>'spent_sec')::int not between 299 and 301 then raise exception 'FAIL running timer: %', x->>'spent_sec'; end if;
  log := log || 'a running timer counts up to now'::text;

  -- an empty period answers empty lists
  r := task_report(ws, dp - 100, dp - 90);
  if r->'tasks' <> '[]'::jsonb or r->'blocks' <> '[]'::jsonb then raise exception 'FAIL empty period: %', r; end if;

  -- period checks
  begin perform task_report(ws, dp, dp - 1); raise exception 'FAIL: backwards period accepted';
  exception when others then err := sqlerrm; end;
  if err <> 'Pick a period.' then raise exception 'FAIL backwards message: %', err; end if;
  begin perform task_report(ws, dp - 400, dp); raise exception 'FAIL: 400-day period accepted';
  exception when others then err := sqlerrm; end;
  if err <> 'Pick a period of a year or less.' then raise exception 'FAIL long period message: %', err; end if;
  log := log || 'empty period is empty; backwards or over a year is refused'::text;

  -- ── 2. An agent (Ahmad) is refused ──
  update people set auth_user_id = null where auth_user_id = login;
  update people set auth_user_id = login where id = ahmad;
  begin perform task_report(ws, dp, dp); raise exception 'FAIL: agent read the report';
  exception when others then err := sqlerrm; end;
  if err <> 'Not allowed' then raise exception 'FAIL agent message: %', err; end if;

  -- ── 3. Another org's manager, then nobody signed in ──
  declare o_org uuid; o_ws uuid;
  begin
    insert into organizations (name, slug, is_test) values ('Outsider test org', 'outsider-' || substr(md5(random()::text), 1, 8), true)
      returning id into o_org;
    insert into workspaces (org_id, name) values (o_org, 'Outsider') returning id into o_ws;
    update people set org_id = o_org, workspace_id = o_ws, team_id = null, role_id = (select role_id from people where id = elio)
     where id = ahmad;
    if not can('tasks.manage') then raise exception 'FAIL: outsider should be a manager in their own org'; end if;
    begin perform task_report(ws, dp, dp); raise exception 'FAIL: another org''s manager read the report';
    exception when others then err := sqlerrm; end;
    if err <> 'Not allowed' then raise exception 'FAIL outsider message: %', err; end if;
    perform set_config('request.jwt.claims', '{}', true);
    begin perform task_report(ws, dp, dp); raise exception 'FAIL: no login read the report';
    exception when others then err := sqlerrm; end;
    if err <> 'Not allowed' then raise exception 'FAIL no-login message: %', err; end if;
  end;
  -- and the anon role can't call it at all
  if has_function_privilege('anon', 'public.task_report(uuid, date, date)', 'execute') then raise exception 'FAIL: anon can call task_report'; end if;
  if not has_function_privilege('authenticated', 'public.task_report(uuid, date, date)', 'execute') then raise exception 'FAIL: signed-in users can''t call it'; end if;
  log := log || 'refused: an agent, another org''s manager, no login; anon has no access'::text;

  raise exception 'TESTS PASSED: %', array_to_string(log, ' · ');
end $$;
