-- SQL tests for the security side of notifications: a second organisation, a login that changes hands,
-- signing out. ALWAYS rolls back: the last statement raises 'TESTS PASSED'. A failed check raises 'FAIL: …'.
do $$
declare
  ws uuid; lead people; ahmad people; o2 uuid; w2 uuid; p2 uuid; tpl uuid; tpl2 uuid; lt uuid; lt2 uuid; k2 uuid; wk date := '2027-03-01'; wid2 uuid; n int; ep text := 'https://fcm.googleapis.com/fcm/send/test-only';
begin
  select p.* into lead from people p join auth.users u on u.id = p.auth_user_id where u.email = 'lead@cadence.test';
  select p.* into ahmad from people p join auth.users u on u.id = p.auth_user_id where u.email = 'agent@cadence.test';
  ws := ahmad.workspace_id;
  select id into tpl from shift_templates where workspace_id = ws and not archived limit 1;
  select id into lt from leave_types where org_id = ahmad.org_id limit 1;
  insert into organizations(name, slug, is_test) values ('Other', 'other-test-only', true) returning id into o2;
  insert into workspaces(org_id, name) values (o2, 'W2') returning id into w2;
  insert into people(org_id, workspace_id, full_name, display_name) values (o2, w2, 'P2', 'P2') returning id into p2;
  insert into shift_templates(workspace_id, name, segments) values (w2, 'S2', '[{"start":"01:00","end":"02:00"}]') returning id into tpl2;
  insert into leave_types(org_id, name, code) values (o2, 'Secret leave', 'SL') returning id into lt2;
  insert into office_keys(workspace_id, name) values (w2, 'K2') returning id into k2;
  insert into schedule_weeks(workspace_id, week_start, version) values (w2, wk, 1) returning id into wid2;
  insert into schedule_changes(week_id, version, person_id, date, before, after, source) values (wid2, 1, p2, wk, null, '{"kind":"off"}', 'publish');
  insert into schedule_seen(week_id, person_id, last_change_id) values (wid2, p2, 1);

  -- 1. A planner in one organisation can't see or touch another.
  perform set_config('request.jwt.claims', json_build_object('sub', lead.auth_user_id, 'role', 'authenticated')::text, true);
  set local role authenticated;
  if exists (select 1 from schedule_changes where week_id = wid2) or exists (select 1 from schedule_seen where week_id = wid2) then raise exception 'FAIL: reads other org'; end if;
  begin perform publish_preview(w2, wk); raise exception 'FAIL: previewed other org'; exception when others then if sqlerrm like 'FAIL%' then raise; end if; end;
  begin perform publish_week(w2, wk); raise exception 'FAIL: published other org'; exception when others then if sqlerrm like 'FAIL%' then raise; end if; end;
  begin perform schedule_ack(wid2, 1); exception when others then null; end;
  -- 2. Draft cells: own shift and leave type work; anything from the other organisation is refused.
  insert into assignments(workspace_id, person_id, date, kind, shift_template_id) values (ws, ahmad.id, wk, 'shift', tpl);
  insert into assignments(workspace_id, person_id, date, kind, leave_type_id) values (ws, ahmad.id, wk + 1, 'leave', lt);
  update assignments set kind = 'off', shift_template_id = null where person_id = ahmad.id and date = wk;
  begin insert into assignments(workspace_id, person_id, date, kind, shift_template_id) values (ws, ahmad.id, wk + 2, 'shift', tpl2); raise exception 'FAIL: other shift'; exception when insufficient_privilege then null; end;
  begin insert into assignments(workspace_id, person_id, date, kind, leave_type_id) values (ws, ahmad.id, wk + 2, 'leave', lt2); raise exception 'FAIL: other leave type'; exception when insufficient_privilege then null; end;
  begin insert into assignments(workspace_id, person_id, date, kind, shift_template_id, key_id) values (ws, ahmad.id, wk + 2, 'shift', tpl, k2); raise exception 'FAIL: other key'; exception when insufficient_privilege then null; end;
  begin insert into assignments(workspace_id, person_id, date, kind) values (ws, p2, wk, 'off'); raise exception 'FAIL: other person'; exception when insufficient_privilege then null; end;
  reset role;
  if exists (select 1 from schedule_seen where week_id = wid2 and person_id = lead.id) then raise exception 'FAIL: ack other org'; end if;

  -- 3. Signed out: nothing is open.
  perform set_config('request.jwt.claims', '{"role":"anon"}', true);
  set local role anon;
  begin perform 1 from notifications; if found then raise exception 'FAIL: anon reads'; end if; exception when insufficient_privilege then null; end;
  begin perform push_disconnect(ep); raise exception 'FAIL: anon disconnect'; exception when insufficient_privilege then null; end;
  begin perform push_subscribe(ep, repeat('a', 87), repeat('a', 22)); raise exception 'FAIL: anon subscribe'; exception when insufficient_privilege then null; end;
  reset role;

  -- 4. Turning alerts on twice in a row gives one test message; signing out keeps the choice but drops the browser.
  perform set_config('request.jwt.claims', json_build_object('sub', ahmad.auth_user_id, 'role', 'authenticated')::text, true);
  set local role authenticated;
  perform push_subscribe(ep, repeat('a', 87), repeat('a', 22), true);
  perform push_subscribe(ep, repeat('a', 87), repeat('a', 22), true);
  reset role;
  select count(*) into n from notifications where person_id = ahmad.id and kind = 'welcome'; if n <> 1 then raise exception 'FAIL: % welcomes', n; end if;
  -- Someone else can't disconnect it.
  perform set_config('request.jwt.claims', json_build_object('sub', lead.auth_user_id, 'role', 'authenticated')::text, true);
  perform push_disconnect(ep);
  if not exists (select 1 from push_subscriptions where endpoint = ep) then raise exception 'FAIL: disconnected by someone else'; end if;
  perform set_config('request.jwt.claims', json_build_object('sub', ahmad.auth_user_id, 'role', 'authenticated')::text, true);
  perform push_disconnect(ep);
  if exists (select 1 from push_subscriptions where endpoint = ep) then raise exception 'FAIL: still connected'; end if;
  if not (select notifications_enabled from user_settings where person_id = ahmad.id) then raise exception 'FAIL: choice lost'; end if;

  -- 5. The login changes hands: the old browser is dropped.
  perform push_subscribe(ep, repeat('a', 87), repeat('a', 22));
  update people set auth_user_id = null where id = ahmad.id;
  if exists (select 1 from push_subscriptions where endpoint = ep) then raise exception 'FAIL: old login keeps alerts'; end if;

  raise exception 'TESTS PASSED (rolled back)';
end $$;
