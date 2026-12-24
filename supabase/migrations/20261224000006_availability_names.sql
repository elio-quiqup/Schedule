-- Teammates' names come back only with the warning itself: check-ins and breaks are otherwise private to leads.
-- A team only counts when it is in the person's own workspace.
create or replace function public.team_left(p_person uuid)
returns jsonb language sql stable security definer set search_path = public as $$
  select jsonb_build_object('limit', r.warn_left, 'team', t.name, 'people', coalesce((
      select jsonb_agg(o.display_name order by o.display_name) from public.people o
      where o.team_id = pe.team_id and o.workspace_id = pe.workspace_id and o.id <> pe.id and o.active and not o.off_rosters
        and public.person_available(o.id)), '[]'::jsonb))
  from public.people pe join public.teams t on t.id = pe.team_id and t.workspace_id = pe.workspace_id join public.team_rules r on r.team_id = t.id
  where pe.id = p_person and r.warn_left is not null
$$;
do $$
declare src text := pg_get_functiondef('public.availability_check(uuid)'::regprocedure);
begin
  src := replace(src, $a$return v_left || jsonb_build_object('warn', jsonb_array_length(v_left->'people') <= (v_left->>'limit')::int);$a$,
    $a$if jsonb_array_length(v_left->'people') > (v_left->>'limit')::int then return jsonb_build_object('warn', false, 'limit', v_left->'limit'); end if;
  return v_left || jsonb_build_object('warn', true);$a$);
  if src not like '%''warn'', true%' then raise exception 'patch did not apply'; end if;
  execute src;
end $$;
