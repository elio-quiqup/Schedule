-- Per-week staffing and coverage. A row here replaces the team default for that
-- one cell (team × shift × weekday, or team × weekday) in that one week only.
-- min/max (or max_off) both null = "no rule this week" even if the default has one.
-- Deleting a week's rows resets it to the team defaults; defaults are never touched.
create table if not exists public.week_staffing (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  week_start date not null,
  team_id uuid not null references public.teams(id) on delete cascade,
  shift_template_id uuid not null references public.shift_templates(id) on delete cascade,
  weekday smallint not null check (weekday between 0 and 6), -- 0 = Sunday
  min_people int check (min_people >= 0),
  max_people int check (max_people >= 0),
  updated_by uuid references public.people(id) on delete set null,
  updated_at timestamptz not null default now(),
  unique (week_start, team_id, shift_template_id, weekday)
);
create index if not exists week_staffing_ws_week_idx on public.week_staffing(workspace_id, week_start);

create table if not exists public.week_coverage (
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  week_start date not null,
  team_id uuid not null references public.teams(id) on delete cascade,
  weekday smallint not null check (weekday between 0 and 6),
  max_off int check (max_off >= 0),
  updated_by uuid references public.people(id) on delete set null,
  updated_at timestamptz not null default now(),
  primary key (week_start, team_id, weekday)
);
create index if not exists week_coverage_ws_week_idx on public.week_coverage(workspace_id, week_start);

alter table public.week_staffing enable row level security;
alter table public.week_coverage enable row level security;

-- Everyone in the org can read; planners (schedule.edit) set a week's numbers.
create policy wst_read on public.week_staffing for select using (public.ws_org(workspace_id) = public.my_org());
create policy wst_write on public.week_staffing for all
  using (public.ws_org(workspace_id) = public.my_org() and public.can('schedule.edit'))
  with check (public.ws_org(workspace_id) = public.my_org() and public.can('schedule.edit') and public.team_org(team_id) = public.my_org());
create policy wcv_read on public.week_coverage for select using (public.ws_org(workspace_id) = public.my_org());
create policy wcv_write on public.week_coverage for all
  using (public.ws_org(workspace_id) = public.my_org() and public.can('schedule.edit'))
  with check (public.ws_org(workspace_id) = public.my_org() and public.can('schedule.edit') and public.team_org(team_id) = public.my_org());
