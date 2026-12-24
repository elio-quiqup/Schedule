-- Keep the team out until the owner opens sign-in. People can have their real work email on their
-- profile (integrations match on it) without that email being enough to get in.
--   organizations.sign_in_open = false: no NEW account is linked to a person. Whoever is linked already
--   (the owner, the test personas) keeps working. Changed in Settings → Organization (org.manage).
-- Existing organizations stay open, except test ones, which hold real names and emails. New ones start closed.
-- Safe to run more than once.

do $$ begin
  if not exists (select 1 from information_schema.columns
                 where table_schema = 'public' and table_name = 'organizations' and column_name = 'sign_in_open') then
    alter table public.organizations add column sign_in_open boolean not null default true;
    update public.organizations set sign_in_open = false where is_test;
  end if;
end $$;
alter table public.organizations alter column sign_in_open set default false;  -- a new organization starts closed
grant update (sign_in_open) on public.organizations to authenticated;  -- row rule org_write: org.manage, own org

-- As in 20261221000002, plus: the org must be open for a real account to be linked.
create or replace function public.link_my_account()
returns uuid language plpgsql security definer set search_path = public as $$
declare
  v_uid uuid := auth.uid();
  v_user auth.users;
  v_persona boolean;
  v_id uuid;
begin
  if v_uid is null then return null; end if;
  select * into v_user from auth.users where id = v_uid;
  if v_user.id is null then return null; end if;

  select id into v_id from public.people where auth_user_id = v_uid and active limit 1;
  if v_id is not null then return v_id; end if;

  v_persona := coalesce(v_user.raw_app_meta_data->>'test_persona', '') = 'true';

  if not v_persona then
    -- only an email the sign-in provider confirmed (Google always does; an unconfirmed sign-up never links)
    if v_user.email is null or v_user.email = '' or v_user.email_confirmed_at is null then return null; end if;
    -- lock the row so two sign-ins at once can't both take it
    select p.id into v_id
      from public.people p
      join public.organizations o on o.id = p.org_id and o.sign_in_open
      left join auth.users u on u.id = p.auth_user_id
     where p.active and lower(p.email) = lower(v_user.email)
       and lower(split_part(v_user.email, '@', 2)) = any(o.allowed_email_domains)
       and (p.auth_user_id is null or coalesce(u.raw_app_meta_data->>'test_persona', '') = 'true')
     order by (p.auth_user_id is null) desc, p.created_at
     limit 1
     for update of p;
    if v_id is null then return null; end if;
    update public.people set auth_user_id = null where auth_user_id = v_uid;  -- (none expected)
    update public.people set auth_user_id = v_uid where id = v_id;
    return v_id;
  end if;

  -- test personas: only the agent persona moves on, and only inside a test org
  if lower(v_user.email) <> 'agent@cadence.test' then return null; end if;
  select p.id into v_id
    from public.people p
    join public.organizations o on o.id = p.org_id and o.is_test
    join public.roles r on r.id = p.role_id
   where p.active and p.auth_user_id is null and coalesce(p.email, '') = ''
     and not ('*' = any(r.permissions)) and not ('tasks.manage' = any(r.permissions))
     and not ('attendance.manage' = any(r.permissions)) and not ('people.manage' = any(r.permissions))
   order by p.display_name, p.id
   limit 1
   for update of p;
  if v_id is null then return null; end if;
  update public.people set auth_user_id = v_uid where id = v_id;
  return v_id;
end $$;

revoke all on function public.link_my_account() from public, anon;
grant execute on function public.link_my_account() to authenticated;

-- ───────────── Someone who is signed in but not on a team ─────────────
-- These three compared "is this mine?" with <>, which is neither true nor false when the caller has no
-- person, so the check was skipped. Same functions, with a check that also refuses "nobody".
create or replace function public.fixed_off_cancel(p_id uuid)
returns void language plpgsql volatile security definer set search_path = public as $$
declare v_me public.people := public.me(); f public.fixed_days_off; v_win record;
begin
  select * into f from public.fixed_days_off where id = p_id;
  if f.id is null then raise exception 'Not found'; end if;
  if public.can('schedule.edit') and public.ws_org(f.workspace_id) = public.my_org() then
    delete from public.fixed_days_off where id = p_id;
    insert into public.audit_log(org_id, actor_id, entity, entity_id, action, detail)
      values (public.my_org(), v_me.id, 'fixed_day_off', f.person_id::text, 'removed', jsonb_build_object('date', f.date));
    return;
  end if;
  if f.person_id is distinct from v_me.id then raise exception 'Not allowed'; end if;
  if f.source <> 'agent' then raise exception 'Your team lead set this day off. Ask them to change it.'; end if;
  select * into v_win from public.fixed_off_window(f.workspace_id, f.month);
  if not (now() >= v_win.opens_at and now() < v_win.closes_at) then
    raise exception 'Submissions for this month are closed.';
  end if;
  delete from public.fixed_days_off where id = p_id;
end $$;

create or replace function public.swap_respond(p_id uuid, p_accept boolean)
returns void language plpgsql volatile security definer set search_path = public as $$
declare v_me public.people := public.me(); sr public.swap_requests;
begin
  select * into sr from public.swap_requests where id = p_id for update;
  if sr.id is null or sr.partner_id is distinct from v_me.id then raise exception 'Not allowed'; end if;
  if sr.status <> 'pending_partner' then raise exception 'This request was already answered.'; end if;
  update public.swap_requests set status = case when p_accept then 'pending_approval' else 'declined' end,
    partner_responded_at = now() where id = p_id;
end $$;

create or replace function public.swap_cancel(p_id uuid)
returns void language plpgsql volatile security definer set search_path = public as $$
declare v_me public.people := public.me(); sr public.swap_requests;
begin
  select * into sr from public.swap_requests where id = p_id for update;
  if sr.id is null or sr.requester_id is distinct from v_me.id then raise exception 'Not allowed'; end if;
  if sr.status not in ('pending_partner','pending_approval') then raise exception 'This request is already closed.'; end if;
  update public.swap_requests set status = 'cancelled' where id = p_id;
end $$;
