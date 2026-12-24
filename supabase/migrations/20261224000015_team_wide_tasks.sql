-- Whole-team tasks: everyone in the team who is on shift has their own part of the same task.
-- Each part is an ordinary row in tasks (own status, timer, history, report line); the app shows
-- the parts of one template and day as a single card.
--   task_templates.team_wide   "Everyone in the team does this"
--   tasks.team_wide            this row is one person's part
--   task_team_sync()           makes the parts, and follows the schedule while nobody has touched them

alter table public.task_templates add column team_wide boolean not null default false;
alter table public.tasks add column team_wide boolean not null default false;

-- Nobody has done anything with it yet, so it can go without losing work.
create function public.task_untouched(t public.tasks)
returns boolean language sql stable security definer set search_path = public as $$
  select t.status = 'todo' and t.started_at is null
    and not exists (select 1 from jsonb_array_elements(t.checklist) c where coalesce((c->>'done')::boolean, false))
    and not exists (select 1 from public.task_events e where e.task_id = t.id and e.action not in ('created', 'assigned'))
$$;

-- p_hand: a manager assigns it by hand, so it may come back after being removed, and a day with no
-- published schedule gets the whole team. Answers how many parts were made. Internal.
create function public.task_team_sync(p_template uuid, p_date date, p_source text default 'recurring', p_actor uuid default null, p_hand boolean default false)
returns int language plpgsql volatile security definer set search_path = public as $$
declare v_tpl public.task_templates; v_tz text; v_today date; v_pub boolean; r record; v_id uuid; v_n int := 0;
begin
  select * into v_tpl from public.task_templates where id = p_template;
  if v_tpl.id is null or not v_tpl.team_wide or v_tpl.archived then return 0; end if;
  select timezone into v_tz from public.workspaces where id = v_tpl.workspace_id;
  v_today := (now() at time zone v_tz)::date;
  if p_date is null or p_date < v_today then return 0; end if;
  perform pg_advisory_xact_lock(hashtext('task:team:' || p_template::text || ':' || p_date::text));

  -- Holds off a comment or a helper being added right now; the deletes below then see it.
  perform 1 from public.tasks t where t.template_id = p_template and t.date = p_date and t.status = 'todo' for update;

  -- Made before the template was for everyone: replaced if untouched, otherwise that day stays as it is.
  delete from public.tasks t where t.template_id = p_template and t.date = p_date and not t.team_wide and t.source = 'recurring' and public.task_untouched(t);
  if exists (select 1 from public.tasks t where t.template_id = p_template and t.date = p_date and not t.team_wide and t.status <> 'cancelled') then return 0; end if;

  v_pub := exists (select 1 from public.schedule_weeks w where w.workspace_id = v_tpl.workspace_id and w.version > 0 and p_date between w.week_start and w.week_start + 6);

  -- No longer on shift, or no longer in the team.
  delete from public.tasks t where t.template_id = p_template and t.date = p_date and t.team_wide and public.task_untouched(t)
    and not exists (select 1 from public.people pe where pe.id = t.assignee_id and pe.active and not pe.off_rosters
      and pe.team_id = v_tpl.team_id and pe.workspace_id = v_tpl.workspace_id
      and (coalesce(public.task_person_working(pe.id, p_date), not v_pub)
           or exists (select 1 from public.attendance_days d where d.person_id = pe.id and d.date = p_date and d.clock_in is not null)));

  -- Removed for everyone today: it stays removed.
  if not p_hand and exists (select 1 from public.tasks t where t.template_id = p_template and t.date = p_date and t.team_wide and t.status = 'cancelled')
     and not exists (select 1 from public.tasks t where t.template_id = p_template and t.date = p_date and t.team_wide
                     and t.status in ('todo', 'in_progress', 'paused', 'blocked')) then return 0; end if;

  for r in
    select pe.id from public.people pe
    where pe.team_id = v_tpl.team_id and pe.workspace_id = v_tpl.workspace_id and pe.active and not pe.off_rosters
      and (coalesce(public.task_person_working(pe.id, p_date), not v_pub and (p_hand or p_date = v_today))
           or exists (select 1 from public.attendance_days d where d.person_id = pe.id and d.date = p_date and d.clock_in is not null))
      and not exists (select 1 from public.tasks t where t.template_id = p_template and t.date = p_date and t.team_wide
                      and t.assignee_id = pe.id and (t.status <> 'cancelled' or not p_hand))
    order by pe.sort, pe.display_name, pe.id
  loop
    v_id := public.task_make(v_tpl.workspace_id, v_tpl.team_id, v_tpl.id, v_tpl.title, v_tpl.instructions, p_date, r.id, v_tpl.priority,
      (p_date + v_tpl.due_time) at time zone v_tz, v_tpl.est_minutes, public.task_checklist_new(v_tpl.checklist), v_tpl.skill_ids, p_source, p_actor, null);
    update public.tasks set team_wide = true where id = v_id;
    v_n := v_n + 1;
  end loop;
  return v_n;
end $$;
revoke all on function public.task_team_sync(uuid, date, text, uuid, boolean), public.task_untouched(public.tasks) from public, anon, authenticated;
grant execute on function public.task_team_sync(uuid, date, text, uuid, boolean), public.task_untouched(public.tasks) to service_role;

do $$
declare src text; o oid;
begin
  -- repeating tasks: whole-team ones are looked at on every call, so they follow schedule changes
  select p.oid into strict o from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname = 'task_ensure_day';
  src := pg_get_functiondef(o);
  src := replace(src, 'where tt.workspace_id = p_ws and not tt.archived and not tm.archived', 'where tt.workspace_id = p_ws and not tt.archived and not tm.archived and not tt.team_wide');
  src := replace(src, '  return v_n;
end', '  for v_tpl in
    select tt.* from public.task_templates tt join public.teams tm on tm.id = tt.team_id
    where tt.workspace_id = p_ws and tt.team_wide and not tt.archived and not tm.archived
      and ((extract(dow from p_date)::smallint = any(tt.repeat_weekdays)
            and (tt.repeat_from is null or tt.repeat_from <= p_date) and (tt.repeat_until is null or tt.repeat_until >= p_date))
        or exists (select 1 from public.tasks k where k.template_id = tt.id and k.date = p_date and k.team_wide))
    order by tt.sort, tt.title, tt.id
  loop
    insert into public.task_recurring_applied(template_id, date, workspace_id) values (v_tpl.id, p_date, p_ws) on conflict (template_id, date) do nothing;
    v_n := v_n + public.task_team_sync(v_tpl.id, p_date);
  end loop;
  return v_n;
end');
  if src not like '%and not tt.team_wide%' or src not like '%v_n + public.task_team_sync(%' then raise exception 'task_ensure_day patch did not apply'; end if;
  execute src;

  -- assigned by hand: always the whole team, whoever is ticked
  select p.oid into strict o from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname = 'task_assign';
  src := pg_get_functiondef(o);
  src := replace(src, 'v_best int; v_n int;', 'v_best int; v_n int; v_team int;');
  src := replace(src, 'if cardinality(v_people) = 0 then raise', 'if cardinality(v_people) = 0 and exists (select 1 from public.task_templates tt where tt.id = any(v_tpls) and not tt.team_wide) then raise');
  src := replace(src, '    select * into v_tpl from public.task_templates where id = v_tpl_id;
', '    select * into v_tpl from public.task_templates where id = v_tpl_id;
    if v_tpl.team_wide then
      v_team := public.task_team_sync(v_tpl.id, p_date, ''quick'', v_me.id, true);
      v_created := v_created + v_team;
      if v_team = 0 then v_skipped := v_skipped + 1; end if;
      continue;
    end if;
');
  if src not like '%v_team int;%' or src not like '%and not tt.team_wide) then raise%' or src not like '%v_team := public.task_team_sync(%' then raise exception 'task_assign patch did not apply'; end if;
  execute src;

  -- a copied day: the parts are for whoever is on shift on the new day
  select p.oid into strict o from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname = 'task_copy_day';
  src := pg_get_functiondef(o);
  src := replace(src, 'v_created int := 0; v_skipped int := 0;', 'v_created int := 0; v_skipped int := 0; v_team int; v_teams_done uuid[] := ''{}'';');
  src := replace(src, '  loop
    -- someone who has left', '  loop
    if v_src.team_wide then
      if v_src.template_id is not null and v_src.template_id <> all(v_teams_done) then
        v_teams_done := v_teams_done || v_src.template_id;
        v_team := public.task_team_sync(v_src.template_id, p_to, ''copy'', v_me.id, true);
        v_created := v_created + v_team;
        if v_team = 0 then v_skipped := v_skipped + 1; end if;
      end if;
      continue;
    end if;
    -- someone who has left');
  if src not like '%v_teams_done uuid[]%' or src not like '%v_team := public.task_team_sync(%' then raise exception 'task_copy_day patch did not apply'; end if;
  execute src;

  -- one person's part can't be given to someone else
  select p.oid into strict o from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname = 'task_reassign';
  src := pg_get_functiondef(o);
  src := replace(src, '  if p_assignee is distinct from v_task.assignee_id then
', '  if v_task.team_wide and p_assignee is distinct from v_task.assignee_id then
    raise exception ''Everyone in the team has their own part of this task, so it can''''t be given to someone else.'';
  end if;
  if p_assignee is distinct from v_task.assignee_id then
');
  if src not like '%v_task.team_wide and p_assignee%' then raise exception 'task_reassign patch did not apply'; end if;
  execute src;

  -- unfinished parts close as Not done when the day ends, also when a manager assigned them by hand
  select p.oid into strict o from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname = 'tasks_close_day';
  src := pg_get_functiondef(o);
  src := replace(src, 't.source = ''recurring''', '(t.source = ''recurring'' or t.team_wide)');
  if src not like '%or t.team_wide)%' then raise exception 'tasks_close_day patch did not apply'; end if;
  execute src;

  -- template
  select p.oid into strict o from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname = 'task_template_save';
  src := pg_get_functiondef(o);
  src := replace(src, 'p_start_time time without time zone DEFAULT NULL::time without time zone)', 'p_start_time time without time zone DEFAULT NULL::time without time zone, p_team_wide boolean DEFAULT false)');
  src := replace(src, 'start_time = p_start_time where id = v_id', 'start_time = p_start_time, team_wide = coalesce(p_team_wide, false),
    repeat_person_ids = case when p_team_wide then ''{}''::uuid[] else repeat_person_ids end where id = v_id');
  if src not like '%p_team_wide boolean DEFAULT false)%' or src not like '%team_wide = coalesce(p_team_wide%' then raise exception 'task_template_save patch did not apply'; end if;
  execute format('drop function %s', o::regprocedure);
  execute src;
  select p.oid into strict o from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname = 'task_template_save';
  execute format('revoke all on function %s from public, anon', o::regprocedure);
  execute format('grant execute on function %s to authenticated, service_role', o::regprocedure);
end $$;
