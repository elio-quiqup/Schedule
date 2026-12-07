-- Integrations: live agent status from outside platforms (Maqsam, Freshchat, more later).
--   - One row per workspace and platform. Credentials live in Supabase Vault (encrypted); the row
--     only keeps the Vault id and the last 4 characters, so nothing secret is ever readable by a
--     signed-in user. Only the "integrations" Edge Function (service role) decrypts them.
--   - integration_agents is a cache of the platform's agents and their current status, refreshed by
--     the Edge Function at most every ~30 s per workspace, with back-off on errors and rate limits.
--   - integration_links overrides the automatic match (same email) or marks an agent "not ours".
--   - Everyone in the org can read the statuses of ENABLED integrations through presence_board().
--     Disabled integrations return nothing.

create table if not exists public.integrations (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  provider text not null check (provider ~ '^[a-z][a-z0-9_]{1,30}$'),
  enabled boolean not null default false,
  config jsonb not null default '{}'::jsonb,           -- non-secret settings (host, subdomain)
  secret_id uuid,                                      -- vault.secrets.id
  key_hint text,                                       -- e.g. "••••a1b2", for the settings page
  health text not null default 'unknown' check (health in ('unknown', 'ok', 'auth_failed', 'rate_limited', 'error')),
  health_detail text,
  last_sync_at timestamptz,                            -- last successful fetch
  last_attempt_at timestamptz,                         -- last fetch started (success or not)
  retry_after timestamptz,                             -- don't call the platform before this
  fail_count integer not null default 0,
  updated_by uuid references public.people(id) on delete set null,
  updated_at timestamptz not null default now(),
  unique (workspace_id, provider)
);

create table if not exists public.integration_agents (
  integration_id uuid not null references public.integrations(id) on delete cascade,
  external_id text not null,
  name text,
  email text,
  status_label text not null,
  status_tone text not null check (status_tone in ('available', 'busy', 'away', 'offline', 'unknown')),
  status_since timestamptz,                            -- when this status started (platform's, or first seen)
  seen_at timestamptz not null default now(),
  primary key (integration_id, external_id)
);
create index if not exists integration_agents_email on public.integration_agents (lower(email));

create table if not exists public.integration_links (
  integration_id uuid not null references public.integrations(id) on delete cascade,
  external_id text not null,
  person_id uuid references public.people(id) on delete cascade,
  ignored boolean not null default false,              -- "not one of ours"
  linked_by uuid references public.people(id) on delete set null,
  linked_at timestamptz not null default now(),
  primary key (integration_id, external_id),
  check (ignored or person_id is not null)
);
create unique index if not exists integration_links_person on public.integration_links (integration_id, person_id) where person_id is not null;

alter table public.integrations enable row level security;
alter table public.integration_agents enable row level security;
alter table public.integration_links enable row level security;
-- Settings readers only. Every write goes through the functions below or the Edge Function.
create policy int_read on public.integrations for select using (
  public.ws_org(workspace_id) = public.my_org() and public.can('settings.manage'));
create policy inta_read on public.integration_agents for select using (
  exists (select 1 from public.integrations i where i.id = integration_id and public.ws_org(i.workspace_id) = public.my_org() and public.can('settings.manage')));
create policy intl_read on public.integration_links for select using (
  exists (select 1 from public.integrations i where i.id = integration_id and public.ws_org(i.workspace_id) = public.my_org() and public.can('settings.manage')));
-- secret_id is only a Vault reference: signed-in users have no access to vault.decrypted_secrets.

-- ── Who is matched to whom ──
-- A manual link wins; "not ours" hides the agent; otherwise the active person with the same email.
create or replace function public.integration_matches(p_integration uuid)
returns table (external_id text, person_id uuid, how text)
language sql stable security definer set search_path = public as $$
  select a.external_id,
    case when l.ignored then null else coalesce(l.person_id, pe.id) end,
    case when l.ignored then 'ignored' when l.person_id is not null then 'manual' when pe.id is not null then 'email' else 'none' end
  from public.integration_agents a
  join public.integrations i on i.id = a.integration_id
  left join public.integration_links l on l.integration_id = a.integration_id and l.external_id = a.external_id
  left join public.people pe on pe.workspace_id = i.workspace_id and pe.active and a.email is not null
    and lower(pe.email) = lower(a.email)
    -- a person linked by hand to another agent isn't also matched by email
    and not exists (select 1 from public.integration_links l2 where l2.integration_id = a.integration_id and l2.person_id = pe.id and l2.external_id <> a.external_id)
  where a.integration_id = p_integration
$$;
revoke all on function public.integration_matches(uuid) from public, anon, authenticated;

-- ── Everyone: live statuses of enabled integrations ──
create or replace function public.presence_board(p_ws uuid)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare v jsonb;
begin
  if public.my_org() is null or public.ws_org(p_ws) is distinct from public.my_org() then return jsonb_build_object('sources', '[]'::jsonb, 'rows', '[]'::jsonb); end if;
  select jsonb_build_object(
    'sources', coalesce((select jsonb_agg(jsonb_build_object('provider', i.provider, 'health', i.health,
        'last_sync_at', i.last_sync_at, 'retry_after', i.retry_after) order by i.provider)
      from public.integrations i where i.workspace_id = p_ws and i.enabled and i.secret_id is not null), '[]'::jsonb),
    'rows', coalesce((select jsonb_agg(jsonb_build_object('person_id', m.person_id, 'provider', i.provider,
        'label', a.status_label, 'tone', a.status_tone, 'since', a.status_since, 'seen_at', a.seen_at))
      from public.integrations i
      cross join lateral public.integration_matches(i.id) m
      join public.integration_agents a on a.integration_id = i.id and a.external_id = m.external_id
      where i.workspace_id = p_ws and i.enabled and i.secret_id is not null and m.person_id is not null), '[]'::jsonb)
  ) into v;
  return v;
end $$;

-- ── Settings: the agents of one integration and who they match ──
create or replace function public.integration_agent_list(p_integration uuid)
returns table (external_id text, name text, email text, status_label text, status_tone text, person_id uuid, how text)
language plpgsql stable security definer set search_path = public as $$
begin
  if not public.can('settings.manage') or not exists (
    select 1 from public.integrations i where i.id = p_integration and public.ws_org(i.workspace_id) = public.my_org()) then
    raise exception 'Not allowed';
  end if;
  return query select a.external_id, a.name, a.email, a.status_label, a.status_tone, m.person_id, m.how
    from public.integration_agents a join public.integration_matches(p_integration) m on m.external_id = a.external_id
    where a.integration_id = p_integration order by a.name;
end $$;

-- Link an agent to a person (p_person), mark them "not ours" (p_ignored), or go back to automatic (both empty).
create or replace function public.integration_link(p_integration uuid, p_external text, p_person uuid, p_ignored boolean)
returns void language plpgsql volatile security definer set search_path = public as $$
declare v_ws uuid;
begin
  select workspace_id into v_ws from public.integrations where id = p_integration;
  if v_ws is null or not public.can('settings.manage') or public.ws_org(v_ws) <> public.my_org() then raise exception 'Not allowed'; end if;
  if p_person is not null and not exists (select 1 from public.people where id = p_person and workspace_id = v_ws) then
    raise exception 'Person not found';
  end if;
  if p_person is null and not coalesce(p_ignored, false) then
    delete from public.integration_links where integration_id = p_integration and external_id = p_external;
    return;
  end if;
  -- one platform agent per person: a new link moves the person off any other agent
  if p_person is not null then
    delete from public.integration_links where integration_id = p_integration and person_id = p_person and external_id <> p_external;
  end if;
  insert into public.integration_links(integration_id, external_id, person_id, ignored, linked_by, linked_at)
    values (p_integration, p_external, case when coalesce(p_ignored, false) then null else p_person end, coalesce(p_ignored, false), (public.me()).id, now())
    on conflict (integration_id, external_id) do update set person_id = excluded.person_id, ignored = excluded.ignored,
      linked_by = excluded.linked_by, linked_at = excluded.linked_at;
end $$;

-- Turn an integration on or off. Off: its statuses disappear everywhere and it's no longer called.
create or replace function public.integration_set_enabled(p_ws uuid, p_provider text, p_on boolean)
returns void language plpgsql volatile security definer set search_path = public as $$
declare v public.integrations;
begin
  if not public.can('settings.manage') or public.ws_org(p_ws) is distinct from public.my_org() then raise exception 'Not allowed'; end if;
  select * into v from public.integrations where workspace_id = p_ws and provider = p_provider;
  if v.id is null or v.secret_id is null then raise exception 'Connect it first'; end if;
  update public.integrations set enabled = p_on, updated_by = (public.me()).id, updated_at = now(),
    last_attempt_at = case when p_on then null else last_attempt_at end, retry_after = case when p_on then null else retry_after end
    where id = v.id;
  insert into public.audit_log(org_id, actor_id, entity, entity_id, action, detail)
    values (public.my_org(), (public.me()).id, 'integration', v.id::text, case when p_on then 'enabled' else 'disabled' end, jsonb_build_object('provider', p_provider));
end $$;

-- Disconnect: delete the credentials, the cached agents and the links.
create or replace function public.integration_remove(p_ws uuid, p_provider text)
returns void language plpgsql volatile security definer set search_path = public, vault as $$
declare v public.integrations;
begin
  if not public.can('settings.manage') or public.ws_org(p_ws) is distinct from public.my_org() then raise exception 'Not allowed'; end if;
  select * into v from public.integrations where workspace_id = p_ws and provider = p_provider;
  if v.id is null then return; end if;
  if v.secret_id is not null then delete from vault.secrets where id = v.secret_id; end if;
  delete from public.integrations where id = v.id;
  insert into public.audit_log(org_id, actor_id, entity, entity_id, action, detail)
    values (public.my_org(), (public.me()).id, 'integration', v.id::text, 'disconnected', jsonb_build_object('provider', p_provider));
end $$;

-- ── Edge Function only (service role) ──
-- Who is calling, for a workspace: their person, whether they're in its org, and whether they manage settings.
create or replace function public.integration_actor(p_uid uuid, p_ws uuid)
returns table (person_id uuid, member boolean, manage boolean)
language sql stable security definer set search_path = public as $$
  select p.id, p.org_id = (select org_id from public.workspaces where id = p_ws),
    p.org_id = (select org_id from public.workspaces where id = p_ws)
      and exists (select 1 from public.roles r where r.id = p.role_id and ('settings.manage' = any(r.permissions) or '*' = any(r.permissions)))
  from public.people p where p.auth_user_id = p_uid and p.active limit 1
$$;

-- One integration with its decrypted secret.
create or replace function public.integration_secret(p_ws uuid, p_provider text)
returns table (id uuid, enabled boolean, config jsonb, secret text)
language sql stable security definer set search_path = public, vault as $$
  select i.id, i.enabled, i.config, s.decrypted_secret
  from public.integrations i left join vault.decrypted_secrets s on s.id = i.secret_id
  where i.workspace_id = p_ws and i.provider = p_provider
$$;

-- Save tested credentials (create or replace) and turn the integration on.
create or replace function public.integration_store(p_ws uuid, p_provider text, p_config jsonb, p_secret text, p_hint text, p_actor uuid)
returns uuid language plpgsql volatile security definer set search_path = public, vault as $$
declare v public.integrations; v_secret uuid;
begin
  insert into public.integrations(workspace_id, provider) values (p_ws, p_provider)
    on conflict (workspace_id, provider) do nothing;
  select * into v from public.integrations where workspace_id = p_ws and provider = p_provider for update;
  if p_secret is not null then
    if v.secret_id is not null and exists (select 1 from vault.secrets where id = v.secret_id) then
      perform vault.update_secret(v.secret_id, p_secret);
      v_secret := v.secret_id;
    else
      v_secret := vault.create_secret(p_secret, 'integration:' || v.id::text, 'Cadence ' || p_provider || ' credentials');
    end if;
  else
    v_secret := v.secret_id;
  end if;
  if v_secret is null then raise exception 'No credentials'; end if;
  update public.integrations set config = coalesce(p_config, '{}'::jsonb), secret_id = v_secret,
    key_hint = coalesce(p_hint, key_hint), enabled = true, health = 'ok', health_detail = null,
    retry_after = null, fail_count = 0, updated_by = p_actor, updated_at = now()
    where id = v.id;
  insert into public.audit_log(org_id, actor_id, entity, entity_id, action, detail)
    values (public.ws_org(p_ws), p_actor, 'integration', v.id::text, 'connected', jsonb_build_object('provider', p_provider, 'config', p_config));
  return v.id;
end $$;

-- Claim the enabled integrations of a workspace that are due a refresh (atomic: one caller wins).
create or replace function public.integration_claim(p_ws uuid, p_min_seconds integer)
returns table (id uuid, provider text, config jsonb, secret text, fail_count integer)
language sql volatile security definer set search_path = public, vault as $$
  with due as (
    update public.integrations i set last_attempt_at = now()
    where i.workspace_id = p_ws and i.enabled and i.secret_id is not null
      and (i.retry_after is null or i.retry_after <= now())
      and (i.last_attempt_at is null or i.last_attempt_at < now() - make_interval(secs => p_min_seconds))
    returning i.id, i.provider, i.config, i.secret_id, i.fail_count)
  select d.id, d.provider, d.config, s.decrypted_secret, d.fail_count
  from due d join vault.decrypted_secrets s on s.id = d.secret_id
$$;

-- Record a refresh. ok: replace the cached agents (keeping status_since when the status didn't
-- change). Not ok: keep the old statuses, note what went wrong and when to try again.
create or replace function public.integration_report(
  p_id uuid, p_ok boolean, p_health text, p_detail text, p_retry_after timestamptz, p_agents jsonb
) returns void language plpgsql volatile security definer set search_path = public as $$
begin
  if not p_ok then
    update public.integrations set health = p_health, health_detail = p_detail, retry_after = p_retry_after,
      fail_count = fail_count + 1 where id = p_id;
    return;
  end if;
  with incoming as (
    select x->>'external_id' as external_id, x->>'name' as name, nullif(x->>'email', '') as email,
      x->>'label' as label, x->>'tone' as tone, (x->>'since')::timestamptz as since
    from jsonb_array_elements(coalesce(p_agents, '[]'::jsonb)) x
  )
  insert into public.integration_agents as a (integration_id, external_id, name, email, status_label, status_tone, status_since, seen_at)
    select p_id, external_id, name, email, label, tone, coalesce(since, now()), now() from incoming
  on conflict (integration_id, external_id) do update set name = excluded.name, email = excluded.email,
    status_since = case
      when excluded.status_label is distinct from a.status_label or excluded.status_tone is distinct from a.status_tone
        then excluded.status_since                       -- the platform's time, or now
      else coalesce(least(a.status_since, excluded.status_since), a.status_since) end,
    status_label = excluded.status_label, status_tone = excluded.status_tone, seen_at = excluded.seen_at;
  delete from public.integration_agents a where a.integration_id = p_id
    and not exists (select 1 from jsonb_array_elements(coalesce(p_agents, '[]'::jsonb)) x where x->>'external_id' = a.external_id);
  update public.integrations set last_sync_at = now(), health = 'ok', health_detail = null, retry_after = null, fail_count = 0
    where id = p_id;
end $$;

revoke all on function public.presence_board(uuid) from public, anon;
revoke all on function public.integration_agent_list(uuid) from public, anon;
revoke all on function public.integration_link(uuid, text, uuid, boolean) from public, anon;
revoke all on function public.integration_set_enabled(uuid, text, boolean) from public, anon;
revoke all on function public.integration_remove(uuid, text) from public, anon;
grant execute on function public.presence_board(uuid) to authenticated;
grant execute on function public.integration_agent_list(uuid) to authenticated;
grant execute on function public.integration_link(uuid, text, uuid, boolean) to authenticated;
grant execute on function public.integration_set_enabled(uuid, text, boolean) to authenticated;
grant execute on function public.integration_remove(uuid, text) to authenticated;

revoke all on function public.integration_actor(uuid, uuid) from public, anon, authenticated;
revoke all on function public.integration_secret(uuid, text) from public, anon, authenticated;
revoke all on function public.integration_store(uuid, text, jsonb, text, text, uuid) from public, anon, authenticated;
revoke all on function public.integration_claim(uuid, integer) from public, anon, authenticated;
revoke all on function public.integration_report(uuid, boolean, text, text, timestamptz, jsonb) from public, anon, authenticated;
grant execute on function public.integration_matches(uuid) to service_role;
grant execute on function public.integration_actor(uuid, uuid) to service_role;
grant execute on function public.integration_secret(uuid, text) to service_role;
grant execute on function public.integration_store(uuid, text, jsonb, text, text, uuid) to service_role;
grant execute on function public.integration_claim(uuid, integer) to service_role;
grant execute on function public.integration_report(uuid, boolean, text, text, timestamptz, jsonb) to service_role;
