-- SQL tests for recurring shifts. Runs as real people by lending one login inside a single
-- transaction and ALWAYS rolls back: the last statement raises 'TESTS PASSED …'.
do $$
declare
  ws uuid := 'e40f784b-033d-4c35-a846-662076a9a245';
  login uuid; ids jsonb; tpl uuid; rule uuid; rule2 uuid; n int; err text; log text[] := '{}';
  wk date := '2026-12-14';
begin
  select auth_user_id into login from people where display_name = 'Ahmad' and workspace_id = ws;
  select jsonb_object_agg(display_name, id) into ids from people where workspace_id = ws and active;
  select id into tpl from shift_templates where workspace_id = ws and not archived and jsonb_array_length(segments) = 1 order by sort limit 1;
  perform set_config('request.jwt.claims', json_build_object('sub', login, 'role', 'authenticated')::text, true);

  -- an agent can't make rules
  begin perform recurring_save(null, (ids->>'Charbel')::uuid, tpl, '{1,2,3,4,5}', 'onsite', wk, null);
    raise exception 'FAIL: agent saved a rule';
  exception when others then err := sqlerrm; end;
  if err <> 'You can''t edit the schedule' then raise exception 'FAIL agent message: %', err; end if;
  log := log || 'agents can''t create rules'::text;

  -- sign in as Elio (lead)
  update people set auth_user_id = null where auth_user_id = login;
  update people set auth_user_id = login where id = (ids->>'Elio')::uuid;
  delete from assignments where person_id in ((ids->>'Charbel')::uuid, (ids->>'Farah')::uuid) and date between wk and '2027-01-10';
  delete from fixed_days_off where person_id = (ids->>'Farah')::uuid;

  rule := recurring_save(null, (ids->>'Charbel')::uuid, tpl, '{1,2,3,4,5}', 'onsite', wk, null);
  n := recurring_apply(ws, wk);
  if n <> 5 then raise exception 'FAIL: placed % cells, expected 5', n; end if;
  if (select count(*) from assignments where person_id = (ids->>'Charbel')::uuid and date between wk and wk + 6 and shift_template_id = tpl) <> 5 then raise exception 'FAIL cells'; end if;
  if not (select has_unpublished_changes from schedule_weeks where workspace_id = ws and week_start = wk) then raise exception 'FAIL: week not marked changed'; end if;
  log := log || 'Mon–Fri rule fills 5 cells, week marked changed'::text;

  n := recurring_apply(ws, wk);
  if n <> 0 then raise exception 'FAIL: second apply placed %', n; end if;
  delete from assignments where person_id = (ids->>'Charbel')::uuid and date = wk + 1;
  n := recurring_apply(ws, wk);
  if n <> 0 then raise exception 'FAIL: refilled a cleared cell'; end if;
  log := log || 'fills a week once; a cleared cell stays cleared'::text;

  -- never overwrites: Farah has leave on Wed 16 Dec
  insert into assignments(workspace_id, person_id, date, kind, location) values (ws, (ids->>'Farah')::uuid, '2026-12-16', 'leave', 'onsite');
  rule2 := recurring_save(null, (ids->>'Farah')::uuid, tpl, '{1,3,0}', 'remote', wk, '2027-01-03');
  n := recurring_apply(ws, wk);
  if n <> 2 then raise exception 'FAIL: Farah placed %, expected 2 (Mon, Sun)', n; end if;
  if (select kind from assignments where person_id = (ids->>'Farah')::uuid and date = '2026-12-16') <> 'leave' then raise exception 'FAIL: overwrote leave'; end if;
  if (select location from assignments where person_id = (ids->>'Farah')::uuid and date = wk) <> 'remote' then raise exception 'FAIL: location'; end if;
  log := log || 'skips filled cells (leave kept), uses the rule''s location'::text;

  -- fixed day off wins; end date respected
  insert into fixed_days_off(workspace_id, person_id, team_id, month, date, source)
    select ws, id, team_id, '2027-01-01', '2027-01-03', 'lead' from people where id = (ids->>'Farah')::uuid;
  n := recurring_apply(ws, '2026-12-28');
  -- Charbel's Mon–Fri (5) + Farah's Mon 28 and Wed 30 (2); Farah's Sun 3 Jan is a fixed day off.
  if n <> 7 then raise exception 'FAIL: week of 28 Dec placed %, expected 7', n; end if;
  if exists (select 1 from assignments where person_id = (ids->>'Farah')::uuid and date = '2027-01-03') then raise exception 'FAIL: filled a fixed day off'; end if;
  n := recurring_apply(ws, '2027-01-04'); -- Charbel's rule has no end: his 5 are placed, Farah's rule has ended
  if exists (select 1 from assignments where person_id = (ids->>'Farah')::uuid and date >= '2027-01-04') then raise exception 'FAIL: placed after the end date'; end if;
  log := log || 'fixed day off is never filled; stops after the end date'::text;

  -- clash: another rule for Charbel on Monday
  begin perform recurring_save(null, (ids->>'Charbel')::uuid, tpl, '{1}', 'onsite', '2027-02-01', null);
    raise exception 'FAIL: overlapping rule saved';
  exception when others then err := sqlerrm; end;
  if err not like 'This person already has a recurring%' then raise exception 'FAIL clash message: %', err; end if;
  log := log || 'overlapping rules refused'::text;

  -- past weeks are never filled
  if recurring_apply(ws, '2026-11-30') <> 0 then raise exception 'FAIL: filled a past week'; end if;
  log := log || 'past weeks untouched'::text;

  -- end Charbel's rule after Tue 15 Dec, removing what it placed and nobody changed (Thu moved to remote)
  update assignments set location = 'remote' where person_id = (ids->>'Charbel')::uuid and date = '2026-12-17';
  n := recurring_end(rule, '2026-12-15', true);
  -- Wed + Fri of that week, and the 5 + 5 it placed in the next two weeks; Thu was changed, so it stays.
  if n <> 12 then raise exception 'FAIL: removed %, expected 12', n; end if;
  if not exists (select 1 from assignments where person_id = (ids->>'Charbel')::uuid and date = '2026-12-17') then raise exception 'FAIL: removed a changed cell'; end if;
  if not exists (select 1 from assignments where person_id = (ids->>'Charbel')::uuid and date = wk) then raise exception 'FAIL: removed a cell before the end'; end if;
  if (select ends_on from recurring_shifts where id = rule) <> '2026-12-15' then raise exception 'FAIL: end date not set'; end if;
  log := log || 'ending a rule removes only unchanged cells after the last day'::text;

  -- ending before it started deletes the rule
  perform recurring_end(rule2, '2026-12-01', false);
  if exists (select 1 from recurring_shifts where id = rule2) then raise exception 'FAIL: rule not deleted'; end if;
  log := log || 'ending before the start deletes the rule'::text;

  raise exception 'TESTS PASSED: %', array_to_string(log, ' · ');
end $$;
