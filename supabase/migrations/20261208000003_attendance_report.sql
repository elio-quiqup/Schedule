-- Attendance slice 3: reports. One row per person per day that had a shift or a clock-in,
-- for a date range (at most 93 days). The page computes flags and totals from these with
-- the workspace's rules, so the report always matches the Team view.
create or replace function public.att_report(p_ws uuid, p_from date, p_to date)
returns jsonb language plpgsql stable security definer set search_path = public as $$
begin
  if not public.can('attendance.manage') or public.ws_org(p_ws) <> public.my_org() then
    raise exception 'Not allowed';
  end if;
  if p_to < p_from then raise exception 'The end date is before the start date'; end if;
  if p_to - p_from > 92 then raise exception 'Pick at most 3 months'; end if;
  return coalesce((
    select jsonb_agg(r order by r->>'date', r->>'person_id') from (
      select jsonb_build_object(
        'person_id', p.id,
        'date', d::date,
        'exempt', public.att_person_can(p.id, 'attendance.exempt'),
        'shift', coalesce(ad.shift, public.att_shift(p.id, d::date)),
        'day', case when ad.id is null then null else to_jsonb(ad) end,
        'breaks', coalesce((select jsonb_agg(to_jsonb(b) order by b.started_at) from public.attendance_breaks b where b.day_id = ad.id), '[]'::jsonb),
        -- Changed after the fact (lead edit, approved correction or self fix)?
        'corrected', exists (select 1 from public.attendance_events e where e.day_id = ad.id
                             and e.action in ('edit', 'correction_approved', 'self_edit'))
      ) r
      from public.people p
      cross join generate_series(p_from, p_to, interval '1 day') d
      left join public.attendance_days ad on ad.person_id = p.id and ad.date = d::date
      where p.workspace_id = p_ws and p.active
    ) x
    where x.r->'shift' <> 'null'::jsonb or x.r->'day' <> 'null'::jsonb
  ), '[]'::jsonb);
end $$;
revoke execute on function public.att_report(uuid, date, date) from public, anon;
grant execute on function public.att_report(uuid, date, date) to authenticated;
