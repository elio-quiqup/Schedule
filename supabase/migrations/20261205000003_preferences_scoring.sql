-- Phase 2: preferences window, outcomes, owed-points scoring.
-- Weekday convention everywhere: 0 = Sunday … 6 = Saturday. Weeks start on Monday.

-- ───────────── Submission window ─────────────
create or replace function public.pref_window(p_ws uuid, p_week date)
returns table(opens_at timestamptz, closes_at timestamptz)
language sql stable security definer set search_path = public as $$
  select
    ((p_week - coalesce(s.opens_days_before, 14))::timestamp) at time zone w.timezone,
    ((p_week - 7 + ((coalesce(s.closes_weekday, 4) + 6) % 7) + 1)::timestamp) at time zone w.timezone
  from public.workspaces w
  left join public.preference_settings s on s.workspace_id = w.id
  where w.id = p_ws
$$;

create or replace function public.pref_is_open(p_person uuid, p_week date)
returns boolean language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from public.people p, lateral public.pref_window(p.workspace_id, p_week) win
    where p.id = p_person and now() >= win.opens_at and now() < win.closes_at
  )
$$;

-- Tighten preference access: org-scoped for planners, window-limited for agents.
drop policy if exists pref_read on public.preferences;
drop policy if exists pref_write on public.preferences;

create policy pref_read on public.preferences for select using (
  person_id = (public.me()).id
  or (public.can('schedule.edit') and exists (select 1 from public.people p where p.id = person_id and p.org_id = public.my_org()))
);
create policy pref_insert on public.preferences for insert with check (
  (person_id = (public.me()).id and public.pref_is_open(person_id, week_start))
  or (public.can('schedule.edit') and exists (select 1 from public.people p where p.id = person_id and p.org_id = public.my_org()))
);
create policy pref_update on public.preferences for update using (
  (person_id = (public.me()).id and public.pref_is_open(person_id, week_start))
  or (public.can('schedule.edit') and exists (select 1 from public.people p where p.id = person_id and p.org_id = public.my_org()))
) with check (
  (person_id = (public.me()).id and public.pref_is_open(person_id, week_start))
  or (public.can('schedule.edit') and exists (select 1 from public.people p where p.id = person_id and p.org_id = public.my_org()))
);
create policy pref_delete on public.preferences for delete using (
  (person_id = (public.me()).id and public.pref_is_open(person_id, week_start))
  or (public.can('schedule.edit') and exists (select 1 from public.people p where p.id = person_id and p.org_id = public.my_org()))
);

alter table public.preferences add column if not exists updated_at timestamptz not null default now();

-- ───────────── Results ledger (one row per person per published week) ─────────────
create table if not exists public.preference_results (
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  person_id uuid not null references public.people(id) on delete cascade,
  week_start date not null,
  shift_outcome text not null check (shift_outcome in ('p1','p2','missed','none','unset')),
  dayoff_outcome text not null check (dayoff_outcome in ('p1','p2','missed','none','unset')),
  worked_days int not null,
  counted boolean not null,
  points numeric not null,
  computed_at timestamptz not null default now(),
  primary key (person_id, week_start)
);
alter table public.preference_results enable row level security;
create policy pr_read on public.preference_results for select using (
  person_id = (public.me()).id
  or (public.can('schedule.edit') and public.ws_org(workspace_id) = public.my_org())
);

-- ───────────── Outcomes for one week ─────────────
-- p_published = true reads the published snapshot (used for scoring);
-- false reads the live draft (used for previews). In drafts an empty cell is 'unset'.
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
    -- cells for this person this week: (date, kind, template, custom)
    create temp table if not exists _wk(d date, kind text, tpl uuid, custom boolean) on commit drop;
    truncate _wk;
    if p_published then
      insert into _wk
        select pa.date, pa.data->>'kind', nullif(pa.data->>'shift_template_id','')::uuid,
               coalesce(jsonb_array_length(nullif(pa.data->'segments','null'::jsonb)), 0) > 0
        from public.published_assignments pa join public.schedule_weeks w on w.id = pa.week_id
        where w.workspace_id = p_ws and w.week_start = p_week and pa.person_id = pr.person_id;
    else
      insert into _wk
        select a.date, a.kind, a.shift_template_id, coalesce(jsonb_array_length(a.segments), 0) > 0
        from public.assignments a where a.person_id = pr.person_id and a.date between p_week and p_week + 6;
    end if;

    select count(*) filter (where kind = 'shift'),
           count(*) filter (where kind = 'shift' and tpl = pr.shift_p1 and not custom),
           count(*) filter (where kind = 'shift' and tpl = pr.shift_p2 and not custom)
      into worked_days, n1, n2 from _wk;
    nother := worked_days - n1 - n2;

    -- Shift: whichever the week mostly was; ties go to the agent.
    if pr.shift_p1 is null then so := 'none';
    elsif worked_days = 0 then so := case when p_published then 'none' else 'unset' end;
    elsif n1 >= greatest(n2, nother) then so := 'p1';
    elsif pr.shift_p2 is not null and n2 >= nother then so := 'p2';
    else so := 'missed';
    end if;

    -- Day off: the chosen weekday is anything but a shift. Empty published cell = not working.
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

-- Draft preview for planners.
create or replace function public.preview_outcomes(p_ws uuid, p_week date)
returns table(person_id uuid, shift_outcome text, dayoff_outcome text, worked_days int, counted boolean, points numeric)
language plpgsql security definer set search_path = public as $$
begin
  if not public.can('schedule.edit') or public.ws_org(p_ws) <> public.my_org() then raise exception 'Not allowed'; end if;
  return query select * from public.week_outcomes(p_ws, p_week, false);
end $$;

-- Store results for a published week.
create or replace function public.score_week(p_ws uuid, p_week date)
returns void language plpgsql security definer set search_path = public as $$
begin
  delete from public.preference_results where workspace_id = p_ws and week_start = p_week;
  insert into public.preference_results(workspace_id, person_id, week_start, shift_outcome, dayoff_outcome, worked_days, counted, points)
    select p_ws, o.person_id, p_week, o.shift_outcome, o.dayoff_outcome, o.worked_days, o.counted, o.points
    from public.week_outcomes(p_ws, p_week, true) o;
end $$;

-- Running score: owed points over the look-back window before a given week. Highest = served first.
create or replace function public.agent_scores(p_ws uuid, p_before date)
returns table(person_id uuid, score numeric, weeks_counted int)
language sql stable security definer set search_path = public as $$
  select p.id,
         coalesce(sum(r.points) filter (where r.counted), 0),
         count(r.*) filter (where r.counted)::int
  from public.people p
  left join public.preference_results r on r.person_id = p.id
    and r.week_start < p_before
    and r.week_start >= p_before - 7 * coalesce((select lookback_weeks from public.preference_settings where workspace_id = p_ws), 2)
  where p.workspace_id = p_ws and p.active
    and (public.can('schedule.edit') and public.ws_org(p_ws) = public.my_org() or p.id = (public.me()).id)
  group by p.id
$$;

-- Publishing now also scores the week.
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
  perform public.score_week(p_workspace, p_week_start);
  insert into public.audit_log(org_id, actor_id, entity, entity_id, action, detail)
    values (public.my_org(), (public.me()).id, 'schedule_week', w.id::text, 'published', jsonb_build_object('version', v));
  return v;
end $$;

-- Execute rights
revoke execute on function public.week_outcomes(uuid, date, boolean), public.score_week(uuid, date) from public, anon, authenticated;
revoke execute on function public.pref_window(uuid, date), public.pref_is_open(uuid, date), public.preview_outcomes(uuid, date),
  public.agent_scores(uuid, date) from public, anon;
grant execute on function public.pref_window(uuid, date), public.pref_is_open(uuid, date), public.preview_outcomes(uuid, date),
  public.agent_scores(uuid, date) to authenticated;
