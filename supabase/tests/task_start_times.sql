-- SQL tests for start times and deadlines on tasks (start_at / due_at). Runs in the test org and
-- ALWAYS rolls back: the last statement raises 'TESTS PASSED'. A failed check raises 'FAIL: …'.
do $$
declare lead people; ahmad people; ws uuid; cs uuid; tz text; tpl uuid; tk uuid; j jsonb; d date := current_date + 40; r date := current_date + 3; n int; o regprocedure; err text; o_org uuid; o_ws uuid; b1 jsonb; b2 jsonb;
begin
  select p.* into lead from people p join auth.users u on u.id = p.auth_user_id where u.email = 'lead@cadence.test';
  select p.* into ahmad from people p join auth.users u on u.id = p.auth_user_id where u.email = 'agent@cadence.test';
  ws := ahmad.workspace_id; cs := ahmad.team_id; select timezone into tz from workspaces where id = ws;
  if lead.id is null or ahmad.id is null then raise exception 'FAIL: setup'; end if;
  perform set_config('request.jwt.claims', json_build_object('sub', lead.auth_user_id, 'role', 'authenticated')::text, true);

  -- 1. A template keeps both times, and its tasks get them on their own day: assigned, repeating, copied.
  tpl := task_template_save(null, cs, 'T-both', null, 'normal', '12:00', 60, '{}', '{}', '{}', '{}', null, null, true, '10:00');
  perform task_assign(ws, d, array[tpl], array[ahmad.id], 'each');
  if not exists (select 1 from tasks where template_id = tpl and date = d and start_at = (d + time '10:00') at time zone tz and due_at = (d + time '12:00') at time zone tz) then raise exception 'FAIL: assigned'; end if;
  update tasks set start_at = (d + time '10:30') at time zone tz where template_id = tpl and date = d;
  perform task_copy_day(ws, d, d + 1, cs);
  if not exists (select 1 from tasks where template_id = tpl and date = d + 1 and start_at = (d + 1 + time '10:30') at time zone tz and due_at = (d + 1 + time '12:00') at time zone tz) then raise exception 'FAIL: copied'; end if;
  perform task_template_save(tpl, cs, 'T-both', null, 'normal', null, 60, '{}', '{}', array[0,1,2,3,4,5,6]::smallint[], '{}', r, null, true, '09:15');
  perform task_ensure_day(ws, r);   -- repeating tasks are only made up to a week ahead
  if not exists (select 1 from tasks where template_id = tpl and date = r and start_at = (r + time '09:15') at time zone tz and due_at is null) then raise exception 'FAIL: repeating'; end if;

  -- 2. One-off: neither by default, either or both. An edit sets or clears each one, and says which changed.
  tk := task_create(ws, cs, d, 'T-one', null, null, 'normal', null, null, '{}', '{}');
  if (select start_at is not null or due_at is not null from tasks where id = tk) then raise exception 'FAIL: one-off default'; end if;
  j := task_update(tk, 'T-one', null, 'normal', null, null, null, '09:00');
  if (j->>'start_at')::timestamptz <> (d + time '09:00') at time zone tz or j->>'due_at' is not null then raise exception 'FAIL: start only %', j; end if;
  j := task_update(tk, 'T-one', null, 'normal', '11:00', null, null, '09:00');
  if j->>'start_at' is null or (j->>'due_at')::timestamptz <> (d + time '11:00') at time zone tz then raise exception 'FAIL: both %', j; end if;
  if (select count(*) from task_events where task_id = tk and action = 'edited' and detail->'changed' in ('["start"]', '["due"]')) <> 2 then raise exception 'FAIL: history'; end if;
  if not exists (select 1 from jsonb_array_elements(task_report(ws, d, d)->'tasks') x where x->>'id' = tk::text and x->>'start_at' is not null and x->>'due_at' is not null) then raise exception 'FAIL: report'; end if;
  j := task_update(tk, 'T-one', null, 'normal', '11:00', null);
  if j->>'start_at' is not null then raise exception 'FAIL: start not cleared'; end if;

  -- 3. A deadline at or before the start is refused everywhere.
  for n in 1..3 loop
    begin
      if n = 1 then perform task_create(ws, cs, d, 'T-bad', null, null, 'normal', '09:00', null, '{}', '{}', true, '09:00');
      elsif n = 2 then perform task_update(tk, 'T-one', null, 'normal', '08:00', null, null, '09:00');
      else perform task_template_save(tpl, cs, 'T-both', null, 'normal', '08:00', 60, '{}', '{}', '{}', '{}', null, null, true, '09:00'); end if;
      err := null;
    exception when others then err := sqlerrm; end;
    if err is distinct from 'The deadline must be after the start time.' then raise exception 'FAIL: deadline check % %', n, err; end if;
  end loop;

  -- 4. An agent still can't change any of it, and nobody signed out can call it.
  perform set_config('request.jwt.claims', json_build_object('sub', ahmad.auth_user_id, 'role', 'authenticated')::text, true);
  for n in 1..3 loop
    begin
      if n = 1 then perform task_create(ws, cs, d, 'T-x', null, null, 'normal', null, null, '{}', '{}', true, '09:00');
      elsif n = 2 then perform task_update(tk, 'T-one', null, 'normal', null, null, null, '09:00');
      else perform task_template_save(tpl, cs, 'T-both', null, 'normal', null, 60, '{}', '{}', '{}', '{}', null, null, true, '09:00'); end if;
      err := null;
    exception when others then err := sqlerrm; end;
    if err is distinct from 'Not allowed' then raise exception 'FAIL: agent % %', n, err; end if;
  end loop;
  if has_function_privilege('authenticated', 'task_offline_from_template()', 'execute') then raise exception 'FAIL: trigger function open'; end if;
  for o in select p.oid::regprocedure from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname in ('task_create', 'task_update', 'task_template_save') loop
    if has_function_privilege('anon', o, 'execute') then raise exception 'FAIL: anon can call %', o; end if;
    if not has_function_privilege('authenticated', o, 'execute') then raise exception 'FAIL: signed-in users can''t call %', o; end if;
  end loop;
  select count(*) into n from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname in ('task_create', 'task_update', 'task_template_save');
  if n <> 3 then raise exception 'FAIL: % versions of the functions', n; end if;
  -- 5. Another org's manager (k = 1), then nobody signed in (k = 2): refused, nothing changes.
  select to_jsonb(t) into b1 from tasks t where id = tk; select to_jsonb(t) into b2 from task_templates t where id = tpl;
  insert into organizations (name, slug, is_test) values ('Outsider test org', 'outsider-' || substr(md5(random()::text), 1, 8), true) returning id into o_org;
  insert into workspaces (org_id, name) values (o_org, 'Outsider') returning id into o_ws;
  update people set org_id = o_org, workspace_id = o_ws, team_id = null, role_id = lead.role_id where id = ahmad.id;
  if not can('tasks.manage') then raise exception 'FAIL: outsider setup'; end if;
  for k in 1..2 loop
    if k = 2 then perform set_config('request.jwt.claims', '{}', true); end if;
    for n in 1..4 loop
      begin
        if n = 1 then perform task_create(ws, cs, d, 'T-x', null, null, 'normal', null, null, '{}', '{}', true, '09:00');
        elsif n = 2 then perform task_update(tk, 'T-x', null, 'normal', null, null, null, '09:00');
        elsif n = 3 then perform task_template_save(tpl, cs, 'T-x', null, 'normal', null, 60, '{}', '{}', '{}', '{}', null, null, true, '09:00');
        else perform task_copy_day(ws, d, d + 5, null); end if;
        err := null;
      exception when others then err := sqlerrm; end;
      if err is distinct from 'Not allowed' then raise exception 'FAIL: outsider % % %', k, n, err; end if;
    end loop;
  end loop;
  if (select to_jsonb(t) from tasks t where id = tk) <> b1 or (select to_jsonb(t) from task_templates t where id = tpl) <> b2
     or exists (select 1 from tasks where title = 'T-x') then raise exception 'FAIL: outsider changed data'; end if;
  raise exception 'TESTS PASSED';
end $$;
