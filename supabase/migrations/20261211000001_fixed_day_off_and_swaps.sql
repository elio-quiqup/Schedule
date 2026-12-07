-- Fixed day off, per-team rules, shift swaps.
-- Weekday convention: 0 = Sunday … 6 = Saturday. Weeks start on Monday.
-- A fixed day off belongs to the month its date falls in (a month has 4 or 5 of them).

-- ───────────── Settings ─────────────
alter table public.preference_settings alter column lookback_weeks set default 4;
update public.preference_settings set lookback_weeks = 4 where lookback_weeks = 2;
alter table public.preference_settings add column if not exists remote_warning boolean not null default false;

create table if not exists public.fixed_off_settings (
  workspace_id uuid primary key references public.workspaces(id) on delete cascade,
  enabled boolean not null default true,
  days_per_month int not null default 1 check (days_per_month between 0 and 5),
  weekday smallint not null default 0 check (weekday between 0 and 6),
  opens_days_before int not null default 7 check (opens_days_before between 0 and 60),
  closes_days_before int not null default 2 check (closes_days_before between 0 and 60),
  default_cap int not null default 3 check (default_cap >= 0),
  no_repeat_months int not null default 1 check (no_repeat_months between 0 and 12)
);
alter table public.fixed_off_settings enable row level security;
create policy fos_read on public.fixed_off_settings for select using (public.ws_org(workspace_id) = public.my_org());
create policy fos_write on public.fixed_off_settings for all
  using (public.ws_org(workspace_id) = public.my_org() and public.can('settings.manage'))
  with check (public.ws_org(workspace_id) = public.my_org() and public.can('settings.manage'));
insert into public.fixed_off_settings(workspace_id) select id from public.workspaces on conflict do nothing;

-- Per-team rules. Null = use the workspace default / allow any day.
create table if not exists public.team_rules (
  team_id uuid primary key references public.teams(id) on delete cascade,
  fixed_off_cap int check (fixed_off_cap >= 0),
  dayoff_weekdays smallint[] check (dayoff_weekdays <@ array[0,1,2,3,4,5,6]::smallint[])
);
alter table public.team_rules enable row level security;
create policy tr_read on public.team_rules for select using (public.team_org(team_id) = public.my_org());
create policy tr_write on public.team_rules for all
  using (public.team_org(team_id) = public.my_org() and public.can('settings.manage'))
  with check (public.team_org(team_id) = public.my_org() and public.can('settings.manage'));
-- CS: at most 3 people on the same fixed day off.
insert into public.team_rules(team_id, fixed_off_cap)
  select t.id, 3 from public.teams t where t.name = 'CS' and not t.archived
  on conflict (team_id) do update set fixed_off_cap = 3;

-- ───────────── Fixed days off ─────────────
create table if not exists public.fixed_days_off (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  person_id uuid not null references public.people(id) on delete cascade,
  team_id uuid references public.teams(id) on delete set null,
  month date not null check (extract(day from month) = 1),
  date date not null,
  source text not null default 'agent' check (source in ('agent','lead','auto')),
  created_by uuid references public.people(id) on delete set null,
  created_at timestamptz not null default now(),
  unique (person_id, date),
  check (date_trunc('month', date)::date = month)
);
create index if not exists fixed_days_off_team_date on public.fixed_days_off(team_id, date);
create index if not exists fixed_days_off_ws_month on public.fixed_days_off(workspace_id, month);
alter table public.fixed_days_off enable row level security;
-- Read: your own, or planners in the org. Writes only through the functions below.
create policy fdo_read on public.fixed_days_off for select using (
  person_id = (public.me()).id
  or (public.can('schedule.edit') and public.ws_org(workspace_id) = public.my_org())
);
alter publication supabase_realtime add table public.fixed_days_off;

-- Window: opens N days before the month at 00:00, closes at the end of the day M days before it.
create or replace function public.fixed_off_window(p_ws uuid, p_month date)
returns table(opens_at timestamptz, closes_at timestamptz)
language sql stable security definer set search_path = public as $$
  select
    ((date_trunc('month', p_month)::date - coalesce(s.opens_days_before, 7))::timestamp) at time zone w.timezone,
    ((date_trunc('month', p_month)::date - coalesce(s.closes_days_before, 2) + 1)::timestamp) at time zone w.timezone
  from public.workspaces w
  left join public.fixed_off_settings s on s.workspace_id = w.id
  where w.id = p_ws
$$;

create or replace function public.fixed_off_cap(p_ws uuid, p_team uuid)
returns int language sql stable security definer set search_path = public as $$
  select coalesce((select fixed_off_cap from public.team_rules where team_id = p_team),
                  (select default_cap from public.fixed_off_settings where workspace_id = p_ws), 3)
$$;

-- 1st … 5th of that weekday in the month.
create or replace function public.month_position(p_date date)
returns int language sql immutable set search_path = public as $$ select ((extract(day from p_date)::int - 1) / 7) + 1 $$;

-- Did this person have a fixed day off in the same position in the previous N months?
create or replace function public.fixed_off_repeat(p_person uuid, p_date date, p_months int)
returns boolean language sql stable security definer set search_path = public as $$
  select coalesce(p_months, 0) > 0 and exists (
    select 1 from public.fixed_days_off f
    where f.person_id = p_person
      and f.month >= (date_trunc('month', p_date) - make_interval(months => p_months))::date
      and f.month < date_trunc('month', p_date)::date
      and public.month_position(f.date) = public.month_position(p_date))
$$;

-- Does the person's weekly preference already ask for that weekday as their regular day off?
create or replace function public.fixed_off_clash(p_person uuid, p_date date)
returns boolean language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from public.preferences f
    where f.person_id = p_person
      and f.week_start = p_date - (extract(isodow from p_date)::int - 1)
      and extract(dow from p_date)::smallint in (f.dayoff_p1, f.dayoff_p2))
$$;

-- What an agent sees in the Fixed day off tab, for one month.
create or replace function public.fixed_off_status(p_month date)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare
  v_me public.people := public.me();
  s public.fixed_off_settings;
  v_month date := date_trunc('month', p_month)::date;
  v_win record; v_cap int; v_dates jsonb; v_mine jsonb; d date;
begin
  if v_me.id is null then raise exception 'Not signed in'; end if;
  select * into s from public.fixed_off_settings where workspace_id = v_me.workspace_id;
  if s.workspace_id is null then
    s.enabled := true; s.days_per_month := 1; s.weekday := 0; s.default_cap := 3; s.no_repeat_months := 1;
    s.opens_days_before := 7; s.closes_days_before := 2;
  end if;
  select * into v_win from public.fixed_off_window(v_me.workspace_id, v_month);
  v_cap := public.fixed_off_cap(v_me.workspace_id, v_me.team_id);

  v_dates := '[]'::jsonb;
  d := v_month + ((s.weekday - extract(dow from v_month)::int + 7) % 7);
  while d < (v_month + interval '1 month')::date loop
    v_dates := v_dates || jsonb_build_object(
      'date', d,
      'position', public.month_position(d),
      'taken', (select count(*) from public.fixed_days_off f where f.team_id = v_me.team_id and f.date = d),
      'cap', v_cap,
      'repeat_blocked', public.fixed_off_repeat(v_me.id, d, s.no_repeat_months),
      'clash', public.fixed_off_clash(v_me.id, d));
    d := d + 7;
  end loop;

  select coalesce(jsonb_agg(jsonb_build_object('id', f.id, 'date', f.date, 'source', f.source) order by f.date), '[]'::jsonb)
    into v_mine from public.fixed_days_off f where f.person_id = v_me.id and f.month = v_month;

  return jsonb_build_object(
    'month', v_month, 'enabled', s.enabled, 'weekday', s.weekday, 'days_per_month', s.days_per_month,
    'no_repeat_months', s.no_repeat_months, 'team_id', v_me.team_id, 'cap', v_cap,
    'opens_at', v_win.opens_at, 'closes_at', v_win.closes_at,
    'is_open', now() >= v_win.opens_at and now() < v_win.closes_at,
    'dates', v_dates, 'mine', v_mine);
end $$;

-- An agent picks (or changes to) a date. p_replace = the id of their own row to move.
-- Two locks, always in the same order (person, then team+date), so two people
-- submitting at the same moment are counted one after the other.
create or replace function public.fixed_off_submit(p_date date, p_replace uuid default null)
returns uuid language plpgsql volatile security definer set search_path = public as $$
declare
  v_me public.people := public.me();
  s public.fixed_off_settings;
  v_month date := date_trunc('month', p_date)::date;
  v_win record; v_cap int; v_taken int; v_mine int; v_old public.fixed_days_off; v_id uuid;
begin
  if v_me.id is null then raise exception 'Not signed in'; end if;
  if v_me.team_id is null then raise exception 'You are not in a team yet. Ask your team lead.'; end if;
  select * into s from public.fixed_off_settings where workspace_id = v_me.workspace_id;
  if s.workspace_id is null or not s.enabled then raise exception 'Fixed days off are turned off.'; end if;

  perform pg_advisory_xact_lock(hashtext('fixed_off:person:' || v_me.id));
  perform pg_advisory_xact_lock(hashtext('fixed_off:team:' || v_me.team_id || ':' || p_date));

  if extract(dow from p_date)::int <> s.weekday then raise exception 'That day is not the fixed day off weekday.'; end if;
  select * into v_win from public.fixed_off_window(v_me.workspace_id, v_month);
  if not (now() >= v_win.opens_at and now() < v_win.closes_at) then
    raise exception 'Submissions for this month are closed.';
  end if;

  if p_replace is not null then
    select * into v_old from public.fixed_days_off where id = p_replace and person_id = v_me.id;
    if v_old.id is null then raise exception 'That day off is not yours.'; end if;
    if v_old.source <> 'agent' then raise exception 'Your team lead set this day off. Ask them to change it.'; end if;
    if v_old.month <> v_month then raise exception 'You can only move a day off within the same month.'; end if;
    if v_old.date = p_date then return v_old.id; end if;
  end if;

  if exists (select 1 from public.fixed_days_off where person_id = v_me.id and date = p_date) then
    raise exception 'You already have that day off.';
  end if;

  select count(*) into v_mine from public.fixed_days_off
    where person_id = v_me.id and month = v_month and id is distinct from p_replace;
  if v_mine >= s.days_per_month then
    raise exception 'You already have your fixed day off this month. Change it instead.';
  end if;

  v_cap := public.fixed_off_cap(v_me.workspace_id, v_me.team_id);
  select count(*) into v_taken from public.fixed_days_off where team_id = v_me.team_id and date = p_date;
  if v_taken >= v_cap then raise exception 'That week is full. Pick a week that still has space.'; end if;

  if public.fixed_off_repeat(v_me.id, p_date, s.no_repeat_months) then
    raise exception 'You had the same week of the month recently. Pick a different week.';
  end if;
  if public.fixed_off_clash(v_me.id, p_date) then
    raise exception 'Your preferred day off that week is the same day. Change your preference first.';
  end if;

  if p_replace is not null then delete from public.fixed_days_off where id = p_replace; end if;
  insert into public.fixed_days_off(workspace_id, person_id, team_id, month, date, source, created_by)
    values (v_me.workspace_id, v_me.id, v_me.team_id, v_month, p_date, 'agent', v_me.id)
    returning id into v_id;
  return v_id;
end $$;

-- Cancel: the agent while the window is open (their own pick), or a planner any time.
create or replace function public.fixed_off_cancel(p_id uuid)
returns void language plpgsql volatile security definer set search_path = public as $$
declare v_me public.people := public.me(); f public.fixed_days_off; v_win record;
begin
  select * into f from public.fixed_days_off where id = p_id;
  if f.id is null then raise exception 'Not found'; end if;
  if public.can('schedule.edit') and public.ws_org(f.workspace_id) = public.my_org() then
    delete from public.fixed_days_off where id = p_id;
    insert into public.audit_log(org_id, actor_id, entity, entity_id, action, detail)
      values (public.my_org(), v_me.id, 'fixed_day_off', f.person_id::text, 'removed', jsonb_build_object('date', f.date));
    return;
  end if;
  if f.person_id <> v_me.id then raise exception 'Not allowed'; end if;
  if f.source <> 'agent' then raise exception 'Your team lead set this day off. Ask them to change it.'; end if;
  select * into v_win from public.fixed_off_window(f.workspace_id, f.month);
  if not (now() >= v_win.opens_at and now() < v_win.closes_at) then
    raise exception 'Submissions for this month are closed.';
  end if;
  delete from public.fixed_days_off where id = p_id;
end $$;

-- A planner places or moves someone. No window; cap, repeat, clash and the monthly
-- limit only produce warnings (the lead has the final say).
create or replace function public.fixed_off_set(p_person uuid, p_date date, p_replace uuid default null, p_source text default 'lead')
returns jsonb language plpgsql volatile security definer set search_path = public as $$
declare
  v_me public.people := public.me();
  p public.people; s public.fixed_off_settings;
  v_month date := date_trunc('month', p_date)::date;
  v_cap int; v_taken int; v_mine int; v_id uuid; v_warn text[] := '{}';
begin
  select * into p from public.people where id = p_person;
  if p.id is null or not public.can('schedule.edit') or p.org_id <> public.my_org() then raise exception 'Not allowed'; end if;
  if p.team_id is null then raise exception '% is not in a team.', p.display_name; end if;
  select * into s from public.fixed_off_settings where workspace_id = p.workspace_id;
  if s.workspace_id is null then raise exception 'Fixed days off are not set up.'; end if;
  if extract(dow from p_date)::int <> s.weekday then raise exception 'That day is not the fixed day off weekday.'; end if;

  perform pg_advisory_xact_lock(hashtext('fixed_off:person:' || p.id));
  perform pg_advisory_xact_lock(hashtext('fixed_off:team:' || p.team_id || ':' || p_date));

  if p_replace is not null and not exists (select 1 from public.fixed_days_off where id = p_replace and person_id = p.id) then
    raise exception 'That day off does not belong to %.', p.display_name;
  end if;
  if exists (select 1 from public.fixed_days_off where person_id = p.id and date = p_date and id is distinct from p_replace) then
    return jsonb_build_object('id', (select id from public.fixed_days_off where person_id = p.id and date = p_date), 'warnings', '{}'::text[]);
  end if;

  v_cap := public.fixed_off_cap(p.workspace_id, p.team_id);
  select count(*) into v_taken from public.fixed_days_off where team_id = p.team_id and date = p_date and id is distinct from p_replace;
  if v_taken >= v_cap then v_warn := v_warn || format('Over the cap: %s of %s already off that day.', v_taken, v_cap); end if;
  select count(*) into v_mine from public.fixed_days_off where person_id = p.id and month = v_month and id is distinct from p_replace;
  if v_mine >= s.days_per_month then v_warn := v_warn || format('%s already has %s fixed day(s) off this month.', p.display_name, v_mine); end if;
  if public.fixed_off_repeat(p.id, p_date, s.no_repeat_months) then v_warn := v_warn || 'Same week of the month as recently.'::text; end if;
  if public.fixed_off_clash(p.id, p_date) then v_warn := v_warn || 'Their preferred day off that week is the same day.'::text; end if;

  if p_replace is not null then delete from public.fixed_days_off where id = p_replace; end if;
  insert into public.fixed_days_off(workspace_id, person_id, team_id, month, date, source, created_by)
    values (p.workspace_id, p.id, p.team_id, v_month, p_date, case when p_source = 'auto' then 'auto' else 'lead' end, v_me.id)
    returning id into v_id;
  insert into public.audit_log(org_id, actor_id, entity, entity_id, action, detail)
    values (public.my_org(), v_me.id, 'fixed_day_off', p.id::text, 'set', jsonb_build_object('date', p_date, 'warnings', v_warn));
  return jsonb_build_object('id', v_id, 'warnings', v_warn);
end $$;

-- ───────────── Preferences: team day-off choices + no clash with the fixed day ─────────────
create or replace function public.check_preference_dayoff()
returns trigger language plpgsql security definer set search_path = public as $$
declare v_allowed smallint[]; v_fixed int; v_has_fixed boolean;
begin
  if tg_op = 'UPDATE' and new.dayoff_p1 is not distinct from old.dayoff_p1 and new.dayoff_p2 is not distinct from old.dayoff_p2 then
    return new;
  end if;
  select r.dayoff_weekdays into v_allowed from public.people p join public.team_rules r on r.team_id = p.team_id where p.id = new.person_id;
  if v_allowed is not null and ((new.dayoff_p1 is not null and not new.dayoff_p1 = any(v_allowed))
                             or (new.dayoff_p2 is not null and not new.dayoff_p2 = any(v_allowed))) then
    raise exception 'That day off is not one your team can choose.';
  end if;
  select s.weekday into v_fixed from public.people p join public.fixed_off_settings s on s.workspace_id = p.workspace_id where p.id = new.person_id;
  select exists (select 1 from public.fixed_days_off f where f.person_id = new.person_id and f.date between new.week_start and new.week_start + 6)
    into v_has_fixed;
  if v_has_fixed and v_fixed is not null and v_fixed in (new.dayoff_p1, new.dayoff_p2) then
    raise exception 'You already have your fixed day off on that day this week. Pick another day.';
  end if;
  return new;
end $$;
drop trigger if exists preferences_dayoff_check on public.preferences;
create trigger preferences_dayoff_check before insert or update on public.preferences
  for each row execute function public.check_preference_dayoff();

-- ───────────── Look-back default ─────────────
create or replace function public.agent_scores(p_ws uuid, p_before date)
returns table(person_id uuid, score numeric, weeks_counted int)
language sql stable security definer set search_path = public as $$
  select p.id,
         coalesce(sum(r.points) filter (where r.counted), 0),
         count(r.*) filter (where r.counted)::int
  from public.people p
  left join public.preference_results r on r.person_id = p.id
    and r.week_start < p_before
    and r.week_start >= p_before - 7 * coalesce((select lookback_weeks from public.preference_settings where workspace_id = p_ws), 4)
  where p.workspace_id = p_ws and p.active
    and (public.can('schedule.edit') and public.ws_org(p_ws) = public.my_org() or p.id = (public.me()).id)
  group by p.id
$$;

-- ───────────── Swaps ─────────────
create table if not exists public.swap_requests (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  team_id uuid references public.teams(id) on delete set null,
  requester_id uuid not null references public.people(id) on delete cascade,
  partner_id uuid not null references public.people(id) on delete cascade,
  dates date[] not null check (cardinality(dates) between 1 and 2),
  before jsonb not null,   -- { "<date>": { "<person>": published cell, … } }
  after jsonb,             -- same shape, written on approval
  note text,
  status text not null default 'pending_partner'
    check (status in ('pending_partner','pending_approval','approved','declined','rejected','cancelled')),
  partner_responded_at timestamptz,
  decided_by uuid references public.people(id) on delete set null,
  decided_at timestamptz,
  decision_note text,
  created_at timestamptz not null default now(),
  check (requester_id <> partner_id)
);
create index if not exists swap_requests_ws_status on public.swap_requests(workspace_id, status);
alter table public.swap_requests enable row level security;
create policy sw_read on public.swap_requests for select using (
  requester_id = (public.me()).id or partner_id = (public.me()).id
  or ((public.can('swaps.approve') or public.can('schedule.edit')) and public.ws_org(workspace_id) = public.my_org())
);
alter publication supabase_realtime add table public.swap_requests;

-- The fields that move in a swap. Notes, ids and person stay put.
create or replace function public.swap_work(j jsonb)
returns jsonb language sql immutable set search_path = public as $$
  select jsonb_build_object(
    'kind', j->'kind', 'shift_template_id', j->'shift_template_id', 'segments', j->'segments',
    'overtime_segments', j->'overtime_segments', 'leave_type_id', j->'leave_type_id',
    'location', j->'location', 'key_id', j->'key_id', 'tag_ids', coalesce(j->'tag_ids', '[]'::jsonb))
$$;

create or replace function public.swap_published_cell(p_ws uuid, p_person uuid, p_date date)
returns jsonb language sql stable security definer set search_path = public as $$
  select pa.data from public.published_assignments pa join public.schedule_weeks w on w.id = pa.week_id
  where w.workspace_id = p_ws and w.status = 'published' and pa.person_id = p_person and pa.date = p_date
$$;

-- For scoring: if a cell is still what an approved swap made it, score what it was before.
-- Walks back through chained swaps, newest first.
create or replace function public.swap_score_cell(p_person uuid, p_date date, p_cell jsonb)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare r record; c jsonb := p_cell;
begin
  for r in
    select sr.before, sr.after from public.swap_requests sr
    where sr.status = 'approved' and p_date = any(sr.dates) and p_person in (sr.requester_id, sr.partner_id)
    order by sr.decided_at desc
  loop
    if public.swap_work(c) = public.swap_work(r.after -> p_date::text -> p_person::text) then
      c := c || public.swap_work(r.before -> p_date::text -> p_person::text);
    end if;
  end loop;
  return c;
end $$;

create or replace function public.swap_request(p_partner uuid, p_dates date[], p_note text default null)
returns uuid language plpgsql volatile security definer set search_path = public as $$
declare
  v_me public.people := public.me(); p public.people; v_today date; d date; a jsonb; b jsonb;
  v_before jsonb := '{}'::jsonb; v_id uuid; v_dates date[];
begin
  if v_me.id is null then raise exception 'Not signed in'; end if;
  select * into p from public.people where id = p_partner;
  if p.id is null or not p.active or p.workspace_id is distinct from v_me.workspace_id then raise exception 'Pick someone in your team.'; end if;
  if v_me.team_id is null or p.team_id is distinct from v_me.team_id then raise exception 'You can only swap with someone in your team.'; end if;
  if p.id = v_me.id then raise exception 'Pick someone else.'; end if;
  select array_agg(distinct x order by x) into v_dates from unnest(p_dates) x;
  if coalesce(cardinality(v_dates), 0) not between 1 and 2 then raise exception 'Pick one or two days.'; end if;
  select (now() at time zone w.timezone)::date into v_today from public.workspaces w where w.id = v_me.workspace_id;

  perform pg_advisory_xact_lock(hashtext('swap:person:' || least(v_me.id, p.id)));
  perform pg_advisory_xact_lock(hashtext('swap:person:' || greatest(v_me.id, p.id)));

  foreach d in array v_dates loop
    if d <= v_today then raise exception 'You can only swap days from tomorrow on.'; end if;
    a := public.swap_published_cell(v_me.workspace_id, v_me.id, d);
    b := public.swap_published_cell(v_me.workspace_id, p.id, d);
    if a is null or b is null then raise exception 'Both of you need a published day on %.', to_char(d, 'Dy DD Mon'); end if;
    if public.swap_work(a) = public.swap_work(b) then raise exception 'You both have the same on %.', to_char(d, 'Dy DD Mon'); end if;
    v_before := v_before || jsonb_build_object(d::text, jsonb_build_object(v_me.id::text, a, p.id::text, b));
  end loop;

  if exists (select 1 from public.swap_requests sr
             where sr.status in ('pending_partner','pending_approval') and sr.dates && v_dates
               and (sr.requester_id in (v_me.id, p.id) or sr.partner_id in (v_me.id, p.id))) then
    raise exception 'There is already an open swap for one of these days.';
  end if;

  insert into public.swap_requests(workspace_id, team_id, requester_id, partner_id, dates, before, note)
    values (v_me.workspace_id, v_me.team_id, v_me.id, p.id, v_dates, v_before, nullif(trim(p_note), ''))
    returning id into v_id;
  return v_id;
end $$;

create or replace function public.swap_respond(p_id uuid, p_accept boolean)
returns void language plpgsql volatile security definer set search_path = public as $$
declare v_me public.people := public.me(); sr public.swap_requests;
begin
  select * into sr from public.swap_requests where id = p_id for update;
  if sr.id is null or sr.partner_id <> v_me.id then raise exception 'Not allowed'; end if;
  if sr.status <> 'pending_partner' then raise exception 'This request was already answered.'; end if;
  update public.swap_requests set status = case when p_accept then 'pending_approval' else 'declined' end,
    partner_responded_at = now() where id = p_id;
end $$;

create or replace function public.swap_cancel(p_id uuid)
returns void language plpgsql volatile security definer set search_path = public as $$
declare v_me public.people := public.me(); sr public.swap_requests;
begin
  select * into sr from public.swap_requests where id = p_id for update;
  if sr.id is null or sr.requester_id <> v_me.id then raise exception 'Not allowed'; end if;
  if sr.status not in ('pending_partner','pending_approval') then raise exception 'This request is already closed.'; end if;
  update public.swap_requests set status = 'cancelled' where id = p_id;
end $$;

-- Team lead / manager decides. Approving exchanges the two people's cells on each date
-- in the published week and in the draft, keeps "unpublished changes" as it was,
-- and moves a fixed day off with the day when only one of them had it.
create or replace function public.swap_decide(p_id uuid, p_approve boolean, p_note text default null)
returns void language plpgsql volatile security definer set search_path = public as $$
declare
  v_me public.people := public.me(); sr public.swap_requests; d date; wk date;
  a jsonb; b jsonb; a0 jsonb; b0 jsonb; v_after jsonb := '{}'::jsonb;
  v_flags jsonb := '{}'::jsonb; v_week record; fa uuid; fb uuid;
begin
  select * into sr from public.swap_requests where id = p_id for update;
  if sr.id is null or not public.can('swaps.approve') or public.ws_org(sr.workspace_id) <> public.my_org() then
    raise exception 'Not allowed';
  end if;
  if sr.status <> 'pending_approval' then raise exception 'This request is not waiting for approval.'; end if;

  if not p_approve then
    update public.swap_requests set status = 'rejected', decided_by = v_me.id, decided_at = now(),
      decision_note = nullif(trim(p_note), '') where id = p_id;
    return;
  end if;

  -- Remember each week's "unpublished changes" flag so the swap does not set it.
  for v_week in select distinct w.id, w.has_unpublished_changes from public.schedule_weeks w, unnest(sr.dates) x
                where w.workspace_id = sr.workspace_id and w.week_start = x - (extract(isodow from x)::int - 1) loop
    v_flags := v_flags || jsonb_build_object(v_week.id::text, v_week.has_unpublished_changes);
  end loop;

  foreach d in array sr.dates loop
    a0 := public.swap_published_cell(sr.workspace_id, sr.requester_id, d);
    b0 := public.swap_published_cell(sr.workspace_id, sr.partner_id, d);
    if a0 is null or b0 is null
       or public.swap_work(a0) <> public.swap_work(sr.before -> d::text -> sr.requester_id::text)
       or public.swap_work(b0) <> public.swap_work(sr.before -> d::text -> sr.partner_id::text) then
      raise exception 'The schedule for % changed since this was requested. Reject it and ask them to request again.', to_char(d, 'Dy DD Mon');
    end if;
    a := a0 || public.swap_work(b0);
    b := b0 || public.swap_work(a0);
    wk := d - (extract(isodow from d)::int - 1);

    update public.published_assignments pa set data = case pa.person_id when sr.requester_id then a else b end
      from public.schedule_weeks w
      where w.id = pa.week_id and w.workspace_id = sr.workspace_id and w.week_start = wk
        and pa.date = d and pa.person_id in (sr.requester_id, sr.partner_id);

    -- Draft: write the swapped cells so the draft matches what was published.
    -- Clear the key first so the two rows never hold the same key at once.
    update public.assignments set key_id = null where person_id in (sr.requester_id, sr.partner_id) and date = d;
    insert into public.assignments(workspace_id, person_id, date, kind, shift_template_id, segments, overtime_segments,
                                   leave_type_id, location, key_id, tag_ids, updated_by, updated_at)
    select sr.workspace_id, x.pid, d, x.c->>'kind', nullif(x.c->>'shift_template_id','')::uuid,
           nullif(x.c->'segments', 'null'::jsonb), nullif(x.c->'overtime_segments', 'null'::jsonb),
           nullif(x.c->>'leave_type_id','')::uuid, coalesce(x.c->>'location', 'onsite'), nullif(x.c->>'key_id','')::uuid,
           coalesce((select array_agg(t::uuid) from jsonb_array_elements_text(coalesce(x.c->'tag_ids','[]'::jsonb)) t), '{}'),
           v_me.id, now()
    from (values (sr.requester_id, a), (sr.partner_id, b)) x(pid, c)
    on conflict (person_id, date) do update set
      kind = excluded.kind, shift_template_id = excluded.shift_template_id, segments = excluded.segments,
      overtime_segments = excluded.overtime_segments, leave_type_id = excluded.leave_type_id,
      location = excluded.location, key_id = excluded.key_id, tag_ids = excluded.tag_ids,
      updated_by = excluded.updated_by, updated_at = excluded.updated_at;

    -- A fixed day off goes with the day when only one of them had it.
    select id into fa from public.fixed_days_off where person_id = sr.requester_id and date = d;
    select id into fb from public.fixed_days_off where person_id = sr.partner_id and date = d;
    if fa is not null and fb is null then
      update public.fixed_days_off set person_id = sr.partner_id where id = fa;
    elsif fb is not null and fa is null then
      update public.fixed_days_off set person_id = sr.requester_id where id = fb;
    end if;

    v_after := v_after || jsonb_build_object(d::text, jsonb_build_object(sr.requester_id::text, a, sr.partner_id::text, b));
  end loop;

  update public.schedule_weeks w set has_unpublished_changes = (v_flags ->> w.id::text)::boolean
    where v_flags ? w.id::text;

  update public.swap_requests set status = 'approved', after = v_after, decided_by = v_me.id, decided_at = now(),
    decision_note = nullif(trim(p_note), '') where id = p_id;
  insert into public.audit_log(org_id, actor_id, entity, entity_id, action, detail)
    values (public.my_org(), v_me.id, 'swap_request', sr.id::text, 'approved',
            jsonb_build_object('requester', sr.requester_id, 'partner', sr.partner_id, 'dates', sr.dates));
end $$;

-- ───────────── Scoring ignores approved swaps ─────────────
-- Same logic as before; the only change is that each cell goes through swap_score_cell,
-- which returns the cell unchanged when no approved swap touched it.
create or replace function public.week_outcomes(p_ws uuid, p_week date, p_published boolean)
returns table(person_id uuid, shift_outcome text, dayoff_outcome text, worked_days int, counted boolean, points numeric)
language plpgsql volatile security definer set search_path = public as $$
#variable_conflict use_column
declare
  s record; pr record;
  sw numeric; dw numeric;
  n1 int; n2 int; nother int; k1 text; k2 text; has1 boolean; has2 boolean;
  so text; dso text; sp numeric; dp numeric;
begin
  select coalesce(x.shift_weight, 70) as shift_weight, coalesce(x.p1_miss_points, 2) as p1m, coalesce(x.p2_miss_points, 1) as p2m,
         coalesce(x.granted_relief_points, 1) as rel, coalesce(x.min_working_days, 3) as minw
    into s from (select 1) d left join public.preference_settings x on x.workspace_id = p_ws;
  sw := s.shift_weight / 100.0; dw := 1 - sw;

  for pr in
    select f.* from public.preferences f join public.people p on p.id = f.person_id
    where p.workspace_id = p_ws and f.week_start = p_week
  loop
    create temp table if not exists _wk(d date, kind text, tpl uuid, custom boolean) on commit drop;
    truncate _wk;
    if p_published then
      insert into _wk
        select x.d, x.c->>'kind', nullif(x.c->>'shift_template_id','')::uuid,
               coalesce(jsonb_array_length(nullif(x.c->'segments','null'::jsonb)), 0) > 0
        from (select pa.date as d, public.swap_score_cell(pr.person_id, pa.date, pa.data) as c
              from public.published_assignments pa join public.schedule_weeks w on w.id = pa.week_id
              where w.workspace_id = p_ws and w.week_start = p_week and pa.person_id = pr.person_id) x;
    else
      insert into _wk
        select x.d, x.c->>'kind', nullif(x.c->>'shift_template_id','')::uuid,
               coalesce(jsonb_array_length(nullif(x.c->'segments','null'::jsonb)), 0) > 0
        from (select a.date as d, public.swap_score_cell(pr.person_id, a.date, to_jsonb(a)) as c
              from public.assignments a where a.person_id = pr.person_id and a.date between p_week and p_week + 6) x;
    end if;

    select count(*) filter (where kind = 'shift'),
           count(*) filter (where kind = 'shift' and tpl = pr.shift_p1 and not custom),
           count(*) filter (where kind = 'shift' and tpl = pr.shift_p2 and not custom)
      into worked_days, n1, n2 from _wk;
    nother := worked_days - n1 - n2;

    if pr.shift_p1 is null then so := 'none';
    elsif worked_days = 0 then so := case when p_published then 'none' else 'unset' end;
    elsif n1 >= greatest(n2, nother) then so := 'p1';
    elsif pr.shift_p2 is not null and n2 >= nother then so := 'p2';
    else so := 'missed';
    end if;

    if pr.dayoff_p1 is null then dso := 'none';
    else
      select kind into k1 from _wk where d = p_week + ((pr.dayoff_p1 + 6) % 7);
      has1 := found;
      k2 := null; has2 := false;
      if pr.dayoff_p2 is not null then
        select kind into k2 from _wk where d = p_week + ((pr.dayoff_p2 + 6) % 7);
        has2 := found;
      end if;
      if (has1 and k1 <> 'shift') or (not has1 and p_published) then dso := 'p1';
      elsif pr.dayoff_p2 is not null and ((has2 and k2 <> 'shift') or (not has2 and p_published)) then dso := 'p2';
      elsif not has1 then dso := 'unset';
      else dso := 'missed';
      end if;
    end if;

    sp := case so when 'p1' then -s.rel when 'p2' then s.p1m
                  when 'missed' then s.p1m + case when pr.shift_p2 is not null then s.p2m else 0 end else 0 end;
    dp := case dso when 'p1' then -s.rel when 'p2' then s.p1m
                   when 'missed' then s.p1m + case when pr.dayoff_p2 is not null then s.p2m else 0 end else 0 end;

    person_id := pr.person_id; shift_outcome := so; dayoff_outcome := dso;
    counted := worked_days >= s.minw;
    points := round(sw * sp + dw * dp, 2);
    return next;
  end loop;
end $$;

-- ───────────── Permission: approve swaps ─────────────
update public.roles set permissions = array_append(permissions, 'swaps.approve')
  where name in ('Team lead', 'Manager', 'Admin') and not ('swaps.approve' = any(permissions)) and not ('*' = any(permissions));

-- ───────────── Execute rights ─────────────
revoke execute on function public.fixed_off_window(uuid, date), public.fixed_off_cap(uuid, uuid),
  public.fixed_off_repeat(uuid, date, int), public.fixed_off_clash(uuid, date), public.fixed_off_status(date),
  public.fixed_off_submit(date, uuid), public.fixed_off_cancel(uuid), public.fixed_off_set(uuid, date, uuid, text),
  public.check_preference_dayoff(), public.swap_published_cell(uuid, uuid, date), public.swap_score_cell(uuid, date, jsonb),
  public.swap_request(uuid, date[], text), public.swap_respond(uuid, boolean), public.swap_cancel(uuid),
  public.swap_decide(uuid, boolean, text), public.week_outcomes(uuid, date, boolean), public.agent_scores(uuid, date)
  from public, anon;
revoke execute on function public.fixed_off_cap(uuid, uuid), public.fixed_off_repeat(uuid, date, int),
  public.fixed_off_clash(uuid, date), public.check_preference_dayoff(), public.swap_published_cell(uuid, uuid, date),
  public.swap_score_cell(uuid, date, jsonb), public.week_outcomes(uuid, date, boolean) from authenticated;
grant execute on function public.fixed_off_window(uuid, date), public.fixed_off_status(date),
  public.fixed_off_submit(date, uuid), public.fixed_off_cancel(uuid), public.fixed_off_set(uuid, date, uuid, text),
  public.swap_request(uuid, date[], text), public.swap_respond(uuid, boolean), public.swap_cancel(uuid),
  public.swap_decide(uuid, boolean, text), public.agent_scores(uuid, date) to authenticated;
