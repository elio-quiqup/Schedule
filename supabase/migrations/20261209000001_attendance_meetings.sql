-- Attendance: meetings. A pause in the day is a break or a meeting (same table, `kind`).
-- Meeting time counts as work: it is never taken off worked hours and never makes a
-- break "long". Only one pause can be open at a time (the existing unique index).

alter table public.attendance_breaks
  add column if not exists kind text not null default 'break' check (kind in ('break', 'meeting'));

-- Clock actions: in | out | break_start | break_end | meeting_start | meeting_end.
create or replace function public.att_clock(p_action text)
returns jsonb language plpgsql volatile security definer set search_path = public as $$
declare
  v_me public.people := public.me();
  v_set public.attendance_settings;
  v_tz text;
  v_now timestamptz := now();
  v_today date; v_date date;
  v_shift jsonb; v_prev jsonb;
  v_day public.attendance_days;
  v_brk public.attendance_breaks;
begin
  if v_me.id is null then raise exception 'Not signed in'; end if;
  if v_me.workspace_id is null then raise exception 'You are not in a workspace yet'; end if;
  select timezone into v_tz from public.workspaces where id = v_me.workspace_id;
  select * into v_set from public.attendance_settings where workspace_id = v_me.workspace_id;
  if v_set.workspace_id is null then
    insert into public.attendance_settings(workspace_id) values (v_me.workspace_id) returning * into v_set;
  end if;
  v_today := (v_now at time zone v_tz)::date;

  select * into v_day from public.attendance_days
    where person_id = v_me.id and clock_in is not null and clock_out is null
    order by clock_in desc limit 1 for update;

  if p_action = 'in' then
    if v_day.id is not null then raise exception 'You are already clocked in'; end if;
    v_prev := public.att_shift(v_me.id, v_today - 1);
    if v_prev is not null and v_now < (v_prev->>'end')::timestamptz then
      v_date := v_today - 1; v_shift := v_prev;
    else
      v_date := v_today; v_shift := public.att_shift(v_me.id, v_today);
    end if;
    if v_shift is null and not v_set.allow_unscheduled then
      raise exception 'You have no shift on the published schedule today';
    end if;
    if v_shift is not null and v_now < (v_shift->>'start')::timestamptz - make_interval(mins => v_set.clock_in_early_min) then
      raise exception 'Too early: you can clock in from % before your shift', v_set.clock_in_early_min || ' min';
    end if;
    select * into v_day from public.attendance_days where person_id = v_me.id and date = v_date for update;
    if v_day.id is not null and v_day.clock_out is not null then
      raise exception 'You already clocked out for this shift. Ask for a correction if that was a mistake';
    end if;
    if v_day.id is null then
      insert into public.attendance_days(workspace_id, person_id, date, clock_in, shift)
        values (v_me.workspace_id, v_me.id, v_date, v_now, v_shift) returning * into v_day;
    else
      update public.attendance_days set clock_in = v_now, shift = coalesce(shift, v_shift), updated_at = v_now
        where id = v_day.id returning * into v_day;
    end if;
    insert into public.attendance_events(day_id, person_id, actor_id, action, at)
      values (v_day.id, v_me.id, v_me.id, 'clock_in', v_now);
    return to_jsonb(v_day);
  end if;

  if v_day.id is null then raise exception 'You are not clocked in'; end if;
  select * into v_brk from public.attendance_breaks where day_id = v_day.id and ended_at is null for update;

  if p_action in ('break_start', 'meeting_start') then
    if v_brk.id is not null then
      raise exception 'End your % first', v_brk.kind;
    end if;
    insert into public.attendance_breaks(day_id, started_at, kind)
      values (v_day.id, v_now, case p_action when 'meeting_start' then 'meeting' else 'break' end);
  elsif p_action in ('break_end', 'meeting_end') then
    if v_brk.id is null or v_brk.kind <> (case p_action when 'meeting_end' then 'meeting' else 'break' end) then
      raise exception 'You are not in a %', case p_action when 'meeting_end' then 'meeting' else 'break' end;
    end if;
    update public.attendance_breaks set ended_at = v_now where id = v_brk.id;
  elsif p_action = 'out' then
    if v_brk.id is not null then
      update public.attendance_breaks set ended_at = v_now where id = v_brk.id;
      insert into public.attendance_events(day_id, person_id, actor_id, action, at, detail)
        values (v_day.id, v_me.id, v_me.id, v_brk.kind || '_end', v_now, '{"auto":true}');
    end if;
    update public.attendance_days set clock_out = v_now, updated_at = v_now where id = v_day.id returning * into v_day;
  else
    raise exception 'Unknown action %', p_action;
  end if;

  insert into public.attendance_events(day_id, person_id, actor_id, action, at)
    values (v_day.id, v_me.id, v_me.id, case p_action when 'out' then 'clock_out' else p_action end, v_now);
  return to_jsonb(v_day);
end $$;

-- The clock card: now also every break and meeting of the day, and the meeting total.
create or replace function public.att_today()
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare
  v_me public.people := public.me();
  v_tz text; v_now timestamptz := now(); v_today date; v_date date;
  v_shift jsonb; v_prev jsonb; v_day public.attendance_days; v_brk public.attendance_breaks;
  v_set public.attendance_settings;
begin
  if v_me.id is null or v_me.workspace_id is null then return null; end if;
  select timezone into v_tz from public.workspaces where id = v_me.workspace_id;
  select * into v_set from public.attendance_settings where workspace_id = v_me.workspace_id;
  v_today := (v_now at time zone v_tz)::date;
  select * into v_day from public.attendance_days
    where person_id = v_me.id and clock_in is not null and clock_out is null order by clock_in desc limit 1;
  if v_day.id is not null then
    v_date := v_day.date; v_shift := coalesce(v_day.shift, public.att_shift(v_me.id, v_day.date));
  else
    v_prev := public.att_shift(v_me.id, v_today - 1);
    if v_prev is not null and v_now < (v_prev->>'end')::timestamptz then v_date := v_today - 1; v_shift := v_prev;
    else v_date := v_today; v_shift := public.att_shift(v_me.id, v_today); end if;
    select * into v_day from public.attendance_days where person_id = v_me.id and date = v_date;
  end if;
  if v_day.id is not null then
    select * into v_brk from public.attendance_breaks where day_id = v_day.id and ended_at is null;
  end if;
  return jsonb_build_object(
    'now', v_now, 'date', v_date, 'timezone', v_tz, 'shift', v_shift,
    'day', case when v_day.id is null then null else to_jsonb(v_day) end,
    'open_break', case when v_brk.id is null then null else to_jsonb(v_brk) end,
    'breaks', coalesce((select jsonb_agg(to_jsonb(b) order by b.started_at) from public.attendance_breaks b where b.day_id = v_day.id), '[]'::jsonb),
    'break_used_min', coalesce((select sum(extract(epoch from (coalesce(b.ended_at, v_now) - b.started_at)) / 60)
                                from public.attendance_breaks b where b.day_id = v_day.id and b.kind = 'break'), 0),
    'meeting_used_min', coalesce((select sum(extract(epoch from (coalesce(b.ended_at, v_now) - b.started_at)) / 60)
                                from public.attendance_breaks b where b.day_id = v_day.id and b.kind = 'meeting'), 0),
    'settings', to_jsonb(v_set));
end $$;

-- Checks: same rules, wording now covers meetings. p_breaks: [{start, end, kind}].
create or replace function public.att_check(p_person uuid, p_date date, p_in timestamptz, p_out timestamptz, p_breaks jsonb)
returns void language plpgsql stable security definer set search_path = public as $$
declare
  v_tz text; v_n int := coalesce(jsonb_array_length(p_breaks), 0); i int;
  v_s timestamptz; v_e timestamptz; v_prev timestamptz; v_kind text;
begin
  select w.timezone into v_tz from public.people p join public.workspaces w on w.id = p.workspace_id where p.id = p_person;
  if p_in is null then
    if p_out is not null or v_n > 0 then raise exception 'Add a clock-in time first'; end if;
    return;
  end if;
  if p_in > now() or p_out > now() then raise exception 'Times can''t be in the future'; end if;
  if (p_in at time zone v_tz)::date not between p_date - 1 and p_date + 1 then
    raise exception 'The clock-in time must be on or next to %', to_char(p_date, 'Dy DD Mon');
  end if;
  if p_out is not null and p_out <= p_in then raise exception 'Clock-out must be after clock-in'; end if;
  if p_out is not null and p_out - p_in > interval '24 hours' then raise exception 'A day can''t be longer than 24 hours'; end if;
  if p_out is null and exists (select 1 from public.attendance_days
      where person_id = p_person and date <> p_date and clock_in is not null and clock_out is null) then
    raise exception 'Another day is still open. Add a clock-out time';
  end if;
  v_prev := p_in;
  for i in 0 .. v_n - 1 loop
    v_kind := coalesce(nullif(p_breaks->i->>'kind', ''), 'break');
    if v_kind not in ('break', 'meeting') then raise exception 'Unknown kind %', v_kind; end if;
    v_s := (p_breaks->i->>'start')::timestamptz;
    v_e := nullif(p_breaks->i->>'end', '')::timestamptz;
    if v_s is null then raise exception 'Each % needs a start time', v_kind; end if;
    if v_s < v_prev then raise exception 'Breaks and meetings must be inside the day and must not overlap'; end if;
    if v_e is null and (i < v_n - 1 or p_out is not null) then raise exception 'Each % needs an end time', v_kind; end if;
    if v_e is not null and v_e <= v_s then raise exception 'A % must end after it starts', v_kind; end if;
    if coalesce(v_e, v_s) > coalesce(p_out, now()) then raise exception 'Breaks and meetings must end before clock-out'; end if;
    v_prev := coalesce(v_e, v_s);
  end loop;
end $$;

-- Write a day as wanted and log it (keeps each pause's kind).
create or replace function public.att_apply(
  p_person uuid, p_date date, p_in timestamptz, p_out timestamptz, p_breaks jsonb,
  p_actor uuid, p_action text, p_detail jsonb
) returns jsonb language plpgsql volatile security definer set search_path = public as $$
declare v_day public.attendance_days; v_ws uuid; v_before jsonb; v_after jsonb; i int;
begin
  perform public.att_check(p_person, p_date, p_in, p_out, p_breaks);
  select workspace_id into v_ws from public.people where id = p_person;
  select * into v_day from public.attendance_days where person_id = p_person and date = p_date for update;
  if v_day.id is null then
    insert into public.attendance_days(workspace_id, person_id, date, shift)
      values (v_ws, p_person, p_date, public.att_shift(p_person, p_date)) returning * into v_day;
    v_before := jsonb_build_object('clock_in', null, 'clock_out', null, 'breaks', '[]'::jsonb);
    update public.attendance_events set day_id = v_day.id
      where day_id is null and person_id = p_person and (detail->>'correction_id')::uuid in
        (select id from public.attendance_corrections where person_id = p_person and date = p_date);
  else
    v_before := jsonb_build_object('clock_in', v_day.clock_in, 'clock_out', v_day.clock_out,
      'breaks', coalesce((select jsonb_agg(jsonb_build_object('start', b.started_at, 'end', b.ended_at, 'kind', b.kind) order by b.started_at)
                          from public.attendance_breaks b where b.day_id = v_day.id), '[]'::jsonb));
  end if;
  update public.attendance_days set clock_in = p_in, clock_out = p_out,
    shift = coalesce(shift, public.att_shift(p_person, p_date)), updated_at = now()
    where id = v_day.id returning * into v_day;
  delete from public.attendance_breaks where day_id = v_day.id;
  for i in 0 .. coalesce(jsonb_array_length(p_breaks), 0) - 1 loop
    insert into public.attendance_breaks(day_id, started_at, ended_at, kind)
      values (v_day.id, (p_breaks->i->>'start')::timestamptz, nullif(p_breaks->i->>'end', '')::timestamptz,
              coalesce(nullif(p_breaks->i->>'kind', ''), 'break'));
  end loop;
  v_after := jsonb_build_object('clock_in', p_in, 'clock_out', p_out,
    'breaks', coalesce((select jsonb_agg(jsonb_build_object('start', b.started_at, 'end', b.ended_at, 'kind', b.kind) order by b.started_at)
                        from public.attendance_breaks b where b.day_id = v_day.id), '[]'::jsonb));
  insert into public.attendance_events(day_id, person_id, actor_id, action, detail)
    values (v_day.id, p_person, p_actor, p_action, coalesce(p_detail, '{}'::jsonb) || jsonb_build_object('before', v_before, 'after', v_after));
  return to_jsonb(v_day);
end $$;

revoke execute on function public.att_check(uuid, date, timestamptz, timestamptz, jsonb),
  public.att_apply(uuid, date, timestamptz, timestamptz, jsonb, uuid, text, jsonb) from public, anon, authenticated;
revoke execute on function public.att_clock(text), public.att_today() from public, anon;
grant execute on function public.att_clock(text), public.att_today() to authenticated;

-- Team board: also the schedule cell of the day (shift, off, leave, sick, pending_leave),
-- so cards can show who is off or on leave.
create or replace function public.att_board(p_ws uuid, p_date date)
returns jsonb language plpgsql stable security definer set search_path = public as $$
begin
  if not public.can('attendance.manage') or public.ws_org(p_ws) <> public.my_org() then
    raise exception 'Not allowed';
  end if;
  return coalesce((
    select jsonb_agg(jsonb_build_object(
      'person_id', p.id,
      'exempt', public.att_person_can(p.id, 'attendance.exempt'),
      'cell', (select pa.data->>'kind' from public.published_assignments pa join public.schedule_weeks w on w.id = pa.week_id
               where pa.person_id = p.id and pa.date = p_date and pa.version = w.version limit 1),
      'shift', coalesce(ad.shift, public.att_shift(p.id, p_date)),
      'day', case when ad.id is null then null else to_jsonb(ad) end,
      'breaks', coalesce((select jsonb_agg(to_jsonb(b) order by b.started_at) from public.attendance_breaks b where b.day_id = ad.id), '[]'::jsonb)
    ))
    from public.people p
    left join public.attendance_days ad on ad.person_id = p.id and ad.date = p_date
    where p.workspace_id = p_ws and p.active
  ), '[]'::jsonb);
end $$;
revoke execute on function public.att_board(uuid, date) from public, anon;
grant execute on function public.att_board(uuid, date) to authenticated;
