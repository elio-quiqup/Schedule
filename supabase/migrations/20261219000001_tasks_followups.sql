-- Tasks follow-ups (19 Dec):
-- 1. Quick assign "Share out evenly" keeps each task in its own team: a template goes to the
--    lightest-loaded ticked person IN THE TEMPLATE'S TEAM (loads count what this batch already
--    gave out), and only falls back to everyone ticked when nobody from that team is ticked.
--    A template that any ticked person already has that day is skipped, so pressing the button
--    twice never makes more tasks.
-- 2. task_restore: "Undo" after removing a task puts it back exactly as it was (status, who
--    completed it and when, blocked reason, pause cause), instead of reopening it as to do.
-- 3. rls_auto_enable() can no longer be executed by anon or signed-in users (security advisor 0028).
-- Idempotent: safe to run again.

create or replace function public.task_assign(p_ws uuid, p_date date, p_templates uuid[], p_people uuid[], p_mode text)
returns jsonb language plpgsql volatile security definer set search_path = public as $$
declare
  v_me public.people := public.me(); v_tz text;
  v_tpls uuid[] := public.task_uniq(p_templates); v_people uuid[] := public.task_uniq(p_people);
  v_tpl public.task_templates; v_tpl_id uuid; v_person uuid; v_targets uuid[];
  v_created int := 0; v_skipped int := 0;
  -- spread: one slot per ticked person, in a fixed order (name, then id)
  v_ids uuid[]; v_names text[]; v_teams uuid[]; v_loads int[];
  v_any_in_team boolean; v_best int; v_n int;
begin
  if v_me.id is null or not public.can('tasks.manage') or public.ws_org(p_ws) is distinct from v_me.org_id then
    raise exception 'Not allowed';
  end if;
  if p_date is null then raise exception 'Pick a day.'; end if;
  if p_mode is null or p_mode not in ('each', 'spread', 'open') then raise exception 'Unknown mode %', p_mode; end if;
  if cardinality(v_tpls) = 0 then raise exception 'Pick at least one task.'; end if;
  if (select count(*) from public.task_templates tt
      where tt.id = any(v_tpls) and tt.workspace_id = p_ws and not tt.archived) <> cardinality(v_tpls) then
    raise exception 'One of these templates is archived or gone. Refresh and try again.';
  end if;
  if p_mode <> 'open' then
    if cardinality(v_people) = 0 then raise exception 'Pick at least one person.'; end if;
    if not public.task_people_ok(v_people, p_ws) then raise exception 'Pick someone in this workspace.'; end if;
  end if;
  select timezone into v_tz from public.workspaces where id = p_ws;

  -- One assign or copy at a time per workspace and day: a double click, or two managers at once,
  -- wait here and then see each other's tasks, so nothing is made twice.
  perform pg_advisory_xact_lock(hashtext('task:day:' || p_ws::text || ':' || p_date::text));
  -- Recurring tasks of that day first, so the same task is never made twice.
  perform public.task_ensure_day(p_ws, p_date);

  if p_mode = 'spread' then
    select array_agg(q.id order by q.display_name, q.id), array_agg(q.display_name order by q.display_name, q.id),
           array_agg(q.team_id order by q.display_name, q.id), array_agg(q.n_open order by q.display_name, q.id)
      into v_ids, v_names, v_teams, v_loads
    from (select pe.id, pe.display_name, pe.team_id,
                 (select count(*)::int from public.tasks k
                  where k.workspace_id = p_ws and k.assignee_id = pe.id and k.date = p_date
                    and k.status in ('todo', 'in_progress', 'paused', 'blocked')) as n_open
          from public.people pe where pe.id = any(v_people)) q;
    v_n := cardinality(v_ids);
  end if;

  foreach v_tpl_id in array v_tpls loop
    select * into v_tpl from public.task_templates where id = v_tpl_id;
    if p_mode = 'spread' then
      if exists (select 1 from public.tasks k
                 where k.template_id = v_tpl.id and k.date = p_date and k.status <> 'cancelled'
                   and k.assignee_id = any(v_ids)) then
        v_skipped := v_skipped + 1;
        continue;
      end if;
      v_any_in_team := v_tpl.team_id = any(v_teams);
      v_best := null;
      for i in 1..v_n loop
        if (not v_any_in_team or v_teams[i] is not distinct from v_tpl.team_id)
           and (v_best is null or v_loads[i] < v_loads[v_best]) then   -- ties keep the earlier name
          v_best := i;
        end if;
      end loop;
      v_loads[v_best] := v_loads[v_best] + 1;
      perform public.task_make(p_ws, v_tpl.team_id, v_tpl.id, v_tpl.title, v_tpl.instructions, p_date, v_ids[v_best],
        v_tpl.priority, case when v_tpl.due_time is null then null else (p_date + v_tpl.due_time) at time zone v_tz end,
        v_tpl.est_minutes, public.task_checklist_new(v_tpl.checklist), v_tpl.skill_ids, 'quick', v_me.id, null);
      v_created := v_created + 1;
      continue;
    end if;
    v_targets := case when p_mode = 'open' then array[null]::uuid[] else v_people end;
    foreach v_person in array v_targets loop
      if exists (select 1 from public.tasks k
                 where k.template_id = v_tpl.id and k.date = p_date and k.status <> 'cancelled'
                   and k.assignee_id is not distinct from v_person) then
        v_skipped := v_skipped + 1;
      else
        perform public.task_make(p_ws, v_tpl.team_id, v_tpl.id, v_tpl.title, v_tpl.instructions, p_date, v_person,
          v_tpl.priority, case when v_tpl.due_time is null then null else (p_date + v_tpl.due_time) at time zone v_tz end,
          v_tpl.est_minutes, public.task_checklist_new(v_tpl.checklist), v_tpl.skill_ids, 'quick', v_me.id, null);
        v_created := v_created + 1;
      end if;
    end loop;
  end loop;
  return jsonb_build_object('created', v_created, 'skipped', v_skipped);
end $$;

-- Removing a task now records everything Undo needs (status, blocked reason, pause cause, since when).
create or replace function public.task_action(p_id uuid, p_action text, p_reason text default null)
returns jsonb language plpgsql volatile security definer set search_path = public as $$
declare
  v_me public.people := public.me(); v_task public.tasks; v_mgr boolean; v_now timestamptz := now();
  v_reason text := nullif(btrim(coalesce(p_reason, ''), E' \t\r\n'), '');
  v_label text; v_to text;
begin
  select * into v_task from public.tasks where id = p_id for update;
  if v_me.id is null or v_task.id is null or public.ws_org(v_task.workspace_id) is distinct from v_me.org_id then
    raise exception 'Not allowed';
  end if;
  if p_action is null or p_action not in ('claim', 'start', 'pause', 'block', 'unblock', 'complete', 'reopen', 'cancel') then
    raise exception 'Unknown action %', p_action;
  end if;
  v_mgr := coalesce(public.can('tasks.manage'), false);
  v_label := case v_task.status when 'todo' then 'to do' when 'in_progress' then 'in progress'
                                when 'cancelled' then 'removed' else v_task.status end;

  if p_action = 'claim' then
    if v_task.assignee_id = v_me.id then raise exception 'This task is already yours.'; end if;
    if v_task.assignee_id is not null then raise exception 'Someone already took this task.'; end if;
    if v_task.status not in ('todo', 'paused', 'blocked') then raise exception 'This task is already %.', v_label; end if;
    if v_me.workspace_id is distinct from v_task.workspace_id then raise exception 'Not allowed'; end if;
    if not v_mgr and (v_me.team_id is null or v_me.team_id is distinct from v_task.team_id) then
      raise exception 'Only people in this task''s team can take it.';
    end if;
    update public.tasks set assignee_id = v_me.id, updated_at = v_now where id = p_id;
    delete from public.task_assistants where task_id = p_id and person_id = v_me.id;
    perform public.task_log(p_id, v_task.workspace_id, 'claimed', null);
    select * into v_task from public.tasks where id = p_id;
    return public.task_json(v_task);
  end if;

  if not (v_mgr or coalesce(v_task.assignee_id = v_me.id, false)) then raise exception 'Not allowed'; end if;
  if p_action = 'cancel' and not v_mgr then raise exception 'Not allowed'; end if;
  if p_action = 'reopen' and v_task.status = 'cancelled' and not v_mgr then raise exception 'Not allowed'; end if;

  if p_action = 'start' then
    if v_task.status not in ('todo', 'paused', 'blocked') then raise exception 'This task is already %.', v_label; end if;
    if v_task.assignee_id is null then raise exception 'Assign this task first.'; end if;
    -- pause the person's other task BEFORE this one goes in progress (one in progress per person)
    perform public.task_pause_for(v_task.assignee_id, 'switched', v_me.id);
    update public.task_sessions set ended_at = greatest(v_now, started_at) where task_id = p_id and ended_at is null;
    insert into public.task_sessions(task_id, workspace_id, person_id, started_at)
      values (p_id, v_task.workspace_id, v_task.assignee_id, v_now);
    begin
      update public.tasks set status = 'in_progress', started_at = coalesce(started_at, v_now), blocked_reason = null,
        pause_cause = null, status_since = v_now, updated_at = v_now where id = p_id;
    exception when unique_violation then
      raise exception 'Another task was started at the same moment. Try again.';
    end;
    perform public.task_log(p_id, v_task.workspace_id, 'started', jsonb_build_object('from', v_task.status));

  elsif p_action = 'pause' then
    if v_task.status in ('paused', 'done', 'cancelled') then raise exception 'This task is already %.', v_label; end if;
    if v_task.status <> 'in_progress' then raise exception 'This task is not in progress.'; end if;
    update public.task_sessions set ended_at = greatest(v_now, started_at) where task_id = p_id and ended_at is null;
    update public.tasks set status = 'paused', pause_cause = 'manual', status_since = v_now, updated_at = v_now where id = p_id;
    perform public.task_log(p_id, v_task.workspace_id, 'paused', jsonb_build_object('cause', 'manual'));

  elsif p_action = 'block' then
    if v_task.status not in ('todo', 'in_progress', 'paused') then raise exception 'This task is already %.', v_label; end if;
    if v_reason is null then raise exception 'Say what is blocking this task.'; end if;
    update public.task_sessions set ended_at = greatest(v_now, started_at) where task_id = p_id and ended_at is null;
    update public.tasks set status = 'blocked', blocked_reason = v_reason, pause_cause = null,
      status_since = v_now, updated_at = v_now where id = p_id;
    perform public.task_log(p_id, v_task.workspace_id, 'blocked', jsonb_build_object('reason', v_reason));

  elsif p_action = 'unblock' then
    if v_task.status <> 'blocked' then raise exception 'This task is not blocked.'; end if;
    v_to := case when v_task.started_at is not null then 'paused' else 'todo' end;
    update public.tasks set status = v_to, blocked_reason = null, pause_cause = null,
      status_since = v_now, updated_at = v_now where id = p_id;
    perform public.task_log(p_id, v_task.workspace_id, 'unblocked', jsonb_build_object('to', v_to));

  elsif p_action = 'complete' then
    if v_task.status not in ('todo', 'in_progress', 'paused', 'blocked') then raise exception 'This task is already %.', v_label; end if;
    update public.task_sessions set ended_at = greatest(v_now, started_at) where task_id = p_id and ended_at is null;
    update public.tasks set status = 'done', completed_at = v_now, completed_by = v_me.id, blocked_reason = null,
      pause_cause = null, status_since = v_now, updated_at = v_now where id = p_id;
    perform public.task_log(p_id, v_task.workspace_id, 'completed', null);

  elsif p_action = 'reopen' then
    if v_task.status not in ('done', 'cancelled') then raise exception 'This task is still open.'; end if;
    v_to := case when v_task.started_at is not null then 'paused' else 'todo' end;
    update public.tasks set status = v_to, completed_at = null, completed_by = null, blocked_reason = null,
      pause_cause = null, status_since = v_now, updated_at = v_now where id = p_id;
    perform public.task_log(p_id, v_task.workspace_id, 'reopened', jsonb_build_object('from', v_task.status, 'to', v_to));

  else -- cancel
    if v_task.status = 'cancelled' then raise exception 'This task is already removed.'; end if;
    update public.task_sessions set ended_at = greatest(v_now, started_at) where task_id = p_id and ended_at is null;
    update public.tasks set status = 'cancelled', blocked_reason = null, pause_cause = null,
      status_since = v_now, updated_at = v_now where id = p_id;
    perform public.task_log(p_id, v_task.workspace_id, 'cancelled', jsonb_build_object('from', v_task.status,
      'blocked_reason', v_task.blocked_reason, 'pause_cause', v_task.pause_cause, 'since', v_task.status_since));
  end if;

  select * into v_task from public.tasks where id = p_id;
  return public.task_json(v_task);
end $$;

-- Undo a removal: put the task back exactly as it was just before it was removed. Managers only.
-- Done keeps who completed it and when; blocked keeps its reason; paused keeps its cause; the time in
-- that state carries on. A task that was in progress comes back in progress (the assignee's other
-- task, if any, pauses, as with Start). Removals from before this change come back as Reopen would.
create or replace function public.task_restore(p_id uuid)
returns jsonb language plpgsql volatile security definer set search_path = public as $$
declare
  v_me public.people := public.me(); v_task public.tasks; v_evt jsonb; v_now timestamptz := now();
  v_to text; v_since timestamptz;
begin
  select * into v_task from public.tasks where id = p_id for update;
  if v_me.id is null or v_task.id is null or public.ws_org(v_task.workspace_id) is distinct from v_me.org_id
     or not coalesce(public.can('tasks.manage'), false) then
    raise exception 'Not allowed';
  end if;
  if v_task.status <> 'cancelled' then raise exception 'This task is not removed.'; end if;
  select e.detail into v_evt from public.task_events e
   where e.task_id = p_id and e.action = 'cancelled' order by e.at desc, e.id desc limit 1;
  v_to := v_evt->>'from';
  if v_to is null or v_to not in ('todo', 'in_progress', 'paused', 'blocked', 'done') then
    v_to := case when v_task.started_at is not null then 'paused' else 'todo' end;
  end if;
  if v_to = 'in_progress' and v_task.assignee_id is null then v_to := 'paused'; end if;
  if v_to = 'blocked' and nullif(v_evt->>'blocked_reason', '') is null then v_to := 'paused'; end if;
  v_since := coalesce((v_evt->>'since')::timestamptz, v_now);

  if v_to = 'in_progress' then
    perform public.task_pause_for(v_task.assignee_id, 'switched', v_me.id);
    insert into public.task_sessions(task_id, workspace_id, person_id, started_at)
      values (p_id, v_task.workspace_id, v_task.assignee_id, v_now);
    v_since := v_now;
  end if;
  begin
    update public.tasks set status = v_to,
      blocked_reason = case when v_to = 'blocked' then v_evt->>'blocked_reason' end,
      pause_cause = case when v_to = 'paused' then v_evt->>'pause_cause' end,
      completed_at = case when v_to = 'done' then completed_at end,
      completed_by = case when v_to = 'done' then completed_by end,
      status_since = v_since, updated_at = v_now
    where id = p_id;
  exception when unique_violation then
    raise exception 'Another task was started at the same moment. Try again.';
  end;
  perform public.task_log(p_id, v_task.workspace_id, 'restored', jsonb_build_object('to', v_to));
  select * into v_task from public.tasks where id = p_id;
  return public.task_json(v_task);
end $$;

revoke all on function public.task_restore(uuid) from public, anon;
grant execute on function public.task_restore(uuid) to authenticated;

-- 3. rls_auto_enable() (the event trigger that switches RLS on for every new public table) was
--    executable by anon and signed-in users. Postgres only runs it as the ensure_rls event trigger,
--    which needs no EXECUTE grant, so nobody needs to be able to call it.
--    It was made outside the migrations, so skip this on a database that doesn't have it.
do $$ begin
  if to_regprocedure('public.rls_auto_enable()') is not null then
    revoke all on function public.rls_auto_enable() from public, anon, authenticated;
  end if;
end $$;
