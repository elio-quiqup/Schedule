-- Who may change roles and people. Always rolls back: success is the error "TESTS PASSED".
do $$
declare
  o uuid; ws uuid; r_owner uuid; r_admin uuid; r_mgr uuid; r_agent uuid; r_new uuid; r_other uuid; o2 uuid;
  lead people; agp people; ws2 uuid; tm2 uuid; far uuid; nowhere uuid; owner_id uuid; admin_id uuid; mgr2 uuid; ag uuid; x uuid; rr uuid; u uuid; n int; s text;
begin
  select p.* into lead from people p join auth.users au on au.id = p.auth_user_id where au.email = 'lead@cadence.test';
  o := lead.org_id; ws := lead.workspace_id; u := lead.auth_user_id;
  select id into r_owner from roles where org_id = o and '*' = any(permissions) limit 1;
  select id into r_admin from roles where org_id = o and name = 'Admin';
  select id into r_mgr from roles where org_id = o and name = 'Manager';
  select id into r_agent from roles where org_id = o and name = 'Agent';
  insert into organizations(name, slug, is_test) values ('T-other', 't-other', true) returning id into o2;
  insert into roles(org_id, name, permissions) values (o2, 'T-theirs', '{}') returning id into r_other;
  insert into people(org_id, workspace_id, full_name, display_name, role_id) values (o, ws, 'T-owner', 'T-owner', r_owner) returning id into owner_id;
  insert into people(org_id, workspace_id, full_name, display_name, role_id) values (o, ws, 'T-admin', 'T-admin', r_admin) returning id into admin_id;
  insert into people(org_id, workspace_id, full_name, display_name, role_id) values (o, ws, 'T-mgr', 'T-mgr', r_mgr) returning id into mgr2;
  insert into people(org_id, workspace_id, full_name, display_name, role_id) values (o, ws, 'T-agent', 'T-agent', r_agent) returning id into ag;
  perform set_config('request.jwt.claims', json_build_object('sub', u, 'role', 'authenticated')::text, true);

  -- 1. As a manager: every way up is refused.
  update people set role_id = r_mgr where id = lead.id;
  perform set_config('role', 'authenticated', true);
  foreach s in array array[
    format('update people set role_id = %L where id = %L', r_owner, lead.id),
    format('update people set role_id = %L where id = %L', r_agent, lead.id),
    format('update people set active = false where id = %L', lead.id),
    format('delete from people where id = %L', lead.id),
    format('update people set auth_user_id = null where id = %L', lead.id),
    format('update people set auth_user_id = %L where id = %L', gen_random_uuid(), ag),
    format('update people set role_id = %L where id = %L', r_owner, ag),
    format('update people set role_id = %L where id = %L', r_admin, ag),
    format('update people set role_id = %L where id = %L', r_other, ag),
    format('update people set role_id = %L where id = %L', r_agent, admin_id),
    format('update people set email = %L where id = %L', 't-me@quiqup.com', owner_id),
    format('update people set email = %L where id = %L', 't-me@quiqup.com', admin_id),
    format('update people set active = false where id = %L', owner_id),
    format('delete from people where id = %L', owner_id),
    format('insert into people(org_id, workspace_id, full_name, display_name, role_id) values (%L, %L, ''T-z'', ''T-z'', %L)', o, ws, r_owner),
    format('insert into people(org_id, workspace_id, full_name, display_name, auth_user_id) values (%L, %L, ''T-z'', ''T-z'', %L)', o, ws, gen_random_uuid()),
    format('insert into people(org_id, workspace_id, full_name, display_name, role_id) values (%L, %L, ''T-z'', ''T-z'', %L) on conflict (id) do update set role_id = excluded.role_id', o, ws, r_owner),
    format('insert into people(id, org_id, workspace_id, full_name, display_name, role_id) values (%L, %L, %L, ''T-z'', ''T-z'', %L) on conflict (id) do update set role_id = excluded.role_id', lead.id, o, ws, r_agent),
    format('insert into people(id, org_id, workspace_id, full_name, display_name, role_id, email) values (%L, %L, %L, ''T-z'', ''T-z'', %L, ''t-me@quiqup.com'') on conflict (id) do update set email = excluded.email', admin_id, o, ws, r_agent)
  ] loop
    begin execute s; raise exception 'FAIL: allowed: %', s; exception when raise_exception then if sqlerrm like 'FAIL%' then raise; end if; end;
  end loop;
  -- Roles need org.manage: a manager changes nothing.
  update roles set permissions = '{*}' where id = r_mgr; get diagnostics n = row_count; if n <> 0 then raise exception 'FAIL: manager edited a role'; end if;
  begin insert into roles(org_id, name, permissions) values (o, 'T-r', '{}'); raise exception 'FAIL: manager added a role'; exception when insufficient_privilege then null; end;

  -- 2. A manager's normal work still goes through, also saving the whole form without a change of access.
  insert into people(org_id, workspace_id, full_name, display_name, role_id, email) values (o, ws, 'T-hire', 'T-hire', r_agent, 't-hire@quiqup.com') returning id into x;
  update people set role_id = r_mgr, email = 't-hire2@quiqup.com' where id = x;
  update people set active = false where id = x; update people set active = true where id = x;
  update people set role_id = r_agent where id = mgr2;
  update people set display_name = 'T-o', role_id = r_owner, email = email, active = true where id = owner_id; get diagnostics n = row_count; if n <> 1 then raise exception 'FAIL: renaming an owner'; end if;
  update people set display_name = 'T-me', role_id = r_mgr, active = true where id = lead.id; get diagnostics n = row_count; if n <> 1 then raise exception 'FAIL: own name'; end if;
  perform set_config('role', 'postgres', true);

  -- 3. As an admin: managers and roles yes, Owner no.
  update people set role_id = r_admin where id = lead.id;
  perform set_config('role', 'authenticated', true);
  update people set role_id = r_mgr where id = ag; update people set role_id = r_admin where id = ag;
  insert into roles(org_id, name, permissions) values (o, 'T-r', '{schedule.edit,settings.manage}') returning id into r_new;
  update roles set permissions = '{schedule.edit}' where id = r_new; get diagnostics n = row_count; if n <> 1 then raise exception 'FAIL: admin edits a role'; end if;
  delete from roles where id = r_new;
  update organizations set name = name where id = o; get diagnostics n = row_count; if n <> 1 then raise exception 'FAIL: admin renames the organization'; end if;
  begin update organizations set is_test = false where id = o; raise exception 'FAIL: test flag changed'; exception when insufficient_privilege then null; end;
  foreach s in array array[
    format('update roles set permissions = ''{*}'' where id = %L', r_admin),
    format('insert into roles(org_id, name, permissions) values (%L, ''T-r2'', ''{schedule.edit,*}'')', o),
    format('update roles set permissions = ''{}'' where id = %L', r_owner),
    format('delete from roles where id = %L', r_owner),
    format('update people set role_id = %L where id = %L', r_owner, ag),
    format('update people set role_id = %L where id = %L', r_agent, owner_id),
    format('update people set role_id = %L where id = %L', r_mgr, lead.id)
  ] loop
    begin execute s; raise exception 'FAIL: admin: %', s; exception when raise_exception then if sqlerrm like 'FAIL%' then raise; end if; end;
  end loop;
  perform set_config('role', 'postgres', true);

  -- 4. As an owner: everyone's role but their own, and the Owner role only by handing it over.
  update people set role_id = r_owner where id = lead.id;
  perform set_config('role', 'authenticated', true);
  update people set role_id = r_admin where id = ag; update people set role_id = r_agent where id = ag;
  foreach s in array array[
    format('update people set role_id = %L where id = %L', r_owner, ag),
    format('update people set role_id = %L where id = %L', r_agent, owner_id),
    format('update people set active = false where id = %L', owner_id),
    format('delete from people where id = %L', owner_id),
    format('update people set role_id = %L where id = %L', r_agent, lead.id),
    format('insert into people(org_id, workspace_id, full_name, display_name, role_id) values (%L, %L, ''T-z'', ''T-z'', %L)', o, ws, r_owner),
    format('insert into roles(org_id, name, permissions) values (%L, ''T-r2'', ''{*}'')', o),
    format('insert into roles(org_id, name, permissions, is_system) values (%L, ''T-r2'', ''{}'', true)', o),
    format('update roles set permissions = ''{*}'' where id = %L', r_admin),
    format('update roles set permissions = ''{org.manage}'' where id = %L', r_owner),
    format('update roles set permissions = ''{*,org.manage}'' where id = %L', r_owner),
    format('update roles set is_system = false where id = %L', r_owner),
    format('delete from roles where id = %L', r_owner),
    format('delete from roles where id = %L', r_admin),  -- T-admin has it
    format('select transfer_ownership(%L, %L)', lead.id, r_admin),       -- self
    format('select transfer_ownership(%L, %L)', ag, r_admin),            -- never signed in
    format('select transfer_ownership(%L, %L)', gen_random_uuid(), r_admin)
  ] loop
    begin execute s; raise exception 'FAIL: owner: %', s; exception when raise_exception then if sqlerrm like 'FAIL%' then raise; end if; end;
  end loop;
  perform set_config('role', 'postgres', true);

  -- 4b. Handing it over: only by the owner, to someone in the org who signs in for real; then there is exactly one.
  select p.* into agp from people p join auth.users au on au.id = p.auth_user_id where au.email = 'agent@cadence.test';
  perform set_config('role', 'authenticated', true);
  begin perform transfer_ownership(agp.id, r_admin); raise exception 'FAIL: test sign-in owns it'; exception when raise_exception then if sqlerrm not like 'That''s a test sign-in%' then raise; end if; end;
  perform set_config('role', 'postgres', true);
  update auth.users set raw_app_meta_data = '{}' where id = agp.auth_user_id;
  update people set active = false where id = agp.id;
  perform set_config('role', 'authenticated', true);
  begin perform transfer_ownership(agp.id, r_admin); raise exception 'FAIL: deactivated owner'; exception when raise_exception then if sqlerrm like 'FAIL%' then raise; end if; end;
  perform set_config('role', 'postgres', true);
  update people set active = true where id = agp.id;
  foreach rr in array array[r_owner, r_mgr, r_agent, r_other, gen_random_uuid()] loop
    perform set_config('role', 'authenticated', true);
    begin perform transfer_ownership(agp.id, rr); raise exception 'FAIL: bad role for the old owner'; exception when raise_exception then if sqlerrm like 'FAIL%' then raise; end if; end;
    perform set_config('role', 'postgres', true);
  end loop;
  -- someone from another organization
  update people set org_id = o2, workspace_id = null, team_id = null where id = agp.id;
  perform set_config('role', 'authenticated', true);
  begin perform transfer_ownership(agp.id, r_admin); raise exception 'FAIL: owner from another organization'; exception when raise_exception then if sqlerrm like 'FAIL%' then raise; end if; end;
  perform set_config('role', 'postgres', true);
  update people set org_id = o, workspace_id = agp.workspace_id, team_id = agp.team_id where id = agp.id;
  -- an admin, a manager and an agent can't, a visitor can't call it
  foreach rr in array array[r_admin, r_mgr, r_agent] loop
    update people set role_id = rr where id = lead.id;
    perform set_config('role', 'authenticated', true);
    begin perform transfer_ownership(agp.id, r_admin); raise exception 'FAIL: handed over by someone else'; exception when raise_exception then if sqlerrm not like 'Only the owner%' then raise; end if; end;
    begin perform transfer_ownership(lead.id, r_admin); raise exception 'FAIL: taken'; exception when raise_exception then if sqlerrm not like 'Only the owner%' then raise; end if; end;
    perform set_config('role', 'postgres', true);
  end loop;
  if has_function_privilege('anon', 'transfer_ownership(uuid,uuid)', 'execute') then raise exception 'FAIL: anon can transfer'; end if;
  update people set role_id = r_owner where id = lead.id;
  perform set_config('role', 'authenticated', true);
  perform transfer_ownership(agp.id, r_admin);
  perform set_config('role', 'postgres', true);
  select count(*) into n from people where org_id = o and role_id = r_owner;
  if n <> 1 or (select role_id from people where id = agp.id) <> r_owner or (select role_id from people where id = lead.id) <> r_admin then raise exception 'FAIL: % owners after the handover', n; end if;
  if not exists (select 1 from audit_log where action = 'ownership_transferred' and actor_id = lead.id)
     or not exists (select 1 from notifications where person_id = agp.id and kind = 'ownership') then raise exception 'FAIL: handover not recorded'; end if;
  perform set_config('role', 'authenticated', true);
  begin perform transfer_ownership(agp.id, r_admin); raise exception 'FAIL: twice'; exception when raise_exception then if sqlerrm like 'FAIL%' then raise; end if; end;
  perform set_config('role', 'postgres', true);

  -- 4c. A manager looks after their own workspace; an admin after all of them.
  insert into workspaces(org_id, name) values (o, 'T-ws2') returning id into ws2;
  insert into teams(workspace_id, name) values (ws2, 'T-team2') returning id into tm2;
  insert into people(org_id, workspace_id, full_name, display_name, role_id) values (o, ws2, 'T-far', 'T-far', r_agent) returning id into far;
  insert into people(org_id, full_name, display_name, role_id) values (o, 'T-none', 'T-none', r_agent) returning id into nowhere;
  update people set role_id = r_mgr where id = lead.id;
  perform set_config('role', 'authenticated', true);
  foreach s in array array[
    format('update people set display_name = ''x'' where id = %L', far),
    format('update people set workspace_id = %L where id = %L', ws, far),
    format('update people set workspace_id = %L where id = %L', ws2, ag),
    format('update people set workspace_id = %L, team_id = null where id = %L', ws2, lead.id),
    format('update people set workspace_id = %L where id = %L', ws, nowhere),
    format('update people set team_id = %L where id = %L', tm2, ag),
    format('delete from people where id = %L', far),
    format('insert into people(org_id, workspace_id, full_name, display_name, role_id) values (%L, %L, ''T-z'', ''T-z'', %L)', o, ws2, r_agent),
    format('insert into people(org_id, full_name, display_name, role_id) values (%L, ''T-z'', ''T-z'', %L)', o, r_agent)
  ] loop
    begin execute s; raise exception 'FAIL: manager elsewhere: %', s; exception when raise_exception then if sqlerrm like 'FAIL%' then raise; end if; end;
  end loop;
  update people set display_name = 'T-ag' where id = ag; get diagnostics n = row_count; if n <> 1 then raise exception 'FAIL: manager in their own workspace'; end if;
  -- Teams change their people, so the same goes for them.
  delete from teams where id = tm2; get diagnostics n = row_count; if n <> 0 then raise exception 'FAIL: manager deleted a team elsewhere'; end if;
  update teams set workspace_id = ws where id = tm2; get diagnostics n = row_count; if n <> 0 then raise exception 'FAIL: manager took a team'; end if;
  begin insert into teams(workspace_id, name) values (ws2, 'T-t3'); raise exception 'FAIL: manager added a team elsewhere'; exception when insufficient_privilege then null; end;
  insert into teams(workspace_id, name) values (ws, 'T-t4') returning id into rr;
  begin update teams set workspace_id = ws2 where id = rr; raise exception 'FAIL: manager moved a team away'; exception when insufficient_privilege then null; end;
  -- Nobody writes the history by hand.
  begin insert into audit_log(org_id, actor_id, entity, action) values (o, owner_id, 'organization', 'ownership_transferred'); raise exception 'FAIL: made-up history'; exception when insufficient_privilege then null; end;
  perform set_config('role', 'postgres', true);
  update people set workspace_id = null, team_id = null where id = lead.id;
  perform set_config('role', 'authenticated', true);
  begin update people set display_name = 'x' where id = nowhere; raise exception 'FAIL: manager without a workspace'; exception when raise_exception then if sqlerrm like 'FAIL%' then raise; end if; end;
  perform set_config('role', 'postgres', true);
  update people set workspace_id = ws, team_id = lead.team_id, role_id = r_admin where id = lead.id;
  perform set_config('role', 'authenticated', true);
  if not can('settings.manage') then raise exception 'FAIL: admin settings'; end if;
  update people set workspace_id = ws2, team_id = tm2 where id = ag; get diagnostics n = row_count; if n <> 1 then raise exception 'FAIL: admin moves someone'; end if;
  perform set_config('role', 'postgres', true);

  -- 5. An agent and a visitor: nothing.
  update people set role_id = r_agent where id = lead.id;
  perform set_config('role', 'authenticated', true);
  update people set role_id = r_owner where id in (lead.id, ag); get diagnostics n = row_count; if n <> 0 then raise exception 'FAIL: agent changed a role'; end if;
  perform set_config('role', 'anon', true);
  begin perform 1 from people; raise exception 'FAIL: anon reads people'; exception when insufficient_privilege then null; end;
  begin perform 1 from roles; raise exception 'FAIL: anon reads roles'; exception when insufficient_privilege then null; end;
  begin perform 1 from organizations; raise exception 'FAIL: anon reads organizations'; exception when insufficient_privilege then null; end;
  begin perform 1 from workspaces; raise exception 'FAIL: anon reads workspaces'; exception when insufficient_privilege then null; end;
  perform set_config('role', 'postgres', true);

  -- 6. Signing in still links a profile (the app's function changes auth_user_id, a direct change can't).
  update organizations set sign_in_open = true where id = (select org_id from people where id = lead.id);
  update people set auth_user_id = null where id = lead.id;
  update auth.users set email = 't-hire2@quiqup.com', email_confirmed_at = now(), raw_app_meta_data = '{}' where id = u;
  perform set_config('role', 'authenticated', true);
  if link_my_account() is distinct from x then raise exception 'FAIL: sign-in no longer links'; end if;
  perform set_config('role', 'postgres', true);

  raise exception 'TESTS PASSED';
end $$;
