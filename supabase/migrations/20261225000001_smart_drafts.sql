-- Editing Smart assign as a draft.
--   smart_rules:    the live rule order and switches of a workspace. No row = the built-in rules.
--   smart_versions: drafts saved by name, and a copy of what was live before each Apply.
--   smart_apply():  the only way a draft becomes live. Organization owner only, all or nothing.
--                   People with settings.manage can still change the numbers one by one in Settings, as before;
--                   the rule order only changes here.
-- A draft is only what differs from live:
--   { staffing: {"team|shift|weekday": {min, max}}, off: {"team|weekday": n}, free: {"team": {week, weekend}},
--     settings: {working_days_per_week: 6, ...}, rules: {...} }

create table public.smart_rules (
  workspace_id uuid primary key references public.workspaces(id) on delete cascade,
  rules jsonb not null check (jsonb_typeof(rules) = 'object' and length(rules::text) <= 4000),
  updated_by uuid references public.people(id) on delete set null,
  updated_at timestamptz not null default now()
);

create table public.smart_versions (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  name text not null check (length(btrim(name)) >= 1 and length(name) <= 80),
  kind text not null default 'saved' check (kind in ('saved', 'before')),
  draft jsonb not null check (jsonb_typeof(draft) = 'object' and length(draft::text) <= 100000),
  created_by uuid references public.people(id) on delete set null,
  created_at timestamptz not null default now()
);
create index smart_versions_ws on public.smart_versions (workspace_id, created_at desc);

alter table public.smart_rules enable row level security;
alter table public.smart_versions enable row level security;
revoke all on public.smart_rules, public.smart_versions from anon, authenticated;
grant select on public.smart_rules to authenticated;
grant select, delete on public.smart_versions to authenticated;
grant insert (workspace_id, name, draft, created_by) on public.smart_versions to authenticated;

-- People who edit the schedule, in their own workspace (or anywhere in the organization if they manage it).
create policy sru_read on public.smart_rules for select to authenticated using (
  public.ws_org(workspace_id) = public.my_org() and public.can('schedule.edit')
  and (public.can('org.manage') or workspace_id = (public.me()).workspace_id));
create policy sv_read on public.smart_versions for select to authenticated using (
  public.ws_org(workspace_id) = public.my_org() and public.can('schedule.edit')
  and (public.can('org.manage') or workspace_id = (public.me()).workspace_id));
create policy sv_insert on public.smart_versions for insert to authenticated with check (
  public.ws_org(workspace_id) = public.my_org() and public.can('schedule.edit')
  and (public.can('org.manage') or workspace_id = (public.me()).workspace_id)
  and kind = 'saved' and created_by = (public.me()).id);
-- Your own saved drafts; the owner can clear any, the copies from before an Apply included.
create policy sv_delete on public.smart_versions for delete to authenticated using (
  public.ws_org(workspace_id) = public.my_org() and public.can('schedule.edit')
  and (public.can('*') or (kind = 'saved' and created_by = (public.me()).id)));

/** Makes a draft live. p_was holds the live value of everything the draft changes, as the person saw it:
 *  when one of them has moved since, nothing is applied. */
create function public.smart_apply(p_ws uuid, p_draft jsonb, p_was jsonb, p_name text default null)
returns uuid language plpgsql volatile security definer set search_path = public as $$
declare
  v_me public.people; k text; v jsonb; w jsonb; v_team uuid; v_shift uuid; v_wd int;
  v_min int; v_max int; v_day public.staffing_rules; v_all public.staffing_rules; v_tr public.team_rules;
  v_s public.preference_settings; v_now numeric; v_num numeric; v_rules jsonb; v_id uuid; n int := 0;
  v_cov int; b_staffing jsonb := '{}'; b_off jsonb := '{}'; b_free jsonb := '{}'; b_settings jsonb := '{}'; v_before jsonb;
  moved constant text := 'The live numbers changed since you opened this. Check your draft against them, then apply again.';
begin
  v_me := public.me();
  if v_me.id is null or not public.can('*') or public.ws_org(p_ws) is distinct from v_me.org_id then
    raise exception 'Only the organization owner can apply changes to Smart assign.';
  end if;
  if jsonb_typeof(p_draft) is distinct from 'object' or jsonb_typeof(p_was) is distinct from 'object' or length(p_draft::text) > 100000 or length(p_was::text) > 100000 then
    raise exception 'That draft can''t be read.';
  end if;
  -- One Apply at a time.
  perform 1 from public.workspaces where id = p_ws for update;

  for k, v in select * from jsonb_each(coalesce(p_draft->'staffing', '{}')) loop
    v_team := split_part(k, '|', 1)::uuid; v_shift := split_part(k, '|', 2)::uuid; v_wd := split_part(k, '|', 3)::int;
    if not exists (select 1 from public.teams where id = v_team and workspace_id = p_ws)
      or not exists (select 1 from public.shift_templates where id = v_shift and workspace_id = p_ws) or v_wd not between 0 and 6 then
      raise exception 'A team or shift in this draft doesn''t exist any more.';
    end if;
    if jsonb_typeof(v) is distinct from 'object' or not (v ?& array['min', 'max']) then raise exception 'That draft can''t be read.'; end if;
    v_min := (v->>'min')::int; v_max := (v->>'max')::int; w := p_was->'staffing'->k;
    if v_min not between 0 and 200 or v_max not between 0 and 200 then raise exception 'Use numbers from 0 to 200.'; end if;
    select * into v_day from public.staffing_rules where team_id = v_team and shift_template_id = v_shift and weekday = v_wd for update;
    select * into v_all from public.staffing_rules where team_id = v_team and shift_template_id = v_shift and weekday is null for update;
    if w is null
      or (w->>'min')::int is distinct from (case when v_day.id is null then v_all.min_people else v_day.min_people end)
      or (w->>'max')::int is distinct from (case when v_day.id is null then v_all.max_people else v_day.max_people end) then
      raise exception '%', moved;
    end if;
    b_staffing := b_staffing || jsonb_build_object(k, jsonb_build_object('min', (w->>'min')::int, 'max', (w->>'max')::int));
    if v_min is null and v_max is null and v_all.id is null then
      delete from public.staffing_rules where id = v_day.id;
    else
      insert into public.staffing_rules(team_id, shift_template_id, weekday, min_people, max_people) values (v_team, v_shift, v_wd, v_min, v_max)
        on conflict (team_id, shift_template_id, weekday) do update set min_people = excluded.min_people, max_people = excluded.max_people;
    end if;
    n := n + 1;
  end loop;

  for k, v in select * from jsonb_each(coalesce(p_draft->'off', '{}')) loop
    v_team := split_part(k, '|', 1)::uuid; v_wd := split_part(k, '|', 2)::int;
    if not exists (select 1 from public.teams where id = v_team and workspace_id = p_ws) or v_wd not between 0 and 6 then
      raise exception 'A team or shift in this draft doesn''t exist any more.';
    end if;
    v_max := (v #>> '{}')::int; w := p_was->'off'->k;
    if v_max not between 0 and 200 then raise exception 'Use numbers from 0 to 200.'; end if;
    v_cov := null;
    select max_off into v_cov from public.coverage_rules where team_id = v_team and weekday = v_wd for update;
    if w is null or (w #>> '{}')::int is distinct from v_cov then raise exception '%', moved; end if;
    b_off := b_off || jsonb_build_object(k, v_cov);
    insert into public.coverage_rules(team_id, weekday, max_off) values (v_team, v_wd, v_max)
      on conflict (team_id, weekday) do update set max_off = excluded.max_off;
    n := n + 1;
  end loop;

  for k, v in select * from jsonb_each(coalesce(p_draft->'free', '{}')) loop
    v_team := k::uuid;
    if not exists (select 1 from public.teams where id = v_team and workspace_id = p_ws) then
      raise exception 'A team or shift in this draft doesn''t exist any more.';
    end if;
    if jsonb_typeof(v) is distinct from 'object' or not (v ?& array['week', 'weekend']) then raise exception 'That draft can''t be read.'; end if;
    w := p_was->'free'->k;
    select * into v_tr from public.team_rules where team_id = v_team for update;
    if w is null or (w->>'week')::int is distinct from v_tr.min_free::int or (w->>'weekend')::int is distinct from v_tr.min_free_weekend::int then
      raise exception '%', moved;
    end if;
    b_free := b_free || jsonb_build_object(k, jsonb_build_object('week', v_tr.min_free, 'weekend', v_tr.min_free_weekend));
    insert into public.team_rules(team_id, min_free, min_free_weekend) values (v_team, (v->>'week')::smallint, (v->>'weekend')::smallint)
      on conflict (team_id) do update set min_free = excluded.min_free, min_free_weekend = excluded.min_free_weekend;
    n := n + 1;
  end loop;

  if coalesce(p_draft->'settings', '{}') <> '{}' then
    insert into public.preference_settings(workspace_id) values (p_ws) on conflict (workspace_id) do nothing;
    select * into v_s from public.preference_settings where workspace_id = p_ws for update;
    for k, v in select * from jsonb_each(p_draft->'settings') loop
      v_num := (v #>> '{}')::numeric;
      v_now := case k when 'working_days_per_week' then v_s.working_days_per_week when 'shift_weight' then v_s.shift_weight
        when 'p1_miss_points' then v_s.p1_miss_points when 'p2_miss_points' then v_s.p2_miss_points
        when 'granted_relief_points' then v_s.granted_relief_points when 'lookback_weeks' then v_s.lookback_weeks end;
      if v_now is null or v_num is null then raise exception 'That draft can''t be read.'; end if;
      if (p_was->'settings'->>k)::numeric is distinct from v_now then raise exception '%', moved; end if;
      if (k = 'working_days_per_week' and v_num not between 1 and 7) or (k = 'lookback_weeks' and v_num not between 1 and 52) or v_num not between 0 and 100 then
        raise exception 'A number in this draft is out of range.';
      end if;
      b_settings := b_settings || jsonb_build_object(k, v_now);
      update public.preference_settings set
        working_days_per_week = case when k = 'working_days_per_week' then v_num::int else working_days_per_week end,
        shift_weight = case when k = 'shift_weight' then v_num::int else shift_weight end,
        p1_miss_points = case when k = 'p1_miss_points' then v_num else p1_miss_points end,
        p2_miss_points = case when k = 'p2_miss_points' then v_num else p2_miss_points end,
        granted_relief_points = case when k = 'granted_relief_points' then v_num else granted_relief_points end,
        lookback_weeks = case when k = 'lookback_weeks' then v_num::int else lookback_weeks end
        where workspace_id = p_ws;
      n := n + 1;
    end loop;
  end if;

  if jsonb_typeof(p_draft->'rules') = 'object' then
    select rules into v_rules from public.smart_rules where workspace_id = p_ws for update;
    if jsonb_typeof(p_was->'rules') is distinct from 'object' or (v_rules is not null and v_rules <> p_was->'rules') then
      raise exception '%', moved;
    end if;
    insert into public.smart_rules(workspace_id, rules, updated_by) values (p_ws, p_draft->'rules', v_me.id)
      on conflict (workspace_id) do update set rules = excluded.rules, updated_by = excluded.updated_by, updated_at = now();
    n := n + 1;
  end if;

  if n = 0 then raise exception 'There is nothing to apply.'; end if;

  -- The way back, from what was really live. Empty rules mean the built-in ones.
  v_before := jsonb_build_object('staffing', b_staffing, 'off', b_off, 'free', b_free, 'settings', b_settings)
    || case when jsonb_typeof(p_draft->'rules') = 'object' then jsonb_build_object('rules', coalesce(v_rules, '{}')) else '{}' end;
  insert into public.smart_versions(workspace_id, name, kind, draft, created_by)
    values (p_ws, left(coalesce(nullif(btrim(p_name), ''), 'Before the last change'), 80), 'before', v_before, v_me.id) returning id into v_id;
  insert into public.audit_log(org_id, actor_id, entity, entity_id, action, detail)
    values (v_me.org_id, v_me.id, 'smart_assign', p_ws::text, 'smart_applied', jsonb_build_object('draft', p_draft, 'was', v_before));
  return v_id;
exception when data_exception or check_violation then
  raise exception 'That draft can''t be read, or a number in it is out of range.';
end $$;
revoke all on function public.smart_apply(uuid, jsonb, jsonb, text) from public, anon;
grant execute on function public.smart_apply(uuid, jsonb, jsonb, text) to authenticated;
