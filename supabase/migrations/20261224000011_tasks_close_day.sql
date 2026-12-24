-- Unfinished repeating tasks close as "Not done" when their day ends.
--   * Only tasks made by a repeating template (source 'recurring'). Tasks someone gave by hand stay
--     open and keep showing under "Unfinished from earlier days".
--   * The day ends at midnight in the workspace's timezone, or when the person's published shift
--     for that day ends if that is later. A task still in progress gets 6 more hours.
--   * A task reopened or brought back after its day ended is open on purpose, so it is left alone.
--   * Quiet: no notifications. The person who has it, or a manager, can still complete or reopen it.
--   * Reports keep counting it as unfinished.

alter table public.tasks drop constraint if exists tasks_status_check;
alter table public.tasks add constraint tasks_status_check
  check (status in ('todo', 'in_progress', 'paused', 'blocked', 'done', 'not_done', 'cancelled'));

-- Run by the timer below only; nobody can call it from the app. p_now is there for the tests.
create or replace function public.tasks_close_day(p_now timestamptz default now())
returns integer
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  w record; r record; v_shift_end timestamptz; v_end timestamptz; v_n int := 0;
begin
  for w in select id, timezone from public.workspaces order by id loop
    -- a bad value in one workspace, or on one task, must not stop the others
    begin
      for r in
        select t.*, ((t.date + 1)::timestamp at time zone w.timezone) as day_end
        from public.tasks t
        where t.workspace_id = w.id and t.source = 'recurring'
          and t.status in ('todo', 'in_progress', 'paused', 'blocked')
          and t.date < (p_now at time zone w.timezone)::date
          and not exists (select 1 from public.task_events e
                          where e.task_id = t.id and e.action in ('reopened', 'restored')
                            and e.at >= ((t.date + 1)::timestamp at time zone w.timezone))
        order by t.date, t.id
        for update of t skip locked
      loop
        begin
          v_shift_end := case when r.assignee_id is not null
            then (public.att_shift(r.assignee_id, r.date)->>'end')::timestamptz end;
          v_end := greatest(r.day_end, v_shift_end);   -- greatest() ignores a missing shift
          continue when p_now < v_end + case when r.status = 'in_progress' then interval '6 hours' else interval '0' end;

          -- a timer nobody stopped counts up to the end of the day; one started after that keeps its time
          update public.task_sessions set ended_at = case when started_at < v_end then least(v_end, p_now) else greatest(started_at, p_now) end
            where task_id = r.id and ended_at is null;
          -- blocked_reason stays, so it is still clear what was in the way
          update public.tasks set status = 'not_done', pause_cause = null, status_since = p_now, updated_at = p_now
            where id = r.id;
          insert into public.task_events(task_id, workspace_id, actor_id, action, detail)
            values (r.id, r.workspace_id, null, 'day_closed', jsonb_build_object('from', r.status, 'day_end', v_end));
          v_n := v_n + 1;
        exception when others then
          raise warning 'tasks_close_day: task % skipped (%)', r.id, sqlstate;
        end;
      end loop;
    exception when others then
      raise warning 'tasks_close_day: workspace % skipped (%)', w.id, sqlstate;
    end;
  end loop;
  return v_n;
end $function$;
revoke all on function public.tasks_close_day(timestamptz) from public, anon, authenticated, service_role;

-- The functions that know about statuses learn the new one. Each replacement must be found, or this stops.
do $patch$
declare p record; src text; nxt text;
begin
  for p in select * from (values
    ('public.task_action(uuid,text,text)',
      $a$when 'cancelled' then 'removed' else v_task.status end$a$,
      $a$when 'cancelled' then 'removed' when 'not_done' then 'closed as not done' else v_task.status end$a$),
    ('public.task_action(uuid,text,text)',
      $a$if v_task.status not in ('todo', 'in_progress', 'paused', 'blocked') then$a$,
      $a$if v_task.status not in ('todo', 'in_progress', 'paused', 'blocked', 'not_done') then$a$),
    ('public.task_action(uuid,text,text)',
      $a$if v_task.status not in ('done', 'cancelled') then$a$,
      $a$if v_task.status not in ('done', 'not_done', 'cancelled') then$a$),
    ('public.task_checklist_set(uuid,integer,boolean)',
      $a$if v_task.status in ('done', 'cancelled') then$a$, $a$if v_task.status in ('done', 'not_done', 'cancelled') then$a$),
    ('public.task_reassign(uuid,uuid,uuid[])',
      $a$if v_task.status in ('done', 'cancelled') then$a$, $a$if v_task.status in ('done', 'not_done', 'cancelled') then$a$),
    ('public.task_restore(uuid)',
      $a$v_to not in ('todo', 'in_progress', 'paused', 'blocked', 'done')$a$,
      $a$v_to not in ('todo', 'in_progress', 'paused', 'blocked', 'done', 'not_done')$a$),
    ('public.task_restore(uuid)',
      $a$blocked_reason = case when v_to = 'blocked' then$a$, $a$blocked_reason = case when v_to in ('blocked', 'not_done') then$a$),
    ('public.task_report(uuid,date,date)',
      $a$e.action in ('unblocked', 'started', 'completed')$a$,
      $a$e.action in ('unblocked', 'started', 'completed', 'day_closed')$a$)
  ) v(fn, old, new) loop
    src := pg_get_functiondef(p.fn::regprocedure);
    continue when position(p.new in src) > 0;
    if (length(src) - length(replace(src, p.old, ''))) / length(p.old) <> 1 then
      raise exception 'tasks_close_day: % does not contain exactly one "%"', p.fn, p.old;
    end if;
    nxt := replace(src, p.old, p.new);
    execute nxt;
  end loop;
end $patch$;

-- Just after every hour, so each workspace closes its day shortly after its own midnight.
select cron.schedule('tasks-close-day', '2 * * * *', 'select public.tasks_close_day()');
