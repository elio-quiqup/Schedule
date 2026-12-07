-- Attendance (Phase 3, slice 1)
-- Agents clock in/out and take breaks in Cadence. Times always come from the server.
-- Each clock-in is matched to the person's shift on the PUBLISHED schedule; the shift
-- decides the expected times, break allowance and onsite/remote (agents never choose).
-- All writes go through att_clock() (and, in slice 2, corrections and lead edits).

-- ── Rules (one row per workspace; every number editable in Settings) ──
create table if not exists public.attendance_settings (
  workspace_id uuid primary key references public.workspaces(id) on delete cascade,
  late_grace_min int not null default 5 check (late_grace_min >= 0),        -- clock-in this many minutes after start is still on time
  early_leave_grace_min int not null default 5 check (early_leave_grace_min >= 0),
  clock_in_early_min int not null default 120 check (clock_in_early_min >= 0), -- earliest clock-in before a shift that counts for it
  missed_out_after_min int not null default 240 check (missed_out_after_min >= 0), -- no clock-out this long after the end = missed
  break_grace_min int not null default 5 check (break_grace_min >= 0),
  allow_unscheduled boolean not null default true                          -- may people clock in with no shift that day?
);
insert into public.attendance_settings(workspace_id) select id from public.workspaces on conflict do nothing;

-- ── One row per person per shift date ──
create table if not exists public.attendance_days (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  person_id uuid not null references public.people(id) on delete cascade,
  date date not null,                      -- the shift's date (an overnight shift stays on its start date)
  clock_in timestamptz,
  clock_out timestamptz,
  shift jsonb,                             -- snapshot: {start, end, break_minutes, location, template_id} or null if unscheduled
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (person_id, date)
);
create index if not exists attendance_days_ws_date_idx on public.attendance_days(workspace_id, date);
create index if not exists attendance_days_open_idx on public.attendance_days(person_id) where clock_out is null;

create table if not exists public.attendance_breaks (
  id uuid primary key default gen_random_uuid(),
  day_id uuid not null references public.attendance_days(id) on delete cascade,
  started_at timestamptz not null,
  ended_at timestamptz,
  check (ended_at is null or ended_at >= started_at)
);
create unique index if not exists attendance_breaks_one_open_uq on public.attendance_breaks(day_id) where ended_at is null;

-- History of every action and change.
create table if not exists public.attendance_events (
  id uuid primary key default gen_random_uuid(),
  day_id uuid references public.attendance_days(id) on delete cascade,
  person_id uuid not null references public.people(id) on delete cascade,
  actor_id uuid references public.people(id) on delete set null,
  action text not null,                    -- clock_in, clock_out, break_start, break_end, edit, correction_*
  at timestamptz not null default now(),
  detail jsonb
);
create index if not exists attendance_events_day_idx on public.attendance_events(day_id, at);

-- Correction requests (UI in slice 2).
create table if not exists public.attendance_corrections (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  person_id uuid not null references public.people(id) on delete cascade,
  date date not null,
  want_clock_in timestamptz,
  want_clock_out timestamptz,
  reason text not null,
  status text not null default 'pending' check (status in ('pending','approved','rejected','cancelled')),
  created_at timestamptz not null default now(),
  decided_by uuid references public.people(id) on delete set null,
  decided_at timestamptz,
  decision_note text
);

-- ── Row rules: read your own, or everyone's with attendance.manage. Writes only via functions. ──
alter table public.attendance_settings enable row level security;
alter table public.attendance_days enable row level security;
alter table public.attendance_breaks enable row level security;
alter table public.attendance_events enable row level security;
alter table public.attendance_corrections enable row level security;

create policy as_read on public.attendance_settings for select using (public.ws_org(workspace_id) = public.my_org());
create policy as_write on public.attendance_settings for all
  using (public.ws_org(workspace_id) = public.my_org() and public.can('settings.manage'))
  with check (public.ws_org(workspace_id) = public.my_org() and public.can('settings.manage'));

create policy ad_read on public.attendance_days for select using (
  public.ws_org(workspace_id) = public.my_org() and (person_id = (public.me()).id or public.can('attendance.manage')));
create policy ab_read on public.attendance_breaks for select using (
  exists (select 1 from public.attendance_days d where d.id = day_id
    and public.ws_org(d.workspace_id) = public.my_org() and (d.person_id = (public.me()).id or public.can('attendance.manage'))));
create policy ae_read on public.attendance_events for select using (
  exists (select 1 from public.people p where p.id = person_id and p.org_id = public.my_org())
  and (person_id = (public.me()).id or public.can('attendance.manage')));
create policy ac_read on public.attendance_corrections for select using (
  public.ws_org(workspace_id) = public.my_org() and (person_id = (public.me()).id or public.can('attendance.manage')));

-- ── The shift a person has on a date, from the published schedule ──
-- Returns null when the week isn't published or the cell isn't a shift.
create or replace function public.att_shift(p_person uuid, p_date date)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare
  v_data jsonb; v_ws uuid; v_tz text; v_segs jsonb; v_break int; v_tpl public.shift_templates;
  v_start timestamptz; v_end timestamptz;
begin
  select pa.data, w.workspace_id into v_data, v_ws
  from public.published_assignments pa join public.schedule_weeks w on w.id = pa.week_id
  where pa.person_id = p_person and pa.date = p_date and pa.version = w.version
  limit 1;
  if v_data is null or v_data->>'kind' <> 'shift' then return null; end if;
  select timezone into v_tz from public.workspaces where id = v_ws;
  if v_data->>'shift_template_id' is not null then
    select * into v_tpl from public.shift_templates where id = (v_data->>'shift_template_id')::uuid;
  end if;
  v_segs := coalesce(nullif(v_data->'segments', 'null'::jsonb), to_jsonb(v_tpl.segments));
  if v_segs is null or jsonb_array_length(v_segs) = 0 then return null; end if;
  v_break := coalesce(v_tpl.break_minutes, 0);
  v_start := (p_date + (v_segs->0->>'start')::time) at time zone v_tz;
  v_end := (p_date + (v_segs->(jsonb_array_length(v_segs) - 1)->>'end')::time) at time zone v_tz;
  if v_end <= v_start then v_end := v_end + interval '1 day'; end if;
  return jsonb_build_object(
    'start', v_start, 'end', v_end, 'break_minutes', v_break,
    'location', coalesce(v_data->>'location', 'onsite'),
    'template_id', v_data->>'shift_template_id', 'segments', v_segs);
end $$;

-- ── Clock in / out / breaks for the signed-in person ──
-- p_action: 'in' | 'out' | 'break_start' | 'break_end'. Returns the day row as jsonb.
create or replace function public.att_clock(p_action text)
returns jsonb language plpgsql volatile security definer set search_path = public as $$
declare
  v_me public.people := public.me();
  v_set public.attendance_settings;
  v_tz text;
  v_now timestamptz := now();
  v_today date; v_date date;
  v_shift jsonb; v_prev jsonb;
  v_day public.attendance_days;
  v_brk public.attendance_breaks;
begin
  if v_me.id is null then raise exception 'Not signed in'; end if;
  if v_me.workspace_id is null then raise exception 'You are not in a workspace yet'; end if;
  select timezone into v_tz from public.workspaces where id = v_me.workspace_id;
  select * into v_set from public.attendance_settings where workspace_id = v_me.workspace_id;
  if v_set.workspace_id is null then
    insert into public.attendance_settings(workspace_id) values (v_me.workspace_id) returning * into v_set;
  end if;
  v_today := (v_now at time zone v_tz)::date;

  -- The open session, if any (lock it so double clicks can't race).
  select * into v_day from public.attendance_days
    where person_id = v_me.id and clock_in is not null and clock_out is null
    order by clock_in desc limit 1 for update;

  if p_action = 'in' then
    if v_day.id is not null then raise exception 'You are already clocked in'; end if;
    -- Yesterday's overnight shift still running? Otherwise today's.
    v_prev := public.att_shift(v_me.id, v_today - 1);
    if v_prev is not null and v_now < (v_prev->>'end')::timestamptz then
      v_date := v_today - 1; v_shift := v_prev;
    else
      v_date := v_today; v_shift := public.att_shift(v_me.id, v_today);
    end if;
    if v_shift is null and not v_set.allow_unscheduled then
      raise exception 'You have no shift on the published schedule today';
    end if;
    if v_shift is not null and v_now < (v_shift->>'start')::timestamptz - make_interval(mins => v_set.clock_in_early_min) then
      raise exception 'Too early: you can clock in from % before your shift', v_set.clock_in_early_min || ' min';
    end if;
    select * into v_day from public.attendance_days where person_id = v_me.id and date = v_date for update;
    if v_day.id is not null and v_day.clock_out is not null then
      raise exception 'You already clocked out for this shift. Ask for a correction if that was a mistake';
    end if;
    if v_day.id is null then
      insert into public.attendance_days(workspace_id, person_id, date, clock_in, shift)
        values (v_me.workspace_id, v_me.id, v_date, v_now, v_shift) returning * into v_day;
    else
      update public.attendance_days set clock_in = v_now, shift = coalesce(shift, v_shift), updated_at = v_now
        where id = v_day.id returning * into v_day;
    end if;
    insert into public.attendance_events(day_id, person_id, actor_id, action, at)
      values (v_day.id, v_me.id, v_me.id, 'clock_in', v_now);
    return to_jsonb(v_day);
  end if;

  if v_day.id is null then raise exception 'You are not clocked in'; end if;
  select * into v_brk from public.attendance_breaks where day_id = v_day.id and ended_at is null for update;

  if p_action = 'break_start' then
    if v_brk.id is not null then raise exception 'You are already on a break'; end if;
    insert into public.attendance_breaks(day_id, started_at) values (v_day.id, v_now);
  elsif p_action = 'break_end' then
    if v_brk.id is null then raise exception 'You are not on a break'; end if;
    update public.attendance_breaks set ended_at = v_now where id = v_brk.id;
  elsif p_action = 'out' then
    if v_brk.id is not null then
      update public.attendance_breaks set ended_at = v_now where id = v_brk.id;
      insert into public.attendance_events(day_id, person_id, actor_id, action, at, detail)
        values (v_day.id, v_me.id, v_me.id, 'break_end', v_now, '{"auto":true}');
    end if;
    update public.attendance_days set clock_out = v_now, updated_at = v_now where id = v_day.id returning * into v_day;
  else
    raise exception 'Unknown action %', p_action;
  end if;

  insert into public.attendance_events(day_id, person_id, actor_id, action, at)
    values (v_day.id, v_me.id, v_me.id, case p_action when 'out' then 'clock_out' else p_action end, v_now);
  return to_jsonb(v_day);
end $$;

revoke execute on function public.att_shift(uuid, date), public.att_clock(text) from public, anon;
revoke execute on function public.att_shift(uuid, date) from authenticated;
grant execute on function public.att_clock(text) to authenticated;

-- What the clock card needs for the signed-in person: the shift that applies now,
-- the day row (open session first), the open break and the rules.
create or replace function public.att_today()
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare
  v_me public.people := public.me();
  v_tz text; v_now timestamptz := now(); v_today date; v_date date;
  v_shift jsonb; v_prev jsonb; v_day public.attendance_days; v_brk public.attendance_breaks;
  v_set public.attendance_settings;
begin
  if v_me.id is null or v_me.workspace_id is null then return null; end if;
  select timezone into v_tz from public.workspaces where id = v_me.workspace_id;
  select * into v_set from public.attendance_settings where workspace_id = v_me.workspace_id;
  v_today := (v_now at time zone v_tz)::date;
  select * into v_day from public.attendance_days
    where person_id = v_me.id and clock_in is not null and clock_out is null order by clock_in desc limit 1;
  if v_day.id is not null then
    v_date := v_day.date; v_shift := coalesce(v_day.shift, public.att_shift(v_me.id, v_day.date));
  else
    v_prev := public.att_shift(v_me.id, v_today - 1);
    if v_prev is not null and v_now < (v_prev->>'end')::timestamptz then v_date := v_today - 1; v_shift := v_prev;
    else v_date := v_today; v_shift := public.att_shift(v_me.id, v_today); end if;
    select * into v_day from public.attendance_days where person_id = v_me.id and date = v_date;
  end if;
  if v_day.id is not null then
    select * into v_brk from public.attendance_breaks where day_id = v_day.id and ended_at is null;
  end if;
  return jsonb_build_object(
    'now', v_now, 'date', v_date, 'timezone', v_tz, 'shift', v_shift,
    'day', case when v_day.id is null then null else to_jsonb(v_day) end,
    'open_break', case when v_brk.id is null then null else to_jsonb(v_brk) end,
    'break_used_min', coalesce((select sum(extract(epoch from (coalesce(b.ended_at, v_now) - b.started_at)) / 60)
                                from public.attendance_breaks b where b.day_id = v_day.id), 0),
    'settings', to_jsonb(v_set));
end $$;
revoke execute on function public.att_today() from public, anon;
grant execute on function public.att_today() to authenticated;

-- New workspaces get default rules.
create or replace function public.att_default_settings() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  insert into public.attendance_settings(workspace_id) values (new.id) on conflict do nothing;
  return new;
end $$;
revoke execute on function public.att_default_settings() from public, anon, authenticated;
drop trigger if exists workspaces_att_settings on public.workspaces;
create trigger workspaces_att_settings after insert on public.workspaces
  for each row execute function public.att_default_settings();

alter publication supabase_realtime add table public.attendance_days, public.attendance_breaks;
