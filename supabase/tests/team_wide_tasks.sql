-- SQL tests for whole-team tasks. Runs in the test org on tomorrow's published schedule and ALWAYS
-- rolls back: the last statement raises 'TESTS PASSED'. A failed check raises 'FAIL: …'.
do $$
declare lead people; ahmad people; ws uuid; tz text; d date; tpl uuid; onshift int; n int; j jsonb; err text; mate uuid; tk uuid; o regprocedure; o2 uuid; w2 uuid; t2 uuid;
begin
  select p.* into lead from people p join auth.users u on u.id = p.auth_user_id where u.email = 'lead@cadence.test';
  select p.* into ahmad from people p join auth.users u on u.id = p.auth_user_id where u.email = 'agent@cadence.test';
  ws := ahmad.workspace_id; select timezone into tz from workspaces where id = ws; d := (now() at time zone tz)::date + 1;
  select count(*) into onshift from people where team_id = ahmad.team_id and active and not off_rosters and task_person_working(id, d);
  select id into mate from people where team_id = ahmad.team_id and active and not off_rosters and task_person_working(id, d) and id <> ahmad.id limit 1;
  if lead.id is null or onshift < 3 or not task_person_working(ahmad.id, d) then raise exception 'FAIL: setup (is tomorrow published?)'; end if;
  perform set_config('request.jwt.claims', json_build_object('sub', lead.auth_user_id, 'role', 'authenticated')::text, true);

  -- 1. An untouched single task is replaced by one part per person on shift. Looking again changes nothing.
  tpl := task_template_save(null, ahmad.team_id, 'T-team', null, 'normal', null, 30, array['a'], '{}', array[0,1,2,3,4,5,6]::smallint[], '{}', d, null, false, '09:00');
  perform task_ensure_day(ws, d);
  if (select count(*) from tasks where template_id = tpl and date = d) <> 1 then raise exception 'FAIL: single'; end if;
  perform task_template_save(tpl, ahmad.team_id, 'T-team', null, 'normal', null, 30, array['a'], '{}', array[0,1,2,3,4,5,6]::smallint[], array[mate], d, null, false, '09:00', true);
  if (select cardinality(repeat_person_ids) from task_templates where id = tpl) <> 0 then raise exception 'FAIL: names kept'; end if;
  perform task_ensure_day(ws, d);
  if (select count(*) from tasks where template_id = tpl and date = d and team_wide and not offline and assignee_id is not null and start_at = (d + time '09:00') at time zone tz) <> onshift
     or (select count(*) from tasks where template_id = tpl and date = d) <> onshift then raise exception 'FAIL: parts'; end if;
  if task_ensure_day(ws, d) <> 0 then raise exception 'FAIL: again'; end if;

  -- 2. One finishing leaves the others open. A part can't be handed over.
  select id into tk from tasks where template_id = tpl and date = d and assignee_id = ahmad.id;
  perform set_config('request.jwt.claims', json_build_object('sub', ahmad.auth_user_id, 'role', 'authenticated')::text, true);
  perform task_action(tk, 'start', null); perform task_action(tk, 'complete', null);
  if (select count(*) from tasks where template_id = tpl and date = d and status = 'todo') <> onshift - 1 then raise exception 'FAIL: others closed'; end if;
  perform set_config('request.jwt.claims', json_build_object('sub', lead.auth_user_id, 'role', 'authenticated')::text, true);
  select id into tk from tasks where template_id = tpl and date = d and assignee_id = mate;
  begin perform task_reassign(tk, ahmad.id, '{}'); err := null; exception when others then err := sqlerrm; end;
  if err is distinct from 'Everyone in the team has their own part of this task, so it can''t be given to someone else.' then raise exception 'FAIL: handed over %', err; end if;

  -- 3. Off after all: an untouched part goes, finished work stays. Back on: it returns.
  update published_assignments pa set data = jsonb_set(pa.data, '{kind}', '"off"') from schedule_weeks w
    where w.id = pa.week_id and w.version = pa.version and pa.date = d and pa.person_id in (mate, ahmad.id);
  perform task_ensure_day(ws, d);
  if exists (select 1 from tasks where template_id = tpl and date = d and assignee_id = mate) or not exists (select 1 from tasks where template_id = tpl and date = d and assignee_id = ahmad.id and status = 'done') then raise exception 'FAIL: went off'; end if;
  update published_assignments pa set data = jsonb_set(pa.data, '{kind}', '"shift"') from schedule_weeks w
    where w.id = pa.week_id and w.version = pa.version and pa.date = d and pa.person_id in (mate, ahmad.id);
  if task_ensure_day(ws, d) <> 1 then raise exception 'FAIL: came back'; end if;

  -- 4. Removed for everyone stays removed, until a manager assigns it again by hand.
  for tk in select id from tasks where template_id = tpl and date = d and status = 'todo' loop perform task_action(tk, 'cancel', null); end loop;
  if task_ensure_day(ws, d) <> 0 then raise exception 'FAIL: removed came back'; end if;
  j := task_assign(ws, d, array[tpl], '{}', 'each');
  if (j->>'created')::int <> onshift - 1 then raise exception 'FAIL: by hand %', j; end if;
  j := task_assign(ws, d, array[tpl], '{}', 'each');
  if (j->>'created')::int <> 0 or (j->>'skipped')::int <> 1 then raise exception 'FAIL: by hand twice %', j; end if;

  -- 5. Copying the day makes the new day's parts once.
  update task_templates set repeat_weekdays = '{}' where id = tpl;
  perform task_copy_day(ws, d, d + 1, ahmad.team_id);
  if (select count(*) from tasks where template_id = tpl and date = d + 1) <> (select count(*) from people where team_id = ahmad.team_id and active and not off_rosters and task_person_working(id, d + 1)) then raise exception 'FAIL: copy'; end if;

  -- 6. The day ends: what is left is Not done, each under its own name, and the report counts it per person.
  perform tasks_close_day((d + 2)::timestamp at time zone tz);
  if (select count(*) from tasks where template_id = tpl and date = d and status = 'not_done' and assignee_id is not null) <> onshift - 1
     or exists (select 1 from tasks where template_id = tpl and date = d and status = 'todo') then raise exception 'FAIL: closing'; end if;
  if (select count(*) from jsonb_array_elements(task_report(ws, d, d)->'tasks') x where x->>'title' = 'T-team') < onshift then raise exception 'FAIL: report'; end if;

  -- 7. Rights.
  perform set_config('request.jwt.claims', json_build_object('sub', ahmad.auth_user_id, 'role', 'authenticated')::text, true);
  begin perform task_template_save(tpl, ahmad.team_id, 'T-team', null, 'normal', null, 30, '{}', '{}', '{}', '{}', null, null, false, null, false); err := null; exception when others then err := sqlerrm; end;
  if err is distinct from 'Not allowed' then raise exception 'FAIL: agent saves %', err; end if;
  for o in select p.oid::regprocedure from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname in ('task_team_sync', 'task_untouched', 'task_template_save') loop
    if has_function_privilege('anon', o, 'execute') then raise exception 'FAIL: anon %', o; end if;
    if has_function_privilege('authenticated', o, 'execute') <> (o::text like 'task_template_save%') then raise exception 'FAIL: signed in %', o; end if;
  end loop;

  -- 8. Another organization's whole-team template can't be set off from here.
  insert into organizations(name, slug, is_test) values ('T-other', 't-other', true) returning id into o2;
  insert into workspaces(org_id, name) values (o2, 'T-other') returning id into w2;
  insert into teams(workspace_id, name) values (w2, 'T2') returning id into t2;
  insert into people(org_id, workspace_id, team_id, full_name, display_name) values (o2, w2, t2, 'P2', 'P2');
  insert into task_templates(workspace_id, team_id, title, team_wide, repeat_weekdays) values (w2, t2, 'T-theirs', true, array[0,1,2,3,4,5,6]::smallint[]) returning id into tpl;
  perform set_config('request.jwt.claims', json_build_object('sub', lead.auth_user_id, 'role', 'authenticated')::text, true);
  if task_ensure_day(w2, d - 1) <> 0 or exists (select 1 from tasks where workspace_id = w2) then raise exception 'FAIL: other organization'; end if;
  begin perform task_assign(ws, d, array[tpl], '{}', 'each'); err := null; exception when others then err := sqlerrm; end;
  if err is null or exists (select 1 from tasks where workspace_id = w2) then raise exception 'FAIL: assigned theirs'; end if;
  raise exception 'TESTS PASSED';
end $$;
