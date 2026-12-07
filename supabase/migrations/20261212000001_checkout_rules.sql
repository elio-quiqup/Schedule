-- Attendance: check-out rules.
--   1. You can't check out while a break or meeting is open: end it first.
--   2. Undo a check-out within a few minutes (attendance_settings.undo_checkout_min, default 10).
--      After that, a correction request is the way to fix it, as before.
alter table public.attendance_settings add column if not exists undo_checkout_min integer not null default 10
  check (undo_checkout_min between 0 and 120);

do $$
declare f record; src text;
begin
  select p.oid into f from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and p.proname = 'att_clock';
  src := pg_get_functiondef(f.oid);

  -- 1. refuse check-out during a break or meeting
  src := replace(src,
$a$  elsif p_action = 'out' then
    if v_brk.id is not null then
      update public.attendance_breaks set ended_at = v_now where id = v_brk.id;
      insert into public.attendance_events(day_id, person_id, actor_id, action, at, detail)
        values (v_day.id, v_me.id, v_me.id, v_brk.kind || '_end', v_now, '{"auto":true}');
    end if;$a$,
$a$  elsif p_action = 'out' then
    if v_brk.id is not null then
      raise exception 'End your % first, then check out', v_brk.kind;
    end if;$a$);

  -- 2. undo a recent check-out (runs before the "not checked in" check)
  src := replace(src,
$a$  if v_day.id is null then raise exception 'You are not checked in'; end if;$a$,
$a$  if p_action = 'undo_out' then
    if v_day.id is not null then raise exception 'You are already checked in'; end if;
    select * into v_day from public.attendance_days
      where person_id = v_me.id and clock_out is not null
      order by clock_out desc limit 1 for update;
    if v_day.id is null or v_now > v_day.clock_out + make_interval(mins => v_set.undo_checkout_min) then
      raise exception 'It''s too late to undo your check-out. Ask for a correction instead';
    end if;
    update public.attendance_days set clock_out = null, updated_at = v_now where id = v_day.id returning * into v_day;
    insert into public.attendance_events(day_id, person_id, actor_id, action, at)
      values (v_day.id, v_me.id, v_me.id, 'clock_out_undone', v_now);
    return to_jsonb(v_day);
  end if;

  if v_day.id is null then raise exception 'You are not checked in'; end if;$a$);

  -- clearer message for a second check-in
  src := replace(src, 'You already checked out for this shift. Ask for a correction if that was a mistake',
    'You already checked out for this shift. Use Undo check-out within a few minutes, or ask for a correction');

  if src not like '%undo_out%' or src like '%{"auto":true}%' then raise exception 'att_clock patch did not apply'; end if;
  execute src;
end $$;
