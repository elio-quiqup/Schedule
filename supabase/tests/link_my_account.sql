-- SQL tests for link_my_account (Google sign-in linking). Fake sign-in accounts are created inside the
-- transaction, which ALWAYS rolls back: the last statement raises 'TESTS PASSED …'.
do $$
declare
  ws uuid := 'e40f784b-033d-4c35-a846-662076a9a245';
  ids jsonb; elio uuid; ahmad uuid; farah uuid; lead_uid uuid; agent_uid uuid;
  x uuid := gen_random_uuid(); y uuid := gen_random_uuid(); z uuid := gen_random_uuid(); w uuid := gen_random_uuid();
  r uuid; moved uuid; log text[] := '{}';
  as_user text := '{"sub":"%s","role":"authenticated"}';
begin
  select jsonb_object_agg(display_name, id) into ids from people where workspace_id = ws and active;
  elio := (ids->>'Elio')::uuid; ahmad := (ids->>'Ahmad')::uuid; farah := (ids->>'Farah')::uuid;
  select id into lead_uid from auth.users where email = 'lead@cadence.test';
  select id into agent_uid from auth.users where email = 'agent@cadence.test';
  if lead_uid is null or agent_uid is null or farah is null then raise exception 'FAIL: fixtures missing'; end if;
  update people set email = null where id = farah;
  update people set email = null where id = (ids->>'Alaa')::uuid;                        -- someone the agent persona can move to
  update organizations set sign_in_open = true where id = ws_org(ws);                    -- 0 to 5: sign-in open
  update people set auth_user_id = null where auth_user_id = lead_uid;                   -- the lead persona holds Elio's row
  update people set auth_user_id = lead_uid where id = elio;

  -- 0. An unconfirmed sign-up never links, even with a matching email.
  update people set email = 'link-test-u@quiqup.com' where id = farah;
  insert into auth.users (id, email, raw_app_meta_data) values (gen_random_uuid(), 'link-test-u@quiqup.com', '{}') returning id into r;
  perform set_config('request.jwt.claims', format(as_user, r), true);
  if link_my_account() is not null or (select auth_user_id from people where id = farah) is not null then
    raise exception 'FAIL: an unconfirmed account was linked';
  end if;
  update people set email = null where id = farah;
  log := log || 'an unconfirmed sign-up is never linked, not even by the sign-up trigger'::text;

  -- 1. Someone signs in BEFORE being added in People, then is added: the next visit links them.
  insert into auth.users (id, email, raw_app_meta_data, email_confirmed_at) values (x, 'link-test-x@quiqup.com', '{}', now());
  perform set_config('request.jwt.claims', format(as_user, x), true);
  if link_my_account() is not null then raise exception 'FAIL: linked before being added'; end if;
  update people set email = 'link-test-x@quiqup.com' where id = farah;
  if link_my_account() is distinct from farah then raise exception 'FAIL: added later was not linked'; end if;
  if (select auth_user_id from people where id = farah) <> x then raise exception 'FAIL: Farah not linked to x'; end if;
  if link_my_account() is distinct from farah then raise exception 'FAIL: second call changed the link'; end if;
  log := log || 'added in People after the first sign-in: linked on the next visit; calling again changes nothing'::text;

  -- 2. A real account takes a row a test persona is using (Ahmad's, held by the agent persona).
  update people set email = 'link-test-y@quiqup.com' where id = ahmad;
  insert into auth.users (id, email, raw_app_meta_data, email_confirmed_at) values (y, 'LINK-TEST-Y@quiqup.com', '{}', now());
  perform set_config('request.jwt.claims', format(as_user, y), true);
  if link_my_account() is distinct from ahmad then raise exception 'FAIL: real account did not take the persona''s row'; end if;
  log := log || 'a real account takes the row a test persona was using (email case ignored)'::text;

  -- 3. The agent persona moves to an agent with no login and no email.
  perform set_config('request.jwt.claims', format(as_user, agent_uid), true);
  moved := link_my_account();
  if moved is null or moved in (ahmad, farah, elio) then raise exception 'FAIL: agent persona moved to %', moved; end if;
  if exists (select 1 from people p join roles ro on ro.id = p.role_id where p.id = moved
             and ('*' = any(ro.permissions) or 'tasks.manage' = any(ro.permissions) or coalesce(p.email, '') <> '')) then
    raise exception 'FAIL: agent persona moved to a manager or someone with an email';
  end if;
  log := log || format('the agent persona moves to %s (an agent with no login or email)', (select display_name from people where id = moved));

  -- 4. Once the lead's row is taken, the lead persona has no one.
  update people set email = 'link-test-z@quiqup.com' where id = elio;
  insert into auth.users (id, email, raw_app_meta_data, email_confirmed_at) values (z, 'link-test-z@quiqup.com', '{}', now());
  perform set_config('request.jwt.claims', format(as_user, z), true);
  if link_my_account() is distinct from elio then raise exception 'FAIL: real lead not linked'; end if;
  perform set_config('request.jwt.claims', format(as_user, lead_uid), true);
  if link_my_account() is not null then raise exception 'FAIL: lead persona still linked'; end if;
  log := log || 'the lead persona stops once the real lead has signed in'::text;

  -- 5. A row held by another REAL account is never taken; nobody signed in gets nothing.
  insert into auth.users (id, email, raw_app_meta_data, email_confirmed_at) values (w, 'link-test-w@quiqup.com', '{}', now());
  update people set email = 'link-test-w@quiqup.com' where id = farah;   -- a lead changes the email of a linked person
  perform set_config('request.jwt.claims', format(as_user, w), true);
  if link_my_account() is not null then raise exception 'FAIL: took a row held by a real account'; end if;
  if (select auth_user_id from people where id = farah) <> x then raise exception 'FAIL: Farah''s link changed'; end if;
  perform set_config('request.jwt.claims', '{}', true);
  if link_my_account() is not null then raise exception 'FAIL: no login got a person'; end if;
  if has_function_privilege('anon', 'public.link_my_account()', 'execute') then raise exception 'FAIL: anon can call it'; end if;
  log := log || 'a row held by a real account is never taken; no login gets nothing; anon has no access'::text;

  -- 6. Sign-in closed: a confirmed company account with a matching email is not linked. Whoever is linked stays in.
  declare q uuid := gen_random_uuid(); who uuid := (ids->>'Charbel')::uuid; n int; sw uuid; fx uuid;
  begin
    update organizations set sign_in_open = false where id = ws_org(ws);
    update people set auth_user_id = null, email = 'link-test-q@quiqup.com' where id = who;
    insert into auth.users (id, email, raw_app_meta_data, email_confirmed_at) values (q, 'link-test-q@quiqup.com', '{}', now());
    perform set_config('request.jwt.claims', format(as_user, q), true);
    if link_my_account() is not null or (select auth_user_id from people where id = who) is not null then
      raise exception 'FAIL: linked while sign-in is closed';
    end if;
    perform set_config('role', 'authenticated', true);
    select count(*) into n from people;
    if n <> 0 then raise exception 'FAIL: an unlinked account reads % people', n; end if;
    -- the unlinked account can't open the door for itself
    update organizations set sign_in_open = true where true;
    get diagnostics n = row_count;
    if n <> 0 then raise exception 'FAIL: an unlinked account opened sign-in'; end if;
    -- nor answer or cancel other people's swaps and fixed days off
    perform set_config('role', 'postgres', true);
    insert into swap_requests(workspace_id, requester_id, partner_id, dates, before)
      values (ws, elio, farah, array[current_date + 1], '{}'::jsonb) returning id into sw;
    insert into fixed_days_off(workspace_id, person_id, month, date, source) values (ws, farah, '2031-01-01', '2031-01-05', 'agent') returning id into fx;
    perform set_config('role', 'authenticated', true);
    for n in 1..3 loop
      begin
        if n = 1 then perform swap_respond(sw, true); elsif n = 2 then perform swap_cancel(sw); else perform fixed_off_cancel(fx); end if;
        raise exception 'FAIL: an unlinked account got past check %', n;
      exception when others then if sqlerrm <> 'Not allowed' then raise; end if;
      end;
    end loop;
    -- nor can an agent (the row rule asks for org.manage)
    perform set_config('request.jwt.claims', format(as_user, agent_uid), true);
    update organizations set sign_in_open = true where true;
    get diagnostics n = row_count;
    if n <> 0 then raise exception 'FAIL: an agent opened sign-in'; end if;
    -- someone already linked keeps working
    perform set_config('request.jwt.claims', format(as_user, z), true);
    if link_my_account() is distinct from elio then raise exception 'FAIL: a linked person was shut out'; end if;
    -- the owner opens it, and the same account is linked
    update organizations set sign_in_open = true where id = ws_org(ws);
    get diagnostics n = row_count;
    if n <> 1 then raise exception 'FAIL: the owner could not open sign-in'; end if;
    perform set_config('request.jwt.claims', format(as_user, q), true);
    if link_my_account() is distinct from who then raise exception 'FAIL: not linked after opening'; end if;
    perform set_config('role', 'postgres', true);
    log := log || 'sign-in closed: nobody new is linked, only the owner can open it, linked people stay in'::text;
  end;

  raise exception 'TESTS PASSED: %', array_to_string(log, ' · ');
end $$;
