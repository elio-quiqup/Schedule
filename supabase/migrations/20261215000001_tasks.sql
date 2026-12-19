-- Tasks: day-to-day work given to people, with templates, quick assign and live status.
--   - A template belongs to a team and describes a task (title, instructions, priority, due time,
--     estimate, checklist steps, skills). A task made from a template keeps the template's team.
--   - A task has a day, at most one assignee (none = an open task the team can take) and any number
--     of assisting people. Status: todo → in_progress ⇄ paused / blocked → done, or cancelled.
--   - ONE task in progress per person (unique index). Starting a task pauses the person's other one.
--     Starting a break or a meeting, or checking out, pauses it too; it never restarts by itself.
--   - Time spent is the sum of work sessions (one open session while a task is in progress).
--   - Recurring templates (weekdays, optional people, optional from/until) are created once per day
--     through a ledger, the first time anyone opens Tasks or Team status for that day.
--   - Everyone in the org reads tasks; every write goes through the functions below.
--   - "Manager" = permission tasks.manage. Times always come from the server; "today" is the
--     workspace's date. Weekdays: 0 = Sunday … 6 = Saturday.
-- Safe to run more than once.

-- ───────────── Tables ─────────────
create table if not exists public.task_skills (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  name text not null,
  color text not null default '#8b8b8b',
  sort int not null default 0,
  archived boolean not null default false,
  created_at timestamptz not null default now()
);
create index if not exists task_skills_ws_idx on public.task_skills(workspace_id);

create table if not exists public.person_skills (
  person_id uuid not null references public.people(id) on delete cascade,
  skill_id uuid not null references public.task_skills(id) on delete cascade,
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  primary key (person_id, skill_id)
);
create index if not exists person_skills_ws_idx on public.person_skills(workspace_id);

create table if not exists public.task_templates (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  team_id uuid not null references public.teams(id) on delete cascade,
  title text not null,
  instructions text,
  priority text not null default 'normal' check (priority in ('low', 'normal', 'high', 'urgent')),
  due_time time,
  est_minutes int check (est_minutes is null or est_minutes > 0),
  checklist text[] not null default '{}',              -- step texts; each task gets its own copy
  skill_ids uuid[] not null default '{}',
  repeat_weekdays smallint[] not null default '{}' check (repeat_weekdays <@ array[0,1,2,3,4,5,6]::smallint[]), -- 0 = Sunday
  repeat_person_ids uuid[] not null default '{}',      -- empty = created as an open task
  repeat_from date,
  repeat_until date,
  sort int not null default 0,
  archived boolean not null default false,
  created_by uuid references public.people(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists task_templates_ws_idx on public.task_templates(workspace_id);

-- Which days a recurring template has already been created for (so it happens once).
create table if not exists public.task_recurring_applied (
  template_id uuid not null references public.task_templates(id) on delete cascade,
  date date not null,
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  primary key (template_id, date)
);

create table if not exists public.tasks (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  team_id uuid references public.teams(id) on delete set null,
  template_id uuid references public.task_templates(id) on delete set null,
  title text not null,
  details text,
  date date not null,
  assignee_id uuid references public.people(id) on delete set null,   -- null = open task
  status text not null default 'todo' check (status in ('todo', 'in_progress', 'paused', 'blocked', 'done', 'cancelled')),
  priority text not null default 'normal' check (priority in ('low', 'normal', 'high', 'urgent')),
  due_at timestamptz,
  est_minutes int,
  blocked_reason text,
  pause_cause text check (pause_cause is null or pause_cause in ('manual', 'switched', 'break', 'meeting', 'check_out', 'reassigned')),
  checklist jsonb not null default '[]'::jsonb check (jsonb_typeof(checklist) = 'array'), -- [{"text","done","by","at"}]
  skill_ids uuid[] not null default '{}',
  source text not null default 'quick' check (source in ('quick', 'recurring', 'copy', 'one_off')),
  status_since timestamptz not null default now(),
  started_at timestamptz,                                              -- first start
  completed_at timestamptz,
  completed_by uuid references public.people(id) on delete set null,
  created_by uuid references public.people(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists tasks_ws_date_idx on public.tasks(workspace_id, date);
create index if not exists tasks_assignee_idx on public.tasks(assignee_id, date);
create index if not exists tasks_template_date_idx on public.tasks(template_id, date);
-- One task in progress per person.
create unique index if not exists tasks_one_active_uq on public.tasks(assignee_id) where status = 'in_progress';

create table if not exists public.task_assistants (
  task_id uuid not null references public.tasks(id) on delete cascade,
  person_id uuid not null references public.people(id) on delete cascade,
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  added_by uuid references public.people(id) on delete set null,
  added_at timestamptz not null default now(),
  primary key (task_id, person_id)
);
create index if not exists task_assistants_person_idx on public.task_assistants(person_id);

-- Work sessions: one row each time a task is in progress. Time spent = the sum of them.
create table if not exists public.task_sessions (
  id uuid primary key default gen_random_uuid(),
  task_id uuid not null references public.tasks(id) on delete cascade,
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  person_id uuid references public.people(id) on delete set null,
  started_at timestamptz not null default now(),
  ended_at timestamptz,
  check (ended_at is null or ended_at >= started_at)
);
create index if not exists task_sessions_task_idx on public.task_sessions(task_id);
create unique index if not exists task_sessions_one_open_uq on public.task_sessions(task_id) where ended_at is null;

-- History of a task, and its comments (action 'comment', detail.body).
-- Actions: created, assigned, reassigned, assistants_changed, claimed, started, paused, blocked,
-- unblocked, completed, reopened, cancelled, edited, checklist, comment.
create table if not exists public.task_events (
  id bigint generated always as identity primary key,
  task_id uuid not null references public.tasks(id) on delete cascade,
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  actor_id uuid references public.people(id) on delete set null,
  action text not null,
  at timestamptz not null default now(),
  detail jsonb
);
create index if not exists task_events_task_at_idx on public.task_events(task_id, at);
create index if not exists task_events_actor_at_idx on public.task_events(actor_id, at);

-- ───────────── Row rules: everyone in the org reads. Writes only through the functions below. ─────────────
alter table public.task_skills enable row level security;
alter table public.person_skills enable row level security;
alter table public.task_templates enable row level security;
alter table public.task_recurring_applied enable row level security;
alter table public.tasks enable row level security;
alter table public.task_assistants enable row level security;
alter table public.task_sessions enable row level security;
alter table public.task_events enable row level security;

drop policy if exists tskill_read on public.task_skills;
create policy tskill_read on public.task_skills for select using (public.ws_org(workspace_id) = public.my_org());
drop policy if exists pskill_read on public.person_skills;
create policy pskill_read on public.person_skills for select using (public.ws_org(workspace_id) = public.my_org());
drop policy if exists ttpl_read on public.task_templates;
create policy ttpl_read on public.task_templates for select using (public.ws_org(workspace_id) = public.my_org());
drop policy if exists trec_read on public.task_recurring_applied;
create policy trec_read on public.task_recurring_applied for select using (public.ws_org(workspace_id) = public.my_org());
drop policy if exists task_read on public.tasks;
create policy task_read on public.tasks for select using (public.ws_org(workspace_id) = public.my_org());
drop policy if exists tasst_read on public.task_assistants;
create policy tasst_read on public.task_assistants for select using (public.ws_org(workspace_id) = public.my_org());
drop policy if exists tsess_read on public.task_sessions;
create policy tsess_read on public.task_sessions for select using (public.ws_org(workspace_id) = public.my_org());
drop policy if exists tevt_read on public.task_events;
create policy tevt_read on public.task_events for select using (public.ws_org(workspace_id) = public.my_org());

-- ───────────── Permission: manage tasks ─────────────
-- Every role that manages attendance (team leads and up) also manages tasks. '*' already covers it.
update public.roles set permissions = array_append(permissions, 'tasks.manage')
  where 'attendance.manage' = any(permissions)
    and not ('tasks.manage' = any(permissions)) and not ('*' = any(permissions));

-- ───────────── Internal helpers (not callable by signed-in users) ─────────────
-- A list of ids without blanks or repeats, in the order given.
create or replace function public.task_uniq(p_ids uuid[])
returns uuid[] language sql immutable set search_path = public as $$
  select coalesce(array_agg(x.id order by x.ord), '{}'::uuid[])
  from (select u.id, min(u.ord) as ord
        from unnest(coalesce(p_ids, '{}'::uuid[])) with ordinality u(id, ord)
        where u.id is not null group by u.id) x
$$;

-- Is every one of these people active and in this workspace?
create or replace function public.task_people_ok(p_ids uuid[], p_ws uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select not exists (
    select 1 from unnest(coalesce(p_ids, '{}'::uuid[])) u(id)
    where u.id is null
       or not exists (select 1 from public.people pe where pe.id = u.id and pe.active and pe.workspace_id = p_ws))
$$;

-- Step texts → a task's own checklist. Blank lines are dropped.
create or replace function public.task_checklist_new(p_lines text[])
returns jsonb language sql immutable set search_path = public as $$
  select coalesce(jsonb_agg(jsonb_build_object('text', btrim(u.line, E' \t\r\n'), 'done', false, 'by', null, 'at', null)
                            order by u.ord), '[]'::jsonb)
  from unnest(coalesce(p_lines, '{}'::text[])) with ordinality u(line, ord)
  where btrim(coalesce(u.line, ''), E' \t\r\n') <> ''
$$;

-- The task row plus what every list needs: assisting people, time spent, comment and step counts.
create or replace function public.task_json(t public.tasks)
returns jsonb language sql stable security definer set search_path = public as $$
  select to_jsonb(t) || jsonb_build_object(
    'assistants', coalesce((select jsonb_agg(a.person_id order by a.added_at, a.person_id)
                            from public.task_assistants a where a.task_id = t.id), '[]'::jsonb),
    'worked_seconds', coalesce((select floor(extract(epoch from sum(s.ended_at - s.started_at)))::int
                                from public.task_sessions s where s.task_id = t.id and s.ended_at is not null), 0),
    'session_started_at', (select s.started_at from public.task_sessions s
                           where s.task_id = t.id and s.ended_at is null order by s.started_at desc limit 1),
    'comments', (select count(*) from public.task_events e where e.task_id = t.id and e.action = 'comment'),
    'checklist_done', (select count(*) from jsonb_array_elements(t.checklist) c where coalesce((c->>'done')::boolean, false)),
    'checklist_total', jsonb_array_length(t.checklist))
$$;

-- One history line, by the signed-in person.
create or replace function public.task_log(p_task uuid, p_ws uuid, p_action text, p_detail jsonb)
returns void language plpgsql volatile security definer set search_path = public as $$
begin
  insert into public.task_events(task_id, workspace_id, actor_id, action, detail)
    values (p_task, p_ws, (public.me()).id, p_action, p_detail);
end $$;

-- Pause whatever this person has in progress (if anything). The lock makes two starts by the
-- same person wait for each other, so the one-in-progress index is never hit.
-- now() is when this transaction began: a session opened by a transaction that began later but
-- finished first can start after it, so a session never ends before its own start (here and in
-- every other place that closes one).
create or replace function public.task_pause_for(p_person uuid, p_cause text, p_actor uuid)
returns void language plpgsql volatile security definer set search_path = public as $$
declare v_task public.tasks; v_now timestamptz := now();
begin
  if p_person is null then return; end if;
  perform pg_advisory_xact_lock(hashtext('task:person:' || p_person::text));
  select * into v_task from public.tasks where assignee_id = p_person and status = 'in_progress' for update;
  if v_task.id is null then return; end if;
  update public.task_sessions set ended_at = greatest(v_now, started_at) where task_id = v_task.id and ended_at is null;
  update public.tasks set status = 'paused', pause_cause = p_cause, status_since = v_now, updated_at = v_now
    where id = v_task.id;
  insert into public.task_events(task_id, workspace_id, actor_id, action, detail)
    values (v_task.id, v_task.workspace_id, p_actor, 'paused', jsonb_build_object('cause', p_cause));
end $$;

-- Is this person scheduled to work that day? From the PUBLISHED schedule (the same lookup as
-- att_shift / att_board): a shift → true; off, leave, sick, pending leave → false;
-- nothing published for that person and day → null.
create or replace function public.task_person_working(p_person uuid, p_date date)
returns boolean language sql stable security definer set search_path = public as $$
  select (select (pa.data->>'kind') = 'shift'
          from public.published_assignments pa join public.schedule_weeks w on w.id = pa.week_id
          where pa.person_id = p_person and pa.date = p_date and pa.version = w.version
          limit 1)
$$;

-- Insert one task and its first history lines. p_actor null = created by the system (recurring).
create or replace function public.task_make(
  p_ws uuid, p_team uuid, p_template uuid, p_title text, p_details text, p_date date, p_assignee uuid,
  p_priority text, p_due_at timestamptz, p_est_minutes int, p_checklist jsonb, p_skill_ids uuid[],
  p_source text, p_actor uuid, p_detail jsonb
) returns uuid language plpgsql volatile security definer set search_path = public as $$
declare v_id uuid;
begin
  insert into public.tasks(workspace_id, team_id, template_id, title, details, date, assignee_id, priority, due_at,
                           est_minutes, checklist, skill_ids, source, created_by)
    values (p_ws, p_team, p_template, p_title, p_details, p_date, p_assignee, coalesce(p_priority, 'normal'), p_due_at,
            p_est_minutes, coalesce(p_checklist, '[]'::jsonb), coalesce(p_skill_ids, '{}'::uuid[]), p_source, p_actor)
    returning id into v_id;
  insert into public.task_events(task_id, workspace_id, actor_id, action, detail)
    values (v_id, p_ws, p_actor, 'created', jsonb_build_object('source', p_source) || coalesce(p_detail, '{}'::jsonb));
  if p_assignee is not null then
    insert into public.task_events(task_id, workspace_id, actor_id, action, detail)
      values (v_id, p_ws, p_actor, 'assigned', jsonb_build_object('to', p_assignee));
  end if;
  return v_id;
end $$;

-- ───────────── Breaks, meetings and check-out pause the task in progress ─────────────
-- Hooked on the attendance tables, so att_clock stays untouched. Only a pause that starts NOW
-- counts: a lead correcting a past day must not pause today's task. A problem here never
-- stops the check-in / check-out itself.
create or replace function public.task_on_break()
returns trigger language plpgsql security definer set search_path = public as $$
declare v_person uuid;
begin
  if new.ended_at is null and new.started_at > now() - interval '10 minutes' then
    begin
      select person_id into v_person from public.attendance_days where id = new.day_id;
      if v_person is not null then
        perform public.task_pause_for(v_person, case when new.kind = 'meeting' then 'meeting' else 'break' end, v_person);
      end if;
    exception when others then null;
    end;
  end if;
  return null;
end $$;
drop trigger if exists attendance_breaks_task_pause on public.attendance_breaks;
create trigger attendance_breaks_task_pause after insert on public.attendance_breaks
  for each row execute function public.task_on_break();

create or replace function public.task_on_checkout()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if old.clock_out is null and new.clock_out is not null and new.clock_out > now() - interval '10 minutes' then
    begin
      perform public.task_pause_for(new.person_id, 'check_out', new.person_id);
    exception when others then null;
    end;
  end if;
  return null;
end $$;
drop trigger if exists attendance_days_task_pause on public.attendance_days;
create trigger attendance_days_task_pause after update on public.attendance_days
  for each row execute function public.task_on_checkout();

-- ───────────── Managers: skills ─────────────
-- Create (p_id null) or change a skill. Null colour / archived = keep what it has.
create or replace function public.task_skill_save(p_id uuid, p_ws uuid, p_name text, p_color text, p_archived boolean)
returns uuid language plpgsql volatile security definer set search_path = public as $$
declare
  v_me public.people := public.me(); v_id uuid;
  v_name text := nullif(btrim(coalesce(p_name, ''), E' \t\r\n'), '');
begin
  if v_me.id is null or not public.can('tasks.manage') or public.ws_org(p_ws) is distinct from v_me.org_id then
    raise exception 'Not allowed';
  end if;
  if v_name is null then raise exception 'Give the skill a name.'; end if;
  if exists (select 1 from public.task_skills s
             where s.workspace_id = p_ws and lower(s.name) = lower(v_name) and s.id is distinct from p_id) then
    raise exception 'There is already a skill with that name.';
  end if;
  if p_id is null then
    insert into public.task_skills(workspace_id, name, color, archived, sort)
      values (p_ws, v_name, coalesce(nullif(p_color, ''), '#8b8b8b'), coalesce(p_archived, false),
              coalesce((select max(s.sort) + 1 from public.task_skills s where s.workspace_id = p_ws), 0))
      returning id into v_id;
  else
    update public.task_skills set name = v_name, color = coalesce(nullif(p_color, ''), color),
      archived = coalesce(p_archived, archived)
      where id = p_id and workspace_id = p_ws returning id into v_id;
    if v_id is null then raise exception 'Not allowed'; end if;
  end if;
  return v_id;
end $$;

-- Replace one person's skills.
create or replace function public.task_person_skills_set(p_person uuid, p_skills uuid[])
returns void language plpgsql volatile security definer set search_path = public as $$
declare v_me public.people := public.me(); v_person public.people; v_skills uuid[] := public.task_uniq(p_skills);
begin
  select * into v_person from public.people where id = p_person;
  if v_me.id is null or v_person.id is null or not public.can('tasks.manage')
     or v_person.org_id is distinct from v_me.org_id then
    raise exception 'Not allowed';
  end if;
  if v_person.workspace_id is null then raise exception 'Pick someone in this workspace.'; end if;
  if exists (select 1 from unnest(v_skills) u(id)
             where not exists (select 1 from public.task_skills s where s.id = u.id and s.workspace_id = v_person.workspace_id)) then
    raise exception 'Pick skills from this workspace.';
  end if;
  delete from public.person_skills where person_id = p_person and not (skill_id = any(v_skills));
  insert into public.person_skills(person_id, skill_id, workspace_id)
    select p_person, u.id, v_person.workspace_id from unnest(v_skills) u(id)
    on conflict (person_id, skill_id) do nothing;
end $$;

-- ───────────── Managers: templates ─────────────
-- Create (p_id null) or change a template. The workspace comes from the team.
create or replace function public.task_template_save(
  p_id uuid, p_team uuid, p_title text, p_instructions text, p_priority text, p_due_time time, p_est_minutes int,
  p_checklist text[], p_skill_ids uuid[], p_repeat_weekdays smallint[], p_repeat_person_ids uuid[],
  p_repeat_from date, p_repeat_until date
) returns uuid language plpgsql volatile security definer set search_path = public as $$
declare
  v_me public.people := public.me(); v_ws uuid; v_id uuid;
  v_title text := nullif(btrim(coalesce(p_title, ''), E' \t\r\n'), '');
  v_instructions text := nullif(btrim(coalesce(p_instructions, ''), E' \t\r\n'), '');
  v_priority text := coalesce(nullif(p_priority, ''), 'normal');
  v_check text[]; v_skills uuid[] := public.task_uniq(p_skill_ids);
  v_days smallint[]; v_people uuid[] := public.task_uniq(p_repeat_person_ids);
begin
  if v_me.id is null or not public.can('tasks.manage') then raise exception 'Not allowed'; end if;
  if p_team is null then raise exception 'Pick a team.'; end if;
  select workspace_id into v_ws from public.teams where id = p_team;
  if v_ws is null or public.ws_org(v_ws) is distinct from v_me.org_id then raise exception 'Not allowed'; end if;
  if p_id is not null and not exists (select 1 from public.task_templates tt where tt.id = p_id and tt.workspace_id = v_ws) then
    raise exception 'Not allowed';
  end if;
  if v_title is null then raise exception 'Give the template a name.'; end if;
  if v_priority not in ('low', 'normal', 'high', 'urgent') then raise exception 'Pick a priority.'; end if;
  if p_est_minutes is not null and p_est_minutes <= 0 then raise exception 'The estimate must be more than 0 minutes.'; end if;
  if p_repeat_from is not null and p_repeat_until is not null and p_repeat_until < p_repeat_from then
    raise exception 'The end date must be after the start date.';
  end if;

  select coalesce(array_agg(btrim(u.line, E' \t\r\n') order by u.ord), '{}'::text[]) into v_check
    from unnest(coalesce(p_checklist, '{}'::text[])) with ordinality u(line, ord)
    where btrim(coalesce(u.line, ''), E' \t\r\n') <> '';
  select coalesce(array_agg(distinct u.d order by u.d), '{}'::smallint[]) into v_days
    from unnest(coalesce(p_repeat_weekdays, '{}'::smallint[])) u(d);
  if not (v_days <@ array[0,1,2,3,4,5,6]::smallint[]) then raise exception 'Pick days of the week.'; end if;
  if exists (select 1 from unnest(v_skills) u(id)
             where not exists (select 1 from public.task_skills s where s.id = u.id and s.workspace_id = v_ws)) then
    raise exception 'Pick skills from this workspace.';
  end if;
  if not public.task_people_ok(v_people, v_ws) then raise exception 'Pick someone in this workspace.'; end if;

  if p_id is null then
    insert into public.task_templates(workspace_id, team_id, title, instructions, priority, due_time, est_minutes, checklist,
                                      skill_ids, repeat_weekdays, repeat_person_ids, repeat_from, repeat_until, sort, created_by)
      values (v_ws, p_team, v_title, v_instructions, v_priority, p_due_time, p_est_minutes, v_check,
              v_skills, v_days, v_people, p_repeat_from, p_repeat_until,
              coalesce((select max(tt.sort) + 1 from public.task_templates tt where tt.team_id = p_team), 0), v_me.id)
      returning id into v_id;
  else
    update public.task_templates set team_id = p_team, title = v_title, instructions = v_instructions, priority = v_priority,
      due_time = p_due_time, est_minutes = p_est_minutes, checklist = v_check, skill_ids = v_skills,
      repeat_weekdays = v_days, repeat_person_ids = v_people, repeat_from = p_repeat_from, repeat_until = p_repeat_until,
      updated_at = now()
      where id = p_id;
    v_id := p_id;
  end if;
  insert into public.audit_log(org_id, actor_id, entity, entity_id, action, detail)
    values (v_me.org_id, v_me.id, 'task_template', v_id::text, case when p_id is null then 'created' else 'updated' end,
            jsonb_build_object('title', v_title, 'team', p_team, 'weekdays', v_days, 'people', v_people,
                               'from', p_repeat_from, 'until', p_repeat_until));
  return v_id;
end $$;

create or replace function public.task_template_archive(p_id uuid, p_archived boolean)
returns void language plpgsql volatile security definer set search_path = public as $$
declare v_me public.people := public.me(); v_tpl public.task_templates;
begin
  select * into v_tpl from public.task_templates where id = p_id for update;
  if v_me.id is null or v_tpl.id is null or not public.can('tasks.manage')
     or public.ws_org(v_tpl.workspace_id) is distinct from v_me.org_id then
    raise exception 'Not allowed';
  end if;
  if v_tpl.archived = coalesce(p_archived, false) then return; end if;
  update public.task_templates set archived = coalesce(p_archived, false), updated_at = now() where id = p_id;
  insert into public.audit_log(org_id, actor_id, entity, entity_id, action, detail)
    values (v_me.org_id, v_me.id, 'task_template', p_id::text,
            case when coalesce(p_archived, false) then 'archived' else 'restored' end, jsonb_build_object('title', v_tpl.title));
end $$;

-- ───────────── Managers: create tasks ─────────────
-- Quick assign. Modes: each = every person gets every template; spread = templates shared out in
-- turn (people ordered by how much they already have that day, then name; template 1 goes to the
-- first person, template 2 to the next, and round again); open = one unassigned task per template.
-- A task is skipped when a task that is not removed already exists for the same template, day and
-- person (for open: with nobody on it). Templates keep the order they were sent in.
create or replace function public.task_assign(p_ws uuid, p_date date, p_templates uuid[], p_people uuid[], p_mode text)
returns jsonb language plpgsql volatile security definer set search_path = public as $$
declare
  v_me public.people := public.me(); v_tz text;
  v_tpls uuid[] := public.task_uniq(p_templates); v_people uuid[] := public.task_uniq(p_people);
  v_tpl public.task_templates; v_tpl_id uuid; v_person uuid; v_targets uuid[];
  v_i int := 0; v_created int := 0; v_skipped int := 0;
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
    select array_agg(q.id order by q.n_open, q.display_name, q.id) into v_people
    from (select pe.id, pe.display_name,
                 (select count(*) from public.tasks k
                  where k.workspace_id = p_ws and k.assignee_id = pe.id and k.date = p_date
                    and k.status in ('todo', 'in_progress', 'paused', 'blocked')) as n_open
          from public.people pe where pe.id = any(v_people)) q;
  end if;

  foreach v_tpl_id in array v_tpls loop
    select * into v_tpl from public.task_templates where id = v_tpl_id;
    if p_mode = 'open' then
      v_targets := array[null]::uuid[];
    elsif p_mode = 'each' then
      v_targets := v_people;
    else
      v_targets := array[v_people[(v_i % cardinality(v_people)) + 1]];
    end if;
    v_i := v_i + 1;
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

-- A one-off task. No assignee = an open task (then a team is needed, so someone can take it).
create or replace function public.task_create(
  p_ws uuid, p_team uuid, p_date date, p_title text, p_details text, p_assignee uuid, p_priority text,
  p_due_time time, p_est_minutes int, p_checklist text[], p_assistants uuid[]
) returns uuid language plpgsql volatile security definer set search_path = public as $$
declare
  v_me public.people := public.me(); v_tz text; v_id uuid; v_team uuid := p_team;
  v_title text := nullif(btrim(coalesce(p_title, ''), E' \t\r\n'), '');
  v_priority text := coalesce(nullif(p_priority, ''), 'normal');
  v_assist uuid[] := array_remove(public.task_uniq(p_assistants), p_assignee);
begin
  if v_me.id is null or not public.can('tasks.manage') or public.ws_org(p_ws) is distinct from v_me.org_id then
    raise exception 'Not allowed';
  end if;
  if p_date is null then raise exception 'Pick a day.'; end if;
  if v_title is null then raise exception 'Give the task a name.'; end if;
  if v_priority not in ('low', 'normal', 'high', 'urgent') then raise exception 'Pick a priority.'; end if;
  if p_est_minutes is not null and p_est_minutes <= 0 then raise exception 'The estimate must be more than 0 minutes.'; end if;
  if p_team is not null and not exists (select 1 from public.teams tm where tm.id = p_team and tm.workspace_id = p_ws) then
    raise exception 'Pick a team in this workspace.';
  end if;
  if p_assignee is null and p_team is null then raise exception 'Pick a team for an open task.'; end if;
  if p_assignee is not null and not public.task_people_ok(array[p_assignee], p_ws) then
    raise exception 'Pick someone in this workspace.';
  end if;
  if not public.task_people_ok(v_assist, p_ws) then raise exception 'Pick someone in this workspace.'; end if;
  if v_team is null then select team_id into v_team from public.people where id = p_assignee; end if;
  select timezone into v_tz from public.workspaces where id = p_ws;

  v_id := public.task_make(p_ws, v_team, null, v_title, nullif(btrim(coalesce(p_details, ''), E' \t\r\n'), ''), p_date,
    p_assignee, v_priority, case when p_due_time is null then null else (p_date + p_due_time) at time zone v_tz end,
    p_est_minutes, public.task_checklist_new(p_checklist), '{}'::uuid[], 'one_off', v_me.id, null);
  if cardinality(v_assist) > 0 then
    insert into public.task_assistants(task_id, person_id, workspace_id, added_by)
      select v_id, u.id, p_ws, v_me.id from unnest(v_assist) u(id);
    perform public.task_log(v_id, p_ws, 'assistants_changed',
      jsonb_build_object('added', to_jsonb(v_assist), 'removed', '[]'::jsonb));
  end if;
  return v_id;
end $$;

-- Edit a task's text, priority, due time and estimate. A null due time clears it.
create or replace function public.task_update(p_id uuid, p_title text, p_details text, p_priority text, p_due_time time, p_est_minutes int)
returns jsonb language plpgsql volatile security definer set search_path = public as $$
declare
  v_me public.people := public.me(); v_task public.tasks; v_tz text; v_due timestamptz;
  v_title text := nullif(btrim(coalesce(p_title, ''), E' \t\r\n'), '');
  v_details text := nullif(btrim(coalesce(p_details, ''), E' \t\r\n'), '');
  v_priority text; v_changed text[] := '{}';
begin
  select * into v_task from public.tasks where id = p_id for update;
  if v_me.id is null or v_task.id is null or not public.can('tasks.manage')
     or public.ws_org(v_task.workspace_id) is distinct from v_me.org_id then
    raise exception 'Not allowed';
  end if;
  if v_task.status = 'cancelled' then raise exception 'This task was removed.'; end if;
  if v_title is null then raise exception 'Give the task a name.'; end if;
  v_priority := coalesce(nullif(p_priority, ''), v_task.priority);
  if v_priority not in ('low', 'normal', 'high', 'urgent') then raise exception 'Pick a priority.'; end if;
  if p_est_minutes is not null and p_est_minutes <= 0 then raise exception 'The estimate must be more than 0 minutes.'; end if;
  select timezone into v_tz from public.workspaces where id = v_task.workspace_id;
  v_due := case when p_due_time is null then null else (v_task.date + p_due_time) at time zone v_tz end;

  if v_title is distinct from v_task.title then v_changed := v_changed || 'title'::text; end if;
  if v_details is distinct from v_task.details then v_changed := v_changed || 'details'::text; end if;
  if v_priority is distinct from v_task.priority then v_changed := v_changed || 'priority'::text; end if;
  if v_due is distinct from v_task.due_at then v_changed := v_changed || 'due'::text; end if;
  if p_est_minutes is distinct from v_task.est_minutes then v_changed := v_changed || 'estimate'::text; end if;

  if cardinality(v_changed) > 0 then
    update public.tasks set title = v_title, details = v_details, priority = v_priority, due_at = v_due,
      est_minutes = p_est_minutes, updated_at = now() where id = p_id;
    perform public.task_log(p_id, v_task.workspace_id, 'edited', jsonb_build_object('changed', to_jsonb(v_changed)));
    select * into v_task from public.tasks where id = p_id;
  end if;
  return public.task_json(v_task);
end $$;

-- Give a task to someone else (null = make it open) and / or set who assists (null = leave as is).
-- Moving a task that is in progress pauses it first.
create or replace function public.task_reassign(p_id uuid, p_assignee uuid, p_assistants uuid[])
returns jsonb language plpgsql volatile security definer set search_path = public as $$
declare
  v_me public.people := public.me(); v_task public.tasks; v_now timestamptz := now();
  v_cur uuid[]; v_want uuid[]; v_add uuid[]; v_del uuid[];
begin
  select * into v_task from public.tasks where id = p_id for update;
  if v_me.id is null or v_task.id is null or not public.can('tasks.manage')
     or public.ws_org(v_task.workspace_id) is distinct from v_me.org_id then
    raise exception 'Not allowed';
  end if;
  if v_task.status in ('done', 'cancelled') then raise exception 'Reopen the task first.'; end if;

  if p_assignee is distinct from v_task.assignee_id then
    if p_assignee is not null and not public.task_people_ok(array[p_assignee], v_task.workspace_id) then
      raise exception 'Pick someone in this workspace.';
    end if;
    if v_task.status = 'in_progress' then
      -- pause first: the new person may already have a task in progress
      update public.task_sessions set ended_at = greatest(v_now, started_at) where task_id = p_id and ended_at is null;
      update public.tasks set status = 'paused', pause_cause = 'reassigned', status_since = v_now,
        assignee_id = p_assignee, updated_at = v_now where id = p_id;
      perform public.task_log(p_id, v_task.workspace_id, 'paused', jsonb_build_object('cause', 'reassigned'));
    else
      update public.tasks set assignee_id = p_assignee, updated_at = v_now where id = p_id;
    end if;
    perform public.task_log(p_id, v_task.workspace_id, 'reassigned',
      jsonb_build_object('from', v_task.assignee_id, 'to', p_assignee));
  end if;

  select coalesce(array_agg(a.person_id), '{}'::uuid[]) into v_cur from public.task_assistants a where a.task_id = p_id;
  -- the assignee is never also assisting
  v_want := array_remove(case when p_assistants is null then v_cur else public.task_uniq(p_assistants) end, p_assignee);
  select coalesce(array_agg(u.id), '{}'::uuid[]) into v_add from unnest(v_want) u(id) where u.id <> all(v_cur);
  select coalesce(array_agg(u.id), '{}'::uuid[]) into v_del from unnest(v_cur) u(id) where u.id <> all(v_want);
  if not public.task_people_ok(v_add, v_task.workspace_id) then raise exception 'Pick someone in this workspace.'; end if;
  if cardinality(v_add) > 0 or cardinality(v_del) > 0 then
    delete from public.task_assistants where task_id = p_id and person_id = any(v_del);
    insert into public.task_assistants(task_id, person_id, workspace_id, added_by)
      select p_id, u.id, v_task.workspace_id, v_me.id from unnest(v_add) u(id);
    update public.tasks set updated_at = v_now where id = p_id;
    perform public.task_log(p_id, v_task.workspace_id, 'assistants_changed',
      jsonb_build_object('added', to_jsonb(v_add), 'removed', to_jsonb(v_del)));
  end if;

  select * into v_task from public.tasks where id = p_id;
  return public.task_json(v_task);
end $$;

-- Copy a day's tasks (optionally one team's) to another day, as new to-do tasks.
create or replace function public.task_copy_day(p_ws uuid, p_from date, p_to date, p_team uuid)
returns jsonb language plpgsql volatile security definer set search_path = public as $$
declare
  v_me public.people := public.me(); v_tz text; v_src public.tasks; v_assignee uuid; v_id uuid;
  v_new uuid[] := '{}'; v_created int := 0; v_skipped int := 0;
begin
  if v_me.id is null or not public.can('tasks.manage') or public.ws_org(p_ws) is distinct from v_me.org_id then
    raise exception 'Not allowed';
  end if;
  if p_from is null or p_to is null then raise exception 'Pick a day.'; end if;
  if p_from = p_to then raise exception 'Pick a different day.'; end if;
  select timezone into v_tz from public.workspaces where id = p_ws;

  -- One assign or copy at a time per workspace and day (the same lock as task_assign).
  perform pg_advisory_xact_lock(hashtext('task:day:' || p_ws::text || ':' || p_to::text));
  -- Recurring tasks of the target day first, so a copy of one is seen as already there.
  perform public.task_ensure_day(p_ws, p_to);

  for v_src in
    select k.* from public.tasks k
    where k.workspace_id = p_ws and k.date = p_from and k.status <> 'cancelled'
      and (p_team is null or k.team_id = p_team)
    order by k.created_at, k.id
  loop
    -- someone who has left or moved workspace: the copy is an open task
    select pe.id into v_assignee from public.people pe
      where pe.id = v_src.assignee_id and pe.active and pe.workspace_id = p_ws;
    if not found then v_assignee := null; end if;

    if exists (select 1 from public.tasks k
               where k.workspace_id = p_ws and k.date = p_to and k.status <> 'cancelled'
                 and k.id <> all(v_new)      -- only what was there before this copy: twins are both copied
                 and k.assignee_id is not distinct from v_assignee
                 and ((v_src.template_id is not null and k.template_id = v_src.template_id)
                   or (v_src.template_id is null and k.template_id is null and k.title = v_src.title))) then
      v_skipped := v_skipped + 1;
      continue;
    end if;

    v_id := public.task_make(p_ws, v_src.team_id, v_src.template_id, v_src.title, v_src.details, p_to, v_assignee,
      v_src.priority,
      case when v_src.due_at is null then null else (p_to + (v_src.due_at at time zone v_tz)::time) at time zone v_tz end,
      v_src.est_minutes,
      coalesce((select jsonb_agg(jsonb_build_object('text', c.item->>'text', 'done', false, 'by', null, 'at', null) order by c.ord)
                from jsonb_array_elements(v_src.checklist) with ordinality c(item, ord)), '[]'::jsonb),
      v_src.skill_ids, 'copy', v_me.id, jsonb_build_object('copied_from', v_src.id));
    insert into public.task_assistants(task_id, person_id, workspace_id, added_by)
      select v_id, a.person_id, p_ws, v_me.id
      from public.task_assistants a join public.people pe on pe.id = a.person_id
      where a.task_id = v_src.id and pe.active and pe.workspace_id = p_ws and a.person_id is distinct from v_assignee;
    v_new := v_new || v_id;
    v_created := v_created + 1;
  end loop;
  return jsonb_build_object('created', v_created, 'skipped', v_skipped);
end $$;

-- ───────────── Everyone: work on a task ─────────────
-- p_action: claim | start | pause | block | unblock | complete | reopen | cancel.
-- Who: the assignee or a manager. claim: someone in the task's team (or a manager) takes an open
-- task. cancel, and reopening a removed task: managers only.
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
    perform public.task_log(p_id, v_task.workspace_id, 'cancelled', jsonb_build_object('from', v_task.status));
  end if;

  select * into v_task from public.tasks where id = p_id;
  return public.task_json(v_task);
end $$;

-- Tick or untick one checklist step (p_index counts from 0). The assignee, assisting people and
-- managers can.
create or replace function public.task_checklist_set(p_id uuid, p_index int, p_done boolean)
returns jsonb language plpgsql volatile security definer set search_path = public as $$
declare
  v_me public.people := public.me(); v_task public.tasks; v_done boolean := coalesce(p_done, false);
  v_item jsonb;
begin
  select * into v_task from public.tasks where id = p_id for update;
  if v_me.id is null or v_task.id is null or public.ws_org(v_task.workspace_id) is distinct from v_me.org_id then
    raise exception 'Not allowed';
  end if;
  if not (coalesce(v_task.assignee_id = v_me.id, false)
          or exists (select 1 from public.task_assistants a where a.task_id = p_id and a.person_id = v_me.id)
          or coalesce(public.can('tasks.manage'), false)) then
    raise exception 'Not allowed';
  end if;
  if v_task.status in ('done', 'cancelled') then raise exception 'Reopen the task first.'; end if;
  if p_index is null or p_index < 0 or p_index >= jsonb_array_length(v_task.checklist) then
    raise exception 'That step is no longer on this task.';
  end if;
  v_item := v_task.checklist -> p_index;
  if coalesce((v_item->>'done')::boolean, false) = v_done then return public.task_json(v_task); end if;
  v_item := v_item || jsonb_build_object('done', v_done,
    'by', case when v_done then v_me.id end, 'at', case when v_done then now() end);
  update public.tasks set checklist = jsonb_set(checklist, array[p_index::text], v_item), updated_at = now() where id = p_id;
  perform public.task_log(p_id, v_task.workspace_id, 'checklist',
    jsonb_build_object('index', p_index, 'done', v_done, 'text', v_item->>'text'));
  select * into v_task from public.tasks where id = p_id;
  return public.task_json(v_task);
end $$;

-- Anyone in the org can comment (at most 20 comments a minute each).
create or replace function public.task_comment(p_id uuid, p_body text)
returns void language plpgsql volatile security definer set search_path = public as $$
declare
  v_me public.people := public.me(); v_ws uuid;
  v_body text := nullif(btrim(coalesce(p_body, ''), E' \t\r\n'), '');
begin
  select workspace_id into v_ws from public.tasks where id = p_id;
  if v_me.id is null or v_ws is null or public.ws_org(v_ws) is distinct from v_me.org_id then
    raise exception 'Not allowed';
  end if;
  if v_body is null then raise exception 'Write a comment first.'; end if;
  if char_length(v_body) > 2000 then raise exception 'Keep comments under 2000 characters.'; end if;
  if (select count(*) from public.task_events e
      where e.actor_id = v_me.id and e.action = 'comment' and e.at > now() - interval '1 minute') >= 20 then
    raise exception 'You are commenting too fast. Wait a moment and try again.';
  end if;
  perform public.task_log(p_id, v_ws, 'comment', jsonb_build_object('body', v_body));
end $$;

-- ───────────── Recurring templates ─────────────
-- Create the recurring tasks of one day, once. Called when anyone opens Tasks or Team status.
-- Only for today … today + 7 (workspace time). A listed person who is off that day on the
-- published schedule is skipped: their task is created open, for the team to take.
-- Returns how many tasks it created.
create or replace function public.task_ensure_day(p_ws uuid, p_date date)
returns integer language plpgsql volatile security definer set search_path = public as $$
declare
  v_tz text; v_today date; v_tpl public.task_templates; v_people uuid[]; v_person uuid;
  v_due timestamptz; v_n int := 0;
begin
  if public.my_org() is null or public.ws_org(p_ws) is distinct from public.my_org() then return 0; end if;
  select timezone into v_tz from public.workspaces where id = p_ws;
  v_today := (now() at time zone v_tz)::date;
  if p_date is null or p_date < v_today or p_date > v_today + 7 then return 0; end if;

  for v_tpl in
    select tt.* from public.task_templates tt join public.teams tm on tm.id = tt.team_id
    where tt.workspace_id = p_ws and not tt.archived and not tm.archived
      and extract(dow from p_date)::smallint = any(tt.repeat_weekdays)
      and (tt.repeat_from is null or tt.repeat_from <= p_date)
      and (tt.repeat_until is null or tt.repeat_until >= p_date)
      and not exists (select 1 from public.task_recurring_applied ra where ra.template_id = tt.id and ra.date = p_date)
    order by tt.sort, tt.title, tt.id
  loop
    -- the ledger row decides who creates: a second caller at the same moment inserts nothing
    insert into public.task_recurring_applied(template_id, date, workspace_id) values (v_tpl.id, p_date, p_ws)
      on conflict (template_id, date) do nothing;
    continue when not found;

    v_due := case when v_tpl.due_time is null then null else (p_date + v_tpl.due_time) at time zone v_tz end;
    select coalesce(array_agg(u.id order by u.ord), '{}'::uuid[]) into v_people
      from unnest(public.task_uniq(v_tpl.repeat_person_ids)) with ordinality u(id, ord)
      join public.people pe on pe.id = u.id and pe.active and pe.workspace_id = p_ws;

    foreach v_person in array v_people loop
      if public.task_person_working(v_person, p_date) is false then
        perform public.task_make(p_ws, v_tpl.team_id, v_tpl.id, v_tpl.title, v_tpl.instructions, p_date, null,
          v_tpl.priority, v_due, v_tpl.est_minutes, public.task_checklist_new(v_tpl.checklist), v_tpl.skill_ids,
          'recurring', null, jsonb_build_object('skipped_person', v_person));
        v_n := v_n + 1;
      elsif not exists (select 1 from public.tasks k
                        where k.template_id = v_tpl.id and k.date = p_date and k.status <> 'cancelled'
                          and k.assignee_id = v_person) then
        perform public.task_make(p_ws, v_tpl.team_id, v_tpl.id, v_tpl.title, v_tpl.instructions, p_date, v_person,
          v_tpl.priority, v_due, v_tpl.est_minutes, public.task_checklist_new(v_tpl.checklist), v_tpl.skill_ids,
          'recurring', null, null);
        v_n := v_n + 1;
      end if;
    end loop;

    if cardinality(v_people) = 0
       and not exists (select 1 from public.tasks k
                       where k.template_id = v_tpl.id and k.date = p_date and k.status <> 'cancelled'
                         and k.assignee_id is null) then
      perform public.task_make(p_ws, v_tpl.team_id, v_tpl.id, v_tpl.title, v_tpl.instructions, p_date, null,
        v_tpl.priority, v_due, v_tpl.est_minutes, public.task_checklist_new(v_tpl.checklist), v_tpl.skill_ids,
        'recurring', null, null);
      v_n := v_n + 1;
    end if;
  end loop;
  return v_n;
end $$;

-- ───────────── Reads (never raise for a workspace outside the caller's org: they return nothing) ─────────────
create or replace function public.task_list(p_ws uuid, p_from date, p_to date)
returns jsonb language plpgsql stable security definer set search_path = public as $$
begin
  if public.my_org() is null or public.ws_org(p_ws) is distinct from public.my_org() then return '[]'::jsonb; end if;
  return coalesce((
    select jsonb_agg(public.task_json(x.task) order by (x.task).date, (x.task).created_at, (x.task).id)
    from (select k as task from public.tasks k
          where k.workspace_id = p_ws and k.date between p_from and p_to and k.status <> 'cancelled'
          order by k.date, k.created_at, k.id limit 1000) x), '[]'::jsonb);
end $$;

-- Unfinished tasks from the 30 days before p_before, newest day first.
create or replace function public.task_backlog(p_ws uuid, p_before date)
returns jsonb language plpgsql stable security definer set search_path = public as $$
begin
  if public.my_org() is null or public.ws_org(p_ws) is distinct from public.my_org() then return '[]'::jsonb; end if;
  return coalesce((
    select jsonb_agg(public.task_json(x.task) order by (x.task).date desc, (x.task).created_at, (x.task).id)
    from (select k as task from public.tasks k
          where k.workspace_id = p_ws and k.date < p_before and k.date >= p_before - 30
            and k.status in ('todo', 'in_progress', 'paused', 'blocked')
          order by k.date desc, k.created_at, k.id limit 200) x), '[]'::jsonb);
end $$;

-- One task with its history and work sessions. Null when the caller can't see it.
create or replace function public.task_detail(p_id uuid)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare v_task public.tasks;
begin
  select * into v_task from public.tasks where id = p_id;
  if v_task.id is null or public.my_org() is null or public.ws_org(v_task.workspace_id) is distinct from public.my_org() then
    return null;
  end if;
  return jsonb_build_object(
    'task', public.task_json(v_task),
    'events', coalesce((select jsonb_agg(jsonb_build_object('id', e.id, 'action', e.action, 'at', e.at,
                                 'actor_id', e.actor_id, 'detail', e.detail) order by e.at, e.id)
                        from public.task_events e where e.task_id = p_id), '[]'::jsonb),
    'sessions', coalesce((select jsonb_agg(jsonb_build_object('person_id', s.person_id, 'started_at', s.started_at,
                                   'ended_at', s.ended_at) order by s.started_at, s.id)
                          from public.task_sessions s where s.task_id = p_id), '[]'::jsonb));
end $$;

-- For quick assign: every active person with whether they work that day (published schedule;
-- null = not published), how many unfinished tasks they have that day, and their skills.
create or replace function public.task_people(p_ws uuid, p_date date)
returns jsonb language plpgsql stable security definer set search_path = public as $$
begin
  if public.my_org() is null or public.ws_org(p_ws) is distinct from public.my_org() then return '[]'::jsonb; end if;
  return coalesce((
    select jsonb_agg(jsonb_build_object(
      'person_id', pe.id,
      'working', public.task_person_working(pe.id, p_date),
      'open_tasks', (select count(*) from public.tasks k
                     where k.workspace_id = p_ws and k.assignee_id = pe.id and k.date = p_date
                       and k.status in ('todo', 'in_progress', 'paused', 'blocked')),
      'skill_ids', coalesce((select jsonb_agg(ps.skill_id) from public.person_skills ps
                             join public.task_skills sk on sk.id = ps.skill_id and not sk.archived
                             where ps.person_id = pe.id), '[]'::jsonb)
    ) order by pe.sort, pe.display_name, pe.id)
    from public.people pe where pe.workspace_id = p_ws and pe.active), '[]'::jsonb);
end $$;

-- For Team status: what everyone is working on right now, and today's done / total per person.
create or replace function public.task_presence(p_ws uuid)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare v_tz text; v_today date;
begin
  if public.my_org() is null or public.ws_org(p_ws) is distinct from public.my_org() then
    return jsonb_build_object('date', null, 'rows', '[]'::jsonb, 'counts', '[]'::jsonb);
  end if;
  select timezone into v_tz from public.workspaces where id = p_ws;
  v_today := (now() at time zone v_tz)::date;
  return jsonb_build_object(
    'date', v_today,
    'rows', coalesce((
      select jsonb_agg(jsonb_build_object('person_id', z.person_id, 'task_id', z.task_id, 'title', z.title,
        'status', z.status, 'since', z.since, 'role', z.role, 'blocked_reason', z.blocked_reason, 'pause_cause', z.pause_cause))
      from (
        -- the task each person has in progress (whatever its day)
        select k.assignee_id as person_id, k.id as task_id, k.title, k.status, k.status_since as since,
               'assignee'::text as role, k.blocked_reason, k.pause_cause
        from public.tasks k
        where k.workspace_id = p_ws and k.status = 'in_progress' and k.assignee_id is not null
        union all
        -- everyone assisting on a task in progress
        select a.person_id, k.id, k.title, 'in_progress'::text, k.status_since, 'assisting'::text, null::text, null::text
        from public.task_assistants a join public.tasks k on k.id = a.task_id
        where k.workspace_id = p_ws and k.status = 'in_progress'
        union all
        -- nothing in progress: their latest paused or blocked task of today
        select y.person_id, y.task_id, y.title, y.status, y.since, y.role, y.blocked_reason, y.pause_cause
        from (select distinct on (k.assignee_id) k.assignee_id as person_id, k.id as task_id, k.title, k.status,
                     k.status_since as since, 'assignee'::text as role, k.blocked_reason, k.pause_cause
              from public.tasks k
              where k.workspace_id = p_ws and k.date = v_today and k.status in ('paused', 'blocked')
                and k.assignee_id is not null
                and not exists (select 1 from public.tasks o where o.assignee_id = k.assignee_id and o.status = 'in_progress')
              order by k.assignee_id, k.status_since desc, k.id) y
      ) z), '[]'::jsonb),
    'counts', coalesce((
      select jsonb_agg(jsonb_build_object('person_id', c.person_id, 'done', c.done, 'total', c.total))
      from (select k.assignee_id as person_id, count(*) filter (where k.status = 'done') as done, count(*) as total
            from public.tasks k
            where k.workspace_id = p_ws and k.date = v_today and k.status <> 'cancelled' and k.assignee_id is not null
            group by k.assignee_id) c), '[]'::jsonb));
end $$;

-- ───────────── Execute rights ─────────────
revoke all on function public.task_uniq(uuid[]) from public, anon, authenticated;
revoke all on function public.task_people_ok(uuid[], uuid) from public, anon, authenticated;
revoke all on function public.task_checklist_new(text[]) from public, anon, authenticated;
revoke all on function public.task_json(public.tasks) from public, anon, authenticated;
revoke all on function public.task_log(uuid, uuid, text, jsonb) from public, anon, authenticated;
revoke all on function public.task_pause_for(uuid, text, uuid) from public, anon, authenticated;
revoke all on function public.task_person_working(uuid, date) from public, anon, authenticated;
revoke all on function public.task_make(uuid, uuid, uuid, text, text, date, uuid, text, timestamptz, integer, jsonb, uuid[], text, uuid, jsonb) from public, anon, authenticated;
revoke all on function public.task_on_break() from public, anon, authenticated;
revoke all on function public.task_on_checkout() from public, anon, authenticated;

revoke all on function public.task_skill_save(uuid, uuid, text, text, boolean) from public, anon;
revoke all on function public.task_person_skills_set(uuid, uuid[]) from public, anon;
revoke all on function public.task_template_save(uuid, uuid, text, text, text, time, integer, text[], uuid[], smallint[], uuid[], date, date) from public, anon;
revoke all on function public.task_template_archive(uuid, boolean) from public, anon;
revoke all on function public.task_assign(uuid, date, uuid[], uuid[], text) from public, anon;
revoke all on function public.task_create(uuid, uuid, date, text, text, uuid, text, time, integer, text[], uuid[]) from public, anon;
revoke all on function public.task_update(uuid, text, text, text, time, integer) from public, anon;
revoke all on function public.task_reassign(uuid, uuid, uuid[]) from public, anon;
revoke all on function public.task_copy_day(uuid, date, date, uuid) from public, anon;
revoke all on function public.task_action(uuid, text, text) from public, anon;
revoke all on function public.task_checklist_set(uuid, integer, boolean) from public, anon;
revoke all on function public.task_comment(uuid, text) from public, anon;
revoke all on function public.task_ensure_day(uuid, date) from public, anon;
revoke all on function public.task_list(uuid, date, date) from public, anon;
revoke all on function public.task_backlog(uuid, date) from public, anon;
revoke all on function public.task_detail(uuid) from public, anon;
revoke all on function public.task_people(uuid, date) from public, anon;
revoke all on function public.task_presence(uuid) from public, anon;

grant execute on function public.task_skill_save(uuid, uuid, text, text, boolean) to authenticated;
grant execute on function public.task_person_skills_set(uuid, uuid[]) to authenticated;
grant execute on function public.task_template_save(uuid, uuid, text, text, text, time, integer, text[], uuid[], smallint[], uuid[], date, date) to authenticated;
grant execute on function public.task_template_archive(uuid, boolean) to authenticated;
grant execute on function public.task_assign(uuid, date, uuid[], uuid[], text) to authenticated;
grant execute on function public.task_create(uuid, uuid, date, text, text, uuid, text, time, integer, text[], uuid[]) to authenticated;
grant execute on function public.task_update(uuid, text, text, text, time, integer) to authenticated;
grant execute on function public.task_reassign(uuid, uuid, uuid[]) to authenticated;
grant execute on function public.task_copy_day(uuid, date, date, uuid) to authenticated;
grant execute on function public.task_action(uuid, text, text) to authenticated;
grant execute on function public.task_checklist_set(uuid, integer, boolean) to authenticated;
grant execute on function public.task_comment(uuid, text) to authenticated;
grant execute on function public.task_ensure_day(uuid, date) to authenticated;
grant execute on function public.task_list(uuid, date, date) to authenticated;
grant execute on function public.task_backlog(uuid, date) to authenticated;
grant execute on function public.task_detail(uuid) to authenticated;
grant execute on function public.task_people(uuid, date) to authenticated;
grant execute on function public.task_presence(uuid) to authenticated;

-- ───────────── Live updates ─────────────
do $$
declare v_table text;
begin
  if not exists (select 1 from pg_publication where pubname = 'supabase_realtime') then return; end if;
  foreach v_table in array array['tasks', 'task_assistants', 'task_events', 'task_templates', 'task_skills', 'person_skills'] loop
    if not exists (select 1 from pg_publication_tables
                   where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = v_table) then
      execute format('alter publication supabase_realtime add table public.%I', v_table);
    end if;
  end loop;
end $$;
