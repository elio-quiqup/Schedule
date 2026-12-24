-- Two notes from the security review of the announcements migration.
do $$
declare src text;
begin
  src := pg_get_functiondef('public.announcement_send(uuid, text, text, text, uuid[], uuid[], date, text, text, int, uuid, timestamptz, timestamptz)'::regprocedure);
  src := replace(src, '  if p_ends_at is null or p_ends_at <= v_from then',
    E'  if length(v_title) > 120 or length(btrim(coalesce(p_body, ''''))) > 1000 then raise exception ''That is too long. Keep the title under 120 characters and the message under 1,000.''; end if;\n  if p_ends_at is null or p_ends_at <= v_from then');
  if src not like '%That is too long%' then raise exception 'announcement_send patch did not apply'; end if;
  execute src;
end $$;

-- "<>" and not "is distinct from": while a workspace is being deleted its teams are already gone (the lookup is null),
-- and that must not stop the delete. A team or workspace that never existed is refused by the foreign key.
create or replace function public.people_same_org()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if (new.workspace_id is not null and public.ws_org(new.workspace_id) <> new.org_id)
     or (new.team_id is not null and public.team_org(new.team_id) <> new.org_id) then
    raise exception 'That workspace or team belongs to another organization.';
  end if;
  return new;
end $$;
