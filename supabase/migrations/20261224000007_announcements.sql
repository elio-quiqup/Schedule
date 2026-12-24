-- Announcements and requests, shown as a banner at the top of the app until they end.
--   announcement  something to read; each person presses "Got it"
--   overtime      agents accept or decline; accepting puts the hours on the schedule at once
--   half_day      agents accept or decline; accepting shows as pending until a lead confirms it is on Bayzat
-- announcement_people is the list of who it was sent to, fixed when it is sent, with what each one did.
-- People get a bell notification (and a desktop alert if they turned those on). Never an email.

create table public.announcements (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  kind text not null check (kind in ('announcement', 'overtime', 'half_day')),
  title text not null check (length(title) between 1 and 120),
  body text check (length(body) <= 1000),
  team_ids uuid[] not null default '{}',             -- empty = every team
  shift_template_ids uuid[] not null default '{}',   -- requests: empty = any shift
  date date,                                         -- requests: the day, and the hours (overtime worked, or time off)
  start_time text check (start_time ~ '^([01]\d|2[0-3]):[0-5]\d$'),
  end_time text check (end_time ~ '^([01]\d|2[0-3]):[0-5]\d$'),
  needed smallint check (needed between 1 and 200),
  leave_type_id uuid references public.leave_types(id) on delete set null,
  starts_at timestamptz not null default now(),
  ends_at timestamptz not null,
  told_at timestamptz,                               -- notifications sent
  stopped_at timestamptz,
  stopped_by uuid references public.people(id) on delete set null,
  created_by uuid references public.people(id) on delete set null,
  created_at timestamptz not null default now(),
  check (ends_at > starts_at),
  check (kind = 'announcement' or (date is not null and start_time is not null and end_time is not null and start_time <> end_time and needed is not null))
);
create index announcements_ws on public.announcements(workspace_id, ends_at desc);
create index announcements_untold on public.announcements(starts_at) where told_at is null;

create table public.announcement_people (
  announcement_id uuid not null references public.announcements(id) on delete cascade,
  person_id uuid not null references public.people(id) on delete cascade,
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  seen_at timestamptz,
  got_it_at timestamptz,
  answer text check (answer in ('accepted', 'declined')),
  answered_at timestamptz,
  status text check (status in ('pending', 'approved', 'rejected', 'removed')),  -- of an accepted request
  decided_by uuid references public.people(id) on delete set null,
  decided_at timestamptz,
  note text,
  bumped_at timestamptz,                             -- touched so open screens refresh (stopped, filled, reopened)
  primary key (announcement_id, person_id)
);
create index announcement_people_person on public.announcement_people(person_id);
create index announcement_people_ws on public.announcement_people(workspace_id);

-- Row rules. Senders read everything of their organization. Everyone else reads only their own row, once it has started
-- (that row drives the live updates); what it says comes from announcements_mine(). Writes only through functions.
create or replace function public.announcement_started(p_id uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.announcements a where a.id = p_id and a.starts_at <= now() and (a.stopped_at is null or a.stopped_at > a.starts_at))
$$;
alter table public.announcements enable row level security;
alter table public.announcement_people enable row level security;
create policy ann_read on public.announcements for select to authenticated using (
  (select public.can('announcements.send')) and public.ws_org(workspace_id) = (select public.my_org()));
create policy annp_read on public.announcement_people for select to authenticated using (
  (person_id = (select (public.me()).id) and public.announcement_started(announcement_id))
  or ((select public.can('announcements.send')) and public.ws_org(workspace_id) = (select public.my_org())));
revoke all on public.announcements, public.announcement_people from anon, authenticated;
grant select on public.announcements, public.announcement_people to authenticated;
alter publication supabase_realtime add table public.announcements, public.announcement_people;

-- Whoever can publish the schedule can send these.
update public.roles set permissions = array_append(permissions, 'announcements.send')
  where 'schedule.publish' = any(permissions) and not ('announcements.send' = any(permissions));

-- ───────────── Half-day leave on a schedule day ─────────────
-- {start, end, leave_type_id, status: pending | approved, request: the announcement, segments: the shift's own custom hours before}.
-- Pending: the shift's hours stay as they are. Approved: the hours off are taken out of the shift.
alter table public.assignments add column partial_leave jsonb;
alter table public.assignments add constraint assignments_partial_leave_check check (
  partial_leave is null or (kind = 'shift' and jsonb_typeof(partial_leave) = 'object'
    and coalesce(partial_leave->>'status', '') in ('pending', 'approved')
    and coalesce(partial_leave->>'start', '') ~ '^\d\d:\d\d$' and coalesce(partial_leave->>'end', '') ~ '^\d\d:\d\d$'));

create or replace function public.hhmm(t text) returns int language sql immutable set search_path = public as $$
  select split_part(t, ':', 1)::int * 60 + split_part(t, ':', 2)::int
$$;
-- The hours of a shift day, as saved on the day or from its shift.
create or replace function public.cell_segments(j jsonb)
returns jsonb language sql stable security definer set search_path = public as $$
  select case when j->>'kind' = 'shift' then coalesce(nullif(nullif(j->'segments', 'null'::jsonb), '[]'::jsonb),
    (select t.segments from public.shift_templates t where t.id = (j->>'shift_template_id')::uuid)) end
$$;
-- The same as minutes from the start of the day; what runs past midnight goes above 1440.
create or replace function public.seg_minutes(p jsonb)
returns table(s int, e int) language plpgsql immutable set search_path = public as $$
declare x jsonb; v_last int := 0;
begin
  for x in select * from jsonb_array_elements(coalesce(p, '[]'::jsonb)) loop
    s := public.hhmm(x->>'start'); e := public.hhmm(x->>'end');
    if s < v_last then s := s + 1440; end if;
    while e <= s loop e := e + 1440; end loop;
    v_last := e;
    return next;
  end loop;
end $$;
-- The shift without the hours off. null = those hours aren't inside one part of the shift, or are all of it.
create or replace function public.half_day_left(p_segs jsonb, p_start text, p_end text)
returns jsonb language plpgsql immutable set search_path = public as $$
declare r record; a int; b int; v_hit boolean := false; v jsonb := '[]'::jsonb;
begin
  for r in select * from public.seg_minutes(p_segs) loop
    a := public.hhmm(p_start); b := public.hhmm(p_end);
    if b <= a then b := b + 1440; end if;
    if a < r.s then a := a + 1440; b := b + 1440; end if;
    if a >= r.s and b <= r.e then
      v_hit := true;
      if a > r.s then v := v || jsonb_build_object('start', to_char(make_interval(mins => r.s % 1440), 'HH24:MI'), 'end', to_char(make_interval(mins => a % 1440), 'HH24:MI')); end if;
      if b < r.e then v := v || jsonb_build_object('start', to_char(make_interval(mins => b % 1440), 'HH24:MI'), 'end', to_char(make_interval(mins => r.e % 1440), 'HH24:MI')); end if;
    else
      v := v || jsonb_build_object('start', to_char(make_interval(mins => r.s % 1440), 'HH24:MI'), 'end', to_char(make_interval(mins => r.e % 1440), 'HH24:MI'));
    end if;
  end loop;
  return case when v_hit and jsonb_array_length(v) > 0 then v end;
end $$;

-- Changes, labels and swaps know about it. A pending one is not a change to the hours yet, so it isn't in the change history
-- (which everyone can read): if a lead turns it down, nothing is left behind.
create or replace function public.cell_work(j jsonb)
returns jsonb language sql immutable set search_path = public as $$
  select case
    when j is null then null
    when j->>'kind' = 'shift' then jsonb_build_object(
      'kind', 'shift', 'shift_template_id', j->'shift_template_id',
      'segments', nullif(nullif(j->'segments', 'null'::jsonb), '[]'::jsonb),
      'overtime_segments', nullif(nullif(j->'overtime_segments', 'null'::jsonb), '[]'::jsonb),
      'partial_leave', case when j->'partial_leave'->>'status' = 'approved' then (j->'partial_leave') - 'segments' - 'request' end,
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
                from jsonb_array_elements(coalesce(public.cell_segments(j), '[]'::jsonb)) s), 'Shift')
      || case when j->>'location' = 'remote' then ' (remote)' else '' end
      || case when j->'partial_leave'->>'status' = 'approved' then ' + half-day leave' else '' end
    when 'off' then 'Off'
    when 'sick' then 'Sick'
    when 'leave' then coalesce((select l.name from public.leave_types l where l.id = (j->>'leave_type_id')::uuid), 'Leave')
    when 'pending_leave' then 'Leave (waiting for approval)'
    else 'Nothing planned' end
$$;
create or replace function public.swap_work(j jsonb)
returns jsonb language sql immutable set search_path = public as $$
  select jsonb_build_object(
    'kind', j->'kind', 'shift_template_id', j->'shift_template_id', 'segments', j->'segments',
    'overtime_segments', j->'overtime_segments', 'partial_leave', nullif(j->'partial_leave', 'null'::jsonb), 'leave_type_id', j->'leave_type_id',
    'location', j->'location', 'key_id', j->'key_id', 'tag_ids', coalesce(j->'tag_ids', '[]'::jsonb))
$$;
do $$
declare src text;
begin
  -- A half day belongs to the person, so that day can't be swapped. (One added later makes the swap ask again.)
  src := pg_get_functiondef('public.swap_request(uuid, date[], text)'::regprocedure);
  src := replace(src, '    if public.swap_work(a) = public.swap_work(b) then',
    E'    if jsonb_typeof(a->''partial_leave'') = ''object'' or jsonb_typeof(b->''partial_leave'') = ''object'' then raise exception ''One of you has a half day of leave on %. Ask your lead to change it.'', to_char(d, ''Dy DD Mon''); end if;\n    if public.swap_work(a) = public.swap_work(b) then');
  if src not like '%half day of leave%' then raise exception 'swap_request patch did not apply'; end if;
  execute src;

  -- Approving a swap: locks in the same order as everything else (draft, week, published), and carries the new field.
  src := pg_get_functiondef('public.swap_decide(uuid, boolean, text)'::regprocedure);
  src := replace(src, '  for v_week in select distinct w.id, w.has_unpublished_changes',
    E'  perform 1 from public.assignments x where x.person_id in (sr.requester_id, sr.partner_id) and x.date = any(sr.dates) order by x.person_id, x.date for update;\n'
    || E'  perform 1 from public.schedule_weeks w where w.workspace_id = sr.workspace_id and w.week_start in (select y - (extract(isodow from y)::int - 1) from unnest(sr.dates) y) order by w.id for update;\n'
    || '  for v_week in select distinct w.id, w.has_unpublished_changes');
  src := replace(src, 'leave_type_id, location, key_id, tag_ids, updated_by, updated_at)', 'leave_type_id, location, key_id, tag_ids, partial_leave, updated_by, updated_at)');
  src := replace(src, E'''{}''),\n           v_me.id, now()', E'''{}''),\n           nullif(x.c->''partial_leave'', ''null''::jsonb), v_me.id, now()');
  src := replace(src, 'tag_ids = excluded.tag_ids,', 'tag_ids = excluded.tag_ids, partial_leave = excluded.partial_leave,');
  if src not like '%order by w.id for update%' or src not like '%partial_leave, updated_by%' or src not like '%x.c->''partial_leave''%' or src not like '%excluded.partial_leave%' then
    raise exception 'swap_decide patch did not apply'; end if;
  execute src;

  -- Preference points: a shift with a half day off is still the shift they asked for.
  src := pg_get_functiondef('public.week_outcomes(uuid, date, boolean)'::regprocedure);
  src := replace(src, 'nullif(x.c->''segments'',''null''::jsonb)',
    'nullif(case when x.c->''partial_leave''->>''status'' = ''approved'' then x.c->''partial_leave''->''segments'' else x.c->''segments'' end,''null''::jsonb)');
  if src not like '%x.c->''partial_leave''->''segments''%' then raise exception 'week_outcomes patch did not apply'; end if;
  execute src;

  -- Ending a recurring shift leaves days someone accepted a request on.
  src := pg_get_functiondef('public.recurring_end(uuid, date, boolean)'::regprocedure);
  src := replace(src, 'and a.segments is null', 'and a.segments is null and a.overtime_segments is null and a.partial_leave is null');
  if src not like '%a.partial_leave is null%' then raise exception 'recurring_end patch did not apply'; end if;
  execute src;
end $$;

-- What caused a change to the published schedule: a swap, or a request someone accepted.
alter table public.schedule_changes drop constraint schedule_changes_source_check;
alter table public.schedule_changes add constraint schedule_changes_source_check check (source in ('publish', 'swap', 'request'));
create or replace function public.published_changed()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if public.cell_work(old.data) is distinct from public.cell_work(new.data) then
    insert into public.schedule_changes(week_id, version, person_id, date, before, after, source, actor_id)
      values (new.week_id, new.version, new.person_id, new.date, public.cell_work(old.data), public.cell_work(new.data),
        case when current_setting('app.change_source', true) = 'request' then 'request' else 'swap' end, (public.me()).id);
  end if;
  return null;
end $$;

-- ───────────── Who fits ─────────────
-- Why this published day can't take the request. null = it can.
create or replace function public.request_blocker(p_cell jsonb, p_kind text, p_shifts uuid[], p_start text, p_end text)
returns text language plpgsql stable security definer set search_path = public as $$
declare v_segs jsonb := public.cell_segments(p_cell); a int := public.hhmm(p_start); b int := public.hhmm(p_end);
begin
  if p_cell is null or p_cell->>'kind' <> 'shift' or v_segs is null then return 'You have no shift that day.'; end if;
  if cardinality(p_shifts) > 0 and not coalesce((p_cell->>'shift_template_id')::uuid = any(p_shifts), false) then return 'This is for another shift.'; end if;
  if p_kind = 'overtime' then
    if jsonb_typeof(p_cell->'overtime_segments') = 'array' and jsonb_array_length(p_cell->'overtime_segments') > 0 then return 'You already have overtime that day.'; end if;
    if b <= a then b := b + 1440; end if;
    if exists (select 1 from public.seg_minutes(v_segs) r where (a < r.e and b > r.s) or (a + 1440 < r.e and b + 1440 > r.s)) then return 'You are already working during these hours.'; end if;
    if jsonb_typeof(p_cell->'partial_leave') = 'object' and exists (select 1 from public.seg_minutes(jsonb_build_array(p_cell->'partial_leave')) r where a < r.e and b > r.s) then return 'You are off during these hours.'; end if;
  else
    if jsonb_typeof(p_cell->'partial_leave') = 'object' then return 'You already have a half day of leave that day.'; end if;
    if public.half_day_left(v_segs, p_start, p_end) is null then return 'These hours are not part of your shift.'; end if;
  end if;
  return null;
end $$;

-- Everyone it goes to: active people on the rosters, except the sender. Requests: only people whose published day fits.
create or replace function public.announcement_audience(p_ws uuid, p_kind text, p_teams uuid[], p_shifts uuid[], p_date date, p_start text, p_end text)
returns setof uuid language sql stable security definer set search_path = public as $$
  select p.id from public.people p
  where p.workspace_id = p_ws and p.org_id = public.ws_org(p_ws) and p.active and not p.off_rosters and p.id is distinct from (public.me()).id
    and (cardinality(p_teams) = 0 or p.team_id = any(p_teams))
    and (p_kind = 'announcement' or public.request_blocker(public.swap_published_cell(p_ws, p.id, p_date), p_kind, p_shifts, p_start, p_end) is null)
$$;

-- For the form: who would get it, before sending.
create or replace function public.announcement_preview(p_ws uuid, p_kind text, p_teams uuid[], p_shifts uuid[], p_date date, p_start text, p_end text)
returns jsonb language plpgsql stable security definer set search_path = public as $$
begin
  if not public.can('announcements.send') or public.ws_org(p_ws) is distinct from public.my_org() then raise exception 'Not allowed'; end if;
  if p_kind <> 'announcement' and (p_date is null or coalesce(p_start, '') !~ '^\d\d:\d\d$' or coalesce(p_end, '') !~ '^\d\d:\d\d$' or p_start = p_end) then
    return jsonb_build_object('people', '[]'::jsonb, 'published', true);
  end if;
  return jsonb_build_object(
    'published', p_kind = 'announcement' or exists (select 1 from public.schedule_weeks w where w.workspace_id = p_ws and w.status = 'published' and p_date between w.week_start and w.week_start + 6),
    'people', coalesce((select jsonb_agg(a) from public.announcement_audience(p_ws, p_kind, coalesce(p_teams, '{}'), coalesce(p_shifts, '{}'), p_date, p_start, p_end) a), '[]'::jsonb));
end $$;

-- ───────────── Sending ─────────────
create or replace function public.announcement_tell(p_id uuid)
returns void language plpgsql volatile security definer set search_path = public as $$
declare a public.announcements; r uuid;
begin
  update public.announcements set told_at = now() where id = p_id and told_at is null returning * into a;
  if a.id is null then return; end if;
  for r in select person_id from public.announcement_people where announcement_id = a.id loop
    begin
      perform public.notify_person(r, a.kind, a.title, a.body, '/announcements', jsonb_build_object('announcement', a.id), 'announcement:' || a.id);
    exception when others then raise warning 'announcement_tell: %', sqlstate;   -- the others still get theirs
    end;
  end loop;
  update public.announcement_people set bumped_at = now() where announcement_id = a.id;
end $$;

create or replace function public.announcement_send(
  p_ws uuid, p_kind text, p_title text, p_body text, p_teams uuid[], p_shifts uuid[], p_date date, p_start text, p_end text,
  p_needed int, p_leave_type uuid, p_starts_at timestamptz, p_ends_at timestamptz
) returns uuid language plpgsql volatile security definer set search_path = public as $$
declare
  v_me public.people := public.me(); v_id uuid; v_tz text; v_title text := nullif(btrim(coalesce(p_title, '')), '');
  v_teams uuid[] := coalesce(p_teams, '{}'); v_shifts uuid[] := coalesce(p_shifts, '{}'); v_from timestamptz := greatest(coalesce(p_starts_at, now()), now()); n int;
begin
  if v_me.id is null or not public.can('announcements.send') or public.ws_org(p_ws) is distinct from v_me.org_id then raise exception 'Not allowed'; end if;
  if p_kind is null or p_kind not in ('announcement', 'overtime', 'half_day') then raise exception 'Pick what to send.'; end if;
  -- An accepted request changes the published schedule, so the sender must be able to publish it.
  if p_kind <> 'announcement' and not public.can('schedule.publish') then raise exception 'Not allowed'; end if;
  if p_ends_at is null or p_ends_at <= v_from then raise exception 'Pick an end time after it starts.'; end if;
  if p_ends_at > v_from + interval '31 days' then raise exception 'It can stay up for a month at most.'; end if;
  if exists (select 1 from unnest(v_teams) t where not exists (select 1 from public.teams tm where tm.id = t and tm.workspace_id = p_ws)) then raise exception 'Pick teams in this workspace.'; end if;
  select timezone into v_tz from public.workspaces where id = p_ws;
  if p_kind = 'announcement' then
    if v_title is null then raise exception 'Write the announcement first.'; end if;
  else
    if p_date is null or coalesce(p_start, '') !~ '^([01]\d|2[0-3]):[0-5]\d$' or coalesce(p_end, '') !~ '^([01]\d|2[0-3]):[0-5]\d$' or p_start = p_end then raise exception 'Pick the day and the hours.'; end if;
    if p_needed is null or p_needed not between 1 and 200 then raise exception 'Say how many people you need.'; end if;
    if (p_date + p_start::time) at time zone v_tz <= now() then raise exception 'These hours have already started.'; end if;
    if p_ends_at > (p_date + p_start::time) at time zone v_tz then raise exception 'It has to stop before the hours start, at %.', public.fmt_time12(p_start); end if;
    if exists (select 1 from unnest(v_shifts) s where not exists (select 1 from public.shift_templates t where t.id = s and t.workspace_id = p_ws)) then raise exception 'Pick shifts in this workspace.'; end if;
    if p_kind = 'half_day' and not exists (select 1 from public.leave_types l where l.id = p_leave_type and l.org_id = v_me.org_id and not l.archived and l.kind <> 'sick') then raise exception 'Pick a leave type.'; end if;
    v_title := case p_kind when 'overtime' then 'Overtime on ' else 'Half day off on ' end || to_char(p_date, 'Dy FMDD Mon') || ', ' || public.fmt_time12(p_start) || '–' || public.fmt_time12(p_end);
  end if;

  insert into public.announcements(workspace_id, kind, title, body, team_ids, shift_template_ids, date, start_time, end_time, needed, leave_type_id, starts_at, ends_at, created_by)
    values (p_ws, p_kind, v_title, nullif(btrim(coalesce(p_body, '')), ''), v_teams, case when p_kind = 'announcement' then '{}' else v_shifts end,
      case when p_kind <> 'announcement' then p_date end, case when p_kind <> 'announcement' then p_start end, case when p_kind <> 'announcement' then p_end end,
      case when p_kind <> 'announcement' then p_needed end, case when p_kind = 'half_day' then p_leave_type end, v_from, p_ends_at, v_me.id)
    returning id into v_id;
  insert into public.announcement_people(announcement_id, person_id, workspace_id)
    select v_id, a, p_ws from public.announcement_audience(p_ws, p_kind, v_teams, v_shifts, p_date, p_start, p_end) a;
  get diagnostics n = row_count;
  if n = 0 then
    raise exception '%', case when p_kind = 'announcement' then 'There is nobody in these teams to send it to.'
      else 'Nobody on the published schedule fits this. Check the day, the shifts and the hours, and that the week is published.' end;
  end if;
  insert into public.audit_log(org_id, actor_id, entity, entity_id, action, detail)
    values (v_me.org_id, v_me.id, 'announcement', v_id::text, 'sent', jsonb_build_object('kind', p_kind, 'title', v_title, 'people', n));
  if v_from <= now() then perform public.announcement_tell(v_id); end if;
  return v_id;
end $$;

create or replace function public.announcement_stop(p_id uuid)
returns void language plpgsql volatile security definer set search_path = public as $$
declare v_me public.people := public.me(); a public.announcements;
begin
  select * into a from public.announcements where id = p_id for update;
  if v_me.id is null or a.id is null or not public.can('announcements.send') or public.ws_org(a.workspace_id) is distinct from v_me.org_id then raise exception 'Not allowed'; end if;
  if a.stopped_at is not null or a.ends_at <= now() then return; end if;
  update public.announcements set stopped_at = now(), stopped_by = v_me.id, told_at = coalesce(told_at, now()) where id = p_id;
  update public.announcement_people set bumped_at = now() where announcement_id = p_id;
  insert into public.audit_log(org_id, actor_id, entity, entity_id, action, detail)
    values (v_me.org_id, v_me.id, 'announcement', p_id::text, 'stopped', jsonb_build_object('title', a.title));
end $$;

-- Ones set to start later: every minute.
create or replace function public.announcements_tick()
returns void language plpgsql volatile security definer set search_path = public as $$
declare r uuid;
begin
  for r in select id from public.announcements where told_at is null and stopped_at is null and starts_at <= now() and ends_at > now() loop
    perform public.announcement_tell(r);
  end loop;
end $$;
select cron.schedule('announcements-tick', '* * * * *', 'select public.announcements_tick()');

-- ───────────── What a person does with it ─────────────
create or replace function public.announcement_seen(p_ids uuid[])
returns void language sql volatile security definer set search_path = public as $$
  update public.announcement_people ap set seen_at = now()
  from public.announcements a
  where a.id = ap.announcement_id and ap.announcement_id = any(p_ids) and ap.person_id = (public.me()).id and ap.seen_at is null and public.announcement_started(a.id)
$$;
create or replace function public.announcement_got_it(p_id uuid)
returns void language sql volatile security definer set search_path = public as $$
  update public.announcement_people ap set got_it_at = now(), seen_at = coalesce(ap.seen_at, now())
  from public.announcements a
  where a.id = ap.announcement_id and ap.announcement_id = p_id and ap.person_id = (public.me()).id and ap.got_it_at is null
    and a.kind = 'announcement' and public.announcement_started(a.id)
$$;

-- Locks the day in the order every other writer uses: the draft, the week, then the published day.
create or replace function public.request_lock(a public.announcements, p_person uuid)
returns void language plpgsql volatile security definer set search_path = public as $$
declare v_week uuid;
begin
  perform 1 from public.assignments s where s.person_id = p_person and s.date = a.date for update;
  select id into v_week from public.schedule_weeks where workspace_id = a.workspace_id and week_start = a.date - (extract(isodow from a.date)::int - 1) for update;
  perform 1 from public.published_assignments pa where pa.week_id = v_week and pa.person_id = p_person and pa.date = a.date for update;
end $$;

-- One step on the person's day, on the published schedule and on the draft. Every change carries the request's id,
-- so undoing one never touches another. The week's "unpublished changes" mark stays as it was.
-- Returns whether the published day changed.
create or replace function public.request_apply(a public.announcements, p_person uuid, p_step text)
returns boolean language plpgsql volatile security definer set search_path = public as $$
declare
  w public.schedule_weeks; v_ot jsonb := jsonb_build_array(jsonb_build_object('start', a.start_time, 'end', a.end_time, 'request', a.id));
  d jsonb; x record; v_patch jsonb; pl jsonb; v_left jsonb; v_done boolean := false;
begin
  select * into w from public.schedule_weeks where workspace_id = a.workspace_id and week_start = a.date - (extract(isodow from a.date)::int - 1);
  for x in select 'published' as place, (select pa.data from public.published_assignments pa where pa.week_id = w.id and pa.person_id = p_person and pa.date = a.date) as cell
           union all select 'draft', (select to_jsonb(s) from public.assignments s where s.person_id = p_person and s.date = a.date and s.workspace_id = a.workspace_id) loop
    d := x.cell; v_patch := null;
    continue when d is null or d->>'kind' <> 'shift';
    pl := nullif(d->'partial_leave', 'null'::jsonb);
    if p_step = 'ot_add' then
      v_patch := jsonb_build_object('overtime_segments', v_ot);
    elsif p_step = 'ot_remove' then
      if d->'overtime_segments' @> jsonb_build_array(jsonb_build_object('request', a.id)) then
        v_patch := jsonb_build_object('overtime_segments', (select jsonb_agg(o) from jsonb_array_elements(d->'overtime_segments') o where o->>'request' is distinct from a.id::text));
      end if;
    elsif p_step = 'half_pending' then
      v_patch := jsonb_build_object('partial_leave', jsonb_build_object('start', a.start_time, 'end', a.end_time, 'leave_type_id', a.leave_type_id, 'status', 'pending', 'request', a.id, 'segments', d->'segments'));
    elsif pl->>'request' = a.id::text then
      if p_step = 'half_approve' and pl->>'status' = 'pending' then
        v_left := public.half_day_left(public.cell_segments(d), a.start_time, a.end_time);
        if v_left is not null then
          v_patch := jsonb_build_object('segments', v_left, 'partial_leave', pl || jsonb_build_object('status', 'approved', 'segments', d->'segments'));
        end if;
      elsif p_step = 'half_undo' then
        v_patch := jsonb_build_object('partial_leave', null);
        -- Give the hours back, unless a lead changed them since.
        if pl->>'status' = 'approved' and d->'segments' = public.half_day_left(public.cell_segments(d || jsonb_build_object('segments', pl->'segments')), a.start_time, a.end_time) then
          v_patch := v_patch || jsonb_build_object('segments', pl->'segments');
        end if;
      end if;
    end if;
    continue when v_patch is null;
    if x.place = 'published' then
      perform set_config('app.change_source', 'request', true);
      update public.published_assignments set data = data || v_patch where week_id = w.id and person_id = p_person and date = a.date;
      perform set_config('app.change_source', '', true);
      v_done := true;
    else
      update public.assignments set
        overtime_segments = case when v_patch ? 'overtime_segments' then nullif(v_patch->'overtime_segments', 'null'::jsonb) else overtime_segments end,
        partial_leave = case when v_patch ? 'partial_leave' then nullif(v_patch->'partial_leave', 'null'::jsonb) else partial_leave end,
        segments = case when v_patch ? 'segments' then nullif(v_patch->'segments', 'null'::jsonb) else segments end,
        updated_by = (public.me()).id, updated_at = now()
        where person_id = p_person and date = a.date and workspace_id = a.workspace_id;
    end if;
  end loop;
  update public.schedule_weeks set has_unpublished_changes = w.has_unpublished_changes where id = w.id;
  -- Already checked in: lateness and leaving early follow the new hours.
  if v_done and p_step in ('half_approve', 'half_undo') then
    update public.attendance_days set shift = coalesce(public.att_shift(p_person, a.date), shift), updated_at = now()
      where person_id = p_person and date = a.date and shift is not null;
  end if;
  return v_done;
end $$;

create or replace function public.announcement_answer(p_id uuid, p_accept boolean)
returns text language plpgsql volatile security definer set search_path = public as $$
declare v_me public.people := public.me(); a public.announcements; r public.announcement_people; v_why text; n int;
begin
  select * into a from public.announcements where id = p_id for update;   -- one answer at a time, so places can't be overfilled
  select * into r from public.announcement_people where announcement_id = p_id and person_id = v_me.id for update;
  if v_me.id is null or a.id is null or r.person_id is null or a.kind = 'announcement' or p_accept is null then raise exception 'Not allowed'; end if;
  if a.starts_at > now() or a.ends_at <= now() or a.stopped_at is not null then raise exception 'This request has ended.'; end if;
  if r.status in ('pending', 'approved') then raise exception 'You already accepted this. Ask your lead if you need to change it.'; end if;
  if r.status is not null then raise exception 'Your lead already decided on this one.'; end if;

  if not p_accept then
    update public.announcement_people set answer = 'declined', answered_at = now(), seen_at = coalesce(seen_at, now()) where announcement_id = p_id and person_id = v_me.id;
    return 'declined';
  end if;

  select count(*) into n from public.announcement_people where announcement_id = p_id and status in ('pending', 'approved');
  if n >= a.needed then raise exception 'Someone was faster: all places are taken.'; end if;
  perform public.request_lock(a, v_me.id);
  v_why := public.request_blocker(public.swap_published_cell(a.workspace_id, v_me.id, a.date), a.kind, a.shift_template_ids, a.start_time, a.end_time);
  if v_why is not null then raise exception '%', v_why; end if;
  -- The draft too: otherwise the next publish would lose this, or clash with it.
  if public.request_blocker((select to_jsonb(s) from public.assignments s where s.person_id = v_me.id and s.date = a.date and s.workspace_id = a.workspace_id),
       a.kind, a.shift_template_ids, a.start_time, a.end_time) is not null then
    raise exception 'Your lead is changing that day on the schedule. Ask them about it.';
  end if;

  if not public.request_apply(a, v_me.id, case a.kind when 'overtime' then 'ot_add' else 'half_pending' end) then raise exception 'You have no shift that day.'; end if;
  update public.announcement_people set answer = 'accepted', answered_at = now(), seen_at = coalesce(seen_at, now()),
    status = case a.kind when 'overtime' then 'approved' else 'pending' end where announcement_id = p_id and person_id = v_me.id;
  if n + 1 >= a.needed then update public.announcement_people set bumped_at = now() where announcement_id = p_id; end if;
  begin
    perform public.notify_person(a.created_by, a.kind,
      v_me.display_name || case a.kind when 'overtime' then ' accepted your overtime request' else ' wants the half day' end,
      a.title || case a.kind when 'half_day' then E'\nCheck it is on Bayzat, then confirm it.' else '' end, '/announcements');
  exception when others then raise warning 'announcement_answer notify: %', sqlstate;
  end;
  return case a.kind when 'overtime' then 'approved' else 'pending' end;
end $$;

-- A lead confirms a half day (it is on Bayzat), turns it down, or takes someone off again.
-- Returns whether the schedule changed: false means someone had already changed that day by hand.
create or replace function public.announcement_decide(p_id uuid, p_person uuid, p_approve boolean, p_note text default null)
returns boolean language plpgsql volatile security definer set search_path = public as $$
declare v_me public.people := public.me(); a public.announcements; r public.announcement_people; v_cell jsonb; v_draft jsonb; v_done boolean; v_new text; v_note text := nullif(btrim(coalesce(p_note, '')), '');
begin
  select * into a from public.announcements where id = p_id for update;
  select * into r from public.announcement_people where announcement_id = p_id and person_id = p_person for update;
  if v_me.id is null or r.person_id is null or a.kind = 'announcement' or p_approve is null or public.ws_org(a.workspace_id) is distinct from v_me.org_id
     or not public.can(case a.kind when 'half_day' then 'leave.approve' else 'announcements.send' end) or not public.can('schedule.publish') then raise exception 'Not allowed'; end if;
  if p_person = v_me.id then raise exception 'Someone else has to decide on yours.'; end if;
  if r.status is null or r.status not in ('pending', 'approved') then raise exception 'This was already decided.'; end if;
  if length(v_note) > 500 then raise exception 'The note is too long.'; end if;

  perform public.request_lock(a, p_person);
  if p_approve then
    if r.status <> 'pending' then raise exception 'This was already decided.'; end if;
    v_cell := public.swap_published_cell(a.workspace_id, p_person, a.date);
    select to_jsonb(s) into v_draft from public.assignments s where s.person_id = p_person and s.date = a.date and s.workspace_id = a.workspace_id;
    if v_cell->'partial_leave'->>'request' is distinct from a.id::text or v_draft->'partial_leave'->>'request' is distinct from a.id::text
       or public.half_day_left(public.cell_segments(v_cell), a.start_time, a.end_time) is null
       or public.half_day_left(public.cell_segments(v_draft), a.start_time, a.end_time) is null then
      raise exception 'That day changed on the schedule since they accepted. Turn it down here, or set the day by hand.';
    end if;
    v_done := public.request_apply(a, p_person, 'half_approve');
    if not v_done then raise exception 'That day changed on the schedule since they accepted. Turn it down here, or set the day by hand.'; end if;
    v_new := 'approved';
  else
    v_done := public.request_apply(a, p_person, case a.kind when 'overtime' then 'ot_remove' else 'half_undo' end);
    v_new := case r.status when 'pending' then 'rejected' else 'removed' end;
  end if;
  update public.announcement_people set status = v_new, decided_by = v_me.id, decided_at = now(), note = v_note where announcement_id = p_id and person_id = p_person;
  update public.announcement_people set bumped_at = now() where announcement_id = p_id and person_id <> p_person;   -- a place may be free again
  insert into public.audit_log(org_id, actor_id, entity, entity_id, action, detail)
    values (v_me.org_id, v_me.id, 'announcement', p_id::text, v_new, jsonb_build_object('person', p_person, 'title', a.title));
  begin
    perform public.notify_person(p_person, a.kind,
      case v_new when 'approved' then 'Your half day is confirmed' when 'rejected' then 'Your half day was not approved'
        else case a.kind when 'overtime' then 'Your overtime was removed' else 'Your half day was removed' end end,
      concat_ws(E'\n', a.title, v_note), '/announcements');
  exception when others then raise warning 'announcement_decide notify: %', sqlstate;
  end;
  return v_done;
end $$;

-- People belong to a workspace and a team of their own organization.
create or replace function public.people_same_org()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if (new.workspace_id is not null and public.ws_org(new.workspace_id) is distinct from new.org_id)
     or (new.team_id is not null and public.team_org(new.team_id) is distinct from new.org_id) then
    raise exception 'That workspace or team belongs to another organization.';
  end if;
  return new;
end $$;
create trigger people_same_org before insert or update of org_id, workspace_id, team_id on public.people
  for each row execute function public.people_same_org();

-- ───────────── Reading ─────────────
-- Mine: what is up now and the last 30 days. next_at = when the next one starts, so the page knows when to look again.
create or replace function public.announcements_mine()
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare v_me public.people := public.me();
begin
  if v_me.id is null then return jsonb_build_object('items', '[]'::jsonb, 'next_at', null); end if;
  return jsonb_build_object(
    'next_at', (select min(a.starts_at) from public.announcements a join public.announcement_people ap on ap.announcement_id = a.id
                where ap.person_id = v_me.id and a.starts_at > now() and a.stopped_at is null),
    'items', coalesce((select jsonb_agg(jsonb_build_object(
        'id', a.id, 'kind', a.kind, 'title', a.title, 'body', a.body, 'date', a.date, 'start_time', a.start_time, 'end_time', a.end_time,
        'starts_at', a.starts_at, 'ends_at', least(a.ends_at, coalesce(a.stopped_at, a.ends_at)), 'by', (select p.display_name from public.people p where p.id = a.created_by),
        'leave_type', (select l.name from public.leave_types l where l.id = a.leave_type_id),
        'full', a.kind <> 'announcement' and (select count(*) from public.announcement_people x where x.announcement_id = a.id and x.status in ('pending', 'approved')) >= a.needed,
        'seen_at', ap.seen_at, 'got_it_at', ap.got_it_at, 'answer', ap.answer, 'status', ap.status, 'note', ap.note) order by a.starts_at desc)
      from public.announcement_people ap join public.announcements a on a.id = ap.announcement_id
      where ap.person_id = v_me.id and public.announcement_started(a.id) and a.ends_at > now() - interval '30 days'), '[]'::jsonb));
end $$;

-- For senders: everything of the last 60 days, with each person.
create or replace function public.announcements_board(p_ws uuid)
returns jsonb language plpgsql stable security definer set search_path = public as $$
begin
  if not public.can('announcements.send') or public.ws_org(p_ws) is distinct from public.my_org() then raise exception 'Not allowed'; end if;
  return coalesce((select jsonb_agg(to_jsonb(a) || jsonb_build_object(
      'by', (select p.display_name from public.people p where p.id = a.created_by),
      'people', (select coalesce(jsonb_agg(jsonb_build_object('person_id', ap.person_id, 'name', p.display_name, 'color', p.color, 'team_id', p.team_id, 'login', p.auth_user_id is not null,
          'seen_at', ap.seen_at, 'got_it_at', ap.got_it_at, 'answer', ap.answer, 'answered_at', ap.answered_at, 'status', ap.status, 'note', ap.note) order by p.display_name), '[]'::jsonb)
        from public.announcement_people ap join public.people p on p.id = ap.person_id where ap.announcement_id = a.id)) order by a.starts_at desc)
    from public.announcements a where a.workspace_id = p_ws and a.ends_at > now() - interval '60 days'), '[]'::jsonb);
end $$;

-- ───────────── Who may call what ─────────────
do $$
declare f regprocedure;
begin
  for f in select p.oid::regprocedure from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname in (
      'hhmm', 'cell_segments', 'seg_minutes', 'half_day_left', 'request_blocker', 'announcement_audience', 'announcement_tell', 'announcements_tick', 'request_apply', 'request_lock', 'announcement_started', 'people_same_org', 'swap_work', 'published_changed',
      'announcement_preview', 'announcement_send', 'announcement_stop', 'announcement_seen', 'announcement_got_it', 'announcement_answer', 'announcement_decide', 'announcements_mine', 'announcements_board') loop
    execute format('revoke all on function %s from public, anon, authenticated', f);
  end loop;
  for f in select p.oid::regprocedure from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname in (
      'announcement_started', 'announcement_preview', 'announcement_send', 'announcement_stop', 'announcement_seen', 'announcement_got_it', 'announcement_answer', 'announcement_decide', 'announcements_mine', 'announcements_board') loop
    execute format('grant execute on function %s to authenticated', f);
  end loop;
end $$;
