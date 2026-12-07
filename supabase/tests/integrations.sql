-- SQL tests for integrations: secrets stay hidden, matching, enable/disable, refresh bookkeeping.
-- Runs as real people by lending one login inside a single transaction and ALWAYS rolls back:
-- the last statement raises 'TESTS PASSED …'.
do $$
declare
  ws uuid := 'e40f784b-033d-4c35-a846-662076a9a245';
  login uuid; ids jsonb; integ uuid; v jsonb; n int; err text; log text[] := '{}'; r record;
begin
  select auth_user_id into login from people where display_name = 'Ahmad' and workspace_id = ws;
  select jsonb_object_agg(display_name, id) into ids from people where workspace_id = ws and active;
  delete from integrations where workspace_id = ws and provider = 'maqsam';

  -- The Edge Function (service role) stores tested credentials in Vault.
  update people set email = 'farah.test@example.com' where id = (ids->>'Farah')::uuid;
  integ := integration_store(ws, 'maqsam', '{"host":"maqsam.com"}', '{"key_id":"K","secret":"TOPSECRET"}', '••••CRET', (ids->>'Elio')::uuid);
  if (select secret from integration_secret(ws, 'maqsam')) <> '{"key_id":"K","secret":"TOPSECRET"}' then raise exception 'FAIL: secret round trip'; end if;
  if not (select enabled from integrations where id = integ) then raise exception 'FAIL: not enabled after connect'; end if;
  log := log || 'credentials stored in Vault and read back by the service'::text;

  perform integration_report(integ, true, 'ok', null, null, jsonb_build_array(
    jsonb_build_object('external_id', 'a1', 'name', 'Farah N', 'email', 'FARAH.TEST@example.com', 'label', 'Available', 'tone', 'available'),
    jsonb_build_object('external_id', 'a2', 'name', 'Charbel G', 'email', 'charbel.other@example.com', 'label', 'Away', 'tone', 'away'),
    jsonb_build_object('external_id', 'a3', 'name', 'Someone Else', 'email', 'x@example.com', 'label', 'Absent', 'tone', 'offline')));
  if (select count(*) from integration_agents where integration_id = integ) <> 3 then raise exception 'FAIL: agents cached'; end if;

  -- An agent (Ahmad) sees statuses but never the secret or the settings tables.
  perform set_config('request.jwt.claims', json_build_object('sub', login, 'role', 'authenticated')::text, true);
  set local role authenticated;
  if (select count(*) from integrations) <> 0 or (select count(*) from integration_agents) <> 0 then raise exception 'FAIL: agent reads settings tables'; end if;
  begin perform integration_secret(ws, 'maqsam'); raise exception 'FAIL: agent read the secret';
  exception when insufficient_privilege then null; end;
  begin perform 1 from vault.decrypted_secrets limit 1; raise exception 'FAIL: agent read vault';
  exception when insufficient_privilege then null; end;
  begin perform integration_set_enabled(ws, 'maqsam', false); raise exception 'FAIL: agent disabled';
  exception when others then err := sqlerrm; end;
  if err <> 'Not allowed' then raise exception 'FAIL agent disable message: %', err; end if;
  v := presence_board(ws);
  if jsonb_array_length(v->'rows') <> 1 or v->'rows'->0->>'person_id' <> ids->>'Farah' or v->'rows'->0->>'label' <> 'Available' then
    raise exception 'FAIL: board rows %', v;
  end if;
  if (v::text) like '%TOPSECRET%' then raise exception 'FAIL: secret on the board'; end if;
  log := log || 'agents see matched statuses only; no secrets, no settings, can''t change anything'::text;
  reset role;

  -- Elio (lead) links Charbel by hand, marks a3 "not ours".
  update people set auth_user_id = null where auth_user_id = login;
  update people set auth_user_id = login where id = (ids->>'Elio')::uuid;
  set local role authenticated;
  perform integration_link(integ, 'a2', (ids->>'Charbel')::uuid, false);
  perform integration_link(integ, 'a3', null, true);
  select count(*) filter (where how = 'manual') as manual, count(*) filter (where how = 'email') as email,
    count(*) filter (where how = 'ignored') as ignored
    into r from integration_agent_list(integ);
  if r.manual <> 1 or r.email <> 1 or r.ignored <> 1 then raise exception 'FAIL: link counts %', r; end if;
  if jsonb_array_length(presence_board(ws)->'rows') <> 2 then raise exception 'FAIL: two people after manual link'; end if;
  log := log || 'email match is case-insensitive; manual links and "not ours" work'::text;

  -- Linking Farah by hand to a2 moves her off her email match.
  perform integration_link(integ, 'a2', (ids->>'Farah')::uuid, false);
  if (select count(*) from jsonb_array_elements(presence_board(ws)->'rows') x where x->>'person_id' = ids->>'Farah') <> 1 then raise exception 'FAIL: person on two agents'; end if;
  perform integration_link(integ, 'a2', null, false);  -- back to automatic
  log := log || 'one platform agent per person'::text;

  -- Disabled: nothing from it appears, and it isn't claimed for refresh.
  perform integration_set_enabled(ws, 'maqsam', false);
  v := presence_board(ws);
  if jsonb_array_length(v->'rows') <> 0 or jsonb_array_length(v->'sources') <> 0 then raise exception 'FAIL: disabled still shows %', v; end if;
  reset role;
  if exists (select 1 from integration_claim(ws, 0)) then raise exception 'FAIL: disabled integration claimed'; end if;
  set local role authenticated;
  perform integration_set_enabled(ws, 'maqsam', true);
  if jsonb_array_length(presence_board(ws)->'rows') <> 1 then raise exception 'FAIL: re-enabled shows nothing'; end if;
  log := log || 'disabled integrations show nothing and are never called'::text;
  reset role;

  -- Refresh bookkeeping: one claim per interval; failures keep old statuses and back off.
  select count(*) into n from integration_claim(ws, 30);
  if n <> 1 then raise exception 'FAIL: first claim %', n; end if;
  select count(*) into n from integration_claim(ws, 30);
  if n <> 0 then raise exception 'FAIL: second claim within 30 s'; end if;
  perform integration_report(integ, false, 'rate_limited', 'Too many requests', now() + interval '2 minutes', null);
  if (select health from integrations where id = integ) <> 'rate_limited' then raise exception 'FAIL: health'; end if;
  if (select count(*) from integration_agents where integration_id = integ) <> 3 then raise exception 'FAIL: old statuses dropped on error'; end if;
  update integrations set last_attempt_at = now() - interval '1 hour' where id = integ;
  if exists (select 1 from integration_claim(ws, 30)) then raise exception 'FAIL: claimed during retry_after'; end if;
  log := log || 'one refresh at a time; errors keep the last statuses and wait before retrying'::text;

  -- status_since stays when the status doesn't change, and moves when it does.
  update integration_agents set status_since = now() - interval '1 hour' where integration_id = integ and external_id = 'a1';
  perform integration_report(integ, true, 'ok', null, null, jsonb_build_array(
    jsonb_build_object('external_id', 'a1', 'name', 'Farah N', 'email', 'farah.test@example.com', 'label', 'Available', 'tone', 'available'),
    jsonb_build_object('external_id', 'a2', 'name', 'Charbel G', 'email', 'charbel.other@example.com', 'label', 'Busy', 'tone', 'busy')));
  if (select status_since from integration_agents where integration_id = integ and external_id = 'a1') > now() - interval '50 minutes' then raise exception 'FAIL: since moved'; end if;
  if (select status_since from integration_agents where integration_id = integ and external_id = 'a2') < now() - interval '1 minute' then raise exception 'FAIL: since kept on change'; end if;
  if exists (select 1 from integration_agents where integration_id = integ and external_id = 'a3') then raise exception 'FAIL: gone agent kept'; end if;
  if (select health from integrations where id = integ) <> 'ok' then raise exception 'FAIL: health not reset'; end if;
  log := log || '"since" kept while unchanged; agents gone from the platform are dropped'::text;

  -- Disconnect deletes the Vault secret too.
  set local role authenticated;
  perform integration_remove(ws, 'maqsam');
  reset role;
  if exists (select 1 from vault.secrets where name = 'integration:' || integ::text) then raise exception 'FAIL: secret left in Vault'; end if;
  log := log || 'disconnect deletes the credentials'::text;

  raise exception 'TESTS PASSED: %', array_to_string(log, ' · ');
end $$;
