-- Who may change roles and people. Always rolls back: success is the error "TESTS PASSED".
do $$
declare
  o uuid; ws uuid; r_owner uuid; r_admin uuid; r_mgr uuid; r_agent uuid; r_new uuid; r_other uuid; o2 uuid;
  lead people; owner_id uuid; admin_id uuid; mgr2 uuid; ag uuid; x uuid; u uuid; n int; s text;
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

  -- 4. As an owner: everyone but themselves.
  update people set role_id = r_owner where id = lead.id;
  perform set_config('role', 'authenticated', true);
  update people set role_id = r_owner where id = ag; update people set role_id = r_agent where id = ag; update people set active = false where id = owner_id;
  begin update people set role_id = r_agent where id = lead.id; raise exception 'FAIL: owner stepped down alone'; exception when raise_exception then if sqlerrm like 'FAIL%' then raise; end if; end;
  perform set_config('role', 'postgres', true);

  -- 5. An agent and a visitor: nothing.
  update people set role_id = r_agent where id = lead.id;
  perform set_config('role', 'authenticated', true);
  update people set role_id = r_owner where id in (lead.id, ag); get diagnostics n = row_count; if n <> 0 then raise exception 'FAIL: agent changed a role'; end if;
  perform set_config('role', 'anon', true);
  begin perform 1 from people; raise exception 'FAIL: anon reads people'; exception when insufficient_privilege then null; end;
  begin perform 1 from roles; raise exception 'FAIL: anon reads roles'; exception when insufficient_privilege then null; end;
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
