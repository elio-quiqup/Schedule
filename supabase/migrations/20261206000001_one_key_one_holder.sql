-- One key, one holder.
-- A key can only have one open holding at a time (enforced by a unique index),
-- and every change of hands goes through key_move(), which locks the key row,
-- checks who the caller thinks holds it (first one wins), moves it and logs it
-- in a single transaction.

-- 1. Close any duplicate open holdings, keeping the most recent one.
update public.key_holdings h set until = now()
where h.until is null and exists (
  select 1 from public.key_holdings o
  where o.key_id = h.key_id and o.until is null and (o.since, o.id) > (h.since, h.id));

drop index if exists public.key_holdings_open_uq;
create unique index key_holdings_one_holder_uq on public.key_holdings(key_id) where until is null;

-- 2. Log hand-overs: who it was taken from.
alter table public.key_logs add column if not exists from_person_id uuid references public.people(id) on delete set null;
alter table public.key_logs drop constraint if exists key_logs_action_check;
alter table public.key_logs add constraint key_logs_action_check check (action in
  ('claimed','released','assigned','unassigned','taken','shift_assigned','shift_unassigned'));
create index if not exists key_logs_key_at_idx on public.key_logs(key_id, at desc);

-- 3. Holdings are written only through key_move().
drop policy if exists kh_self on public.key_holdings;

-- key_move(key, new holder or null to hand back, holder the caller saw)
-- Returns {ok:true, action} or {ok:false, holder_id, holder_name, since} when the
-- key changed hands since the caller last looked.
create or replace function public.key_move(p_key uuid, p_to uuid, p_expected uuid)
returns jsonb language plpgsql volatile security definer set search_path = public as $$
declare
  v_me public.people := public.me();
  v_manage boolean := public.can('keys.manage');
  v_key public.office_keys;
  v_cur public.key_holdings;
  v_action text;
  v_name text;
begin
  if v_me.id is null then raise exception 'Not signed in'; end if;

  select * into v_key from public.office_keys where id = p_key for update;
  if v_key.id is null or public.ws_org(v_key.workspace_id) <> v_me.org_id then
    raise exception 'Key not found';
  end if;
  if v_key.archived then raise exception 'This key is archived'; end if;

  if p_to is not null and not exists (
    select 1 from public.people where id = p_to and org_id = v_me.org_id and active) then
    raise exception 'Person not found';
  end if;
  -- Agents can only move a key to themselves; managers can move it to anyone.
  if p_to is not null and p_to <> v_me.id and not v_manage then
    raise exception 'Only managers can give a key to someone else';
  end if;

  select * into v_cur from public.key_holdings where key_id = p_key and until is null;

  -- First one wins: if the key moved since the caller looked, stop and tell them.
  if v_cur.person_id is distinct from p_expected then
    select display_name into v_name from public.people where id = v_cur.person_id;
    return jsonb_build_object('ok', false, 'holder_id', v_cur.person_id,
      'holder_name', v_name, 'since', v_cur.since);
  end if;

  if v_cur.person_id is not distinct from p_to then
    return jsonb_build_object('ok', true, 'action', 'none');
  end if;

  if p_to is null then
    -- Hand back / remove: only the holder or a manager.
    if v_cur.person_id <> v_me.id and not v_manage then
      raise exception 'Only the holder or a manager can do that';
    end if;
    v_action := case when v_cur.person_id = v_me.id then 'released' else 'unassigned' end;
    update public.key_holdings set until = now() where id = v_cur.id;
    insert into public.key_logs(key_id, person_id, actor_id, action)
      values (p_key, v_cur.person_id, v_me.id, v_action);
  else
    if v_cur.id is not null then
      update public.key_holdings set until = now() where id = v_cur.id;
      v_action := 'taken';
    else
      v_action := case when p_to = v_me.id then 'claimed' else 'assigned' end;
    end if;
    insert into public.key_holdings(key_id, person_id) values (p_key, p_to);
    insert into public.key_logs(key_id, person_id, actor_id, action, from_person_id)
      values (p_key, p_to, v_me.id, v_action, v_cur.person_id);
  end if;

  return jsonb_build_object('ok', true, 'action', v_action);
end $$;

revoke execute on function public.key_move(uuid, uuid, uuid) from public, anon;
grant execute on function public.key_move(uuid, uuid, uuid) to authenticated;

