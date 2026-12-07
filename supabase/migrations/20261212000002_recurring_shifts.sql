-- Recurring shifts: "Ahmad works Early, Mon–Fri, from 5 Jan, until 31 Mar (or no end)".
--   - A rule fills a draft week once, the first time a planner opens that week (from the current
--     week on). It only fills EMPTY cells, never a fixed day off, and it never fills the same week
--     twice, so clearing or changing a placed cell sticks.
--   - Placed cells are normal draft cells: they still need publishing, and Smart assign leaves them
--     alone (it never overwrites a cell that has something).
--   - Ending a rule can also remove the cells it placed after the last day, if nobody changed them.
-- Weekdays: 0 = Sunday … 6 = Saturday.

create table if not exists public.recurring_shifts (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  person_id uuid not null references public.people(id) on delete cascade,
  shift_template_id uuid not null references public.shift_templates(id) on delete cascade,
  weekdays smallint[] not null check (cardinality(weekdays) between 1 and 7 and weekdays <@ array[0,1,2,3,4,5,6]::smallint[]),
  location text not null default 'onsite' check (location in ('onsite', 'remote')),
  starts_on date not null,
  ends_on date check (ends_on is null or ends_on >= starts_on),
  created_by uuid references public.people(id) on delete set null,
  created_at timestamptz not null default now()
);
create index if not exists recurring_shifts_ws on public.recurring_shifts(workspace_id);
create index if not exists recurring_shifts_person on public.recurring_shifts(person_id);

-- Which weeks a rule has already filled, and the cells it placed (to remove them on request).
create table if not exists public.recurring_applied (
  rule_id uuid not null references public.recurring_shifts(id) on delete cascade,
  week_start date not null,
  primary key (rule_id, week_start)
);
create table if not exists public.recurring_placed (
  rule_id uuid not null references public.recurring_shifts(id) on delete cascade,
  person_id uuid not null,
  date date not null,
  primary key (rule_id, date)
);

alter table public.recurring_shifts enable row level security;
alter table public.recurring_applied enable row level security;
alter table public.recurring_placed enable row level security;
-- Planners read; every write goes through the functions below.
create policy rs_read on public.recurring_shifts for select using (
  public.ws_org(workspace_id) = public.my_org() and public.can('schedule.edit'));
create policy ra_read on public.recurring_applied for select using (
  exists (select 1 from public.recurring_shifts r where r.id = rule_id and public.ws_org(r.workspace_id) = public.my_org() and public.can('schedule.edit')));
create policy rp_read on public.recurring_placed for select using (
  exists (select 1 from public.recurring_shifts r where r.id = rule_id and public.ws_org(r.workspace_id) = public.my_org() and public.can('schedule.edit')));

-- Create or change a rule. Changing one only affects weeks it hasn't filled yet.
create or replace function public.recurring_save(
  p_id uuid, p_person uuid, p_template uuid, p_weekdays smallint[], p_location text, p_starts date, p_ends date
) returns uuid language plpgsql volatile security definer set search_path = public as $$
declare v_ws uuid; v_id uuid; v_clash record;
begin
  if not public.can('schedule.edit') then raise exception 'You can''t edit the schedule'; end if;
  select workspace_id into v_ws from public.people where id = p_person;
  if v_ws is null or public.ws_org(v_ws) <> public.my_org() then raise exception 'Person not found'; end if;
  if not exists (select 1 from public.shift_templates where id = p_template and workspace_id = v_ws and not archived) then
    raise exception 'Pick a shift';
  end if;
  if p_weekdays is null or cardinality(p_weekdays) = 0 then raise exception 'Pick at least one day'; end if;
  if p_ends is not null and p_ends < p_starts then raise exception 'The end date must be after the start date'; end if;
  if p_id is not null and not exists (select 1 from public.recurring_shifts where id = p_id and workspace_id = v_ws) then
    raise exception 'Rule not found';
  end if;

  -- One rule per person per weekday at a time.
  select r.*, s.name into v_clash from public.recurring_shifts r join public.shift_templates s on s.id = r.shift_template_id
    where r.person_id = p_person and r.id is distinct from p_id and r.weekdays && p_weekdays
      and r.starts_on <= coalesce(p_ends, 'infinity'::date) and coalesce(r.ends_on, 'infinity'::date) >= p_starts
    limit 1;
  if v_clash.id is not null then
    raise exception 'This person already has a recurring % on some of those days from %', v_clash.name, to_char(v_clash.starts_on, 'FMDD Mon YYYY');
  end if;

  if p_id is null then
    insert into public.recurring_shifts(workspace_id, person_id, shift_template_id, weekdays, location, starts_on, ends_on, created_by)
      values (v_ws, p_person, p_template, p_weekdays, coalesce(p_location, 'onsite'), p_starts, p_ends, (public.me()).id)
      returning id into v_id;
  else
    update public.recurring_shifts set person_id = p_person, shift_template_id = p_template, weekdays = p_weekdays,
      location = coalesce(p_location, 'onsite'), starts_on = p_starts, ends_on = p_ends where id = p_id;
    v_id := p_id;
  end if;
  insert into public.audit_log(org_id, actor_id, entity, entity_id, action, detail)
    values (public.my_org(), (public.me()).id, 'recurring_shift', v_id::text, case when p_id is null then 'created' else 'updated' end,
      jsonb_build_object('person', p_person, 'template', p_template, 'weekdays', p_weekdays, 'from', p_starts, 'until', p_ends));
  return v_id;
end $$;

-- Stop a rule after p_last_day (null = stop now: after yesterday). If that is before it started,
-- the rule is deleted. p_remove: also delete cells it placed after the last day that are unchanged.
create or replace function public.recurring_end(p_id uuid, p_last_day date, p_remove boolean)
returns integer language plpgsql volatile security definer set search_path = public as $$
declare r public.recurring_shifts; v_last date; n int := 0;
begin
  if not public.can('schedule.edit') then raise exception 'You can''t edit the schedule'; end if;
  select * into r from public.recurring_shifts where id = p_id for update;
  if r.id is null or public.ws_org(r.workspace_id) <> public.my_org() then raise exception 'Rule not found'; end if;
  v_last := coalesce(p_last_day, (now() at time zone (select timezone from public.workspaces where id = r.workspace_id))::date - 1);

  if p_remove then
    with gone as (
      delete from public.assignments a using public.recurring_placed p
      where p.rule_id = r.id and a.person_id = p.person_id and a.date = p.date and p.date > v_last
        and a.kind = 'shift' and a.shift_template_id = r.shift_template_id and a.segments is null
        and a.location = r.location
      returning 1)
    select count(*) into n from gone;
  end if;

  if v_last < r.starts_on then
    delete from public.recurring_shifts where id = r.id;
  else
    update public.recurring_shifts set ends_on = least(coalesce(ends_on, v_last), v_last) where id = r.id;
    delete from public.recurring_placed where rule_id = r.id and date > v_last;
  end if;
  insert into public.audit_log(org_id, actor_id, entity, entity_id, action, detail)
    values (public.my_org(), (public.me()).id, 'recurring_shift', r.id::text, case when v_last < r.starts_on then 'deleted' else 'ended' end,
      jsonb_build_object('last_day', v_last, 'removed_cells', n));
  return n;
end $$;

-- Fill a draft week from the rules that haven't filled it yet. Returns how many cells it placed.
-- Called by the board when a planner opens a week (current week or later).
create or replace function public.recurring_apply(p_ws uuid, p_week date)
returns integer language plpgsql volatile security definer set search_path = public as $$
declare r public.recurring_shifts; d date; n int := 0; v_end date := p_week + 6; v_tz text;
begin
  if not public.can('schedule.edit') or public.ws_org(p_ws) <> public.my_org() then return 0; end if;
  if extract(isodow from p_week) <> 1 then raise exception 'Weeks start on Monday'; end if;
  select timezone into v_tz from public.workspaces where id = p_ws;
  -- Never back-fill past weeks.
  if p_week < ((now() at time zone v_tz)::date - (extract(isodow from (now() at time zone v_tz)::date)::int - 1)) then return 0; end if;
  perform pg_advisory_xact_lock(hashtext('recurring:' || p_ws::text || ':' || p_week::text));

  for r in select s.* from public.recurring_shifts s
      join public.people pe on pe.id = s.person_id and pe.active
      where s.workspace_id = p_ws and s.starts_on <= v_end and coalesce(s.ends_on, v_end) >= p_week
        and not exists (select 1 from public.recurring_applied a where a.rule_id = s.id and a.week_start = p_week)
  loop
    for d in select g::date from generate_series(greatest(p_week, r.starts_on), least(v_end, coalesce(r.ends_on, v_end)), interval '1 day') g loop
      continue when not (extract(dow from d)::smallint = any(r.weekdays));
      continue when exists (select 1 from public.fixed_days_off f where f.person_id = r.person_id and f.date = d);
      insert into public.assignments(workspace_id, person_id, date, kind, shift_template_id, location, updated_by, updated_at)
        values (p_ws, r.person_id, d, 'shift', r.shift_template_id, r.location, r.created_by, now())
        on conflict (person_id, date) do nothing;
      if found then
        n := n + 1;
        insert into public.recurring_placed(rule_id, person_id, date) values (r.id, r.person_id, d) on conflict do nothing;
      end if;
    end loop;
    insert into public.recurring_applied(rule_id, week_start) values (r.id, p_week) on conflict do nothing;
  end loop;
  return n;
end $$;

revoke all on function public.recurring_save(uuid, uuid, uuid, smallint[], text, date, date) from public, anon;
revoke all on function public.recurring_end(uuid, date, boolean) from public, anon;
revoke all on function public.recurring_apply(uuid, date) from public, anon;
grant execute on function public.recurring_save(uuid, uuid, uuid, smallint[], text, date, date) to authenticated;
grant execute on function public.recurring_end(uuid, date, boolean) to authenticated;
grant execute on function public.recurring_apply(uuid, date) to authenticated;

alter publication supabase_realtime add table public.recurring_shifts;
