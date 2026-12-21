-- Task reports (Reports → Tasks), for people who manage tasks.
-- task_report(ws, from, to) answers, for the tasks dated in that period (removed ones left out):
--   tasks:  one row per task, with who assists it, the time its timer ran (seconds; a timer still
--           running counts up to now), that time split by person, and how many times it was blocked;
--   blocks: every time one of those tasks was blocked: who had it, the reason, when, and when the
--           block ended (unblocked, started, completed), or null while it is still blocked.
-- The app turns these into the By person, By template, Blocked log and All tasks views.
-- Idempotent: safe to run again.

create or replace function public.task_report(p_ws uuid, p_from date, p_to date)
returns jsonb language plpgsql stable security definer set search_path = public
set statement_timeout = '15s' as $$
declare
  v_me public.people := public.me();
begin
  if v_me.id is null or not coalesce(public.can('tasks.manage'), false)
     or public.ws_org(p_ws) is distinct from v_me.org_id then
    raise exception 'Not allowed';
  end if;
  if p_from is null or p_to is null or p_to < p_from then raise exception 'Pick a period.'; end if;
  if p_to - p_from > 366 then raise exception 'Pick a period of a year or less.'; end if;

  return jsonb_build_object(
    'tasks', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', t.id, 'date', t.date, 'title', t.title, 'team_id', t.team_id, 'template_id', t.template_id,
        'assignee_id', t.assignee_id, 'status', t.status, 'priority', t.priority, 'source', t.source,
        'due_at', t.due_at, 'est_minutes', t.est_minutes, 'blocked_reason', t.blocked_reason,
        'started_at', t.started_at, 'completed_at', t.completed_at, 'completed_by', t.completed_by,
        'assistant_ids', coalesce((select jsonb_agg(a.person_id order by a.added_at)
                                   from public.task_assistants a where a.task_id = t.id), '[]'::jsonb),
        'spent_sec', coalesce((select round(sum(extract(epoch from coalesce(s.ended_at, greatest(now(), s.started_at)) - s.started_at)))::int
                               from public.task_sessions s where s.task_id = t.id), 0),
        -- the same time split by who was working (a task handed over mid-way counts for each person)
        'spent_by', coalesce((select jsonb_object_agg(x.person_id, x.sec) from (
                                select s.person_id, round(sum(extract(epoch from coalesce(s.ended_at, greatest(now(), s.started_at)) - s.started_at)))::int as sec
                                from public.task_sessions s where s.task_id = t.id and s.person_id is not null
                                group by s.person_id) x), '{}'::jsonb),
        'times_blocked', (select count(*)::int from public.task_events e where e.task_id = t.id and e.action = 'blocked')
      ) order by t.date, t.title, t.id)
      from public.tasks t
      where t.workspace_id = p_ws and t.date between p_from and p_to and t.status <> 'cancelled'), '[]'::jsonb),
    'blocks', coalesce((
      select jsonb_agg(jsonb_build_object(
        'task_id', b.task_id, 'person_id', t.assignee_id, 'by', b.actor_id,
        'reason', b.detail->>'reason', 'at', b.at,
        'ended_at', (select min(e.at) from public.task_events e
                     where e.task_id = b.task_id and e.id > b.id and e.action in ('unblocked', 'started', 'completed'))
      ) order by b.at, b.id)
      from public.task_events b
      join public.tasks t on t.id = b.task_id
      where b.action = 'blocked' and t.workspace_id = p_ws and t.date between p_from and p_to
        and t.status <> 'cancelled'), '[]'::jsonb)
  );
end $$;

revoke all on function public.task_report(uuid, date, date) from public, anon;
grant execute on function public.task_report(uuid, date, date) to authenticated;
