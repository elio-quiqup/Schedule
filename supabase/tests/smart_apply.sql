-- Smart assign drafts: who can save, who can apply, and what Apply refuses. Rolls back at the end:
-- "ALL PASSED (rolled back)" is the good outcome.
do $$
declare
  v_ws uuid; v_org uuid; owner_u uuid; lead_u uuid; agent_u uuid; owner_p uuid; lead_p uuid; t uuid; s uuid; ws2 uuid; t2 uuid; id1 uuid;
  key text; d jsonb; w jsonb; n int; m int; before_ jsonb; msg text;
  who uuid; tries int := 0;
begin
  select p.auth_user_id, p.id, p.org_id into owner_u, owner_p, v_org from people p join roles r on r.id = p.role_id where '*' = any(r.permissions) and p.active and p.auth_user_id is not null limit 1;
  select p.auth_user_id, p.id, p.workspace_id into lead_u, lead_p, v_ws from people p join roles r on r.id = p.role_id where r.name = 'Team lead' and p.active and p.auth_user_id is not null and p.org_id = v_org limit 1;
  select p.auth_user_id into agent_u from people p join roles r on r.id = p.role_id where r.name = 'Agent' and p.active and p.auth_user_id is not null and p.org_id = v_org limit 1;
  select x.team_id, x.shift_template_id into t, s from staffing_rules x join teams y on y.id = x.team_id where y.workspace_id = v_ws and x.weekday = 6 limit 1;
  if owner_u is null or lead_u is null or agent_u is null or t is null then raise exception 'FAIL: missing test people or team'; end if;
  insert into workspaces(org_id, name) values (v_org, 'tmp') returning id into ws2;
  insert into teams(workspace_id, name) values (ws2, 'tmp') returning id into t2;
  key := t || '|' || s || '|6';
  select jsonb_build_object('min', min_people, 'max', max_people) into w from staffing_rules where team_id = t and shift_template_id = s and weekday = 6;
  d := jsonb_build_object('staffing', jsonb_build_object(key, '{"min": 9, "max": 9}'::jsonb));
  w := jsonb_build_object('staffing', jsonb_build_object(key, w));

  perform set_config('role', 'authenticated', true);
  -- Only the owner applies.
  foreach who in array array[lead_u, agent_u] loop
    perform set_config('request.jwt.claims', json_build_object('sub', who, 'role', 'authenticated')::text, true);
    begin perform smart_apply(v_ws, d, w); raise exception 'FAIL: applied without being the owner';
    exception when others then if sqlerrm not like 'Only the organization owner%' then raise; end if; tries := tries + 1; end;
    begin insert into smart_rules(workspace_id, rules) values (v_ws, '{}'); raise exception 'FAIL: wrote the rules directly';
    exception when insufficient_privilege then tries := tries + 1; end;
  end loop;
  -- Agents see and save nothing.
  begin insert into smart_versions(workspace_id, name, draft, created_by) values (v_ws, 'x', '{}', (me()).id); raise exception 'FAIL: agent saved a version';
  exception when insufficient_privilege then tries := tries + 1; end;

  -- Planners save their own, only in their workspace, and can't pass one off as a copy from before an Apply.
  perform set_config('request.jwt.claims', json_build_object('sub', lead_u, 'role', 'authenticated')::text, true);
  insert into smart_versions(workspace_id, name, draft, created_by) values (v_ws, 'Mine', d, lead_p) returning id into id1;
  begin insert into smart_versions(workspace_id, name, draft, created_by) values (ws2, 'x', d, lead_p); raise exception 'FAIL: other workspace';
  exception when insufficient_privilege then tries := tries + 1; end;
  begin insert into smart_versions(workspace_id, name, draft, created_by) values (v_ws, 'x', d, owner_p); raise exception 'FAIL: under another name';
  exception when insufficient_privilege then tries := tries + 1; end;
  begin insert into smart_versions(workspace_id, name, draft, created_by, kind) values (v_ws, 'x', d, lead_p, 'before'); raise exception 'FAIL: made-up copy';
  exception when insufficient_privilege then tries := tries + 1; end;
  perform set_config('request.jwt.claims', json_build_object('sub', agent_u, 'role', 'authenticated')::text, true);
  select count(*) into n from smart_versions; if n <> 0 then raise exception 'FAIL: agent sees versions'; end if;

  -- What the owner's Apply refuses, changing nothing.
  perform set_config('request.jwt.claims', json_build_object('sub', owner_u, 'role', 'authenticated')::text, true);
  begin perform smart_apply(v_ws, d, '{}'); raise exception 'FAIL: no live values given'; exception when others then if sqlerrm not like 'The live numbers changed%' then raise; end if; end;
  begin perform smart_apply(v_ws, d, jsonb_build_object('staffing', jsonb_build_object(key, '{"min": 77, "max": null}'::jsonb))); raise exception 'FAIL: stale'; exception when others then if sqlerrm not like 'The live numbers changed%' then raise; end if; end;
  begin perform smart_apply(v_ws, jsonb_build_object('staffing', jsonb_build_object(key, '{"min": 1}'::jsonb)), w); raise exception 'FAIL: half an entry'; exception when others then if sqlerrm not like 'That draft%' then raise; end if; end;
  begin perform smart_apply(v_ws, '{"staffing": []}', w); raise exception 'FAIL: not an object'; exception when others then if sqlerrm not like 'That draft%' then raise; end if; end;
  begin perform smart_apply(v_ws, jsonb_build_object('off', jsonb_build_object(t2 || '|1', 1)), jsonb_build_object('off', jsonb_build_object(t2 || '|1', null))); raise exception 'FAIL: another workspace''s team'; exception when others then if sqlerrm not like 'A team or shift%' then raise; end if; end;
  begin perform smart_apply(v_ws, '{"settings": {"closes_weekday": 1}}', '{"settings": {"closes_weekday": 4}}'); raise exception 'FAIL: unknown setting'; exception when others then if sqlerrm not like 'That draft%' then raise; end if; end;
  begin perform smart_apply(v_ws, jsonb_build_object('free', jsonb_build_object(t, '{"week": 99, "weekend": null}'::jsonb)), jsonb_build_object('free', (select jsonb_build_object(t, jsonb_build_object('week', min_free, 'weekend', min_free_weekend)) from team_rules where team_id = t))); raise exception 'FAIL: out of range'; exception when others then if sqlerrm not like 'That draft%' then raise; end if; end;
  begin perform smart_apply(v_ws, '{}', '{}'); raise exception 'FAIL: empty'; exception when others then if sqlerrm not like 'There is nothing%' then raise; end if; end;
  select count(*) into n from smart_versions where kind = 'before'; if n <> 0 then raise exception 'FAIL: a refused Apply left a copy'; end if;

  -- Apply everything at once, then go back with the copy it kept.
  d := d || jsonb_build_object('off', jsonb_build_object(t || '|3', 5), 'settings', '{"working_days_per_week": 5, "p1_miss_points": 2.5}'::jsonb,
    'free', jsonb_build_object(t, '{"week": 4, "weekend": 3}'::jsonb), 'rules', '{"coverFirst": "hours"}'::jsonb);
  w := w || jsonb_build_object('off', jsonb_build_object(t || '|3', (select max_off from coverage_rules where team_id = t and weekday = 3)),
    'settings', (select jsonb_build_object('working_days_per_week', working_days_per_week, 'p1_miss_points', p1_miss_points) from preference_settings where workspace_id = v_ws),
    'free', (select jsonb_build_object(t, jsonb_build_object('week', min_free, 'weekend', min_free_weekend)) from team_rules where team_id = t), 'rules', '{}'::jsonb);
  id1 := smart_apply(v_ws, d, w, 'Before test');
  select min_people into n from staffing_rules where team_id = t and shift_template_id = s and weekday = 6; if n <> 9 then raise exception 'FAIL: minimum'; end if;
  select max_off into n from coverage_rules where team_id = t and weekday = 3; if n <> 5 then raise exception 'FAIL: max off'; end if;
  select min_free into n from team_rules where team_id = t; if n <> 4 then raise exception 'FAIL: free'; end if;
  if (select p1_miss_points from preference_settings where workspace_id = v_ws) <> 2.5 then raise exception 'FAIL: points'; end if;
  if (select rules->>'coverFirst' from smart_rules where workspace_id = v_ws) <> 'hours' then raise exception 'FAIL: rules'; end if;
  select draft into before_ from smart_versions where id = id1 and kind = 'before';
  if before_ - 'rules' <> w - 'rules' then raise exception 'FAIL: the copy differs: % / %', before_, w; end if;
  perform smart_apply(v_ws, before_, d);
  if (select jsonb_build_object('min', min_people, 'max', max_people) from staffing_rules where team_id = t and shift_template_id = s and weekday = 6) <> w->'staffing'->key then raise exception 'FAIL: not back'; end if;
  if (select rules from smart_rules where workspace_id = v_ws) <> '{}' then raise exception 'FAIL: rules not back'; end if;
  if tries <> 8 then raise exception 'FAIL: % of 8 refusals', tries; end if;

  perform set_config('role', 'anon', true);
  begin perform smart_apply(v_ws, d, w); raise exception 'FAIL: signed out'; exception when insufficient_privilege then null; end;
  raise exception 'ALL PASSED (rolled back)';
end $$;
