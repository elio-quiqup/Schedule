-- A task can have a start time, a deadline, both or neither.
--   tasks.start_at / task_templates.start_time    when to start it
--   tasks.due_at   / task_templates.due_time      when it must be done
-- Replaces due_is_start (one time that meant either).

alter table public.task_templates add column start_time time;
alter table public.tasks add column start_at timestamptz;
update public.task_templates set start_time = due_time, due_time = null where due_is_start;
update public.tasks set start_at = due_at, due_at = null where due_is_start;

-- A task made from a template gets its start time, whichever way it was made.
create or replace function public.task_offline_from_template()
returns trigger language plpgsql security definer set search_path = public as $$
declare v_offline boolean; v_start timestamptz;
begin
  select t.offline, (new.date + t.start_time) at time zone w.timezone into v_offline, v_start
    from public.task_templates t join public.workspaces w on w.id = t.workspace_id
    where t.id = new.template_id and t.workspace_id = new.workspace_id;
  new.offline := coalesce(v_offline, true);
  new.start_at := coalesce(new.start_at, v_start);
  return new;
end $$;

do $$
declare src text; o oid;
begin
  -- one-off task
  select p.oid into strict o from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname = 'task_create';
  src := pg_get_functiondef(o);
  src := replace(src, 'p_due_is_start boolean DEFAULT false)', 'p_start_time time without time zone DEFAULT NULL::time without time zone)');
  src := replace(src, 'if p_team is not null and not exists', 'if p_due_time <= p_start_time then raise exception ''The deadline must be after the start time.''; end if;
  if p_team is not null and not exists');
  src := replace(src, 'due_is_start = coalesce(p_due_is_start, false)', 'start_at = (p_date + p_start_time) at time zone v_tz');
  if src not like '%p_start_time time without time zone DEFAULT%' or src not like '%p_due_time <= p_start_time%' or src not like '%start_at = (p_date + p_start_time)%' or src like '%due_is_start%' then raise exception 'task_create patch did not apply'; end if;
  execute format('drop function %s', o::regprocedure);
  execute src;

  -- edit a task (no time = clear it, the same as the deadline)
  select p.oid into strict o from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname = 'task_update';
  src := pg_get_functiondef(o);
  src := replace(src, 'p_due_is_start boolean DEFAULT NULL::boolean)', 'p_start_time time without time zone DEFAULT NULL::time without time zone)');
  src := replace(src, 'v_due timestamptz;', 'v_due timestamptz; v_start timestamptz;');
  src := replace(src, 'select timezone into v_tz from', 'if p_due_time <= p_start_time then raise exception ''The deadline must be after the start time.''; end if;
  select timezone into v_tz from');
  src := replace(src, '  if v_title is distinct from v_task.title then', '  v_start := (v_task.date + p_start_time) at time zone v_tz;
  if v_title is distinct from v_task.title then');
  src := replace(src, 'if v_due is distinct from v_task.due_at or coalesce(p_due_is_start, v_task.due_is_start) is distinct from v_task.due_is_start then', 'if v_start is distinct from v_task.start_at then v_changed := v_changed || ''start''::text; end if;
  if v_due is distinct from v_task.due_at then');
  src := replace(src, 'due_is_start = coalesce(p_due_is_start, due_is_start)', 'start_at = v_start');
  if src not like '%p_start_time time without time zone DEFAULT%' or src not like '%v_start timestamptz;%' or src not like '%p_due_time <= p_start_time%' or src not like '%v_start := (v_task.date%' or src not like '%v_start is distinct from v_task.start_at%' or src not like '%start_at = v_start,%' or src like '%due_is_start%' then raise exception 'task_update patch did not apply'; end if;
  execute format('drop function %s', o::regprocedure);
  execute src;

  -- template
  select p.oid into strict o from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname = 'task_template_save';
  src := pg_get_functiondef(o);
  src := replace(src, 'p_due_is_start boolean DEFAULT NULL::boolean)', 'p_start_time time without time zone DEFAULT NULL::time without time zone)');
  src := replace(src, 'if p_repeat_from is not null and p_repeat_until is not null', 'if p_due_time <= p_start_time then raise exception ''The deadline must be after the start time.''; end if;
  if p_repeat_from is not null and p_repeat_until is not null');
  src := replace(src, 'due_is_start = coalesce(p_due_is_start, due_is_start)', 'start_time = p_start_time');
  if src not like '%p_start_time time without time zone DEFAULT%' or src not like '%p_due_time <= p_start_time%' or src not like '%start_time = p_start_time where%' or src like '%due_is_start%' then raise exception 'task_template_save patch did not apply'; end if;
  execute format('drop function %s', o::regprocedure);
  execute src;

  -- a copied day keeps each task's own start time, moved to the new day
  select p.oid into strict o from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname = 'task_copy_day';
  src := pg_get_functiondef(o);
  src := replace(src, 'due_is_start = v_src.due_is_start', 'start_at = (p_to + (v_src.start_at at time zone v_tz)::time) at time zone v_tz');
  if src not like '%start_at = (p_to + (v_src.start_at%' or src like '%due_is_start%' then raise exception 'task_copy_day patch did not apply'; end if;
  execute src;

  -- the report
  select p.oid into strict o from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname = 'task_report';
  src := pg_get_functiondef(o);
  src := replace(src, '''due_is_start'', t.due_is_start,', '''start_at'', t.start_at,');
  if src not like '%''start_at'', t.start_at,%' or src like '%due_is_start%' then raise exception 'task_report patch did not apply'; end if;
  execute src;

  -- new functions are callable by everyone until told otherwise
  for o in select p.oid from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname in ('task_create', 'task_update', 'task_template_save') loop
    execute format('revoke all on function %s from public, anon', o::regprocedure);
    execute format('grant execute on function %s to authenticated, service_role', o::regprocedure);
  end loop;
end $$;

alter table public.task_templates drop column due_is_start;
alter table public.tasks drop column due_is_start;
