-- SQL tests for tasks: templates, quick assign, the status rules, one task in progress per person,
-- claiming, reassigning, assisting, breaks / meetings / check-out pausing a task, time spent,
-- copy a day, recurring templates, the Team status feed and the row rules.
-- Runs against the Beirut test org as real people by lending one login inside a single
-- transaction, and ALWAYS rolls back: the last statement raises 'TESTS PASSED …'.
-- Any failed check raises 'FAIL: …' instead. Nothing is ever kept.
do $$
declare
  ws uuid := 'e40f784b-033d-4c35-a846-662076a9a245';
  cs uuid := '07a71c2e-8f6e-4683-aa6c-562e37751edd';
  ff uuid;
  login uuid;               -- one real login we lend to whoever is "signed in"
  ids jsonb;
  elio uuid; ahmad uuid; farah uuid; charbel uuid; hani uuid;
  tz text; d0 date; d1 date; wk date; wid uuid; ver int;
  t1 uuid; t2 uuid; t3 uuid; t4 uuid; t5 uuid; tx uuid;
  a1 uuid; a2 uuid; f1 uuid; f2 uuid; c1 uuid; o3 uuid; oneoff uuid; sk uuid;
  x1 uuid; x2 uuid; x3 uuid; y1 uuid; y2 uuid; y3 uuid; y4 uuid;
  t6 uuid; t7 uuid; t8 uuid; t9 uuid; t10 uuid; dx date; ds date;
  tf uuid; ty uuid; r1 uuid; r2 uuid; r3 uuid; r4 uuid; r5 uuid; since0 timestamptz; at0 timestamptz;
  r jsonb; p jsonb; n int; err text; log text[] := '{}';
begin
  select auth_user_id into login from people where display_name = 'Ahmad' and workspace_id = ws;
  select jsonb_object_agg(display_name, id) into ids from people where workspace_id = ws and active;
  elio := (ids->>'Elio')::uuid; ahmad := (ids->>'Ahmad')::uuid; farah := (ids->>'Farah')::uuid;
  charbel := (ids->>'Charbel')::uuid; hani := (ids->>'Hani')::uuid;
  select id into ff from teams where workspace_id = ws and name in ('FF', 'Fulfilment');
  select timezone into tz from workspaces where id = ws;
  d0 := (now() at time zone tz)::date; d1 := d0 + 1;
  if login is null or elio is null or ahmad is null or farah is null or charbel is null or hani is null or ff is null then
    raise exception 'FAIL: fixtures missing (login %, FF team %)', login, ff;
  end if;
  perform set_config('request.jwt.claims', json_build_object('sub', login, 'role', 'authenticated')::text, true);

  -- a clean slate (rolled back at the end)
  delete from tasks where workspace_id = ws;
  delete from task_templates where workspace_id = ws;
  delete from person_skills where workspace_id = ws;
  delete from task_skills where workspace_id = ws;
  update people set team_id = cs where id in (elio, ahmad, farah, charbel, hani);

  -- ── 1. An agent (Ahmad) can't manage ──
  update people set auth_user_id = null where auth_user_id = login;
  update people set auth_user_id = login where id = ahmad;
  begin perform task_template_save(null, cs, 'Nope', null, 'normal', null, null, null, null, null, null, null, null);
    raise exception 'FAIL: agent saved a template';
  exception when others then err := sqlerrm; end;
  if err <> 'Not allowed' then raise exception 'FAIL agent template message: %', err; end if;
  begin perform task_assign(ws, d0, array[gen_random_uuid()], array[ahmad], 'each'); raise exception 'FAIL: agent assigned';
  exception when others then err := sqlerrm; end;
  if err <> 'Not allowed' then raise exception 'FAIL agent assign message: %', err; end if;
  begin perform task_create(ws, cs, d0, 'Nope', null, null, 'normal', null, null, null, null); raise exception 'FAIL: agent created a task';
  exception when others then err := sqlerrm; end;
  if err <> 'Not allowed' then raise exception 'FAIL agent create message: %', err; end if;
  begin perform task_skill_save(null, ws, 'Nope', null, null); raise exception 'FAIL: agent saved a skill';
  exception when others then err := sqlerrm; end;
  if err <> 'Not allowed' then raise exception 'FAIL agent skill message: %', err; end if;
  begin perform task_copy_day(ws, d0, d1, null); raise exception 'FAIL: agent copied a day';
  exception when others then err := sqlerrm; end;
  if err <> 'Not allowed' then raise exception 'FAIL agent copy message: %', err; end if;
  log := log || 'agents can''t create templates, skills or tasks, assign or copy a day'::text;

  -- ── 2. Templates (Elio, manager) ──
  update people set auth_user_id = null where auth_user_id = login;
  update people set auth_user_id = login where id = elio;
  begin perform task_template_save(null, cs, '   ', null, 'normal', null, null, null, null, null, null, null, null);
    raise exception 'FAIL: template without a name saved';
  exception when others then err := sqlerrm; end;
  if err <> 'Give the template a name.' then raise exception 'FAIL template name message: %', err; end if;
  begin perform task_template_save(null, cs, 'Dates', null, 'normal', null, null, null, null, null, null, '2027-02-01', '2027-01-01');
    raise exception 'FAIL: template with end before start saved';
  exception when others then err := sqlerrm; end;
  if err <> 'The end date must be after the start date.' then raise exception 'FAIL template dates message: %', err; end if;
  begin perform task_template_save(null, cs, 'Skills', null, 'normal', null, null, null, array[gen_random_uuid()], null, null, null, null);
    raise exception 'FAIL: template with a foreign skill saved';
  exception when others then err := sqlerrm; end;
  if err <> 'Pick skills from this workspace.' then raise exception 'FAIL template skill message: %', err; end if;

  t1 := task_template_save(null, cs, '  Check the shared inbox ', 'Reply to anything older than 2 hours', 'high', '10:00', 30,
    array['Open the inbox', '   ', 'Reply to the oldest first'], null, null, null, null, null);
  if (select title from task_templates where id = t1) <> 'Check the shared inbox'
     or (select cardinality(checklist) from task_templates where id = t1) <> 2
     or (select workspace_id from task_templates where id = t1) <> ws then
    raise exception 'FAIL: template not saved as expected';
  end if;
  perform task_template_save(t1, cs, 'Check the shared inbox', 'Reply to anything older than 2 hours', 'high', '10:00', 30,
    array['Open the inbox', 'Reply to the oldest first'], null, null, null, null, null);
  if (select count(*) from audit_log where entity = 'task_template' and entity_id = t1::text and action in ('created', 'updated')) <> 2 then
    raise exception 'FAIL: template audit rows';
  end if;
  t2 := task_template_save(null, cs, 'Call back missed calls', null, 'normal', null, null, null, null, null, null, null, null);
  t3 := task_template_save(null, cs, 'Update the tracker', null, 'low', null, 15, null, null, null, null, null, null);
  tx := task_template_save(null, cs, 'Old routine', null, 'normal', null, null, null, null, null, null, null, null);
  perform task_template_archive(tx, true);
  if not (select archived from task_templates where id = tx) then raise exception 'FAIL: template not archived'; end if;
  log := log || 'templates: name and dates checked, blank steps dropped, saved and archived with an audit trail'::text;

  -- ── 3. Quick assign ──
  begin perform task_assign(ws, d0, '{}', array[ahmad], 'each'); raise exception 'FAIL: assigned nothing';
  exception when others then err := sqlerrm; end;
  if err <> 'Pick at least one task.' then raise exception 'FAIL no-task message: %', err; end if;
  begin perform task_assign(ws, d0, array[t1], '{}', 'each'); raise exception 'FAIL: assigned to nobody';
  exception when others then err := sqlerrm; end;
  if err <> 'Pick at least one person.' then raise exception 'FAIL no-person message: %', err; end if;
  begin perform task_assign(ws, d0, array[tx], array[ahmad], 'each'); raise exception 'FAIL: assigned an archived template';
  exception when others then err := sqlerrm; end;
  if err not like 'One of these templates is archived%' then raise exception 'FAIL archived message: %', err; end if;
  begin perform task_assign(ws, d0, array[t1], array[gen_random_uuid()], 'each'); raise exception 'FAIL: assigned to a stranger';
  exception when others then err := sqlerrm; end;
  if err <> 'Pick someone in this workspace.' then raise exception 'FAIL stranger message: %', err; end if;

  r := task_assign(ws, d0, array[t1, t2], array[ahmad, farah], 'each');
  if (r->>'created')::int <> 4 or (r->>'skipped')::int <> 0 then raise exception 'FAIL each: %', r; end if;
  select id into a1 from tasks where template_id = t1 and date = d0 and assignee_id = ahmad;
  select id into a2 from tasks where template_id = t2 and date = d0 and assignee_id = ahmad;
  select id into f1 from tasks where template_id = t1 and date = d0 and assignee_id = farah;
  select id into f2 from tasks where template_id = t2 and date = d0 and assignee_id = farah;
  if a1 is null or a2 is null or f1 is null or f2 is null then raise exception 'FAIL: each did not give everyone every task'; end if;
  if not exists (select 1 from tasks k where k.id = a1 and k.title = 'Check the shared inbox' and k.status = 'todo'
      and k.details = 'Reply to anything older than 2 hours' and k.priority = 'high' and k.est_minutes = 30
      and k.team_id = cs and k.source = 'quick' and k.created_by = elio
      and k.due_at = (d0 + time '10:00') at time zone tz
      and jsonb_array_length(k.checklist) = 2 and k.checklist->0->>'text' = 'Open the inbox'
      and (k.checklist->0->>'done')::boolean = false) then
    raise exception 'FAIL: task not copied from its template: %', (select to_jsonb(k) from tasks k where k.id = a1);
  end if;
  if (select count(*) from task_events e where e.task_id = a1 and e.action = 'created' and e.actor_id = elio) <> 1
     or (select count(*) from task_events e where e.task_id = a1 and e.action = 'assigned' and e.detail->>'to' = ahmad::text) <> 1 then
    raise exception 'FAIL: created / assigned history';
  end if;
  r := task_assign(ws, d0, array[t1, t2], array[ahmad, farah], 'each');
  if (r->>'created')::int <> 0 or (r->>'skipped')::int <> 4 then raise exception 'FAIL each again: %', r; end if;

  -- the tasks later sections need: t1 for Charbel, t3 for Farah (sharing out is tested on its own day below)
  r := task_assign(ws, d0, array[t1], array[charbel], 'each');
  if (r->>'created')::int <> 1 then raise exception 'FAIL each t1 → Charbel: %', r; end if;
  r := task_assign(ws, d0, array[t3], array[farah], 'each');
  if (r->>'created')::int <> 1 then raise exception 'FAIL each t3 → Farah: %', r; end if;
  select id into c1 from tasks where template_id = t1 and date = d0 and assignee_id = charbel;
  if c1 is null or not exists (select 1 from tasks where template_id = t3 and date = d0 and assignee_id = farah) then
    raise exception 'FAIL: spread went to the wrong people';
  end if;

  r := task_assign(ws, d0, array[t3], null, 'open');
  if (r->>'created')::int <> 1 or (r->>'skipped')::int <> 0 then raise exception 'FAIL open: %', r; end if;
  select id into o3 from tasks where template_id = t3 and date = d0 and assignee_id is null;
  if o3 is null or (select team_id from tasks where id = o3) <> cs then raise exception 'FAIL: open task missing or without its team'; end if;
  r := task_assign(ws, d0, array[t3], null, 'open');
  if (r->>'created')::int <> 0 or (r->>'skipped')::int <> 1 then raise exception 'FAIL open again: %', r; end if;
  -- share out evenly keeps a task in its own team, lightest load first (counting this batch), ties by name
  update people set team_id = ff where id = hani;
  tf := task_template_save(null, ff, 'Check stuck orders', null, 'normal', null, null, null, null, null, null, null, null);
  ty := task_template_save(null, cs, 'Fallback check', null, 'normal', null, null, null, null, null, null, null, null);
  r := task_assign(ws, d0 + 20, array[tf, t1, t2, t3], array[charbel, hani, ahmad], 'spread');
  -- all loads 0: tf → Hani (the only FF person); t1 → Ahmad (CS, by name); t2 → Charbel; t3 → Ahmad (1 each, by name)
  if (r->>'created')::int <> 4 or (r->>'skipped')::int <> 0
     or not exists (select 1 from tasks where template_id = tf and date = d0 + 20 and assignee_id = hani)
     or not exists (select 1 from tasks where template_id = t1 and date = d0 + 20 and assignee_id = ahmad)
     or not exists (select 1 from tasks where template_id = t2 and date = d0 + 20 and assignee_id = charbel)
     or not exists (select 1 from tasks where template_id = t3 and date = d0 + 20 and assignee_id = ahmad) then
    raise exception 'FAIL spread by team: % / %', r,
      (select jsonb_agg(jsonb_build_object('t', template_id, 'who', assignee_id)) from tasks where date = d0 + 20);
  end if;
  -- nobody from the template's team is ticked: it goes to someone ticked anyway
  r := task_assign(ws, d0 + 20, array[ty], array[hani], 'spread');
  if (r->>'created')::int <> 1 or not exists (select 1 from tasks where template_id = ty and date = d0 + 20 and assignee_id = hani) then
    raise exception 'FAIL spread fallback: %', r;
  end if;
  -- pressing it again makes nothing new
  r := task_assign(ws, d0 + 20, array[tf, t1, t2, t3, ty], array[charbel, hani, ahmad], 'spread');
  if (r->>'created')::int <> 0 or (r->>'skipped')::int <> 5 then raise exception 'FAIL spread again: %', r; end if;
  update people set team_id = cs where id = hani;
  log := log || 'quick assign: each, share out evenly (same team first, lightest first) and open; the same task is never made twice'::text;

  -- one-off tasks
  begin perform task_create(ws, null, d0, 'Order printer paper', null, null, 'normal', null, null, null, null);
    raise exception 'FAIL: open one-off without a team';
  exception when others then err := sqlerrm; end;
  if err <> 'Pick a team for an open task.' then raise exception 'FAIL open one-off message: %', err; end if;
  oneoff := task_create(ws, null, d0, 'Order printer paper', 'Two boxes', farah, 'urgent', '15:30', 20,
    array['Ask finance', ''], array[charbel, farah]);
  if not exists (select 1 from tasks k where k.id = oneoff and k.source = 'one_off' and k.assignee_id = farah and k.team_id = cs
      and k.template_id is null and k.priority = 'urgent' and jsonb_array_length(k.checklist) = 1
      and k.due_at = (d0 + time '15:30') at time zone tz) then
    raise exception 'FAIL: one-off task';
  end if;
  if (select array_agg(person_id) from task_assistants where task_id = oneoff) <> array[charbel] then
    raise exception 'FAIL: one-off assistants (the assignee must be dropped)';
  end if;
  r := task_update(oneoff, 'Order printer paper', 'Three boxes', 'high', null, 20);
  if r->>'details' <> 'Three boxes' or r->>'priority' <> 'high' or r->>'due_at' is not null
     or not exists (select 1 from task_events e where e.task_id = oneoff and e.action = 'edited') then
    raise exception 'FAIL: task_update %', r;
  end if;
  log := log || 'one-off tasks: an open one needs a team; edits are logged; no due time clears it'::text;

  -- ── 4. Agents can't reassign, remove, or touch someone else's task ──
  update people set auth_user_id = null where auth_user_id = login;
  update people set auth_user_id = login where id = ahmad;
  begin perform task_reassign(a1, farah, null); raise exception 'FAIL: agent reassigned';
  exception when others then err := sqlerrm; end;
  if err <> 'Not allowed' then raise exception 'FAIL agent reassign message: %', err; end if;
  begin perform task_action(a1, 'cancel'); raise exception 'FAIL: agent removed a task';
  exception when others then err := sqlerrm; end;
  if err <> 'Not allowed' then raise exception 'FAIL agent cancel message: %', err; end if;
  begin perform task_action(f1, 'start'); raise exception 'FAIL: agent started someone else''s task';
  exception when others then err := sqlerrm; end;
  if err <> 'Not allowed' then raise exception 'FAIL not-assignee message: %', err; end if;
  begin perform task_update(a1, 'Mine now', null, 'low', null, null); raise exception 'FAIL: agent edited a task';
  exception when others then err := sqlerrm; end;
  if err <> 'Not allowed' then raise exception 'FAIL agent edit message: %', err; end if;
  begin perform task_template_archive(tx, false); raise exception 'FAIL: agent restored a template';
  exception when others then err := sqlerrm; end;
  if err <> 'Not allowed' then raise exception 'FAIL agent archive message: %', err; end if;
  begin perform task_person_skills_set(farah, '{}'); raise exception 'FAIL: agent set someone''s skills';
  exception when others then err := sqlerrm; end;
  if err <> 'Not allowed' then raise exception 'FAIL agent person skills message: %', err; end if;
  log := log || 'agents can''t reassign, edit or remove, and can''t change someone else''s task'::text;

  -- ── 5. Status rules (Ahmad on his own tasks) ──
  begin perform task_action(a1, 'pause'); raise exception 'FAIL: paused a to-do task';
  exception when others then err := sqlerrm; end;
  if err <> 'This task is not in progress.' then raise exception 'FAIL pause message: %', err; end if;
  begin perform task_action(a1, 'unblock'); raise exception 'FAIL: unblocked a to-do task';
  exception when others then err := sqlerrm; end;
  if err <> 'This task is not blocked.' then raise exception 'FAIL unblock message: %', err; end if;
  begin perform task_action(a1, 'reopen'); raise exception 'FAIL: reopened a to-do task';
  exception when others then err := sqlerrm; end;
  if err <> 'This task is still open.' then raise exception 'FAIL reopen message: %', err; end if;
  begin perform task_action(a1, 'dance'); raise exception 'FAIL: unknown action accepted';
  exception when others then err := sqlerrm; end;
  if err <> 'Unknown action dance' then raise exception 'FAIL unknown action message: %', err; end if;

  r := task_action(a1, 'start');
  if r->>'status' <> 'in_progress' or r->>'started_at' is null or r->>'session_started_at' is null then
    raise exception 'FAIL start: %', r;
  end if;
  begin perform task_action(a1, 'start'); raise exception 'FAIL: started twice';
  exception when others then err := sqlerrm; end;
  if err <> 'This task is already in progress.' then raise exception 'FAIL second start message: %', err; end if;
  begin perform task_action(a1, 'block'); raise exception 'FAIL: blocked without a reason';
  exception when others then err := sqlerrm; end;
  if err <> 'Say what is blocking this task.' then raise exception 'FAIL block message: %', err; end if;
  begin perform task_action(a1, 'block', '   '); raise exception 'FAIL: blocked with a blank reason';
  exception when others then err := sqlerrm; end;
  if err <> 'Say what is blocking this task.' then raise exception 'FAIL blank block message: %', err; end if;

  -- one in progress per person: starting a2 pauses a1
  r := task_action(a2, 'start');
  if r->>'status' <> 'in_progress' then raise exception 'FAIL: second task did not start: %', r; end if;
  if not exists (select 1 from tasks k where k.id = a1 and k.status = 'paused' and k.pause_cause = 'switched')
     or exists (select 1 from task_sessions s where s.task_id = a1 and s.ended_at is null)
     or not exists (select 1 from task_events e where e.task_id = a1 and e.action = 'paused' and e.detail->>'cause' = 'switched')
     or (select count(*) from tasks k where k.assignee_id = ahmad and k.status = 'in_progress') <> 1 then
    raise exception 'FAIL: starting a second task did not pause the first';
  end if;
  log := log || 'one task in progress per person: starting another pauses the first ("started another task")'::text;

  -- time spent = closed sessions
  update task_sessions set started_at = now() - interval '10 minutes' where task_id = a2 and ended_at is null;
  r := task_action(a2, 'pause');
  if r->>'status' <> 'paused' or r->>'pause_cause' <> 'manual' or (r->>'worked_seconds')::int <> 600
     or r->>'session_started_at' is not null then
    raise exception 'FAIL pause / time spent: %', r;
  end if;
  begin perform task_action(a2, 'pause'); raise exception 'FAIL: paused twice';
  exception when others then err := sqlerrm; end;
  if err <> 'This task is already paused.' then raise exception 'FAIL second pause message: %', err; end if;
  log := log || 'time spent comes from work sessions (10 minutes = 600 s)'::text;

  r := task_action(a2, 'block', '  Waiting for the supplier ');
  if r->>'status' <> 'blocked' or r->>'blocked_reason' <> 'Waiting for the supplier' then raise exception 'FAIL block: %', r; end if;
  begin perform task_action(a2, 'block', 'Again'); raise exception 'FAIL: blocked twice';
  exception when others then err := sqlerrm; end;
  if err <> 'This task is already blocked.' then raise exception 'FAIL second block message: %', err; end if;
  r := task_action(a2, 'unblock');
  if r->>'status' <> 'paused' or r->>'blocked_reason' is not null then raise exception 'FAIL unblock: %', r; end if;
  r := task_action(a2, 'complete');
  if r->>'status' <> 'done' or r->>'completed_by' <> ahmad::text or r->>'completed_at' is null then raise exception 'FAIL complete: %', r; end if;
  begin perform task_action(a2, 'complete'); raise exception 'FAIL: completed twice';
  exception when others then err := sqlerrm; end;
  if err <> 'This task is already done.' then raise exception 'FAIL second complete message: %', err; end if;
  begin perform task_action(a2, 'start'); raise exception 'FAIL: started a done task';
  exception when others then err := sqlerrm; end;
  if err <> 'This task is already done.' then raise exception 'FAIL start-done message: %', err; end if;
  begin perform task_checklist_set(a2, 0, true); raise exception 'FAIL: ticked a step on a done task';
  exception when others then err := sqlerrm; end;
  if err <> 'Reopen the task first.' then raise exception 'FAIL done-step message: %', err; end if;
  r := task_action(a2, 'reopen');
  if r->>'status' <> 'paused' or r->>'completed_at' is not null or r->>'completed_by' is not null then raise exception 'FAIL reopen: %', r; end if;
  log := log || 'status rules: start, pause, blocked (needs a reason), unblock, complete, reopen; wrong moves are refused in plain words'::text;

  -- ── 6. Assisting: steps and comments yes, status no ──
  update people set auth_user_id = null where auth_user_id = login;
  update people set auth_user_id = login where id = elio;
  r := task_reassign(a1, ahmad, array[farah, ahmad]);
  if r->'assistants' <> jsonb_build_array(farah) or r->>'assignee_id' <> ahmad::text then raise exception 'FAIL add assistant: %', r; end if;
  if (select count(*) from task_events e where e.task_id = a1 and e.action = 'assistants_changed') <> 1
     or exists (select 1 from task_events e where e.task_id = a1 and e.action = 'reassigned') then
    raise exception 'FAIL: assistants history';
  end if;
  update people set auth_user_id = null where auth_user_id = login;
  update people set auth_user_id = login where id = farah;
  r := task_checklist_set(a1, 0, true);
  if (r->>'checklist_done')::int <> 1 or (r->>'checklist_total')::int <> 2 or r->'checklist'->0->>'by' <> farah::text
     or r->'checklist'->0->>'at' is null then
    raise exception 'FAIL checklist by an assistant: %', r;
  end if;
  begin perform task_checklist_set(a1, 5, true); raise exception 'FAIL: ticked a step that is not there';
  exception when others then err := sqlerrm; end;
  if err <> 'That step is no longer on this task.' then raise exception 'FAIL step message: %', err; end if;
  begin perform task_action(a1, 'start'); raise exception 'FAIL: an assistant changed the status';
  exception when others then err := sqlerrm; end;
  if err <> 'Not allowed' then raise exception 'FAIL assistant status message: %', err; end if;
  update people set auth_user_id = null where auth_user_id = login;
  update people set auth_user_id = login where id = charbel;
  begin perform task_checklist_set(a1, 1, true); raise exception 'FAIL: a bystander ticked a step';
  exception when others then err := sqlerrm; end;
  if err <> 'Not allowed' then raise exception 'FAIL bystander step message: %', err; end if;
  begin perform task_comment(a1, '   '); raise exception 'FAIL: empty comment';
  exception when others then err := sqlerrm; end;
  if err <> 'Write a comment first.' then raise exception 'FAIL comment message: %', err; end if;
  perform task_comment(a1, ' On it after lunch ');
  p := task_detail(a1);
  if (p->'task'->>'comments')::int <> 1
     or p->'events'->(jsonb_array_length(p->'events') - 1)->>'action' <> 'comment'
     or p->'events'->(jsonb_array_length(p->'events') - 1)->'detail'->>'body' <> 'On it after lunch'
     or p->'events'->(jsonb_array_length(p->'events') - 1)->>'actor_id' <> charbel::text
     or p->'events'->0->>'action' <> 'created'
     or jsonb_array_length(p->'sessions') <> 1 then
    raise exception 'FAIL task_detail: %', p;
  end if;
  log := log || 'assisting people tick steps and comment but can''t change the status; anyone can comment'::text;

  -- ── 7. Reassign ──
  update people set auth_user_id = null where auth_user_id = login;
  update people set auth_user_id = login where id = ahmad;
  perform task_action(a1, 'start');
  update people set auth_user_id = null where auth_user_id = login;
  update people set auth_user_id = login where id = elio;
  begin perform task_reassign(a1, gen_random_uuid(), null); raise exception 'FAIL: reassigned to a stranger';
  exception when others then err := sqlerrm; end;
  if err <> 'Pick someone in this workspace.' then raise exception 'FAIL reassign stranger message: %', err; end if;
  r := task_reassign(a1, charbel, array[ahmad]);
  if r->>'assignee_id' <> charbel::text or r->>'status' <> 'paused' or r->>'pause_cause' <> 'reassigned'
     or r->'assistants' <> jsonb_build_array(ahmad) or r->>'session_started_at' is not null then
    raise exception 'FAIL reassign in progress: %', r;
  end if;
  if not exists (select 1 from task_events e where e.task_id = a1 and e.action = 'reassigned'
                 and e.detail->>'from' = ahmad::text and e.detail->>'to' = charbel::text) then
    raise exception 'FAIL: reassigned history';
  end if;
  r := task_action(f2, 'complete');
  if r->>'status' <> 'done' or r->>'completed_by' <> elio::text then raise exception 'FAIL manager complete: %', r; end if;
  begin perform task_reassign(f2, ahmad, null); raise exception 'FAIL: reassigned a done task';
  exception when others then err := sqlerrm; end;
  if err <> 'Reopen the task first.' then raise exception 'FAIL reassign done message: %', err; end if;
  r := task_action(f2, 'cancel');
  if r->>'status' <> 'cancelled' then raise exception 'FAIL cancel: %', r; end if;
  begin perform task_action(f2, 'cancel'); raise exception 'FAIL: removed twice';
  exception when others then err := sqlerrm; end;
  if err <> 'This task is already removed.' then raise exception 'FAIL second cancel message: %', err; end if;
  update people set auth_user_id = null where auth_user_id = login;
  update people set auth_user_id = login where id = farah;
  begin perform task_action(f2, 'reopen'); raise exception 'FAIL: the assignee brought back a removed task';
  exception when others then err := sqlerrm; end;
  if err <> 'Not allowed' then raise exception 'FAIL reopen removed message: %', err; end if;
  update people set auth_user_id = null where auth_user_id = login;
  update people set auth_user_id = login where id = elio;
  r := task_action(f2, 'reopen');
  if r->>'status' <> 'todo' or r->>'completed_at' is not null then raise exception 'FAIL reopen never-started: %', r; end if;
  r := task_action(f1, 'block', 'Needs access');
  r := task_action(f1, 'unblock');
  if r->>'status' <> 'todo' then raise exception 'FAIL unblock never-started: %', r; end if;
  log := log || 'reassigning a task in progress pauses it and swaps who assists; done tasks must be reopened first; only managers remove and bring back'::text;

  -- ── 8. Open tasks: the task's team can take them ──
  begin perform task_action(o3, 'start'); raise exception 'FAIL: started a task nobody has';
  exception when others then err := sqlerrm; end;
  if err <> 'Assign this task first.' then raise exception 'FAIL start open message: %', err; end if;
  update people set team_id = ff where id = hani;
  update people set auth_user_id = null where auth_user_id = login;
  update people set auth_user_id = login where id = hani;
  begin perform task_action(o3, 'claim'); raise exception 'FAIL: another team took the task';
  exception when others then err := sqlerrm; end;
  if err <> 'Only people in this task''s team can take it.' then raise exception 'FAIL claim team message: %', err; end if;
  update people set auth_user_id = null where auth_user_id = login;
  update people set auth_user_id = login where id = ahmad;
  r := task_action(o3, 'claim');
  if r->>'assignee_id' <> ahmad::text or r->>'status' <> 'todo'
     or not exists (select 1 from task_events e where e.task_id = o3 and e.action = 'claimed' and e.actor_id = ahmad) then
    raise exception 'FAIL claim: %', r;
  end if;
  update people set auth_user_id = null where auth_user_id = login;
  update people set auth_user_id = login where id = farah;
  begin perform task_action(o3, 'claim'); raise exception 'FAIL: took a task twice';
  exception when others then err := sqlerrm; end;
  if err <> 'Someone already took this task.' then raise exception 'FAIL second claim message: %', err; end if;
  log := log || 'open tasks: only the task''s team can take one, and only once'::text;

  -- ── 9. Break, meeting and check-out pause the task in progress ──
  update people set auth_user_id = null where auth_user_id = login;
  update people set auth_user_id = login where id = ahmad;
  update attendance_settings set allow_unscheduled = true, clock_in_early_min = 1440 where workspace_id = ws;
  delete from attendance_days where person_id = ahmad;
  perform att_clock('in');
  perform task_action(o3, 'start');
  perform att_clock('break_start');
  if not exists (select 1 from tasks k where k.id = o3 and k.status = 'paused' and k.pause_cause = 'break')
     or exists (select 1 from task_sessions s where s.task_id = o3 and s.ended_at is null)
     or not exists (select 1 from task_events e where e.task_id = o3 and e.action = 'paused'
                    and e.detail->>'cause' = 'break' and e.actor_id = ahmad) then
    raise exception 'FAIL: a break did not pause the task';
  end if;
  perform att_clock('break_end');
  if (select status from tasks where id = o3) <> 'paused' then raise exception 'FAIL: the task restarted by itself after the break'; end if;
  perform task_action(o3, 'start');
  perform att_clock('meeting_start');
  if not exists (select 1 from tasks k where k.id = o3 and k.status = 'paused' and k.pause_cause = 'meeting')
     or not exists (select 1 from task_events e where e.task_id = o3 and e.action = 'paused'
                    and e.detail->>'cause' = 'meeting' and e.actor_id = ahmad) then
    raise exception 'FAIL: a meeting did not pause the task';
  end if;
  perform att_clock('meeting_end');
  perform task_action(o3, 'start');
  perform att_clock('out');
  if not exists (select 1 from tasks k where k.id = o3 and k.status = 'paused' and k.pause_cause = 'check_out')
     or exists (select 1 from task_sessions s where s.task_id = o3 and s.ended_at is null)
     or not exists (select 1 from task_events e where e.task_id = o3 and e.action = 'paused'
                    and e.detail->>'cause' = 'check_out' and e.actor_id = ahmad) then
    raise exception 'FAIL: check-out did not pause the task';
  end if;
  -- an old pause written later (a lead fixing a past day) leaves today's task alone
  perform task_action(o3, 'start');
  insert into attendance_breaks(day_id, started_at, kind)
    select id, now() - interval '2 hours', 'break' from attendance_days where person_id = ahmad;
  if (select status from tasks where id = o3) <> 'in_progress' then raise exception 'FAIL: an old break paused the task'; end if;
  delete from attendance_breaks where day_id in (select id from attendance_days where person_id = ahmad);
  -- the same for an old check-out time written later
  update attendance_days set clock_out = null where person_id = ahmad;
  update attendance_days set clock_out = now() - interval '2 hours' where person_id = ahmad;
  if (select status from tasks where id = o3) <> 'in_progress' then raise exception 'FAIL: an old check-out paused the task'; end if;
  log := log || 'a break, a meeting and check-out pause the task in progress; it never restarts by itself; old corrections don''t pause'::text;

  -- ── 10. Copy a day ──
  update people set auth_user_id = null where auth_user_id = login;
  update people set auth_user_id = login where id = elio;
  perform task_reassign(c1, hani, null);
  update people set active = false where id = hani;            -- left since: the copy becomes an open task
  select count(*) into n from tasks where workspace_id = ws and date = d0 and status <> 'cancelled';
  begin perform task_copy_day(ws, d0, d0, null); raise exception 'FAIL: copied a day onto itself';
  exception when others then err := sqlerrm; end;
  if err <> 'Pick a different day.' then raise exception 'FAIL same-day message: %', err; end if;
  r := task_copy_day(ws, d0, d1, null);
  if (r->>'created')::int <> n or (r->>'skipped')::int <> 0 or n <> 8 then raise exception 'FAIL copy: % (expected % of 8)', r, n; end if;
  if exists (select 1 from tasks k where k.date = d1 and k.workspace_id = ws and (k.status <> 'todo' or k.source <> 'copy' or k.started_at is not null)) then
    raise exception 'FAIL: copies are not fresh to-do tasks';
  end if;
  if not exists (select 1 from tasks k where k.date = d1 and k.template_id = t1 and k.assignee_id = charbel
      and k.due_at = (d1 + time '10:00') at time zone tz and jsonb_array_length(k.checklist) = 2
      and not exists (select 1 from jsonb_array_elements(k.checklist) e where (e->>'done')::boolean or e->>'by' is not null)
      and exists (select 1 from task_assistants s where s.task_id = k.id and s.person_id = ahmad)) then
    raise exception 'FAIL: copy of the inbox task (due time, steps reset, assistants)';
  end if;
  if not exists (select 1 from tasks k where k.date = d1 and k.template_id = t1 and k.assignee_id is null and k.team_id = cs) then
    raise exception 'FAIL: the task of someone who left was not copied as an open task';
  end if;
  if not exists (select 1 from tasks k where k.date = d1 and k.template_id is null and k.title = 'Order printer paper' and k.assignee_id = farah) then
    raise exception 'FAIL: one-off task not copied';
  end if;
  r := task_copy_day(ws, d0, d1, null);
  if (r->>'created')::int <> 0 or (r->>'skipped')::int <> n then raise exception 'FAIL copy again: %', r; end if;
  r := task_copy_day(ws, d0, d0 + 2, ff);
  if (r->>'created')::int <> 0 or (r->>'skipped')::int <> 0 then raise exception 'FAIL copy of a team with no tasks: %', r; end if;
  log := log || 'copy a day: fresh to-do copies with the same people, steps reset, due time moved; nothing twice; a leaver''s task becomes open'::text;

  -- ── 11. Recurring templates: created once, people who are off are skipped ──
  t4 := task_template_save(null, cs, 'Morning handover', null, 'normal', '09:00', null, null, null,
    array[extract(dow from d0)::smallint], array[ahmad, farah], null, null);
  t5 := task_template_save(null, cs, 'Tidy the queue', null, 'normal', null, null, null, null,
    array[extract(dow from d0)::smallint], null, d0, null);
  -- Farah is off today on the published schedule; nothing is published for Ahmad.
  wk := d0 - (extract(isodow from d0)::int - 1);
  insert into schedule_weeks(workspace_id, week_start, status, version) values (ws, wk, 'published', 1)
    on conflict (workspace_id, week_start) do nothing;
  select id, version into wid, ver from schedule_weeks where workspace_id = ws and week_start = wk;
  delete from published_assignments where person_id in (ahmad, farah) and date = d0;
  insert into published_assignments(week_id, version, person_id, date, data) values (wid, ver, farah, d0, '{"kind":"off"}');
  if task_person_working(farah, d0) is not false or task_person_working(ahmad, d0) is not null then
    raise exception 'FAIL: task_person_working (Farah %, Ahmad %)', task_person_working(farah, d0), task_person_working(ahmad, d0);
  end if;
  update people set auth_user_id = null where auth_user_id = login;
  update people set auth_user_id = login where id = ahmad;       -- anyone opening the page creates them
  if task_ensure_day(ws, d0 - 1) <> 0 or task_ensure_day(ws, d0 + 8) <> 0 then raise exception 'FAIL: recurring tasks made outside today to +7'; end if;
  n := task_ensure_day(ws, d0);
  if n <> 3 then raise exception 'FAIL: recurring created %, expected 3', n; end if;
  if not exists (select 1 from tasks k where k.template_id = t4 and k.date = d0 and k.assignee_id = ahmad
                 and k.source = 'recurring' and k.created_by is null and k.due_at = (d0 + time '09:00') at time zone tz) then
    raise exception 'FAIL: Ahmad''s recurring task (schedule not published: assign anyway)';
  end if;
  if not exists (select 1 from tasks k join task_events e on e.task_id = k.id
                 where k.template_id = t4 and k.date = d0 and k.assignee_id is null and e.action = 'created'
                   and e.actor_id is null and e.detail->>'skipped_person' = farah::text) then
    raise exception 'FAIL: Farah is off, her task should be open and say who was skipped';
  end if;
  if not exists (select 1 from tasks k where k.template_id = t5 and k.date = d0 and k.assignee_id is null) then
    raise exception 'FAIL: a recurring template with no people should make one open task';
  end if;
  if task_ensure_day(ws, d0) <> 0 or (select count(*) from tasks where template_id in (t4, t5) and date = d0) <> 3 then
    raise exception 'FAIL: recurring tasks created twice';
  end if;
  log := log || 'recurring: created once per day by whoever opens it; someone who is off is skipped and the task is left open'::text;

  -- ── 12. Team status feed, lists, people, skills ──
  update people set auth_user_id = null where auth_user_id = login;
  update people set auth_user_id = login where id = elio;
  perform task_action(f1, 'block', 'Needs access');
  r := task_reassign(o3, ahmad, array[farah]);
  if r->>'status' <> 'in_progress' or r->'assistants' <> jsonb_build_array(farah) then raise exception 'FAIL add assistant to a task in progress: %', r; end if;
  perform task_action(a2, 'complete');
  p := task_presence(ws);
  if p->>'date' <> d0::text then raise exception 'FAIL presence date: %', p->>'date'; end if;
  if (select count(*) from jsonb_array_elements(p->'rows') e where e->>'person_id' = ahmad::text) <> 1
     or not exists (select 1 from jsonb_array_elements(p->'rows') e where e->>'person_id' = ahmad::text
                    and e->>'role' = 'assignee' and e->>'status' = 'in_progress' and e->>'task_id' = o3::text
                    and e->>'title' = 'Update the tracker') then
    raise exception 'FAIL presence: Ahmad should show only the task he is working on: %', p->'rows';
  end if;
  if not exists (select 1 from jsonb_array_elements(p->'rows') e where e->>'person_id' = farah::text
                 and e->>'role' = 'assisting' and e->>'status' = 'in_progress' and e->>'task_id' = o3::text)
     or not exists (select 1 from jsonb_array_elements(p->'rows') e where e->>'person_id' = farah::text
                    and e->>'role' = 'assignee' and e->>'status' = 'blocked' and e->>'task_id' = f1::text
                    and e->>'blocked_reason' = 'Needs access') then
    raise exception 'FAIL presence: Farah should be assisting and have a blocked task: %', p->'rows';
  end if;
  if not exists (select 1 from jsonb_array_elements(p->'rows') e where e->>'person_id' = charbel::text
                 and e->>'role' = 'assignee' and e->>'status' = 'paused' and e->>'pause_cause' = 'reassigned'
                 and e->>'task_id' = a1::text) then
    raise exception 'FAIL presence: Charbel should show the paused task he was given: %', p->'rows';
  end if;
  if not exists (select 1 from jsonb_array_elements(p->'counts') e where e->>'person_id' = ahmad::text
                 and (e->>'done')::int = 1 and (e->>'total')::int = 3) then
    raise exception 'FAIL presence counts for Ahmad: %', p->'counts';
  end if;

  select count(*) into n from tasks where workspace_id = ws and date between d0 and d1 and status <> 'cancelled';
  if jsonb_array_length(task_list(ws, d0, d1)) <> n then raise exception 'FAIL task_list: % rows, expected %', jsonb_array_length(task_list(ws, d0, d1)), n; end if;
  if task_list(ws, d0, d0)->0->>'worked_seconds' is null or task_list(ws, d0, d0)->0->'assistants' is null then raise exception 'FAIL task_list shape'; end if;
  select count(*) into n from tasks where workspace_id = ws and date = d0 and status in ('todo', 'in_progress', 'paused', 'blocked');
  if jsonb_array_length(task_backlog(ws, d1)) <> n or jsonb_array_length(task_backlog(ws, d0)) <> 0 then raise exception 'FAIL task_backlog'; end if;

  sk := task_skill_save(null, ws, 'Arabic calls', null, null);
  begin perform task_skill_save(null, ws, 'arabic calls', null, null); raise exception 'FAIL: same skill twice';
  exception when others then err := sqlerrm; end;
  if err <> 'There is already a skill with that name.' then raise exception 'FAIL skill name message: %', err; end if;
  perform task_person_skills_set(ahmad, array[sk]);
  begin perform task_person_skills_set(ahmad, array[gen_random_uuid()]); raise exception 'FAIL: foreign skill set';
  exception when others then err := sqlerrm; end;
  if err <> 'Pick skills from this workspace.' then raise exception 'FAIL person skill message: %', err; end if;
  p := task_people(ws, d0);
  if not exists (select 1 from jsonb_array_elements(p) e where e->>'person_id' = ahmad::text and e->'working' = 'null'::jsonb
                 and (e->>'open_tasks')::int = 2 and e->'skill_ids' = jsonb_build_array(sk))
     or not exists (select 1 from jsonb_array_elements(p) e where e->>'person_id' = farah::text and (e->>'working')::boolean = false
                    and e->'skill_ids' = '[]'::jsonb)
     or exists (select 1 from jsonb_array_elements(p) e where e->>'person_id' = hani::text) then
    raise exception 'FAIL task_people: %', p;
  end if;
  perform task_person_skills_set(ahmad, '{}');
  if exists (select 1 from person_skills where person_id = ahmad) then raise exception 'FAIL: skills not cleared'; end if;

  -- another org's workspace: reads return nothing instead of failing
  if task_list(gen_random_uuid(), d0, d0) <> '[]'::jsonb or task_backlog(gen_random_uuid(), d0) <> '[]'::jsonb
     or task_people(gen_random_uuid(), d0) <> '[]'::jsonb or task_detail(gen_random_uuid()) is not null
     or task_presence(gen_random_uuid())->'rows' <> '[]'::jsonb or task_ensure_day(gen_random_uuid(), d0) <> 0 then
    raise exception 'FAIL: reads outside the org';
  end if;
  log := log || 'Team status feed: working on, assisting, paused / blocked, done of total; lists, people and skills; nothing leaks to other orgs'::text;

  -- ── 12b. More of the same rules, on fresh tasks (Elio unless said otherwise) ──
  dx := d0 + 3; ds := d0 + 6;
  -- a blocking reason never outlives the block: blocked → removed → brought back
  x1 := task_create(ws, cs, dx, 'Count the stock', null, charbel, 'normal', null, null, null, null);
  perform task_action(x1, 'block', 'Waiting for keys');
  r := task_action(x1, 'cancel');
  if r->>'status' <> 'cancelled' or r->>'blocked_reason' is not null then raise exception 'FAIL: a removed task kept its blocking reason: %', r; end if;
  begin perform task_update(x1, 'Renamed', null, null, null, null); raise exception 'FAIL: edited a removed task';
  exception when others then err := sqlerrm; end;
  if err <> 'This task was removed.' then raise exception 'FAIL edit removed message: %', err; end if;
  r := task_action(x1, 'reopen');
  if r->>'status' <> 'todo' or r->>'blocked_reason' is not null then raise exception 'FAIL: a task brought back still looks blocked: %', r; end if;

  -- a manager starts Charbel's tasks: the second start pauses the first, in the manager's name
  x2 := task_create(ws, cs, dx, 'Label the shelves', null, charbel, 'normal', null, null, null, null);
  r := task_action(x1, 'start');
  if r->>'status' <> 'in_progress' or not exists (select 1 from task_events e where e.task_id = x1 and e.action = 'started'
      and e.detail->>'from' = 'todo' and e.actor_id = elio) then
    raise exception 'FAIL manager start: %', r;
  end if;
  r := task_action(x2, 'start');
  if r->>'status' <> 'in_progress'
     or not exists (select 1 from tasks k where k.id = x1 and k.status = 'paused' and k.pause_cause = 'switched')
     or exists (select 1 from task_sessions s where s.task_id = x1 and s.ended_at is null)
     or not exists (select 1 from task_events e where e.task_id = x1 and e.action = 'paused'
                    and e.detail->>'cause' = 'switched' and e.actor_id = elio) then
    raise exception 'FAIL: a manager starting a second task did not pause the first in their name';
  end if;

  -- blocked, done and removed all close the work session; time spent adds up (5 + 2 + 1 minutes)
  update task_sessions set started_at = now() - interval '5 minutes' where task_id = x2 and ended_at is null;
  r := task_action(x2, 'block', 'No labels left');
  if r->>'status' <> 'blocked' or (r->>'worked_seconds')::int <> 300 or r->>'session_started_at' is not null
     or not exists (select 1 from task_events e where e.task_id = x2 and e.action = 'blocked' and e.detail->>'reason' = 'No labels left') then
    raise exception 'FAIL block from in progress: %', r;
  end if;
  r := task_action(x2, 'start');
  if r->>'status' <> 'in_progress' or r->>'blocked_reason' is not null
     or not exists (select 1 from task_events e where e.task_id = x2 and e.action = 'started' and e.detail->>'from' = 'blocked') then
    raise exception 'FAIL start from blocked: %', r;
  end if;
  update task_sessions set started_at = now() - interval '2 minutes' where task_id = x2 and ended_at is null;
  r := task_action(x2, 'complete');
  if r->>'status' <> 'done' or (r->>'worked_seconds')::int <> 420 or r->>'session_started_at' is not null
     or not exists (select 1 from task_events e where e.task_id = x2 and e.action = 'completed' and e.actor_id = elio) then
    raise exception 'FAIL complete from in progress: %', r;
  end if;
  r := task_action(x2, 'reopen');
  if r->>'status' <> 'paused' or not exists (select 1 from task_events e where e.task_id = x2 and e.action = 'reopened'
      and e.detail->>'from' = 'done' and e.detail->>'to' = 'paused') then
    raise exception 'FAIL reopen a started task: %', r;
  end if;
  perform task_action(x2, 'start');
  update task_sessions set started_at = now() - interval '1 minute' where task_id = x2 and ended_at is null;
  r := task_action(x2, 'cancel');
  if r->>'status' <> 'cancelled' or (r->>'worked_seconds')::int <> 480 or r->>'session_started_at' is not null
     or not exists (select 1 from task_events e where e.task_id = x2 and e.action = 'cancelled' and e.detail->>'from' = 'in_progress') then
    raise exception 'FAIL remove from in progress: %', r;
  end if;
  r := task_action(x2, 'reopen');
  if r->>'status' <> 'paused' then raise exception 'FAIL bring back a started task: %', r; end if;

  -- reassign: to someone already working on something; null assistants = as they are; nobody = open
  perform task_action(x1, 'start');
  r := task_reassign(x1, ahmad, array[farah]);
  if r->>'assignee_id' <> ahmad::text or r->>'status' <> 'paused' or r->>'pause_cause' <> 'reassigned'
     or r->'assistants' <> jsonb_build_array(farah)
     or (select status from tasks where id = o3) <> 'in_progress'
     or (select count(*) from tasks k where k.assignee_id = ahmad and k.status = 'in_progress') <> 1 then
    raise exception 'FAIL reassign to someone who is busy: %', r;
  end if;
  r := task_reassign(x1, charbel, null);
  if r->>'assignee_id' <> charbel::text or r->'assistants' <> jsonb_build_array(farah) then raise exception 'FAIL reassign, assistants left alone: %', r; end if;
  r := task_reassign(x1, farah, null);
  if r->>'assignee_id' <> farah::text or r->'assistants' <> '[]'::jsonb then raise exception 'FAIL: the new assignee is still assisting: %', r; end if;
  r := task_reassign(x1, null, array[ahmad]);
  if r->>'assignee_id' is not null or r->>'status' <> 'paused' or r->'assistants' <> jsonb_build_array(ahmad)
     or not exists (select 1 from task_events e where e.task_id = x1 and e.action = 'reassigned'
                    and e.detail->>'from' = farah::text and e.detail->>'to' is null) then
    raise exception 'FAIL make a task open: %', r;
  end if;

  -- taking: a manager takes any team's open task; a paused open task can be taken; taking ends assisting
  x3 := task_create(ws, ff, dx, 'Pack the returns', null, null, 'normal', null, null, null, null);
  r := task_action(x3, 'claim');
  if r->>'assignee_id' <> elio::text then raise exception 'FAIL manager claim of another team''s task: %', r; end if;
  update people set auth_user_id = null where auth_user_id = login;
  update people set auth_user_id = login where id = ahmad;
  r := task_action(x1, 'claim');
  if r->>'assignee_id' <> ahmad::text or r->>'status' <> 'paused' or r->'assistants' <> '[]'::jsonb then
    raise exception 'FAIL claim of a paused task by someone assisting: %', r;
  end if;
  update people set auth_user_id = null where auth_user_id = login;
  update people set auth_user_id = login where id = elio;

  -- quick assign: a removed task is not a duplicate; equal loads are shared out by name;
  -- the day's recurring tasks are made first, so assigning one of them again is skipped
  r := task_assign(ws, dx, array[t2], array[charbel], 'each');
  if (r->>'created')::int <> 1 then raise exception 'FAIL assign on another day: %', r; end if;
  perform task_action((select id from tasks where template_id = t2 and date = dx and assignee_id = charbel), 'cancel');
  r := task_assign(ws, dx, array[t2], array[charbel], 'each');
  if (r->>'created')::int <> 1 or (r->>'skipped')::int <> 0 then raise exception 'FAIL: a removed task counted as a duplicate: %', r; end if;
  r := task_assign(ws, d0 + 4, array[t1, t2, t3], array[farah, charbel, ahmad], 'spread');
  if (r->>'created')::int <> 3
     or not exists (select 1 from tasks where template_id = t1 and date = d0 + 4 and assignee_id = ahmad)
     or not exists (select 1 from tasks where template_id = t2 and date = d0 + 4 and assignee_id = charbel)
     or not exists (select 1 from tasks where template_id = t3 and date = d0 + 4 and assignee_id = farah) then
    raise exception 'FAIL spread with equal loads should go by name: %', r;
  end if;
  t6 := task_template_save(null, cs, 'Weekly tidy', null, 'normal', null, null, null, null,
    array[extract(dow from (d0 + 5))::smallint], null, null, null);
  r := task_assign(ws, d0 + 5, array[t6], null, 'open');
  if (r->>'created')::int <> 0 or (r->>'skipped')::int <> 1
     or (select count(*) from tasks where template_id = t6 and date = d0 + 5 and source = 'recurring' and assignee_id is null) <> 1 then
    raise exception 'FAIL: quick assign should make the day''s recurring tasks first: %', r;
  end if;

  -- copy a day: one team only; removed tasks stay behind; two tasks that look the same are both
  -- copied; someone assisting who has left is dropped; the second copy makes nothing
  y1 := task_create(ws, ff, ds, 'Twin job', null, null, 'normal', null, null, null, null);
  y2 := task_create(ws, ff, ds, 'Twin job', null, null, 'normal', null, null, null, null);
  y3 := task_create(ws, ff, ds, 'Dropped job', null, null, 'normal', null, null, null, null);
  y4 := task_create(ws, cs, ds, 'CS job', null, farah, 'normal', null, null, null, null);
  perform task_action(y3, 'cancel');
  insert into task_assistants(task_id, person_id, workspace_id) values (y1, charbel, ws), (y1, hani, ws);
  r := task_copy_day(ws, ds, d0 + 2, ff);
  if (r->>'created')::int <> 2 or (r->>'skipped')::int <> 0
     or (select count(*) from tasks k where k.workspace_id = ws and k.date = d0 + 2) <> 2
     or exists (select 1 from tasks k where k.workspace_id = ws and k.date = d0 + 2
                and (k.title <> 'Twin job' or k.team_id is distinct from ff or k.due_at is not null
                     or k.assignee_id is not null or k.source <> 'copy'))
     or (select count(*) from task_assistants s join tasks k on k.id = s.task_id
         where k.workspace_id = ws and k.date = d0 + 2 and s.person_id = charbel) <> 1
     or exists (select 1 from task_assistants s join tasks k on k.id = s.task_id
                where k.workspace_id = ws and k.date = d0 + 2 and s.person_id = hani) then
    raise exception 'FAIL copy of one team: %', r;
  end if;
  r := task_copy_day(ws, ds, d0 + 2, ff);
  if (r->>'created')::int <> 0 or (r->>'skipped')::int <> 2 then raise exception 'FAIL copy of one team again: %', r; end if;

  -- recurring: an ended or archived template makes nothing; a task already given by hand is not
  -- made again; a listed person who has left gets one open task; today + 7 is the last day
  delete from published_assignments where person_id = charbel and date = d1;
  t10 := task_template_save(null, cs, 'Evening report', null, 'normal', null, null, null, null, null, null, null, null);
  r := task_assign(ws, d1, array[t10], array[charbel], 'each');
  if (r->>'created')::int <> 1 then raise exception 'FAIL assign before the recurring run: %', r; end if;
  perform task_template_save(t10, cs, 'Evening report', null, 'normal', null, null, null, null,
    array[extract(dow from d1)::smallint], array[charbel], null, null);
  t7 := task_template_save(null, cs, 'Ended routine', null, 'normal', null, null, null, null,
    array[extract(dow from d1)::smallint], null, null, d0);
  t8 := task_template_save(null, cs, 'Shelved routine', null, 'normal', null, null, null, null,
    array[extract(dow from d1)::smallint], null, null, null);
  perform task_template_archive(t8, true);
  t9 := task_template_save(null, cs, 'Leaver routine', null, 'normal', null, null, null, null,
    array[extract(dow from d1)::smallint], null, null, null);
  update task_templates set repeat_person_ids = array[hani] where id = t9;
  n := task_ensure_day(ws, d1);
  if n <> 1
     or (select count(*) from tasks where template_id = t10 and date = d1) <> 1
     or (select count(*) from tasks where template_id = t9 and date = d1 and assignee_id is null) <> 1
     or exists (select 1 from tasks where template_id in (t7, t8)) then
    raise exception 'FAIL recurring on day two: created %, expected 1 (the leaver''s open task)', n;
  end if;
  if task_ensure_day(ws, d0 + 4) <> 0 then raise exception 'FAIL: recurring tasks made on a day no template repeats on'; end if;
  n := task_ensure_day(ws, d0 + 7);
  if n <> 3 then raise exception 'FAIL: recurring on today + 7 created %, expected 3', n; end if;
  update published_assignments set data = '{"kind":"shift"}' where week_id = wid and version = ver and person_id = farah and date = d0;
  if task_person_working(farah, d0) is not true then raise exception 'FAIL: a published shift should count as working'; end if;
  update published_assignments set data = '{"kind":"leave"}' where week_id = wid and version = ver and person_id = farah and date = d0;
  if task_person_working(farah, d0) is not false then raise exception 'FAIL: published leave should count as not working'; end if;

  -- Team status: a task in progress from another day still shows, an old paused one doesn't,
  -- removed tasks aren't counted; the earlier-days list goes back 30 days
  perform task_action(f2, 'cancel');
  update tasks set date = d0 - 1 where id = o3;
  update tasks set date = d0 - 31 where id = a1;
  p := task_presence(ws);
  if not exists (select 1 from jsonb_array_elements(p->'rows') e where e->>'person_id' = ahmad::text
                 and e->>'task_id' = o3::text and e->>'status' = 'in_progress')
     or exists (select 1 from jsonb_array_elements(p->'rows') e where e->>'task_id' = a1::text)
     or not exists (select 1 from tasks where id = f2 and status = 'cancelled' and assignee_id = farah and date = d0)
     or (select (e->>'total')::int from jsonb_array_elements(p->'counts') e where e->>'person_id' = farah::text)
        is distinct from (select count(*)::int from tasks where assignee_id = farah and date = d0 and status <> 'cancelled') then
    raise exception 'FAIL presence across days / removed tasks: %', p;
  end if;
  r := task_backlog(ws, d0);
  if jsonb_array_length(r) <> 1 or r->0->>'id' <> o3::text then raise exception 'FAIL task_backlog 30 days: %', r; end if;
  if exists (select 1 from jsonb_array_elements(task_list(ws, d0, d0)) e where e->>'id' = f2::text) then
    raise exception 'FAIL: task_list shows a removed task';
  end if;

  -- steps can be unticked; comments have a length and a speed limit; templates can be restored
  r := task_checklist_set(a1, 0, false);
  if (r->>'checklist_done')::int <> 0 or r->'checklist'->0->>'by' is not null or r->'checklist'->0->>'at' is not null
     or not exists (select 1 from task_events e where e.task_id = a1 and e.action = 'checklist'
                    and (e.detail->>'done')::boolean = false and (e.detail->>'index')::int = 0) then
    raise exception 'FAIL untick a step: %', r;
  end if;
  begin perform task_comment(a1, repeat('x', 2001)); raise exception 'FAIL: a 2001-character comment was saved';
  exception when others then err := sqlerrm; end;
  if err <> 'Keep comments under 2000 characters.' then raise exception 'FAIL long comment message: %', err; end if;
  for i in 1..20 loop perform task_comment(a1, 'Note ' || i); end loop;
  begin perform task_comment(a1, 'One too many'); raise exception 'FAIL: 21 comments in one minute';
  exception when others then err := sqlerrm; end;
  if err <> 'You are commenting too fast. Wait a moment and try again.' then raise exception 'FAIL fast comment message: %', err; end if;
  perform task_template_archive(tx, false);
  if (select archived from task_templates where id = tx)
     or (select count(*) from audit_log where entity = 'task_template' and entity_id = tx::text and action in ('archived', 'restored')) <> 2 then
    raise exception 'FAIL: template not restored with an audit trail';
  end if;
  log := log || 'more rules: reasons cleared on remove / bring back, sessions closed by blocked / done / removed, reassign and take edge cases, copy one team with twins, recurring windows and leavers, comment limits'::text;

  -- ── 12c. Undo a removal: the task comes back exactly as it was ──
  r1 := task_create(ws, cs, d0 + 21, 'Restore done', null, ahmad, 'normal', null, null, null, null);
  perform task_action(r1, 'start'); perform task_action(r1, 'complete');
  select completed_at, status_since into at0, since0 from tasks where id = r1;
  perform task_action(r1, 'cancel');
  r := task_restore(r1);
  if r->>'status' <> 'done' or (select completed_at from tasks where id = r1) <> at0
     or (select completed_by from tasks where id = r1) <> elio or (select status_since from tasks where id = r1) <> since0 then
    raise exception 'FAIL restore done: %', r;
  end if;
  r2 := task_create(ws, cs, d0 + 21, 'Restore blocked', null, ahmad, 'normal', null, null, null, null);
  perform task_action(r2, 'block', 'Waiting on IT');
  perform task_action(r2, 'cancel');
  r := task_restore(r2);
  if r->>'status' <> 'blocked' or r->>'blocked_reason' <> 'Waiting on IT' then raise exception 'FAIL restore blocked: %', r; end if;
  r3 := task_create(ws, cs, d0 + 21, 'Restore paused', null, ahmad, 'normal', null, null, null, null);
  perform task_action(r3, 'start'); perform task_action(r3, 'pause');
  perform task_action(r3, 'cancel');
  r := task_restore(r3);
  if r->>'status' <> 'paused' or r->>'pause_cause' <> 'manual' then raise exception 'FAIL restore paused: %', r; end if;
  -- in progress comes back in progress; what Ahmad started meanwhile pauses, as with Start
  r4 := task_create(ws, cs, d0 + 21, 'Restore in progress', null, ahmad, 'normal', null, null, null, null);
  r5 := task_create(ws, cs, d0 + 21, 'Started meanwhile', null, ahmad, 'normal', null, null, null, null);
  perform task_action(r4, 'start'); perform task_action(r4, 'cancel'); perform task_action(r5, 'start');
  r := task_restore(r4);
  if r->>'status' <> 'in_progress'
     or (select status from tasks where id = r5) <> 'paused' or (select pause_cause from tasks where id = r5) <> 'switched'
     or (select count(*) from task_sessions where task_id = r4 and ended_at is null) <> 1 then
    raise exception 'FAIL restore in progress: %', r;
  end if;
  if (select count(*) from task_events where task_id = r4 and action = 'restored' and detail->>'to' = 'in_progress') <> 1 then
    raise exception 'FAIL: restore not in the history';
  end if;
  begin perform task_restore(r2); raise exception 'FAIL: restored a task that is not removed';
  exception when others then err := sqlerrm; end;
  if err <> 'This task is not removed.' then raise exception 'FAIL restore message: %', err; end if;
  perform task_action(r2, 'cancel');
  update people set auth_user_id = null where auth_user_id = login;
  update people set auth_user_id = login where id = ahmad;
  begin perform task_restore(r2); raise exception 'FAIL: an agent restored a task';
  exception when others then err := sqlerrm; end;
  if err <> 'Not allowed' then raise exception 'FAIL agent restore message: %', err; end if;
  update people set auth_user_id = null where auth_user_id = login;
  update people set auth_user_id = login where id = elio;
  log := log || 'undo a removal: done (who and when), blocked (reason), paused (cause) and in progress come back as they were; managers only'::text;

  -- ── 13. Row rules: an agent reads tasks but writes only through the functions ──
  update people set auth_user_id = null where auth_user_id = login;
  update people set auth_user_id = login where id = ahmad;
  set local role authenticated;
  if (select count(*) from tasks where workspace_id = ws) = 0 or (select count(*) from task_events where workspace_id = ws) = 0
     or (select count(*) from task_templates where workspace_id = ws) = 0 then
    raise exception 'FAIL: an agent can''t read tasks';
  end if;
  begin insert into tasks(workspace_id, title, date) values (ws, 'Sneaky', d0); raise exception 'FAIL: agent inserted a task directly';
  exception when insufficient_privilege then null; end;
  begin
    update tasks set title = 'Sneaky' where workspace_id = ws;
    get diagnostics n = row_count;
  exception when insufficient_privilege then n := 0; end;
  if n <> 0 then raise exception 'FAIL: agent updated % task(s) directly', n; end if;
  begin
    delete from tasks where workspace_id = ws;
    get diagnostics n = row_count;
  exception when insufficient_privilege then n := 0; end;
  if n <> 0 then raise exception 'FAIL: agent deleted % task(s) directly', n; end if;
  begin perform task_pause_for(ahmad, 'manual', ahmad); raise exception 'FAIL: agent called an internal helper';
  exception when insufficient_privilege then null; end;
  begin perform task_make(ws, cs, null, 'Sneaky', null, d0, ahmad, 'normal', null, null, '[]'::jsonb, '{}'::uuid[], 'quick', ahmad, null);
    raise exception 'FAIL: agent called task_make';
  exception when insufficient_privilege then null; end;
  if (task_detail(o3)->'task'->>'id') <> o3::text then raise exception 'FAIL: agent can''t open a task'; end if;
  reset role;
  if exists (select 1 from tasks where title = 'Sneaky') then raise exception 'FAIL: a direct write got through'; end if;
  log := log || 'row rules: agents read everything, direct inserts / updates / deletes and internal helpers are refused'::text;

  -- ── Another org's manager, then nobody signed in: every write on this org is refused, nothing changes ──
  declare
    o_org uuid; o_ws uuid; before_task jsonb; before_tpl jsonb; refused int := 0; calls int := 0;
  begin
    insert into organizations (name, slug, is_test) values ('Outsider test org', 'outsider-' || substr(md5(random()::text), 1, 8), true)
      returning id into o_org;
    insert into workspaces (org_id, name) values (o_org, 'Outsider') returning id into o_ws;
    -- the lent login now belongs to a person who manages everything (Owner role) in the OTHER org
    update people set org_id = o_org, workspace_id = o_ws, team_id = null,
                      role_id = (select role_id from people where id = elio)
     where id = ahmad;
    select to_jsonb(k) into before_task from tasks k where id = o3;
    select to_jsonb(k) into before_tpl from task_templates k where id = t1;
    for i in 1..2 loop                      -- 1 = outsider manager, 2 = no token at all
      if i = 2 then perform set_config('request.jwt.claims', '{}', true); end if;
      calls := calls + 14;
      begin perform task_restore(o3); exception when others then refused := refused + 1; end;
      begin perform task_action(o3, 'claim'); exception when others then refused := refused + 1; end;
      begin perform task_action(o3, 'cancel'); exception when others then refused := refused + 1; end;
      begin perform task_update(o3, 'Hijacked', null, null, null, null); exception when others then refused := refused + 1; end;
      begin perform task_reassign(o3, elio, '{}'::uuid[]); exception when others then refused := refused + 1; end;
      begin perform task_checklist_set(o3, 0, true); exception when others then refused := refused + 1; end;
      begin perform task_comment(o3, 'Hijacked'); exception when others then refused := refused + 1; end;
      begin perform task_template_save(t1, cs, 'Hijacked', null, 'low', null, null, '{}', '{}', '{}', '{}', null, null);
        exception when others then refused := refused + 1; end;
      begin perform task_template_archive(t1, true); exception when others then refused := refused + 1; end;
      begin perform task_skill_save(sk, ws, 'Hijacked', null, null); exception when others then refused := refused + 1; end;
      begin perform task_person_skills_set(elio, array[sk]); exception when others then refused := refused + 1; end;
      begin perform task_assign(ws, d0, array[t1], array[elio], 'each'); exception when others then refused := refused + 1; end;
      begin perform task_create(ws, cs, d0, 'Hijacked', null, elio, 'normal', null, null, '{}', '{}');
        exception when others then refused := refused + 1; end;
      begin perform task_copy_day(ws, d0, d1, null); exception when others then refused := refused + 1; end;
    end loop;
    if refused <> calls then raise exception 'FAIL: % of % cross-org / no-token writes got through', calls - refused, calls; end if;
    if (select to_jsonb(k) from tasks k where id = o3) <> before_task
       or (select to_jsonb(k) from task_templates k where id = t1) <> before_tpl
       or exists (select 1 from tasks where title = 'Hijacked' or details = 'Hijacked')
       or exists (select 1 from task_events where action = 'comment' and detail->>'body' = 'Hijacked')
       or exists (select 1 from task_skills where name = 'Hijacked') then
      raise exception 'FAIL: a cross-org / no-token write changed data';
    end if;
  end;
  log := log || 'another org''s manager and a caller with no login can''t change anything here (14 writes each)'::text;

  raise exception 'TESTS PASSED: %', array_to_string(log, ' · ');
end $$;
