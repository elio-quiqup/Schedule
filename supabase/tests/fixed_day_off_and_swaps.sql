-- SQL tests for fixed days off, team day-off choices and swaps.
-- Runs against the Beirut test org as real people by switching auth.uid() inside one
-- transaction, and ALWAYS rolls back: the last statement raises 'TESTS PASSED …'.
-- Any failed check raises 'FAIL: …' instead. Nothing is ever kept.
do $$
declare
  ws uuid := 'e40f784b-033d-4c35-a846-662076a9a245';
  cs uuid := '07a71c2e-8f6e-4683-aa6c-562e37751edd';
  login uuid;               -- one real login we lend to whoever is "signed in"
  ids jsonb := '{}';
  st jsonb; r jsonb; err text; n int; v_id uuid; v_id2 uuid; log text[] := '{}';
  jan3 date := '2027-01-03'; jan10 date := '2027-01-10';
  w record;

begin
  select auth_user_id into login from people where display_name = 'Ahmad' and workspace_id = ws;
  select jsonb_object_agg(display_name, id) into ids from people where workspace_id = ws and active;


  -- ── 1. Window: January opens 25 Dec 00:00 and closes 31 Dec 00:00 (Beirut) ──
  select * into w from fixed_off_window(ws, '2027-01-01');
  if w.opens_at <> '2026-12-25 00:00'::timestamp at time zone 'Asia/Beirut'
     or w.closes_at <> '2026-12-31 00:00'::timestamp at time zone 'Asia/Beirut' then
    raise exception 'FAIL window: % – %', w.opens_at, w.closes_at;
  end if;
  log := log || 'window: Jan opens 25 Dec, closes end of 30 Dec'::text;

  -- signed in as Ahmad, today (7 Dec) is before the window
  update people set auth_user_id = null where auth_user_id = login;
  update people set auth_user_id = login where id = (ids->>'Ahmad')::uuid;
  perform set_config('request.jwt.claims', json_build_object('sub', login, 'role', 'authenticated')::text, true);
  begin
    perform fixed_off_submit(jan3);
    raise exception 'FAIL: submitted before the window opened';
  exception when others then
    if sqlerrm not like 'Submissions for this month are closed%' then raise; end if;
  end;
  st := fixed_off_status('2027-01-01');
  if (st->>'is_open')::boolean then raise exception 'FAIL status says open'; end if;
  if jsonb_array_length(st->'dates') <> 5 then raise exception 'FAIL Jan 2027 should list 5 Sundays, got %', st->'dates'; end if;
  log := log || 'window: closed before it opens; Jan 2027 lists 5 Sundays'::text;

  -- open the window for the rest of the test (rolled back at the end)
  update fixed_off_settings set opens_days_before = 60 where workspace_id = ws;

  -- ── 2. Weekday rule ──
  begin
    perform fixed_off_submit('2027-01-04');
    raise exception 'FAIL: Monday accepted';
  exception when others then
    if sqlerrm not like 'That day is not the fixed day off weekday%' then raise; end if;
  end;
  log := log || 'weekday: a Monday is refused'::text;

  -- ── 3. Cap 3 (CS override = 3): five agents compete for week 1 (Sun 3 Jan) ──
  if fixed_off_cap(ws, cs) <> 3 then raise exception 'FAIL CS cap is %', fixed_off_cap(ws, cs); end if;
  n := 0;
  for r in select to_jsonb(x) from unnest(array['Ahmad','Alaa','Ali','Charbel','Farah']) x loop
    update people set auth_user_id = null where auth_user_id = login;
    update people set auth_user_id = login where id = (ids->>(r#>>'{}'))::uuid;
    begin
      perform fixed_off_submit(jan3);
      n := n + 1;
      log := log || format('demo: %s gets Sun 3 Jan (%s of 3)', r#>>'{}', n);
    exception when others then
      if sqlerrm not like 'That week is full%' then raise; end if;
      st := fixed_off_status('2027-01-01');
      log := log || format('demo: %s refused, "%s"; their tab shows 3 Jan %s/%s and %s open week(s)', r#>>'{}', sqlerrm,
        st->'dates'->0->>'taken', st->'dates'->0->>'cap',
        (select count(*) from jsonb_array_elements(st->'dates') e where (e->>'taken')::int < (e->>'cap')::int));
    end;
  end loop;
  if n <> 3 then raise exception 'FAIL: % got week 1, expected 3', n; end if;

  -- ── 4. One per month; moving keeps the count right ──
  update people set auth_user_id = null where auth_user_id = login;
  update people set auth_user_id = login where id = (ids->>'Alaa')::uuid;
  begin
    perform fixed_off_submit(jan10);
    raise exception 'FAIL: second day in the month accepted';
  exception when others then
    if sqlerrm not like 'You already have your fixed day off this month%' then raise; end if;
  end;
  select id into v_id from fixed_days_off where person_id = (ids->>'Alaa')::uuid and date = jan3;
  perform fixed_off_submit(jan10, v_id);
  select count(*) into n from fixed_days_off where team_id = cs and date = jan3;
  if n <> 2 then raise exception 'FAIL after move 3 Jan has %', n; end if;
  log := log || 'limit: a 2nd day is refused; moving Alaa to 10 Jan frees a place on 3 Jan (2/3)'::text;

  -- ── 5. Per-team override vs default ──
  update team_rules set fixed_off_cap = null where team_id = cs;
  update fixed_off_settings set default_cap = 2 where workspace_id = ws;
  if fixed_off_cap(ws, cs) <> 2 then raise exception 'FAIL default cap not used'; end if;
  update people set auth_user_id = null where auth_user_id = login;
  update people set auth_user_id = login where id = (ids->>'Charbel')::uuid;
  begin
    perform fixed_off_submit(jan3);
    raise exception 'FAIL: default cap 2 not enforced';
  exception when others then
    if sqlerrm not like 'That week is full%' then raise; end if;
  end;
  update team_rules set fixed_off_cap = 4 where team_id = cs;
  perform fixed_off_submit(jan3);
  update team_rules set fixed_off_cap = 3 where team_id = cs;
  update fixed_off_settings set default_cap = 3 where workspace_id = ws;
  if fixed_off_cap(ws, 'dc8a7686-3b06-486b-81a8-be228c9831b1') <> 3 then raise exception 'FAIL FF should use default 3'; end if;
  log := log || 'cap: no team rule uses the default (2 refused the 3rd); CS override 4 lets the 4th in; FF uses default 3'::text;

  -- ── 6. No repeat: Hani had the 1st Sunday in December ──
  delete from fixed_days_off where person_id = (ids->>'Charbel')::uuid and date = jan3;  -- back to 2/3
  insert into fixed_days_off(workspace_id, person_id, team_id, month, date, source)
    values (ws, (ids->>'Hani')::uuid, cs, '2026-12-01', '2026-12-06', 'lead');
  update people set auth_user_id = null where auth_user_id = login;
  update people set auth_user_id = login where id = (ids->>'Hani')::uuid;
  st := fixed_off_status('2027-01-01');
  if not (st->'dates'->0->>'repeat_blocked')::boolean then raise exception 'FAIL status does not flag the repeat'; end if;
  begin
    perform fixed_off_submit(jan3);
    raise exception 'FAIL: repeat accepted';
  exception when others then
    if sqlerrm not like 'You had the same week of the month recently%' then raise; end if;
  end;
  update fixed_off_settings set no_repeat_months = 0 where workspace_id = ws;
  st := fixed_off_status('2027-01-01');
  if (st->'dates'->0->>'repeat_blocked')::boolean then raise exception 'FAIL no_repeat_months = 0 should turn it off'; end if;
  update fixed_off_settings set no_repeat_months = 1 where workspace_id = ws;
  perform fixed_off_submit(jan10);
  log := log || 'fairness: Hani (1st Sunday in Dec) cannot take 1st Sunday of Jan; 2nd is fine; setting 0 turns it off'::text;

  -- ── 7. Sunday rule vs the preferred (second) day off ──
  -- 3 Jan is in the week starting Mon 28 Dec.
  insert into preferences(person_id, week_start, dayoff_p1) values ((ids->>'Hussein')::uuid, '2026-12-28', 0);
  update people set auth_user_id = null where auth_user_id = login;
  update people set auth_user_id = login where id = (ids->>'Hussein')::uuid;
  begin
    perform fixed_off_submit(jan3);
    raise exception 'FAIL: clash accepted';
  exception when others then
    if sqlerrm not like 'Your preferred day off that week is the same day%' then raise; end if;
  end;
  update preferences set dayoff_p1 = 3 where person_id = (ids->>'Hussein')::uuid and week_start = '2026-12-28';
  perform fixed_off_submit(jan3);
  -- and the other way round: with the fixed Sunday in place, Sunday can't be a preferred day off that week
  begin
    update preferences set dayoff_p2 = 0 where person_id = (ids->>'Hussein')::uuid and week_start = '2026-12-28';
    raise exception 'FAIL: preference clash accepted';
  exception when others then
    if sqlerrm not like 'You already have your fixed day off on that day this week%' then raise; end if;
  end;
  -- another week is fine
  insert into preferences(person_id, week_start, dayoff_p1) values ((ids->>'Hussein')::uuid, '2027-01-04', 0);
  log := log || 'sunday rule: fixed Sunday refused when Sunday is the preferred day off; and the reverse; other weeks unaffected'::text;

  -- ── 8. Team day-off choices ──
  update team_rules set dayoff_weekdays = '{1,2,3}' where team_id = cs;
  begin
    insert into preferences(person_id, week_start, dayoff_p1) values ((ids->>'Kareen')::uuid, '2027-01-04', 5);
    raise exception 'FAIL: Friday accepted for CS';
  exception when others then
    if sqlerrm not like 'That day off is not one your team can choose%' then raise; end if;
  end;
  insert into preferences(person_id, week_start, dayoff_p1) values ((ids->>'Kareen')::uuid, '2027-01-04', 2);
  log := log || 'team choices: CS limited to Mon–Wed refuses Friday, accepts Tuesday'::text;

  -- ── 9. Lead override with warnings; agents cannot undo it ──
  update people set auth_user_id = null where auth_user_id = login;
  update people set auth_user_id = login where id = (ids->>'Elio')::uuid;
  r := fixed_off_set((ids->>'Maroun')::uuid, jan3);   -- 3 Jan is full again (Ahmad, Ali, Hussein)
  if jsonb_array_length(r->'warnings') = 0 then raise exception 'FAIL: over-cap set without warning'; end if;
  log := log || format('lead: placed Maroun over the cap with warning "%s"', r->'warnings'->>0);
  update people set auth_user_id = null where auth_user_id = login;
  update people set auth_user_id = login where id = (ids->>'Maroun')::uuid;
  begin
    perform fixed_off_cancel((r->>'id')::uuid);
    raise exception 'FAIL: agent removed a lead-set day';
  exception when others then
    if sqlerrm not like 'Your team lead set this day off%' then raise; end if;
  end;
  -- agents only read their own rows
  perform set_config('role', 'authenticated', true);
  select count(*) into n from fixed_days_off;
  perform set_config('role', 'postgres', true);
  if n <> 1 then raise exception 'FAIL: agent sees % fixed days off rows', n; end if;
  log := log || 'privacy: an agent reads only their own fixed day off'::text;

  -- ── 10. Submitted / not submitted for CS in January ──
  select count(distinct person_id) into n from fixed_days_off where team_id = cs and month = '2027-01-01';
  log := log || format('overview: %s of 12 CS people have a January day', n);

  raise exception 'TESTS PASSED%', E'\n' || array_to_string(log, E'\n');
end $$;

-- ───────────── Swaps ─────────────
-- Uses the published week of 7 Dec 2026: Ahmad is off Wed 9 / on Thu 10, Ali the reverse.
-- Always rolls back.
do $$
declare
  ws uuid := 'e40f784b-033d-4c35-a846-662076a9a245';
  login uuid; ids jsonb; v_id uuid; n int; log text[] := '{}';
  before_hash text; after_hash text; flag boolean; k text;
begin
  select auth_user_id into login from people where display_name = 'Ahmad' and workspace_id = ws;
  select jsonb_object_agg(display_name, id) into ids from people where workspace_id = ws and active;
  perform set_config('request.jwt.claims', json_build_object('sub', login, 'role', 'authenticated')::text, true);
  select md5(string_agg(o::text, '|' order by o.person_id)) into before_hash from week_outcomes(ws, '2026-12-07', true) o;
  select has_unpublished_changes into flag from schedule_weeks where workspace_id = ws and week_start = '2026-12-07';

  -- Ahmad asks Ali for Wed + Thu
  update people set auth_user_id = null where auth_user_id = login;
  update people set auth_user_id = login where id = (ids->>'Ahmad')::uuid;
  begin
    perform swap_request((ids->>'Jamila')::uuid, array['2026-12-09'::date]);
    raise exception 'FAIL: swap across teams accepted';
  exception when others then if sqlerrm not like 'You can only swap with someone in your team%' then raise; end if; end;
  begin
    perform swap_request((ids->>'Farah')::uuid, array['2026-12-09'::date]);
    raise exception 'FAIL: identical cells accepted';
  exception when others then if sqlerrm not like 'You both have the same%' then raise; end if; end;
  begin
    perform swap_request((ids->>'Ali')::uuid, array['2026-12-07'::date]);
    raise exception 'FAIL: past day accepted';
  exception when others then if sqlerrm not like 'You can only swap days from tomorrow on%' then raise; end if; end;
  v_id := swap_request((ids->>'Ali')::uuid, array['2026-12-09','2026-12-10']::date[], 'Family thing on Thursday');
  begin
    perform swap_request((ids->>'Ali')::uuid, array['2026-12-10'::date]);
    raise exception 'FAIL: overlapping open request accepted';
  exception when others then if sqlerrm not like 'There is already an open swap%' then raise; end if; end;
  begin
    perform swap_decide(v_id, true);
    raise exception 'FAIL: agent approved';
  exception when others then if sqlerrm not like 'Not allowed%' then raise; end if; end;
  log := log || 'request: other team, same cells, past days, overlaps and self-approval are refused'::text;

  -- Lead cannot approve before Ali accepts
  update people set auth_user_id = null where auth_user_id = login;
  update people set auth_user_id = login where id = (ids->>'Elio')::uuid;
  begin
    perform swap_decide(v_id, true);
    raise exception 'FAIL: approved before the partner accepted';
  exception when others then if sqlerrm not like 'This request is not waiting for approval%' then raise; end if; end;

  -- Ali accepts
  update people set auth_user_id = null where auth_user_id = login;
  update people set auth_user_id = login where id = (ids->>'Ali')::uuid;
  perform swap_respond(v_id, true);

  -- Lead approves
  update people set auth_user_id = null where auth_user_id = login;
  update people set auth_user_id = login where id = (ids->>'Elio')::uuid;
  perform swap_decide(v_id, true, 'OK');
  log := log || 'flow: Ahmad asks → Ali accepts → lead approves'::text;

  select pa.data->>'kind' into k from published_assignments pa join schedule_weeks w on w.id = pa.week_id
    where w.workspace_id = ws and pa.person_id = (ids->>'Ahmad')::uuid and pa.date = '2026-12-09';
  if k <> 'shift' then raise exception 'FAIL: Ahmad Wed is % after swap', k; end if;
  select pa.data->>'kind' into k from published_assignments pa join schedule_weeks w on w.id = pa.week_id
    where w.workspace_id = ws and pa.person_id = (ids->>'Ali')::uuid and pa.date = '2026-12-10';
  if k <> 'shift' then raise exception 'FAIL: Ali Thu is % after swap', k; end if;
  select kind into k from assignments where person_id = (ids->>'Ali')::uuid and date = '2026-12-09';
  if k <> 'off' then raise exception 'FAIL: draft not swapped'; end if;
  log := log || 'result: published and draft now show Ahmad on Wed / off Thu, Ali the reverse'::text;

  if (select has_unpublished_changes from schedule_weeks where workspace_id = ws and week_start = '2026-12-07') is distinct from flag then
    raise exception 'FAIL: unpublished-changes flag changed';
  end if;
  select md5(string_agg(o::text, '|' order by o.person_id)) into after_hash from week_outcomes(ws, '2026-12-07', true) o;
  if after_hash <> before_hash then raise exception 'FAIL: owed points changed after the swap'; end if;
  -- and still unchanged after re-publishing the week
  perform publish_week(ws, '2026-12-07');
  select md5(string_agg(o::text, '|' order by o.person_id)) into after_hash from week_outcomes(ws, '2026-12-07', true) o;
  if after_hash <> before_hash then raise exception 'FAIL: owed points changed after re-publishing'; end if;
  log := log || 'scoring: owed points identical after the swap and after re-publishing; no "unpublished changes" flag'::text;

  raise exception 'SWAP TESTS PASSED%', E'\n' || array_to_string(log, E'\n');
end $$;
