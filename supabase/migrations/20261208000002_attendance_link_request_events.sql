-- att_apply now attaches a request made before the day existed to that day (see the
-- previous migration, which already contains the updated function). This backfills
-- any request events left without a day.
update public.attendance_events e set day_id = d.id
  from public.attendance_corrections c join public.attendance_days d on d.person_id = c.person_id and d.date = c.date
  where e.day_id is null and (e.detail->>'correction_id')::uuid = c.id;
