-- SQL tests for start times on tasks. Runs in the test org and ALWAYS rolls back
-- (the last statement raises 'TESTS PASSED'). A failed check raises 'FAIL: …'.
do $$
declare lead people; ahmad people; ws uuid; cs uuid; tpl uuid; tk uuid; j jsonb; d date := current_date + 40; n int; o regprocedure;
begin
  select p.* into lead from people p join auth.users u on u.id = p.auth_user_id where u.email = 'lead@cadence.test';
  select p.* into ahmad from people p join auth.users u on u.id = p.auth_user_id where u.email = 'agent@cadence.test';
  ws := ahmad.workspace_id; cs := ahmad.team_id;
  if lead.id is null or ahmad.id is null then raise exception 'FAIL: setup'; end if;
  perform set_config('request.jwt.claims', json_build_object('sub', lead.auth_user_id, 'role', 'authenticated')::text, true);

  -- 1. A template keeps the setting when a caller doesn't send it (the app before this change).
  tpl := task_template_save(null, cs, 'T-start', null, 'normal', '10:00', 60, '{}', '{}', '{}', '{}', null, null, true, true);
  perform task_template_save(tpl, cs, 'T-start', null, 'normal', '10:00', 60, '{}', '{}', '{}', '{}', null, null, true);
  if not (select due_is_start from task_templates where id = tpl) then raise exception 'FAIL: template lost it'; end if;
  perform task_template_save(tpl, cs, 'T-start', null, 'normal', '10:00', 60, '{}', '{}', '{}', '{}', null, null, true, false);
  if (select due_is_start from task_templates where id = tpl) then raise exception 'FAIL: template kept it'; end if;
  perform task_template_save(tpl, cs, 'T-start', null, 'normal', '10:00', 60, '{}', '{}', '{}', '{}', null, null, true, true);

  -- 2. Its tasks follow it, a copied day too.
  insert into tasks(workspace_id, team_id, template_id, title, date, due_at) values (ws, cs, tpl, 'T-start', d, now()) returning id into tk;
  if not (select due_is_start from tasks where id = tk) then raise exception 'FAIL: task did not follow'; end if;
  perform task_copy_day(ws, d, d + 1, cs);
  select count(*) into n from tasks where template_id = tpl and date = d + 1 and due_is_start;
  if n <> 1 then raise exception 'FAIL: copy %', n; end if;

  -- 3. One-off: off by default. Edit: null leaves it, a change is in the history as the due time.
  tk := task_create(ws, cs, d, 'T-one', null, null, 'normal', '09:00', null, '{}', '{}');
  if (select due_is_start from tasks where id = tk) then raise exception 'FAIL: one-off default'; end if;
  j := task_update(tk, 'T-one', null, 'normal', '09:00', null, null, true);
  if not (j->>'due_is_start')::boolean then raise exception 'FAIL: edit %', j; end if;
  if not exists (select 1 from task_events where task_id = tk and action = 'edited' and detail->'changed' = '["due"]') then raise exception 'FAIL: history'; end if;
  j := task_update(tk, 'T-one', null, 'normal', '09:00', null);
  if not (j->>'due_is_start')::boolean then raise exception 'FAIL: edit dropped it'; end if;

  -- 4. The report says which one it is.
  if not exists (select 1 from jsonb_array_elements(task_report(ws, d, d)->'tasks') x where x->>'id' = tk::text and (x->>'due_is_start')::boolean) then raise exception 'FAIL: report'; end if;

  -- 5. An agent still can't change any of it, and nobody signed out can call it.
  perform set_config('request.jwt.claims', json_build_object('sub', ahmad.auth_user_id, 'role', 'authenticated')::text, true);
  begin perform task_update(tk, 'T-one', null, 'normal', '09:00', null, null, false); raise exception 'FAIL: agent could edit';
  exception when others then if sqlerrm <> 'Not allowed' then raise; end if; end;
  begin perform task_create(ws, cs, d, 'T-x', null, null, 'normal', '09:00', null, '{}', '{}', true, true); raise exception 'FAIL: agent could create';
  exception when others then if sqlerrm <> 'Not allowed' then raise; end if; end;
  begin perform task_template_save(tpl, cs, 'T-start', null, 'normal', '10:00', 60, '{}', '{}', '{}', '{}', null, null, true, false); raise exception 'FAIL: agent could save a template';
  exception when others then if sqlerrm <> 'Not allowed' then raise; end if; end;
  if has_function_privilege('authenticated', 'task_offline_from_template()', 'execute') then raise exception 'FAIL: trigger function open'; end if;
  for o in select p.oid::regprocedure from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname in ('task_create', 'task_update', 'task_template_save') loop
    if has_function_privilege('anon', o, 'execute') then raise exception 'FAIL: anon can call %', o; end if;
  end loop;
  select count(*) into n from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname in ('task_create', 'task_update', 'task_template_save');
  if n <> 3 then raise exception 'FAIL: % versions of the functions', n; end if;
  raise exception 'TESTS PASSED';
end $$;
