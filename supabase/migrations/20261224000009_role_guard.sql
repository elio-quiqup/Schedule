-- Nobody can give themselves, or anyone else, more access than they have.
-- Direct changes through the API are checked here. The app's own functions (security definer), jobs and the service key
-- run as one of the trusted database users listed below and are not: link_my_account still links a sign-in.

-- Can the caller hand out these permissions? Whoever manages the organization edits what roles may do, so they can hand
-- out everything except the Owner's full access.
create or replace function public.can_grant(perms text[])
returns boolean language sql stable set search_path = public as $$
  select not exists (
    select 1 from unnest(coalesce(perms, '{}')) p
    where p is null or not (public.can(p) or (p <> '*' and public.can('org.manage'))))
$$;
revoke all on function public.can_grant(text[]) from public, anon;
grant execute on function public.can_grant(text[]) to authenticated;

-- Runs as the caller on purpose, so current_user tells a direct change from one made by the app's functions.
create or replace function public.people_access_guard()
returns trigger language plpgsql set search_path = public as $$
declare v_old text[]; v_new text[];
begin
  if current_user in ('postgres', 'service_role', 'supabase_admin', 'supabase_auth_admin') then return case when tg_op = 'DELETE' then old else new end; end if;

  if tg_op <> 'INSERT' then
    select permissions into v_old from public.roles where id = old.role_id;
    if old.role_id is not null and not found then raise exception 'Pick a role from your organization.'; end if;
    if tg_op = 'DELETE' then
      if old.auth_user_id = auth.uid() then raise exception 'You can''t remove yourself.'; end if;
      if not public.can_grant(v_old) then raise exception 'They have more access than you. Ask an owner or admin.'; end if;
      return old;
    end if;
  end if;

  if new.role_id is not null then
    select permissions into v_new from public.roles where id = new.role_id and org_id = new.org_id;
    if not found then raise exception 'Pick a role from your organization.'; end if;
  end if;

  if tg_op = 'INSERT' then
    if new.auth_user_id is not null then raise exception 'Sign-ins are linked when the person signs in.'; end if;
    if not public.can_grant(v_new) then raise exception 'You can''t give more access than you have.'; end if;
    return new;
  end if;

  if new.id is distinct from old.id or new.auth_user_id is distinct from old.auth_user_id then
    raise exception 'Sign-ins are linked when the person signs in.';
  end if;
  if old.auth_user_id = auth.uid() then
    if new.role_id is distinct from old.role_id then raise exception 'Someone else has to change your role.'; end if;
    if new.active is distinct from old.active then raise exception 'You can''t deactivate yourself.'; end if;
  end if;
  -- The email decides whose sign-in opens this profile, so it is guarded like the role.
  if (new.role_id is distinct from old.role_id or new.active is distinct from old.active or lower(new.email) is distinct from lower(old.email))
     and not public.can_grant(v_old) then
    raise exception 'They have more access than you. Ask an owner or admin.';
  end if;
  if new.role_id is distinct from old.role_id and not public.can_grant(v_new) then raise exception 'You can''t give more access than you have.'; end if;
  return new;
end $$;
create trigger people_access_guard before insert or update or delete on public.people
  for each row execute function public.people_access_guard();

create or replace function public.roles_access_guard()
returns trigger language plpgsql set search_path = public as $$
begin
  if current_user in ('postgres', 'service_role', 'supabase_admin', 'supabase_auth_admin') then return case when tg_op = 'DELETE' then old else new end; end if;
  if tg_op <> 'INSERT' and not public.can_grant(old.permissions) then raise exception 'Only an owner can change this role.'; end if;
  if tg_op = 'DELETE' then return old; end if;
  if not public.can_grant(new.permissions) then raise exception 'You can''t give more access than you have.'; end if;
  return new;
end $$;
create trigger roles_access_guard before insert or update or delete on public.roles
  for each row execute function public.roles_access_guard();
revoke all on function public.people_access_guard(), public.roles_access_guard() from public, anon, authenticated;

-- Signed-out visitors have no business here at all, and no one empties these tables through the API.
revoke all on public.people, public.roles from anon;
revoke truncate, references, trigger on public.people, public.roles from authenticated;

-- Linking a sign-in trusts the organization's domains and its test flag. The app edits the name and the domains only.
revoke insert, update, delete, truncate, references, trigger on public.organizations from anon, authenticated;
grant update (name, allowed_email_domains) on public.organizations to authenticated;
