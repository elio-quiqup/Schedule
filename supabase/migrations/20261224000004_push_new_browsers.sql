-- Google refuses a brand-new browser address ("unsubscribed or expired") for the first several seconds.
-- The sender now retries those, and an address is only forgotten once it is more than 10 minutes old.
create or replace function public.push_claim()
returns jsonb language plpgsql volatile security definer set search_path = public, vault as $$
declare v_items jsonb; v_keys jsonb;
begin
  select jsonb_build_object('public', c.public_key, 'private', s.decrypted_secret) into v_keys
    from public.push_config c join vault.decrypted_secrets s on s.id = c.private_key_id;
  with claimed as (
    update public.notifications n set pushed_at = now()
    where n.id in (select q.id from public.notifications q where q.pushed_at is null and q.read_at is null
                     and q.created_at > now() - interval '1 hour'
                     and exists (select 1 from public.push_subscriptions x join public.people p on p.id = x.person_id and p.active where x.person_id = q.person_id)
                   order by q.created_at limit 200 for update skip locked)
    returning n.*
  )
  select coalesce(jsonb_agg(jsonb_build_object('id', c.id, 'title', c.title, 'body', c.body, 'href', c.href,
      'endpoint', s.endpoint, 'p256dh', s.p256dh, 'auth', s.auth, 'fresh', s.created_at > now() - interval '10 minutes')), '[]'::jsonb) into v_items
    from claimed c join public.push_subscriptions s on s.person_id = c.person_id;
  return jsonb_build_object('keys', v_keys, 'items', v_items);
end $$;

create or replace function public.push_forget(p_endpoints text[])
returns void language sql volatile security definer set search_path = public as $$
  delete from public.push_subscriptions where endpoint = any(p_endpoints) and created_at < now() - interval '10 minutes'
$$;
