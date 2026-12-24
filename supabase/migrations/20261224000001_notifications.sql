-- Notifications: the bell, desktop alerts, and "what changed" on the published schedule.
--   schedule_changes  every published cell that changed (publish update or approved swap): before and after
--   schedule_seen     how far each person has confirmed they saw those changes ("Got it")
--   notifications     one row per person per notification; read only by that person
--   push_*            the browsers people turned desktop alerts on in, and what's needed to send to them
-- Nothing here sends email. All writes go through functions; signed-in people can't write the tables.

create extension if not exists pg_net with schema extensions;
create extension if not exists pg_cron;

-- ───────────── Tables ─────────────
create table public.schedule_changes (
  id bigint generated always as identity primary key,
  week_id uuid not null references public.schedule_weeks(id) on delete cascade,
  version int not null,
  person_id uuid not null references public.people(id) on delete cascade,
  date date not null,
  before jsonb,                                 -- null = nothing was planned
  after jsonb,
  note_changed boolean not null default false,  -- the note's text stays out: teammates can read this table
  source text not null check (source in ('publish', 'swap')),
  actor_id uuid references public.people(id) on delete set null,
  at timestamptz not null default now()
);
create index schedule_changes_week on public.schedule_changes(week_id, id);
create index schedule_changes_person on public.schedule_changes(person_id);
create index schedule_changes_actor on public.schedule_changes(actor_id);
alter table public.schedule_changes enable row level security;
create policy sc_read on public.schedule_changes for select to authenticated using (
  exists (select 1 from public.schedule_weeks w where w.id = week_id and public.ws_org(w.workspace_id) = (select public.my_org())));

create table public.schedule_seen (
  week_id uuid not null references public.schedule_weeks(id) on delete cascade,
  person_id uuid not null references public.people(id) on delete cascade,
  last_change_id bigint not null,
  seen_at timestamptz not null default now(),
  primary key (week_id, person_id)
);
create index schedule_seen_person on public.schedule_seen(person_id);
alter table public.schedule_seen enable row level security;
create policy ss_read on public.schedule_seen for select to authenticated using (
  person_id = (select (public.me()).id)
  or ((select public.can('schedule.edit')) and exists (
    select 1 from public.schedule_weeks w where w.id = week_id and public.ws_org(w.workspace_id) = (select public.my_org()))));

create table public.notifications (
  id uuid primary key default gen_random_uuid(),
  person_id uuid not null references public.people(id) on delete cascade,
  kind text not null,
  title text not null,
  body text,
  href text check (href is null or href ~ '^/[^/\\]'),   -- pages of this app only
  data jsonb not null default '{}'::jsonb,
  dedupe text,                                           -- same key = never sent twice to that person
  created_at timestamptz not null default now(),
  read_at timestamptz,
  pushed_at timestamptz                                  -- handed to the desktop-alert sender
);
create index notifications_person on public.notifications(person_id, created_at desc);
create index notifications_unpushed on public.notifications(created_at) where pushed_at is null;
create unique index notifications_dedupe on public.notifications(person_id, dedupe) where dedupe is not null;
alter table public.notifications enable row level security;
create policy n_read on public.notifications for select to authenticated using (person_id = (select (public.me()).id));
alter publication supabase_realtime add table public.notifications, public.schedule_changes;

create table public.push_subscriptions (
  id uuid primary key default gen_random_uuid(),
  person_id uuid not null references public.people(id) on delete cascade,
  endpoint text not null unique,
  p256dh text not null,
  auth text not null,
  created_at timestamptz not null default now()
);
create index push_subscriptions_person on public.push_subscriptions(person_id);
alter table public.push_subscriptions enable row level security;  -- no policies: functions only

-- One row. The two secrets live in Vault; this holds only their ids.
create table public.push_config (
  one boolean primary key default true check (one),
  -- The call secret is sent here, so only this app's own function on Supabase.
  function_url text check (function_url ~ '^https://[a-z0-9]{20}\.supabase\.co/functions/v1/push$'),
  public_key text,
  private_key_id uuid,
  call_secret_id uuid
);
alter table public.push_config enable row level security;         -- no policies: functions only
insert into public.push_config(one, call_secret_id)
  values (true, vault.create_secret(encode(extensions.gen_random_bytes(32), 'hex'), 'push:call-secret', 'Lets the database call the push Edge Function'));

-- The published schedule was writable directly by anyone who can publish, in any org. It only changes through functions.
drop policy pa_write on public.published_assignments;
-- A draft cell must be for someone in your own org (only the workspace was checked before).
drop policy as_write on public.assignments;
create policy as_write on public.assignments for all using (
  public.ws_org(workspace_id) = public.my_org() and public.can('schedule.edit'))
  with check (public.ws_org(workspace_id) = public.my_org() and public.can('schedule.edit')
    and exists (select 1 from public.people p where p.id = person_id and p.org_id = public.my_org()));

-- ───────────── Wording ─────────────
create or replace function public.fmt_time12(t text)
returns text language sql immutable set search_path = public as $$
  select case when t !~ '^\d{1,2}(:\d{2})?$' or t is null then coalesce(t, '') else (select (case when h % 12 = 0 then 12 else h % 12 end)::text || case when m > 0 then ':' || lpad(m::text, 2, '0') else '' end
         || case when h >= 12 and h < 24 then ' PM' else ' AM' end
  from (select split_part(t, ':', 1)::int h, coalesce(nullif(split_part(t, ':', 2), ''), '0')::int m) x) end
$$;

-- What counts as "the same day" for the person working it.
create or replace function public.cell_work(j jsonb)
returns jsonb language sql immutable set search_path = public as $$
  select case
    when j is null then null
    when j->>'kind' = 'shift' then jsonb_build_object(
      'kind', 'shift', 'shift_template_id', j->'shift_template_id',
      'segments', nullif(nullif(j->'segments', 'null'::jsonb), '[]'::jsonb),
      'overtime_segments', nullif(nullif(j->'overtime_segments', 'null'::jsonb), '[]'::jsonb),
      'leave_type_id', null, 'location', coalesce(j->>'location', 'onsite'), 'key_id', j->'key_id',
      'tag_ids', (select coalesce(jsonb_agg(t order by t), '[]'::jsonb)
                  from jsonb_array_elements_text(case when jsonb_typeof(j->'tag_ids') = 'array' then j->'tag_ids' else '[]'::jsonb end) t))
    else jsonb_build_object('kind', j->'kind', 'leave_type_id', j->'leave_type_id')
  end
$$;

create or replace function public.cell_label(j jsonb)
returns text language sql stable security definer set search_path = public as $$
  select case j->>'kind'
    when 'shift' then
      coalesce((select string_agg(public.fmt_time12(s->>'start') || '–' || public.fmt_time12(s->>'end'), ' and ')
                from jsonb_array_elements(coalesce(
                  nullif(nullif(j->'segments', 'null'::jsonb), '[]'::jsonb),
                  (select t.segments from public.shift_templates t where t.id = (j->>'shift_template_id')::uuid),
                  '[]'::jsonb)) s), 'Shift')
      || case when j->>'location' = 'remote' then ' (remote)' else '' end
    when 'off' then 'Off'
    when 'sick' then 'Sick'
    when 'leave' then coalesce((select l.name from public.leave_types l where l.id = (j->>'leave_type_id')::uuid), 'Leave')
    when 'pending_leave' then 'Leave (waiting for approval)'
    else 'Nothing planned' end
$$;

create or replace function public.change_text(p_date date, b jsonb, a jsonb, p_note boolean)
returns text language sql stable security definer set search_path = public as $$
  select to_char(p_date, 'Dy FMDD Mon') || ': ' || case
    when public.cell_label(b) <> public.cell_label(a) then public.cell_label(b) || ' → ' || public.cell_label(a)
    else public.cell_label(a) || ' (' || coalesce(nullif(concat_ws(', ',
      case when b->'shift_template_id' is distinct from a->'shift_template_id' then 'shift type changed' end,
      case when b->'overtime_segments' is distinct from a->'overtime_segments' then 'overtime changed' end,
      case when b->'key_id' is distinct from a->'key_id' then 'key changed' end,
      case when b->'tag_ids' is distinct from a->'tag_ids' then 'tags changed' end,
      case when p_note then 'note changed' end), ''), 'changed') || ')' end
$$;

create or replace function public.dates_text(p date[])
returns text language sql immutable set search_path = public as $$
  select string_agg(to_char(d, 'Dy FMDD Mon'), ' and ' order by d) from unnest(p) d
$$;

create or replace function public.ws_today(p_ws uuid)
returns date language sql stable security definer set search_path = public as $$
  select (now() at time zone w.timezone)::date from public.workspaces w where w.id = p_ws
$$;

-- ───────────── Sending ─────────────
-- Tell the Edge Function there is something to send. Once per transaction; pg_net posts after commit.
create or replace function public.push_ping()
returns void language plpgsql volatile security definer set search_path = public, vault, extensions as $$
declare c public.push_config; v_secret text;
begin
  if current_setting('app.push_pinged', true) = '1' then return; end if;
  select * into c from public.push_config;
  if c.function_url is null or c.private_key_id is null then return; end if;
  select decrypted_secret into v_secret from vault.decrypted_secrets where id = c.call_secret_id;
  perform net.http_post(url := c.function_url, body := '{}'::jsonb,
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-push-secret', v_secret));
  perform set_config('app.push_pinged', '1', true);
exception when others then
  -- A desktop alert must never stop the change it is about.
  raise warning 'push_ping: %', sqlstate;
end $$;

-- One notification for one person. Never to whoever did it themselves, unless asked.
create or replace function public.notify_person(p_person uuid, p_kind text, p_title text, p_body text, p_href text,
  p_data jsonb default '{}'::jsonb, p_dedupe text default null, p_self boolean default false)
returns void language plpgsql volatile security definer set search_path = public as $$
declare v_id uuid;
begin
  if p_person is null or (not p_self and p_person = (public.me()).id) then return; end if;
  if not exists (select 1 from public.people where id = p_person and active) then return; end if;
  insert into public.notifications(person_id, kind, title, body, href, data, dedupe)
    values (p_person, p_kind, left(p_title, 200), left(p_body, 1000), p_href, coalesce(p_data, '{}'::jsonb), p_dedupe)
    on conflict (person_id, dedupe) where dedupe is not null do nothing
    returning id into v_id;
  if v_id is not null and exists (select 1 from public.push_subscriptions where person_id = p_person) then
    perform public.push_ping();
  end if;
end $$;

create or replace function public.people_with(p_ws uuid, p_perm text)
returns setof uuid language sql stable security definer set search_path = public as $$
  select p.id from public.people p join public.roles r on r.id = p.role_id
  where p.active and p.auth_user_id is not null and p.org_id = public.ws_org(p_ws)
    and (p.workspace_id is null or p.workspace_id = p_ws)
    and (p_perm = any(r.permissions) or '*' = any(r.permissions))
$$;

create or replace function public.notifications_read(p_ids uuid[] default null)
returns void language sql volatile security definer set search_path = public as $$
  update public.notifications set read_at = now()
  where person_id = (public.me()).id and read_at is null and (p_ids is null or id = any(p_ids))
$$;

-- ───────────── Publishing ─────────────
-- Draft against what is published now, for one week.
create or replace function public.week_diff(p_ws uuid, p_week date)
returns table(person_id uuid, date date, before jsonb, after jsonb, note_changed boolean)
language sql stable security definer set search_path = public as $$
  with old as (
    select pa.person_id, pa.date, pa.data from public.published_assignments pa
    join public.schedule_weeks w on w.id = pa.week_id where w.workspace_id = p_ws and w.week_start = p_week
  ), new as (
    select a.person_id, a.date, to_jsonb(a) as data,
      (select n.body from public.cell_notes n where n.person_id = a.person_id and n.date = a.date and n.visibility = 'public' and n.workspace_id = a.workspace_id) as note
    from public.assignments a join public.people p on p.id = a.person_id and p.org_id = public.ws_org(p_ws) where a.workspace_id = p_ws and a.date between p_week and p_week + 6
  )
  select coalesce(o.person_id, n.person_id), coalesce(o.date, n.date), public.cell_work(o.data), public.cell_work(n.data),
    nullif(o.data->>'public_note', '') is distinct from nullif(n.note, '')
  from old o full join new n on n.person_id = o.person_id and n.date = o.date
  where public.cell_work(o.data) is distinct from public.cell_work(n.data)
     or nullif(o.data->>'public_note', '') is distinct from nullif(n.note, '')
$$;

-- What the publish window shows before anyone is told.
create or replace function public.publish_preview(p_workspace uuid, p_week_start date)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare w public.schedule_weeks; v_today date := public.ws_today(p_workspace);
begin
  if not public.can('schedule.publish') or public.ws_org(p_workspace) is distinct from public.my_org() then
    raise exception 'Not allowed to publish';
  end if;
  select * into w from public.schedule_weeks where workspace_id = p_workspace and week_start = p_week_start;
  if coalesce(w.version, 0) = 0 then
    return jsonb_build_object('first', true, 'past', p_week_start + 6 < v_today, 'changes', '[]'::jsonb,
      'people', (select count(distinct a.person_id) from public.assignments a join public.people p on p.id = a.person_id
                 where a.workspace_id = p_workspace and a.date between p_week_start and p_week_start + 6 and p.active));
  end if;
  return jsonb_build_object('first', false, 'past', p_week_start + 6 < v_today, 'changes', coalesce((
    select jsonb_agg(jsonb_build_object('person_id', d.person_id, 'date', d.date,
      'text', public.change_text(d.date, d.before, d.after, d.note_changed), 'past', d.date < v_today) order by d.date)
    from public.week_diff(p_workspace, p_week_start) d), '[]'::jsonb));
end $$;

drop function public.publish_week(uuid, date);
create function public.publish_week(p_workspace uuid, p_week_start date, p_notify boolean default true)
returns int language plpgsql security definer set search_path = public as $$
declare w public.schedule_weeks; v int; v_me uuid := (public.me()).id; v_today date; r record; v_href text;
begin
  if not public.can('schedule.publish') or public.ws_org(p_workspace) is distinct from public.my_org() then
    raise exception 'Not allowed to publish';
  end if;
  if extract(isodow from p_week_start) <> 1 then raise exception 'A week starts on Monday'; end if;
  insert into public.schedule_weeks(workspace_id, week_start) values (p_workspace, p_week_start)
    on conflict (workspace_id, week_start) do nothing;
  update public.schedule_weeks set version = version + 1, status = 'published', has_unpublished_changes = false,
    published_at = now(), published_by = v_me
    where workspace_id = p_workspace and week_start = p_week_start returning * into w;
  v := w.version;

  -- Keep what changed before the old version is replaced.
  if v > 1 then
    insert into public.schedule_changes(week_id, version, person_id, date, before, after, note_changed, source, actor_id)
    select w.id, v, d.person_id, d.date, d.before, d.after, d.note_changed, 'publish', v_me
    from public.week_diff(p_workspace, p_week_start) d order by d.date;
  end if;

  delete from public.published_assignments where week_id = w.id;
  insert into public.published_assignments(week_id, version, person_id, date, data)
  select w.id, v, a.person_id, a.date,
    to_jsonb(a) - 'updated_by' - 'updated_at' || jsonb_build_object('public_note',
      (select body from public.cell_notes n where n.person_id = a.person_id and n.date = a.date and n.visibility = 'public' and n.workspace_id = a.workspace_id))
  from public.assignments a join public.people p on p.id = a.person_id and p.org_id = public.ws_org(p_workspace)
  where a.workspace_id = p_workspace and a.date between p_week_start and p_week_start + 6;
  perform public.score_week(p_workspace, p_week_start);
  insert into public.audit_log(org_id, actor_id, entity, entity_id, action, detail)
    values (public.my_org(), v_me, 'schedule_week', w.id::text, 'published', jsonb_build_object('version', v, 'notified', p_notify));

  -- First publish: everyone on it. An update: only the people whose own days changed, from today on.
  -- A notification problem must never stop the publish itself.
  if p_notify then begin
    v_today := public.ws_today(p_workspace);
    v_href := '/schedule?week=' || p_week_start;
    if v = 1 then
      if p_week_start + 6 >= v_today then
        for r in select pa.person_id, count(*) filter (where pa.data->>'kind' = 'shift') as shifts
                 from public.published_assignments pa where pa.week_id = w.id group by pa.person_id loop
          perform public.notify_person(r.person_id, 'schedule_published',
            'Your schedule for ' || to_char(p_week_start, 'FMDD Mon') || ' – ' || to_char(p_week_start + 6, 'FMDD Mon') || ' is out',
            r.shifts || case when r.shifts = 1 then ' shift' else ' shifts' end || ' this week.', v_href);
        end loop;
      end if;
    else
      for r in select c.person_id, count(*) as n,
                 (array_agg(public.change_text(c.date, c.before, c.after, c.note_changed) order by c.date))[1:3] as lines
               from public.schedule_changes c where c.week_id = w.id and c.version = v and c.source = 'publish' and c.date >= v_today
               group by c.person_id loop
        perform public.notify_person(r.person_id, 'schedule_changed',
          case when r.n = 1 then 'Your schedule changed' else r.n || ' of your days changed' end,
          array_to_string(r.lines, E'\n') || case when r.n > 3 then E'\nand ' || (r.n - 3) || ' more' else '' end,
          v_href || '&changes=1');
      end loop;
    end if;
  exception when others then raise warning 'publish_week notify: %', sqlstate;
  end; end if;
  return v;
end $$;

-- An approved swap edits the published week in place: keep that as a change too.
create or replace function public.published_changed()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if public.cell_work(old.data) is distinct from public.cell_work(new.data) then
    insert into public.schedule_changes(week_id, version, person_id, date, before, after, source, actor_id)
      values (new.week_id, new.version, new.person_id, new.date, public.cell_work(old.data), public.cell_work(new.data), 'swap', (public.me()).id);
  end if;
  return null;
end $$;
create trigger published_assignments_changed after update of data on public.published_assignments
  for each row execute function public.published_changed();

-- "Got it": this person has seen every change up to this one.
create or replace function public.schedule_ack(p_week uuid, p_upto bigint)
returns void language plpgsql volatile security definer set search_path = public as $$
declare v_me public.people := public.me(); v_max bigint;
begin
  if v_me.id is null or not exists (select 1 from public.schedule_weeks w where w.id = p_week and public.ws_org(w.workspace_id) = v_me.org_id) then
    raise exception 'Not allowed';
  end if;
  select max(id) into v_max from public.schedule_changes where week_id = p_week and id <= p_upto;
  if v_max is null then return; end if;
  insert into public.schedule_seen(week_id, person_id, last_change_id) values (p_week, v_me.id, v_max)
    on conflict (week_id, person_id) do update set last_change_id = excluded.last_change_id, seen_at = now()
    where schedule_seen.last_change_id < excluded.last_change_id;
end $$;

-- ───────────── Other things people are told about ─────────────
create or replace function public.swap_notify()
returns trigger language plpgsql security definer set search_path = public as $$
declare v_req text; v_par text; v_days text := public.dates_text(new.dates); r uuid; v_href text := '/schedule?tab=swaps';
begin
  begin
  if tg_op = 'UPDATE' and new.status is not distinct from old.status then return null; end if;
  select display_name into v_req from public.people where id = new.requester_id;
  select display_name into v_par from public.people where id = new.partner_id;
  if new.status = 'pending_partner' then
    perform public.notify_person(new.partner_id, 'swap', v_req || ' wants to swap with you', v_days, v_href,
      '{}'::jsonb, 'swap:' || new.requester_id || ':' || new.dates::text || ':' || current_date);
  elsif new.status = 'pending_approval' then
    perform public.notify_person(new.requester_id, 'swap', v_par || ' accepted your swap', v_days || '. Waiting for approval.', v_href);
    for r in select public.people_with(new.workspace_id, 'swaps.approve') loop
      if r not in (new.requester_id, new.partner_id) then
        perform public.notify_person(r, 'swap', v_req || ' and ' || v_par || ' want to swap', v_days || '. Waiting for your approval.', v_href);
      end if;
    end loop;
  elsif new.status = 'declined' then
    perform public.notify_person(new.requester_id, 'swap', v_par || ' declined your swap', v_days, v_href);
  elsif new.status in ('approved', 'rejected') then
    perform public.notify_person(new.requester_id, 'swap', 'Your swap with ' || v_par || ' was ' || new.status, concat_ws(E'\n', v_days, new.decision_note), v_href);
    perform public.notify_person(new.partner_id, 'swap', 'Your swap with ' || v_req || ' was ' || new.status, concat_ws(E'\n', v_days, new.decision_note), v_href);
  end if;
  exception when others then raise warning 'swap_notify: %', sqlstate;  -- never blocks the change itself
  end;
  return null;
end $$;
create trigger swap_requests_notify after insert or update of status on public.swap_requests
  for each row execute function public.swap_notify();

create or replace function public.correction_notify()
returns trigger language plpgsql security definer set search_path = public as $$
declare v_name text; r uuid; v_day text := to_char(new.date, 'Dy FMDD Mon');
begin
  begin
  if tg_op = 'UPDATE' and new.status is not distinct from old.status then return null; end if;
  if tg_op = 'INSERT' and new.status = 'pending' then
    select display_name into v_name from public.people where id = new.person_id;
    for r in select public.people_with(new.workspace_id, 'attendance.manage') loop
      if r <> new.person_id then
        perform public.notify_person(r, 'correction', v_name || ' asked for a time correction', concat_ws(E'\n', v_day, new.reason), '/team-status',
          '{}'::jsonb, 'correction:' || new.person_id || ':' || new.date || ':' || to_char(now(), 'YYYYMMDDHH24'));
      end if;
    end loop;
  elsif tg_op = 'UPDATE' and new.status in ('approved', 'rejected') then
    perform public.notify_person(new.person_id, 'correction', 'Your correction for ' || v_day || ' was ' || new.status, new.decision_note, '/team-status');
  end if;
  exception when others then raise warning 'correction_notify: %', sqlstate;  -- never blocks the change itself
  end;
  return null;
end $$;
create trigger attendance_corrections_notify after insert or update of status on public.attendance_corrections
  for each row execute function public.correction_notify();

-- Tasks someone gives you. Several within ten minutes become one notification. Recurring tasks are routine: no notification.
create or replace function public.task_notify()
returns trigger language plpgsql security definer set search_path = public as $$
declare n public.notifications; c int;
begin
  begin
  if new.assignee_id is null or new.status in ('done', 'cancelled') or new.assignee_id = (public.me()).id
     or (public.me()).id is null or new.date < public.ws_today(new.workspace_id) then return null; end if;
  if tg_op = 'INSERT' then
    if new.source = 'recurring' then return null; end if;
  elsif new.assignee_id is not distinct from old.assignee_id then return null;
  end if;
  select * into n from public.notifications where person_id = new.assignee_id and kind = 'task' and read_at is null
    and created_at > now() - interval '10 minutes' order by created_at desc limit 1 for update;
  if n.id is null then
    perform public.notify_person(new.assignee_id, 'task', 'New task: ' || new.title, 'For ' || to_char(new.date, 'Dy FMDD Mon'), '/tasks', '{"count": 1}'::jsonb);
  else
    c := coalesce((n.data->>'count')::int, 1) + 1;
    update public.notifications set title = c || ' new tasks', body = 'Latest: ' || left(new.title, 200), data = jsonb_build_object('count', c), pushed_at = null
      where id = n.id;
    if exists (select 1 from public.push_subscriptions where person_id = new.assignee_id) then perform public.push_ping(); end if;
  end if;
  exception when others then raise warning 'task_notify: %', sqlstate;  -- never blocks the change itself
  end;
  return null;
end $$;
create trigger tasks_notify after insert or update of assignee_id on public.tasks
  for each row execute function public.task_notify();

-- Hourly: the fixed day off window opening (once per person per month), and tidying up.
create or replace function public.notifications_tick()
returns void language plpgsql volatile security definer set search_path = public as $$
declare w record; m date; win record; r record;
begin
  for w in select ws.id, ws.timezone, s.weekday from public.workspaces ws join public.fixed_off_settings s on s.workspace_id = ws.id
           where s.enabled and s.days_per_month > 0 loop
    m := (date_trunc('month', now() at time zone w.timezone) + interval '1 month')::date;
    select * into win from public.fixed_off_window(w.id, m);
    if now() >= win.opens_at and now() < win.closes_at then
      for r in select p.id from public.people p where p.workspace_id = w.id and p.active and not p.off_rosters and p.team_id is not null
                 and not exists (select 1 from public.fixed_days_off f where f.person_id = p.id and f.month = m) loop
        perform public.notify_person(r.id, 'fixed_off',
          'Pick your ' || (array['Sunday','Monday','Tuesday','Wednesday','Thursday','Friday','Saturday'])[w.weekday + 1] || ' off for ' || to_char(m, 'FMMonth'),
          'Open until ' || to_char((win.closes_at at time zone w.timezone)::date - 1, 'Dy FMDD Mon') || '. Places are limited.',
          '/schedule?tab=fixed', '{}'::jsonb, 'fixed_off:' || to_char(m, 'YYYY-MM'));
      end loop;
    end if;
  end loop;
  delete from public.notifications where created_at < now() - interval '90 days';
end $$;
select cron.schedule('notifications-tick', '5 * * * *', 'select public.notifications_tick()');

-- ───────────── Desktop alerts ─────────────
create or replace function public.push_public_key()
returns text language sql stable security definer set search_path = public as $$
  select public_key from public.push_config where (public.me()).id is not null
$$;

-- Turn alerts on in this browser. The address must belong to a browser maker's push service,
-- so the sender can't be pointed at anything else.
create or replace function public.push_subscribe(p_endpoint text, p_p256dh text, p_auth text, p_welcome boolean default false)
returns void language plpgsql volatile security definer set search_path = public as $$
declare v_me uuid := (public.me()).id;
begin
  if v_me is null then raise exception 'Not signed in'; end if;
  if length(p_endpoint) > 1000 or p_endpoint !~ '^https://(fcm\.googleapis\.com|([a-z0-9-]+\.)*push\.services\.mozilla\.com|([a-z0-9-]+\.)*notify\.windows\.com|([a-z0-9-]+\.)*push\.apple\.com)/[^[:space:]]+$'
     or p_p256dh !~ '^[A-Za-z0-9_-]{80,100}$' or p_auth !~ '^[A-Za-z0-9_-]{16,40}$' then
    raise exception 'This browser''s notifications are not supported.';
  end if;
  -- A shared computer: the browser now belongs to whoever is signed in.
  insert into public.push_subscriptions(person_id, endpoint, p256dh, auth) values (v_me, p_endpoint, p_p256dh, p_auth)
    on conflict (endpoint) do update set person_id = excluded.person_id, p256dh = excluded.p256dh, auth = excluded.auth, created_at = now();
  delete from public.push_subscriptions where person_id = v_me and id not in (
    select id from public.push_subscriptions where person_id = v_me order by created_at desc, id limit 10);
  insert into public.user_settings(person_id, notifications_enabled, notifications_permission) values (v_me, true, 'granted')
    on conflict (person_id) do update set notifications_enabled = true, notifications_permission = 'granted', updated_at = now();
  if p_welcome then   -- shows them what one looks like
    perform public.notify_person(v_me, 'welcome', 'Desktop notifications are on', 'You''ll see schedule changes and requests here.', '/home', '{}'::jsonb, null, true);
  end if;
end $$;

create or replace function public.push_unsubscribe(p_endpoint text)
returns void language plpgsql volatile security definer set search_path = public as $$
declare v_me uuid := (public.me()).id;
begin
  delete from public.push_subscriptions where person_id = v_me and endpoint = p_endpoint;
  if not exists (select 1 from public.push_subscriptions where person_id = v_me) then
    update public.user_settings set notifications_enabled = false, updated_at = now() where person_id = v_me;
  end if;
end $$;

-- Edge Function only (service role).
create or replace function public.push_check(p_secret text)
returns boolean language sql stable security definer set search_path = public, vault, extensions as $$
  select coalesce((select digest(s.decrypted_secret, 'sha256') = digest(coalesce(p_secret, ''), 'sha256')
    from public.push_config c join vault.decrypted_secrets s on s.id = c.call_secret_id), false)
$$;

create or replace function public.push_store_keys(p_public text, p_private text)
returns boolean language plpgsql volatile security definer set search_path = public, vault as $$
declare c public.push_config;
begin
  select * into c from public.push_config for update;
  if c.private_key_id is not null then return false; end if;   -- never replace: every browser would have to sign up again
  update public.push_config set public_key = p_public,
    private_key_id = vault.create_secret(p_private, 'push:vapid-private', 'Signs desktop alerts');
  return true;
end $$;

create or replace function public.push_claim()
returns jsonb language plpgsql volatile security definer set search_path = public, vault as $$
declare v_items jsonb; v_keys jsonb;
begin
  select jsonb_build_object('public', c.public_key, 'private', s.decrypted_secret) into v_keys
    from public.push_config c join vault.decrypted_secrets s on s.id = c.private_key_id;
  with claimed as (
    update public.notifications n set pushed_at = now()
    where n.id in (select q.id from public.notifications q where q.pushed_at is null and q.read_at is null
                     and q.created_at > now() - interval '1 hour'
                     and exists (select 1 from public.push_subscriptions x join public.people p on p.id = x.person_id and p.active where x.person_id = q.person_id)
                   order by q.created_at limit 200 for update skip locked)
    returning n.*
  )
  select coalesce(jsonb_agg(jsonb_build_object('id', c.id, 'title', c.title, 'body', c.body, 'href', c.href,
      'endpoint', s.endpoint, 'p256dh', s.p256dh, 'auth', s.auth)), '[]'::jsonb) into v_items
    from claimed c join public.push_subscriptions s on s.person_id = c.person_id;
  return jsonb_build_object('keys', v_keys, 'items', v_items);
end $$;

create or replace function public.push_forget(p_endpoints text[])
returns void language sql volatile security definer set search_path = public as $$
  delete from public.push_subscriptions where endpoint = any(p_endpoints)
$$;

-- ───────────── Who may run what ─────────────
revoke execute on function
  public.fmt_time12(text), public.cell_work(jsonb), public.cell_label(jsonb), public.change_text(date, jsonb, jsonb, boolean),
  public.dates_text(date[]), public.ws_today(uuid), public.push_ping(), public.people_with(uuid, text),
  public.notify_person(uuid, text, text, text, text, jsonb, text, boolean), public.week_diff(uuid, date),
  public.published_changed(), public.swap_notify(), public.correction_notify(), public.task_notify(), public.notifications_tick(),
  public.push_check(text), public.push_store_keys(text, text), public.push_claim(), public.push_forget(text[]),
  public.notifications_read(uuid[]), public.publish_preview(uuid, date), public.publish_week(uuid, date, boolean),
  public.schedule_ack(uuid, bigint), public.push_public_key(), public.push_subscribe(text, text, text, boolean), public.push_unsubscribe(text)
  from public, anon, authenticated;
grant execute on function
  public.notifications_read(uuid[]), public.publish_preview(uuid, date), public.publish_week(uuid, date, boolean),
  public.schedule_ack(uuid, bigint), public.push_public_key(), public.push_subscribe(text, text, text, boolean), public.push_unsubscribe(text)
  to authenticated;
grant execute on function
  public.push_check(text), public.push_store_keys(text, text), public.push_claim(), public.push_forget(text[]) to service_role;
revoke all on public.schedule_changes, public.schedule_seen, public.notifications, public.push_subscriptions, public.push_config from anon, authenticated;
grant select on public.schedule_changes, public.schedule_seen, public.notifications to authenticated;
