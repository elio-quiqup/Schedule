-- Link the signed-in account to its person. Called after every sign-in (Google callback, test
-- personas) and by the "not on a team yet" screen, so a person added in People AFTER someone first
-- signed in is picked up on their next visit (the sign-up trigger only runs once per account).
--   Real accounts: the active person whose email matches, in an org that allows the email's domain.
--     If a test persona is using that row, the real account takes it (decision 2026-12-21).
--     A row already held by another real account is never taken.
--   Agent test persona: if its person was taken, it moves to another agent in a test org who has
--     no login and no email yet. The lead persona simply stops working once its row is taken.
-- Answers the linked person's id, or null. Idempotent: safe to run again.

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
      join public.organizations o on o.id = p.org_id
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

-- The sign-up trigger only checks the domain now. Linking happens in link_my_account (after sign-in),
-- which checks the email was confirmed and the org allows its domain.
create or replace function public.check_signup_domain() returns trigger
language plpgsql security definer set search_path = public as $$
declare dom text := lower(split_part(new.email, '@', 2));
begin
  if coalesce(new.raw_app_meta_data->>'test_persona','') = 'true' then return new; end if;
  if not exists (select 1 from public.organizations where dom = any(allowed_email_domains)) then
    raise exception 'Sign-in is limited to company accounts';
  end if;
  return new;
end $$;
