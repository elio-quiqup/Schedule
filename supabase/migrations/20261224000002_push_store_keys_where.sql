-- Supabase refuses an UPDATE without WHERE when it comes through the API (safeupdate), so the keys were never saved.
create or replace function public.push_store_keys(p_public text, p_private text)
returns boolean language plpgsql volatile security definer set search_path = public, vault as $$
declare c public.push_config;
begin
  select * into c from public.push_config where one for update;
  if c.private_key_id is not null then return false; end if;   -- never replace: every browser would have to sign up again
  update public.push_config set public_key = p_public,
    private_key_id = vault.create_secret(p_private, 'push:vapid-private', 'Signs desktop alerts') where one;
  return true;
end $$;
