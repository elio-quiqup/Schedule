-- Read functions for the Attendance page. Both join each day's published shift with
-- what was clocked, so "no-show" days (shift, no clock-in) show up too.

-- One person, a range of dates. Yourself, or anyone with attendance.manage.
create or replace function public.att_range(p_person uuid, p_from date, p_to date)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare v_me public.people := public.me(); v_p public.people;
begin
  select * into v_p from public.people where id = p_person;
  if v_me.id is null or v_p.org_id is distinct from v_me.org_id
     or (p_person <> v_me.id and not public.can('attendance.manage')) then
    raise exception 'Not allowed';
  end if;
  if p_to - p_from > 62 then raise exception 'Pick a shorter range'; end if;
  return coalesce((
    select jsonb_agg(jsonb_build_object(
      'date', d::date,
      'shift', coalesce(ad.shift, public.att_shift(p_person, d::date)),
      'day', case when ad.id is null then null else to_jsonb(ad) end,
      'breaks', coalesce((select jsonb_agg(to_jsonb(b) order by b.started_at) from public.attendance_breaks b where b.day_id = ad.id), '[]'::jsonb)
    ) order by d)
    from generate_series(p_from, p_to, interval '1 day') d
    left join public.attendance_days ad on ad.person_id = p_person and ad.date = d::date
  ), '[]'::jsonb);
end $$;

-- Everyone active in a workspace on one date. Leads only.
create or replace function public.att_board(p_ws uuid, p_date date)
returns jsonb language plpgsql stable security definer set search_path = public as $$
begin
  if not public.can('attendance.manage') or public.ws_org(p_ws) <> public.my_org() then
    raise exception 'Not allowed';
  end if;
  return coalesce((
    select jsonb_agg(jsonb_build_object(
      'person_id', p.id,
      'shift', coalesce(ad.shift, public.att_shift(p.id, p_date)),
      'day', case when ad.id is null then null else to_jsonb(ad) end,
      'breaks', coalesce((select jsonb_agg(to_jsonb(b) order by b.started_at) from public.attendance_breaks b where b.day_id = ad.id), '[]'::jsonb)
    ))
    from public.people p
    left join public.attendance_days ad on ad.person_id = p.id and ad.date = p_date
    where p.workspace_id = p_ws and p.active
  ), '[]'::jsonb);
end $$;

revoke execute on function public.att_range(uuid, date, date), public.att_board(uuid, date) from public, anon;
grant execute on function public.att_range(uuid, date, date), public.att_board(uuid, date) to authenticated;
