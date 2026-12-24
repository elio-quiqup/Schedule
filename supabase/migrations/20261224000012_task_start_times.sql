-- A task's time can be when to start it ("RTO calls, 12 PM") or when it must be done.
--   tasks.due_is_start / task_templates.due_is_start    true = due_at / due_time is the start time
-- A start time is late when nobody has started, not when the work isn't finished.
-- Also: a new shift gets a 60 minute break by default (everyone is entitled to an hour).

alter table public.task_templates add column due_is_start boolean not null default false;
alter table public.tasks add column due_is_start boolean not null default false;
alter table public.shift_templates alter column break_minutes set default 60;

-- A task made from a template follows the template, whichever way it was made.
create or replace function public.task_offline_from_template()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  select t.offline, t.due_is_start into new.offline, new.due_is_start
    from public.task_templates t where t.id = new.template_id and t.workspace_id = new.workspace_id;
  new.offline := coalesce(new.offline, true);
  new.due_is_start := coalesce(new.due_is_start, false);
  return new;
end $$;

-- ── The three task forms get one more field ──
do $$
declare src text; o oid;
begin
  -- one-off task
  select p.oid into strict o from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname = 'task_create';
  src := pg_get_functiondef(o);
  src := replace(src, 'p_offline boolean DEFAULT true)', 'p_offline boolean DEFAULT true, p_due_is_start boolean DEFAULT false)');
  src := replace(src, 'set offline = coalesce(p_offline, true) where', 'set offline = coalesce(p_offline, true), due_is_start = coalesce(p_due_is_start, false) where');
  if src not like '%p_due_is_start boolean DEFAULT false)%' or src not like '%due_is_start = coalesce(p_due_is_start, false)%' then raise exception 'task_create patch did not apply'; end if;
  execute format('drop function %s', o::regprocedure);
  execute src;

  -- edit a task (null = leave as it is); shown as "due time" in the history
  select p.oid into strict o from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname = 'task_update';
  src := pg_get_functiondef(o);
  src := replace(src, 'p_offline boolean DEFAULT NULL::boolean)', 'p_offline boolean DEFAULT NULL::boolean, p_due_is_start boolean DEFAULT NULL::boolean)');
  src := replace(src, 'if v_due is distinct from v_task.due_at then', 'if v_due is distinct from v_task.due_at or coalesce(p_due_is_start, v_task.due_is_start) is distinct from v_task.due_is_start then');
  src := replace(src, 'offline = coalesce(p_offline, offline), updated_at', 'offline = coalesce(p_offline, offline), due_is_start = coalesce(p_due_is_start, due_is_start), updated_at');
  if src not like '%p_due_is_start boolean DEFAULT%' or src not like '%coalesce(p_due_is_start, v_task.due_is_start)%' or src not like '%coalesce(p_due_is_start, due_is_start)%' then raise exception 'task_update patch did not apply'; end if;
  execute format('drop function %s', o::regprocedure);
  execute src;

  -- template (null = leave as it is)
  select p.oid into strict o from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname = 'task_template_save';
  src := pg_get_functiondef(o);
  src := replace(src, 'p_offline boolean DEFAULT true)', 'p_offline boolean DEFAULT true, p_due_is_start boolean DEFAULT NULL::boolean)');
  src := replace(src, 'set offline = coalesce(p_offline, true) where', 'set offline = coalesce(p_offline, true), due_is_start = coalesce(p_due_is_start, due_is_start) where');
  if src not like '%p_due_is_start boolean DEFAULT%' or src not like '%coalesce(p_due_is_start, due_is_start)%' then raise exception 'task_template_save patch did not apply'; end if;
  execute format('drop function %s', o::regprocedure);
  execute src;

  -- a copied day keeps the setting
  select p.oid into strict o from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname = 'task_copy_day';
  src := pg_get_functiondef(o);
  src := replace(src, 'set offline = v_src.offline where', 'set offline = v_src.offline, due_is_start = v_src.due_is_start where');
  if src not like '%due_is_start = v_src.due_is_start%' then raise exception 'task_copy_day patch did not apply'; end if;
  execute src;

  -- the report needs it to tell late from on time
  select p.oid into strict o from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname = 'task_report';
  src := pg_get_functiondef(o);
  src := replace(src, '''due_at'', t.due_at,', '''due_at'', t.due_at, ''due_is_start'', t.due_is_start,');
  if src not like '%''due_is_start'', t.due_is_start%' then raise exception 'task_report patch did not apply'; end if;
  execute src;

  -- new functions are callable by everyone until told otherwise
  for o in select p.oid from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname in ('task_create', 'task_update', 'task_template_save') loop
    execute format('revoke all on function %s from public, anon', o::regprocedure);
    execute format('grant execute on function %s to authenticated, service_role', o::regprocedure);
  end loop;
end $$;
