-- Cadence core schema: structure, roles, scheduling, keys, leave, preferences, audit.
create extension if not exists pgcrypto;

-- ───────────── Structure ─────────────
create table public.organizations (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  slug text not null unique,
  is_test boolean not null default false,
  allowed_email_domains text[] not null default '{quiqup.com}',
  created_at timestamptz not null default now()
);

create table public.workspaces (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id) on delete cascade,
  name text not null,
  timezone text not null default 'Asia/Beirut',
  week_starts_on smallint not null default 1 check (week_starts_on between 0 and 6), -- 1 = Monday
  sort int not null default 0,
  created_at timestamptz not null default now()
);

create table public.teams (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  name text not null,
  color text not null default '#8b8b8b',
  sort int not null default 0,
  archived boolean not null default false
);

create table public.positions (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id) on delete cascade,
  name text not null,
  sort int not null default 0
);

-- Roles are data: each carries a permission list, editable in Settings.
create table public.roles (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id) on delete cascade,
  name text not null,
  level int not null default 0, -- higher = more senior, used for ordering only
  permissions text[] not null default '{}',
  is_system boolean not null default false
);

create table public.people (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id) on delete cascade,
  workspace_id uuid references public.workspaces(id) on delete set null,
  team_id uuid references public.teams(id) on delete set null,
  position_id uuid references public.positions(id) on delete set null,
  role_id uuid references public.roles(id) on delete set null,
  auth_user_id uuid unique references auth.users(id) on delete set null,
  email text,
  full_name text not null,
  display_name text not null,
  color text not null default '#8b8b8b',
  sort int not null default 0,
  active boolean not null default true,
  created_at timestamptz not null default now()
);
create unique index people_org_email_uq on public.people(org_id, lower(email)) where email is not null;

-- ───────────── Shift setup ─────────────
create table public.shift_categories (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  name text not null,
  color text not null default '#8b8b8b',
  sort int not null default 0,
  archived boolean not null default false
);

create table public.shift_templates (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  category_id uuid references public.shift_categories(id) on delete set null,
  name text not null,
  code text,                                   -- short badge e.g. CB1
  segments jsonb not null,                     -- [{"start":"07:00","end":"16:00"}] ; 2+ = split shift
  break_minutes int not null default 30,
  color text not null default '#8b8b8b',
  requires_key boolean not null default false, -- flag days with no key holder on this shift
  required_key_ids uuid[] not null default '{}', -- empty = any key counts
  sort int not null default 0,
  archived boolean not null default false
);

create table public.tags (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  name text not null,
  description text,
  color text not null default '#8b8b8b',
  sort int not null default 0,
  archived boolean not null default false
);

create table public.team_shifts (
  team_id uuid not null references public.teams(id) on delete cascade,
  shift_template_id uuid not null references public.shift_templates(id) on delete cascade,
  primary key (team_id, shift_template_id)
);

create table public.staffing_rules (
  id uuid primary key default gen_random_uuid(),
  team_id uuid not null references public.teams(id) on delete cascade,
  shift_template_id uuid not null references public.shift_templates(id) on delete cascade,
  weekday smallint check (weekday between 0 and 6), -- null = every day; 0 = Sunday
  min_people int,
  max_people int,
  unique nulls not distinct (team_id, shift_template_id, weekday)
);

create table public.coverage_rules (
  team_id uuid not null references public.teams(id) on delete cascade,
  weekday smallint not null check (weekday between 0 and 6),
  max_off int,
  primary key (team_id, weekday)
);

-- ───────────── Keys ─────────────
create table public.office_keys (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  name text not null,
  description text,
  color text not null default '#d4a24c',
  sort int not null default 0,
  archived boolean not null default false
);

create table public.key_holdings (
  id uuid primary key default gen_random_uuid(),
  key_id uuid not null references public.office_keys(id) on delete cascade,
  person_id uuid not null references public.people(id) on delete cascade,
  since timestamptz not null default now(),
  until timestamptz
);
create unique index key_holdings_open_uq on public.key_holdings(key_id, person_id) where until is null;

create table public.key_logs (
  id uuid primary key default gen_random_uuid(),
  key_id uuid not null references public.office_keys(id) on delete cascade,
  person_id uuid references public.people(id) on delete set null,
  actor_id uuid references public.people(id) on delete set null,
  action text not null check (action in ('claimed','released','assigned','unassigned','shift_assigned','shift_unassigned')),
  shift_date date,
  note text,
  at timestamptz not null default now()
);

-- ───────────── Leave ─────────────
create table public.leave_types (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id) on delete cascade,
  name text not null,
  code text not null,
  kind text not null default 'leave' check (kind in ('leave','sick','other')),
  color text not null default '#6b8afd',
  paid boolean not null default true,
  requires_approval boolean not null default true,
  yearly_allowance numeric,
  sort int not null default 0,
  archived boolean not null default false
);

create table public.leave_requests (
  id uuid primary key default gen_random_uuid(),
  person_id uuid not null references public.people(id) on delete cascade,
  leave_type_id uuid not null references public.leave_types(id),
  start_date date not null,
  end_date date not null,
  status text not null default 'pending' check (status in ('pending','approved','rejected','cancelled')),
  note text,
  decided_by uuid references public.people(id),
  decided_at timestamptz,
  created_at timestamptz not null default now(),
  check (end_date >= start_date)
);

-- ───────────── Schedule ─────────────
create table public.schedule_weeks (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  week_start date not null,
  status text not null default 'draft' check (status in ('draft','published')),
  version int not null default 0,
  has_unpublished_changes boolean not null default false,
  published_at timestamptz,
  published_by uuid references public.people(id),
  unique (workspace_id, week_start)
);

-- One row per person per day: the working draft.
create table public.assignments (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  person_id uuid not null references public.people(id) on delete cascade,
  date date not null,
  kind text not null check (kind in ('shift','off','leave','sick','pending_leave')),
  shift_template_id uuid references public.shift_templates(id) on delete set null,
  segments jsonb,                -- custom / split times; null = use template
  overtime_segments jsonb,       -- extra time same day, counted separately
  leave_type_id uuid references public.leave_types(id) on delete set null,
  location text not null default 'onsite' check (location in ('onsite','remote')),
  key_id uuid references public.office_keys(id) on delete set null,
  tag_ids uuid[] not null default '{}',
  updated_by uuid references public.people(id),
  updated_at timestamptz not null default now(),
  unique (person_id, date)
);
create index assignments_ws_date on public.assignments(workspace_id, date);

-- Published snapshots: what agents see.
create table public.published_assignments (
  week_id uuid not null references public.schedule_weeks(id) on delete cascade,
  version int not null,
  person_id uuid not null references public.people(id) on delete cascade,
  date date not null,
  data jsonb not null,
  primary key (week_id, person_id, date)
);

-- Notes live apart so private ones can be hidden by row rules.
create table public.cell_notes (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  person_id uuid not null references public.people(id) on delete cascade,
  date date not null,
  visibility text not null check (visibility in ('private','public')),
  body text not null,
  author_id uuid references public.people(id),
  created_at timestamptz not null default now(),
  unique (person_id, date, visibility)
);

-- ───────────── Preferences & scoring (Phase 2 uses these) ─────────────
create table public.preference_settings (
  workspace_id uuid primary key references public.workspaces(id) on delete cascade,
  opens_days_before int not null default 14,
  closes_weekday smallint not null default 4,           -- Thursday before the week
  shift_choice_mode text not null default 'optional' check (shift_choice_mode in ('optional','p1','p1p2')),
  dayoff_choice_mode text not null default 'optional' check (dayoff_choice_mode in ('optional','p1','p1p2')),
  working_days_per_week int not null default 6,
  remote_days_allowed int not null default 2,
  shift_weight int not null default 70,                 -- % ; day off = 100 - this
  p1_miss_points numeric not null default 2,
  p2_miss_points numeric not null default 1,
  granted_relief_points numeric not null default 1,     -- points removed when they get their pick
  lookback_weeks int not null default 2,
  min_working_days int not null default 3               -- weeks with fewer don't count
);

create table public.preferences (
  id uuid primary key default gen_random_uuid(),
  person_id uuid not null references public.people(id) on delete cascade,
  week_start date not null,
  shift_p1 uuid references public.shift_templates(id) on delete set null,
  shift_p2 uuid references public.shift_templates(id) on delete set null,
  dayoff_p1 smallint check (dayoff_p1 between 0 and 6),
  dayoff_p2 smallint check (dayoff_p2 between 0 and 6),
  location_pref text check (location_pref in ('onsite','remote')),
  note text,
  submitted_at timestamptz not null default now(),
  unique (person_id, week_start)
);

-- ───────────── Audit ─────────────
create table public.audit_log (
  id bigint generated always as identity primary key,
  org_id uuid references public.organizations(id) on delete cascade,
  actor_id uuid references public.people(id) on delete set null,
  entity text not null,
  entity_id text,
  action text not null,
  detail jsonb,
  at timestamptz not null default now()
);

-- ───────────── Access helpers ─────────────
create or replace function public.me() returns public.people
language sql stable security definer set search_path = public as $$
  select p.* from public.people p where p.auth_user_id = auth.uid() and p.active limit 1
$$;

create or replace function public.my_org() returns uuid
language sql stable security definer set search_path = public as $$
  select org_id from public.people where auth_user_id = auth.uid() and active limit 1
$$;

create or replace function public.can(perm text) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from public.people p join public.roles r on r.id = p.role_id
    where p.auth_user_id = auth.uid() and p.active
      and (perm = any(r.permissions) or '*' = any(r.permissions))
  )
$$;

create or replace function public.ws_org(ws uuid) returns uuid
language sql stable security definer set search_path = public as $$
  select org_id from public.workspaces where id = ws
$$;

create or replace function public.team_org(t uuid) returns uuid
language sql stable security definer set search_path = public as $$
  select w.org_id from public.teams tm join public.workspaces w on w.id = tm.workspace_id where tm.id = t
$$;

-- Block sign-ups from outside the allowed email domains (test personas are inserted by admins).
create or replace function public.check_signup_domain() returns trigger
language plpgsql security definer set search_path = public as $$
declare dom text := lower(split_part(new.email, '@', 2));
begin
  if coalesce(new.raw_app_meta_data->>'test_persona','') = 'true' then return new; end if;
  if not exists (select 1 from public.organizations where dom = any(allowed_email_domains)) then
    raise exception 'Sign-in is limited to company accounts';
  end if;
  -- link to an existing person with this email
  update public.people set auth_user_id = new.id
   where lower(email) = lower(new.email) and auth_user_id is null;
  return new;
end $$;
create trigger on_auth_user_created after insert on auth.users
  for each row execute function public.check_signup_domain();

-- ───────────── Row level security ─────────────
do $$
declare t text;
begin
  foreach t in array array['organizations','workspaces','teams','positions','roles','people','shift_categories',
    'shift_templates','tags','team_shifts','staffing_rules','coverage_rules','office_keys','key_holdings','key_logs',
    'leave_types','leave_requests','schedule_weeks','assignments','published_assignments','cell_notes',
    'preference_settings','preferences','audit_log']
  loop execute format('alter table public.%I enable row level security', t); end loop;
end $$;

-- org-scoped reference tables: members read, settings.manage writes
create policy org_read on public.organizations for select using (id = public.my_org());
create policy org_write on public.organizations for update using (id = public.my_org() and public.can('org.manage'));

create policy ws_read on public.workspaces for select using (org_id = public.my_org());
create policy ws_write on public.workspaces for all using (org_id = public.my_org() and public.can('org.manage'))
  with check (org_id = public.my_org() and public.can('org.manage'));

create policy pos_read on public.positions for select using (org_id = public.my_org());
create policy pos_write on public.positions for all using (org_id = public.my_org() and public.can('org.manage'))
  with check (org_id = public.my_org() and public.can('org.manage'));

create policy roles_read on public.roles for select using (org_id = public.my_org());
create policy roles_write on public.roles for all using (org_id = public.my_org() and public.can('org.manage'))
  with check (org_id = public.my_org() and public.can('org.manage'));

create policy people_read on public.people for select using (org_id = public.my_org());
create policy people_write on public.people for all using (org_id = public.my_org() and public.can('people.manage'))
  with check (org_id = public.my_org() and public.can('people.manage'));

create policy lt_read on public.leave_types for select using (org_id = public.my_org());
create policy lt_write on public.leave_types for all using (org_id = public.my_org() and public.can('settings.manage'))
  with check (org_id = public.my_org() and public.can('settings.manage'));

-- workspace-scoped settings tables
do $$
declare t text;
begin
  foreach t in array array['teams','shift_categories','shift_templates','tags','office_keys','preference_settings']
  loop
    execute format('create policy %1$s_read on public.%1$I for select using (public.ws_org(workspace_id) = public.my_org())', t);
    execute format('create policy %1$s_write on public.%1$I for all using (public.ws_org(workspace_id) = public.my_org() and public.can(''settings.manage'')) with check (public.ws_org(workspace_id) = public.my_org() and public.can(''settings.manage''))', t);
  end loop;
  foreach t in array array['team_shifts','staffing_rules','coverage_rules']
  loop
    execute format('create policy %1$s_read on public.%1$I for select using (public.team_org(team_id) = public.my_org())', t);
    execute format('create policy %1$s_write on public.%1$I for all using (public.team_org(team_id) = public.my_org() and public.can(''settings.manage'')) with check (public.team_org(team_id) = public.my_org() and public.can(''settings.manage''))', t);
  end loop;
end $$;

-- keys: everyone reads; holders claim/release themselves; keys.manage does anything
create policy kh_read on public.key_holdings for select using (
  exists (select 1 from public.office_keys k where k.id = key_id and public.ws_org(k.workspace_id) = public.my_org()));
create policy kh_self on public.key_holdings for all using (
  person_id = (public.me()).id or public.can('keys.manage'))
  with check (person_id = (public.me()).id or public.can('keys.manage'));
create policy kl_read on public.key_logs for select using (
  exists (select 1 from public.office_keys k where k.id = key_id and public.ws_org(k.workspace_id) = public.my_org()));
create policy kl_insert on public.key_logs for insert with check (
  exists (select 1 from public.office_keys k where k.id = key_id and public.ws_org(k.workspace_id) = public.my_org()));

-- leave requests: own + approvers
create policy lr_read on public.leave_requests for select using (
  person_id = (public.me()).id or public.can('leave.approve'));
create policy lr_own_insert on public.leave_requests for insert with check (
  person_id = (public.me()).id or public.can('leave.approve'));
create policy lr_update on public.leave_requests for update using (
  public.can('leave.approve') or (person_id = (public.me()).id and status = 'pending'));

-- schedule
create policy sw_read on public.schedule_weeks for select using (public.ws_org(workspace_id) = public.my_org());
create policy sw_write on public.schedule_weeks for all using (public.ws_org(workspace_id) = public.my_org() and public.can('schedule.edit'))
  with check (public.ws_org(workspace_id) = public.my_org() and public.can('schedule.edit'));

create policy as_read on public.assignments for select using (
  public.ws_org(workspace_id) = public.my_org() and public.can('schedule.edit'));
create policy as_write on public.assignments for all using (
  public.ws_org(workspace_id) = public.my_org() and public.can('schedule.edit'))
  with check (public.ws_org(workspace_id) = public.my_org() and public.can('schedule.edit'));

create policy pa_read on public.published_assignments for select using (
  exists (select 1 from public.schedule_weeks w where w.id = week_id and public.ws_org(w.workspace_id) = public.my_org()));
create policy pa_write on public.published_assignments for all using (public.can('schedule.publish'))
  with check (public.can('schedule.publish'));

create policy cn_read on public.cell_notes for select using (
  public.ws_org(workspace_id) = public.my_org()
  and (public.can('notes.private') or (visibility = 'public' and (public.can('schedule.edit') or person_id = (public.me()).id))));
create policy cn_write on public.cell_notes for all using (
  public.ws_org(workspace_id) = public.my_org() and public.can('schedule.edit')
  and (visibility = 'public' or public.can('notes.private')))
  with check (public.ws_org(workspace_id) = public.my_org() and public.can('schedule.edit')
  and (visibility = 'public' or public.can('notes.private')));

create policy pref_read on public.preferences for select using (
  person_id = (public.me()).id or public.can('schedule.edit'));
create policy pref_write on public.preferences for all using (
  person_id = (public.me()).id or public.can('schedule.edit'))
  with check (person_id = (public.me()).id or public.can('schedule.edit'));

create policy audit_read on public.audit_log for select using (org_id = public.my_org() and public.can('settings.manage'));
create policy audit_insert on public.audit_log for insert with check (org_id = public.my_org());

-- Publish a week: snapshot drafts (+ public notes) into published_assignments.
create or replace function public.publish_week(p_workspace uuid, p_week_start date)
returns int language plpgsql security definer set search_path = public as $$
declare w public.schedule_weeks; v int;
begin
  if not public.can('schedule.publish') or public.ws_org(p_workspace) <> public.my_org() then
    raise exception 'Not allowed to publish';
  end if;
  insert into public.schedule_weeks(workspace_id, week_start) values (p_workspace, p_week_start)
    on conflict (workspace_id, week_start) do nothing;
  update public.schedule_weeks set version = version + 1, status = 'published', has_unpublished_changes = false,
    published_at = now(), published_by = (public.me()).id
    where workspace_id = p_workspace and week_start = p_week_start returning * into w;
  v := w.version;
  delete from public.published_assignments where week_id = w.id;
  insert into public.published_assignments(week_id, version, person_id, date, data)
  select w.id, v, a.person_id, a.date,
    to_jsonb(a) - 'updated_by' - 'updated_at' || jsonb_build_object('public_note',
      (select body from public.cell_notes n where n.person_id = a.person_id and n.date = a.date and n.visibility = 'public'))
  from public.assignments a
  where a.workspace_id = p_workspace and a.date between p_week_start and p_week_start + 6;
  insert into public.audit_log(org_id, actor_id, entity, entity_id, action, detail)
    values (public.my_org(), (public.me()).id, 'schedule_week', w.id::text, 'published', jsonb_build_object('version', v));
  return v;
end $$;

-- Mark week dirty whenever a draft cell changes.
create or replace function public.touch_week() returns trigger
language plpgsql security definer set search_path = public as $$
declare d date := coalesce(new.date, old.date); ws uuid := coalesce(new.workspace_id, old.workspace_id);
  wk date;
begin
  wk := d - ((extract(isodow from d)::int - 1));
  insert into public.schedule_weeks(workspace_id, week_start, has_unpublished_changes) values (ws, wk, true)
    on conflict (workspace_id, week_start) do update set has_unpublished_changes = true;
  return null;
end $$;
create trigger assignments_touch after insert or update or delete on public.assignments
  for each row execute function public.touch_week();

alter publication supabase_realtime add table public.assignments, public.cell_notes, public.key_holdings, public.schedule_weeks;
