-- One owner per organization, handed over in one step; managers look after their own workspace.
--   transfer_ownership(person, role): the owner makes someone else the owner and takes another role.
--   The Owner role can no longer be given, taken or copied by editing people or roles.
--   Without "Manage organization", people can only be added, changed or removed in your own workspace.
--   A role someone still has can't be deleted (it would quietly leave them without one).
-- As in 20261224000009: direct changes are checked here, the app's own functions are not.

create or replace function public.people_access_guard()
returns trigger language plpgsql set search_path = public as $$
declare v_old text[]; v_new text[]; v_ws uuid;
begin
  if current_user in ('postgres', 'service_role', 'supabase_admin', 'supabase_auth_admin') then return case when tg_op = 'DELETE' then old else new end; end if;

  -- Managers: their own workspace only, before and after the change.
  if not public.can('org.manage') then
    v_ws := (public.me()).workspace_id;
    if v_ws is null
       or (tg_op <> 'INSERT' and old.workspace_id is distinct from v_ws)
       or (tg_op <> 'DELETE' and new.workspace_id is distinct from v_ws) then
      raise exception 'You can only manage people in your own workspace.';
    end if;
  end if;

  if tg_op <> 'INSERT' then
    select permissions into v_old from public.roles where id = old.role_id;
    if old.role_id is not null and not found then raise exception 'Pick a role from your organization.'; end if;
    if tg_op = 'DELETE' then
      if old.auth_user_id = auth.uid() then raise exception 'You can''t remove yourself.'; end if;
      if not public.can_grant(v_old) then raise exception 'They have more access than you. Ask an owner or admin.'; end if;
      if '*' = any(v_old) then raise exception 'Transfer the ownership first, in Settings → Organization.'; end if;
      return old;
    end if;
  end if;

  if new.role_id is not null then
    select permissions into v_new from public.roles where id = new.role_id and org_id = new.org_id;
    if not found then raise exception 'Pick a role from your organization.'; end if;
  end if;
  if new.team_id is not null and (tg_op = 'INSERT' or new.team_id is distinct from old.team_id or new.workspace_id is distinct from old.workspace_id)
     and not exists (select 1 from public.teams t where t.id = new.team_id and t.workspace_id = new.workspace_id) then
    raise exception 'That team is in another workspace.';
  end if;

  if tg_op = 'INSERT' then
    if new.auth_user_id is not null then raise exception 'Sign-ins are linked when the person signs in.'; end if;
    if not public.can_grant(v_new) then raise exception 'You can''t give more access than you have.'; end if;
    if '*' = any(v_new) then raise exception 'Transfer the ownership in Settings → Organization.'; end if;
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
  if (new.role_id is distinct from old.role_id and ('*' = any(v_old) or '*' = any(v_new)))
     or (new.active is distinct from old.active and '*' = any(v_old)) then
    raise exception 'Transfer the ownership in Settings → Organization.';
  end if;
  return new;
end $$;

create or replace function public.roles_access_guard()
returns trigger language plpgsql set search_path = public as $$
begin
  if current_user in ('postgres', 'service_role', 'supabase_admin', 'supabase_auth_admin') then return case when tg_op = 'DELETE' then old else new end; end if;
  if tg_op <> 'INSERT' and not public.can_grant(old.permissions) then raise exception 'Only an owner can change this role.'; end if;
  if tg_op = 'DELETE' then
    if old.is_system or '*' = any(old.permissions) then raise exception 'The Owner role can''t be deleted.'; end if;
    if exists (select 1 from public.people where role_id = old.id) then raise exception 'Someone still has this role. Give them another one first.'; end if;
    return old;
  end if;
  if not public.can_grant(new.permissions) then raise exception 'You can''t give more access than you have.'; end if;
  -- Full access belongs to the one Owner role.
  if tg_op = 'INSERT' then
    if new.is_system or '*' = any(new.permissions) then raise exception 'Only the Owner role has full access.'; end if;
  elsif new.is_system is distinct from old.is_system or new.id is distinct from old.id or new.org_id is distinct from old.org_id
     or ('*' = any(new.permissions)) is distinct from ('*' = any(old.permissions))
     or ('*' = any(old.permissions) and new.permissions is distinct from old.permissions) then
    raise exception 'The Owner role''s access can''t be changed or copied.';
  end if;
  return new;
end $$;
revoke all on function public.people_access_guard(), public.roles_access_guard() from public, anon, authenticated;

create or replace function public.transfer_ownership(p_to uuid, p_my_role uuid)
returns void language plpgsql volatile security definer set search_path = public as $$
declare v_me public.people; v_to public.people; v_owner public.roles; v_mine public.roles; v_org text;
begin
  v_me := public.me();
  if v_me.id is null then raise exception 'Not allowed'; end if;
  -- One handover at a time; then read again who is the owner.
  select name into v_org from public.organizations where id = v_me.org_id for update;
  select r.* into v_owner from public.people p join public.roles r on r.id = p.role_id
    where p.id = v_me.id and p.active and '*' = any(r.permissions);
  if v_owner.id is null then raise exception 'Only the owner can transfer the ownership.'; end if;

  select * into v_to from public.people where id = p_to and org_id = v_me.org_id for update;
  if v_to.id is null then raise exception 'Pick someone from your organization.'; end if;
  if v_to.id = v_me.id then raise exception 'You''re already the owner.'; end if;
  if not v_to.active then raise exception 'They''re deactivated.'; end if;
  if v_to.auth_user_id is null then raise exception 'They have to sign in once first.'; end if;
  if exists (select 1 from auth.users u where u.id = v_to.auth_user_id and coalesce(u.raw_app_meta_data->>'test_persona', '') = 'true') then
    raise exception 'That''s a test sign-in. It can''t own the organization.';
  end if;

  select * into v_mine from public.roles where id = p_my_role and org_id = v_me.org_id;
  if v_mine.id is null or '*' = any(v_mine.permissions) or not ('org.manage' = any(v_mine.permissions)) then
    raise exception 'Pick a role for yourself that can manage the organization.';
  end if;

  update public.people p set role_id = v_mine.id
    from public.roles r where r.id = p.role_id and p.org_id = v_me.org_id and p.id <> v_to.id and '*' = any(r.permissions);
  update public.people set role_id = v_owner.id where id = v_to.id;

  insert into public.audit_log(org_id, actor_id, entity, entity_id, action, detail)
    values (v_me.org_id, v_me.id, 'organization', v_me.org_id::text, 'ownership_transferred', jsonb_build_object('from', v_me.id, 'to', v_to.id));
  perform public.notify_person(v_to.id, 'ownership', 'You now own ' || v_org, v_me.display_name || ' transferred the ownership to you.', '/settings?tab=organization');
end $$;
revoke all on function public.transfer_ownership(uuid, uuid) from public, anon;
grant execute on function public.transfer_ownership(uuid, uuid) to authenticated;

-- Admins could manage the organization but not its settings, which managers can.
update public.roles set permissions = array_append(permissions, 'settings.manage')
  where name = 'Admin' and 'org.manage' = any(permissions) and not ('settings.manage' = any(permissions)) and not ('*' = any(permissions));

-- Signed-out visitors have no business in these either, and no one empties them through the API.
revoke all on public.organizations, public.workspaces, public.positions from anon;
revoke truncate, references, trigger on public.workspaces, public.positions from authenticated;

-- Deleting or moving a team changes its people too, so teams follow the same rule: your own workspace only.
drop policy teams_write on public.teams;
create policy teams_write on public.teams for all
  using (public.ws_org(workspace_id) = public.my_org() and public.can('settings.manage')
    and (public.can('org.manage') or workspace_id = (public.me()).workspace_id))
  with check (public.ws_org(workspace_id) = public.my_org() and public.can('settings.manage')
    and (public.can('org.manage') or workspace_id = (public.me()).workspace_id));

-- The history is written by the app's own functions only, so nobody can add a made-up line.
drop policy audit_insert on public.audit_log;
revoke all on public.audit_log from anon;
revoke insert, update, delete, truncate, references, trigger on public.audit_log from authenticated;

-- The rules above keep the number of owners as it is, so it has to be right to begin with.
do $$ begin
  if exists (select 1 from public.organizations o
             where exists (select 1 from public.people p where p.org_id = o.id)
               and (select count(*) from public.people p join public.roles r on r.id = p.role_id
                    where p.org_id = o.id and p.active and '*' = any(r.permissions)) <> 1) then
    raise exception 'An organization does not have exactly one active owner.';
  end if;
end $$;
