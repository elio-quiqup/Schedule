-- Follow-up from the security review of notifications.

-- 1. A person's login changed hands (e.g. a test sign-in replaced by the real account):
--    browsers connected under the old login stop getting this person's alerts.
create or replace function public.person_login_changed()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  delete from public.push_subscriptions where person_id = new.id;
  return null;
end $$;
revoke execute on function public.person_login_changed() from public, anon, authenticated;
create trigger person_login_changed after update of auth_user_id on public.people
  for each row when (old.auth_user_id is distinct from new.auth_user_id) execute function public.person_login_changed();

-- 2. Signing out: forget this browser on the server too. Unlike push_unsubscribe, the person's
--    choice stays on, so signing back in reconnects.
create or replace function public.push_disconnect(p_endpoint text)
returns void language sql volatile security definer set search_path = public as $$
  delete from public.push_subscriptions where person_id = (public.me()).id and endpoint = p_endpoint
$$;
revoke execute on function public.push_disconnect(text) from public, anon, authenticated;
grant execute on function public.push_disconnect(text) to authenticated;

-- 3. A draft cell can only use a shift or key from its own workspace and a leave type from its own org.
drop policy as_write on public.assignments;
create policy as_write on public.assignments for all using (
  public.ws_org(workspace_id) = public.my_org() and public.can('schedule.edit'))
  with check (public.ws_org(workspace_id) = public.my_org() and public.can('schedule.edit')
    and exists (select 1 from public.people p where p.id = assignments.person_id and p.org_id = public.my_org())
    and (shift_template_id is null or exists (select 1 from public.shift_templates t where t.id = assignments.shift_template_id and t.workspace_id = assignments.workspace_id))
    and (key_id is null or exists (select 1 from public.office_keys k where k.id = assignments.key_id and k.workspace_id = assignments.workspace_id))
    and (leave_type_id is null or exists (select 1 from public.leave_types l where l.id = assignments.leave_type_id and l.org_id = public.my_org())));

-- 4. The "alerts are on" message: at most one a minute per person.
create or replace function public.push_subscribe(p_endpoint text, p_p256dh text, p_auth text, p_welcome boolean default false)
returns void language plpgsql volatile security definer set search_path = public as $$
declare v_me uuid := (public.me()).id;
begin
  if v_me is null then raise exception 'Not signed in'; end if;
  if length(p_endpoint) > 1000 or p_endpoint !~ '^https://(fcm\.googleapis\.com|([a-z0-9-]+\.)*push\.services\.mozilla\.com|([a-z0-9-]+\.)*notify\.windows\.com|([a-z0-9-]+\.)*push\.apple\.com)/[^[:space:]]+$'
     or p_p256dh !~ '^[A-Za-z0-9_-]{80,100}$' or p_auth !~ '^[A-Za-z0-9_-]{16,40}$' then
    raise exception 'This browser''s notifications are not supported.';
  end if;
  -- A shared computer: the browser now belongs to whoever is signed in.
  insert into public.push_subscriptions(person_id, endpoint, p256dh, auth) values (v_me, p_endpoint, p_p256dh, p_auth)
    on conflict (endpoint) do update set person_id = excluded.person_id, p256dh = excluded.p256dh, auth = excluded.auth, created_at = now();
  delete from public.push_subscriptions where person_id = v_me and id not in (
    select id from public.push_subscriptions where person_id = v_me order by created_at desc, id limit 10);
  insert into public.user_settings(person_id, notifications_enabled, notifications_permission) values (v_me, true, 'granted')
    on conflict (person_id) do update set notifications_enabled = true, notifications_permission = 'granted', updated_at = now();
  if p_welcome then   -- shows them what one looks like
    perform public.notify_person(v_me, 'welcome', 'Desktop notifications are on', 'You''ll see schedule changes and requests here.', '/home', '{}'::jsonb,
      'welcome:' || to_char(now(), 'YYYYMMDDHH24MI'), true);
  end if;
end $$;
