-- "Only 2 left on chats and calls": a warning before a break, a meeting or a task. Never a block.
--   team_rules.warn_left    warn when this many teammates or fewer would be left. null = no warning for the team
--   tasks.offline           this task takes the person off chats and calls (copied from its template)
--   availability_check()    what the app asks just before the agent goes
-- Going anyway is written on the history line of that break or task; nobody is alerted.

alter table public.team_rules add column warn_left smallint check (warn_left between 0 and 50);
alter table public.tasks add column offline boolean not null default true;
alter table public.task_templates add column offline boolean not null default true;

-- A task made from a template follows the template, whichever way it was made.
create or replace function public.task_offline_from_template()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  select t.offline into new.offline from public.task_templates t where t.id = new.template_id and t.workspace_id = new.workspace_id;
  new.offline := coalesce(new.offline, true);
  return new;
end $$;
create trigger tasks_offline_from_template before insert on public.tasks
  for each row when (new.template_id is not null) execute function public.task_offline_from_template();

-- ── The three task forms get one more field ──
do $$
declare src text; o oid;
begin
  -- one-off task
  select p.oid into o from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname = 'task_create';
  src := pg_get_functiondef(o);
  src := replace(src, 'p_assistants uuid[])', 'p_assistants uuid[], p_offline boolean DEFAULT true)');
  src := replace(src, '  if cardinality(v_assist) > 0 then',
    E'  update public.tasks set offline = coalesce(p_offline, true) where id = v_id;\n  if cardinality(v_assist) > 0 then');
  if src not like '%p_offline boolean DEFAULT true)%' or src not like '%set offline = coalesce(p_offline%' then raise exception 'task_create patch did not apply'; end if;
  execute format('drop function %s', o::regprocedure);
  execute src;

  -- edit a task (null = leave as it is)
  select p.oid into o from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname = 'task_update';
  src := pg_get_functiondef(o);
  src := replace(src, 'p_est_minutes integer)', 'p_est_minutes integer, p_offline boolean DEFAULT NULL::boolean)');
  src := replace(src, '  if cardinality(v_changed) > 0 then',
    E'  if coalesce(p_offline, v_task.offline) is distinct from v_task.offline then v_changed := v_changed || ''offline''::text; end if;\n\n  if cardinality(v_changed) > 0 then');
  src := replace(src, 'est_minutes = p_est_minutes, updated_at', 'est_minutes = p_est_minutes, offline = coalesce(p_offline, offline), updated_at');
  if src not like '%p_offline boolean DEFAULT%' or src not like '%offline = coalesce(p_offline, offline)%' or src not like '%''offline''::text%' then raise exception 'task_update patch did not apply'; end if;
  execute format('drop function %s', o::regprocedure);
  execute src;

  -- template
  select p.oid into o from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname = 'task_template_save';
  src := pg_get_functiondef(o);
  src := replace(src, 'p_repeat_until date)', 'p_repeat_until date, p_offline boolean DEFAULT true)');
  src := replace(src, '  insert into public.audit_log(org_id',
    E'  update public.task_templates set offline = coalesce(p_offline, true) where id = v_id;\n  insert into public.audit_log(org_id');
  if src not like '%p_offline boolean DEFAULT%' or src not like '%set offline = coalesce(p_offline, true)%' then raise exception 'task_template_save patch did not apply'; end if;
  execute format('drop function %s', o::regprocedure);
  execute src;

  -- a copied day keeps the setting
  select p.oid into o from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname = 'task_copy_day';
  src := pg_get_functiondef(o);
  src := replace(src, '    insert into public.task_assistants(task_id, person_id, workspace_id, added_by)',
    E'    update public.tasks set offline = v_src.offline where id = v_id;\n    insert into public.task_assistants(task_id, person_id, workspace_id, added_by)');
  if src not like '%set offline = v_src.offline%' then raise exception 'task_copy_day patch did not apply'; end if;
  execute src;

  -- new functions are callable by everyone until told otherwise
  for o in select p.oid from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname in ('task_create', 'task_update', 'task_template_save') loop
    execute format('revoke all on function %s from public, anon', o::regprocedure);
    execute format('grant execute on function %s to authenticated, service_role', o::regprocedure);
  end loop;
end $$;

-- ── Who can take a chat or a call right now ──
-- Checked in, not on a break or in a meeting, not on a task that takes them offline.
-- Maqsam and Freshchat count when their status is fresh (3 minutes): someone away or offline on every
-- platform they're on isn't available. No fresh status: our own check-in, break and task status decides.
create or replace function public.person_available(p_person uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select exists (
      select 1 from public.attendance_days d
      where d.person_id = p_person and d.clock_in > now() - interval '16 hours' and d.clock_out is null
        and not exists (select 1 from public.attendance_breaks b where b.day_id = d.id and b.ended_at is null))
    and not exists (
      select 1 from public.tasks t where t.status = 'in_progress' and t.offline
        and (t.assignee_id = p_person or exists (select 1 from public.task_assistants a where a.task_id = t.id and a.person_id = p_person)))
    and coalesce((
      select bool_or(a.status_tone in ('available', 'busy'))
      from public.people pe
      join public.integrations i on i.workspace_id = pe.workspace_id and i.enabled and i.health = 'ok' and i.last_sync_at > now() - interval '3 minutes'
      cross join lateral public.integration_matches(i.id) m
      join public.integration_agents a on a.integration_id = i.id and a.external_id = m.external_id
      where pe.id = p_person and m.person_id = p_person and a.status_tone <> 'unknown'), true)
$$;

-- The teammates left if this person goes. null = their team has no warning set.
create or replace function public.team_left(p_person uuid)
returns jsonb language sql stable security definer set search_path = public as $$
  select jsonb_build_object('limit', r.warn_left, 'team', t.name, 'people', coalesce((
      select jsonb_agg(o.display_name order by o.display_name) from public.people o
      where o.team_id = pe.team_id and o.workspace_id = pe.workspace_id and o.id <> pe.id and o.active and not o.off_rosters
        and public.person_available(o.id)), '[]'::jsonb))
  from public.people pe join public.teams t on t.id = pe.team_id join public.team_rules r on r.team_id = t.id
  where pe.id = p_person and r.warn_left is not null
$$;

-- Asked just before a break, a meeting or a task. Only about yourself.
create or replace function public.availability_check(p_task uuid default null)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare v_me public.people := public.me(); v_left jsonb;
begin
  if v_me.id is null then return jsonb_build_object('warn', false); end if;
  -- A task warns only when it is yours and takes you offline.
  if p_task is not null and not exists (
    select 1 from public.tasks t where t.id = p_task and t.assignee_id = v_me.id and t.offline and t.workspace_id = v_me.workspace_id) then
    return jsonb_build_object('warn', false);
  end if;
  -- Already off chats and calls (not checked in, on a break, on another task): nothing changes for the team.
  if not exists (
      select 1 from public.attendance_days d where d.person_id = v_me.id and d.clock_in > now() - interval '16 hours' and d.clock_out is null
        and not exists (select 1 from public.attendance_breaks b where b.day_id = d.id and b.ended_at is null))
    or exists (select 1 from public.tasks t where t.status = 'in_progress' and t.offline and t.id is distinct from p_task
        and (t.assignee_id = v_me.id or exists (select 1 from public.task_assistants a where a.task_id = t.id and a.person_id = v_me.id))) then
    return jsonb_build_object('warn', false);
  end if;
  v_left := public.team_left(v_me.id);
  if v_left is null then return jsonb_build_object('warn', false); end if;
  return v_left || jsonb_build_object('warn', jsonb_array_length(v_left->'people') <= (v_left->>'limit')::int);
end $$;

-- ── "Went anyway" on the history line ──
-- Worked out by the database, so it is there even when the app didn't ask. Never stops the action.
create or replace function public.availability_note()
returns trigger language plpgsql security definer set search_path = public as $$
declare v_left jsonb; v_person uuid;
begin
  begin
    if tg_table_name = 'attendance_events' then
      if new.action not in ('break_start', 'meeting_start') or new.actor_id is distinct from new.person_id then return new; end if;
      v_person := new.person_id;
      -- A task was paused by this same break: they were already offline.
      if exists (select 1 from public.task_sessions s join public.tasks t on t.id = s.task_id
                 where s.person_id = v_person and s.ended_at = now() and t.offline) then return new; end if;
    else
      if new.action <> 'started' then return new; end if;
      select t.assignee_id into v_person from public.tasks t where t.id = new.task_id and t.offline and t.assignee_id = new.actor_id;
      if v_person is null
         or not exists (select 1 from public.attendance_days d where d.person_id = v_person and d.clock_in > now() - interval '16 hours' and d.clock_out is null
              and not exists (select 1 from public.attendance_breaks b where b.day_id = d.id and b.ended_at is null))
         or exists (select 1 from public.task_sessions s join public.tasks t on t.id = s.task_id
                 where s.person_id = v_person and s.ended_at = now() and s.task_id <> new.task_id and t.offline) then return new; end if;
    end if;
    v_left := public.team_left(v_person);
    if v_left is not null and jsonb_array_length(v_left->'people') <= (v_left->>'limit')::int then
      new.detail := coalesce(new.detail, '{}'::jsonb) || jsonb_build_object('left', jsonb_array_length(v_left->'people'));
    end if;
  exception when others then raise warning 'availability_note: %', sqlstate;
  end;
  return new;
end $$;
create trigger attendance_events_availability before insert on public.attendance_events
  for each row execute function public.availability_note();
create trigger task_events_availability before insert on public.task_events
  for each row execute function public.availability_note();

revoke all on function public.task_offline_from_template() from public, anon, authenticated;
revoke all on function public.person_available(uuid) from public, anon, authenticated;
revoke all on function public.team_left(uuid) from public, anon, authenticated;
revoke all on function public.availability_note() from public, anon, authenticated;
revoke all on function public.availability_check(uuid) from public, anon;
grant execute on function public.availability_check(uuid) to authenticated;
