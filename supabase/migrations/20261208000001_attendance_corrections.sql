-- Attendance slice 2: correction requests, lead edits, and roles that don't have to clock in.
--
-- A correction is the whole day as the person wants it: clock-in, clock-out and breaks.
--   * Agents send it to a lead (last N days, N in attendance_settings).
--   * People whose role has attendance.self_edit apply it straight away (still logged).
--   * Leads (attendance.manage) approve/reject requests, or edit any day directly.
-- Roles with attendance.exempt don't have to clock in: no late / no-show flags for them.
-- Every change writes an attendance_events row with the before and after.

alter table public.attendance_settings
  add column if not exists correction_window_days int not null default 7 check (correction_window_days between 0 and 62);

alter table public.attendance_corrections add column if not exists want_breaks jsonb not null default '[]'::jsonb;
create unique index if not exists attendance_corrections_one_pending_uq
  on public.attendance_corrections(person_id, date) where status = 'pending';
create index if not exists attendance_corrections_ws_status_idx on public.attendance_corrections(workspace_id, status, created_at desc);

-- Personal choice for people who don't have to clock in: show the clock card on Home?
alter table public.user_settings add column if not exists hide_clock_card boolean not null default false;

-- Leads and managers (anyone who manages attendance) start exempt and able to fix their own days.
-- Owners have '*', which includes both. Change it per role in Settings → Roles.
update public.roles set permissions = permissions || array['attendance.exempt']
  where 'attendance.manage' = any(permissions) and not 'attendance.exempt' = any(permissions);
update public.roles set permissions = permissions || array['attendance.self_edit']
  where 'attendance.manage' = any(permissions) and not 'attendance.self_edit' = any(permissions);

-- Does this person's role have a permission?
create or replace function public.att_person_can(p_person uuid, perm text) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.people p join public.roles r on r.id = p.role_id
    where p.id = p_person and (perm = any(r.permissions) or '*' = any(r.permissions)))
$$;

-- Check a wanted day. p_breaks: [{start, end}] (ISO times; end may be null only for the
-- last break of a day that is still open). Raises a readable error when something is off.
create or replace function public.att_check(p_person uuid, p_date date, p_in timestamptz, p_out timestamptz, p_breaks jsonb)
returns void language plpgsql stable security definer set search_path = public as $$
declare
  v_tz text; v_n int := coalesce(jsonb_array_length(p_breaks), 0); i int;
  v_s timestamptz; v_e timestamptz; v_prev timestamptz;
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
    v_s := (p_breaks->i->>'start')::timestamptz;
    v_e := nullif(p_breaks->i->>'end', '')::timestamptz;
    if v_s is null then raise exception 'Each break needs a start time'; end if;
    if v_s < v_prev then raise exception 'Breaks must be inside the day and must not overlap'; end if;
    if v_e is null and (i < v_n - 1 or p_out is not null) then raise exception 'Each break needs an end time'; end if;
    if v_e is not null and v_e <= v_s then raise exception 'A break must end after it starts'; end if;
    if coalesce(v_e, v_s) > coalesce(p_out, now()) then raise exception 'Breaks must end before clock-out'; end if;
    v_prev := coalesce(v_e, v_s);
  end loop;
end $$;

-- Write a day as wanted and log it. Internal only (callers check who may do it).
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
    -- A request made before the day existed: attach it so it shows in the day's history.
    update public.attendance_events set day_id = v_day.id
      where day_id is null and person_id = p_person and (detail->>'correction_id')::uuid in
        (select id from public.attendance_corrections where person_id = p_person and date = p_date);
  else
    v_before := jsonb_build_object('clock_in', v_day.clock_in, 'clock_out', v_day.clock_out,
      'breaks', coalesce((select jsonb_agg(jsonb_build_object('start', b.started_at, 'end', b.ended_at) order by b.started_at)
                          from public.attendance_breaks b where b.day_id = v_day.id), '[]'::jsonb));
  end if;
  update public.attendance_days set clock_in = p_in, clock_out = p_out,
    shift = coalesce(shift, public.att_shift(p_person, p_date)), updated_at = now()
    where id = v_day.id returning * into v_day;
  delete from public.attendance_breaks where day_id = v_day.id;
  for i in 0 .. coalesce(jsonb_array_length(p_breaks), 0) - 1 loop
    insert into public.attendance_breaks(day_id, started_at, ended_at)
      values (v_day.id, (p_breaks->i->>'start')::timestamptz, nullif(p_breaks->i->>'end', '')::timestamptz);
  end loop;
  v_after := jsonb_build_object('clock_in', p_in, 'clock_out', p_out,
    'breaks', coalesce((select jsonb_agg(jsonb_build_object('start', b.started_at, 'end', b.ended_at) order by b.started_at)
                        from public.attendance_breaks b where b.day_id = v_day.id), '[]'::jsonb));
  insert into public.attendance_events(day_id, person_id, actor_id, action, detail)
    values (v_day.id, p_person, p_actor, p_action, coalesce(p_detail, '{}'::jsonb) || jsonb_build_object('before', v_before, 'after', v_after));
  return to_jsonb(v_day);
end $$;

-- Someone fixes their own day. Applied at once with attendance.self_edit, otherwise sent to a lead.
create or replace function public.att_request_correction(
  p_date date, p_in timestamptz, p_out timestamptz, p_breaks jsonb, p_reason text
) returns jsonb language plpgsql volatile security definer set search_path = public as $$
declare
  v_me public.people := public.me(); v_tz text; v_today date; v_win int; v_id uuid;
  v_self boolean; v_reason text := coalesce(trim(p_reason), '');
begin
  if v_me.id is null or v_me.workspace_id is null then raise exception 'Not signed in'; end if;
  select timezone into v_tz from public.workspaces where id = v_me.workspace_id;
  select coalesce(correction_window_days, 7) into v_win from public.attendance_settings where workspace_id = v_me.workspace_id;
  v_win := coalesce(v_win, 7);
  v_today := (now() at time zone v_tz)::date;
  v_self := public.att_person_can(v_me.id, 'attendance.self_edit');
  if p_date > v_today then raise exception 'You can''t fix a day that hasn''t happened yet'; end if;
  if not v_self and p_date < v_today - v_win then
    raise exception 'You can fix the last % days. Ask your lead for older days', v_win;
  end if;
  if not v_self and length(v_reason) < 3 then raise exception 'Add a short reason for your lead'; end if;
  perform public.att_check(v_me.id, p_date, p_in, p_out, coalesce(p_breaks, '[]'::jsonb));

  update public.attendance_corrections set status = 'cancelled', decided_at = now()
    where person_id = v_me.id and date = p_date and status = 'pending';

  if v_self then
    insert into public.attendance_corrections(workspace_id, person_id, date, want_clock_in, want_clock_out, want_breaks, reason,
        status, decided_by, decided_at, decision_note)
      values (v_me.workspace_id, v_me.id, p_date, p_in, p_out, coalesce(p_breaks, '[]'::jsonb), v_reason,
        'approved', v_me.id, now(), 'Fixed by themselves (no approval needed)')
      returning id into v_id;
    perform public.att_apply(v_me.id, p_date, p_in, p_out, coalesce(p_breaks, '[]'::jsonb), v_me.id, 'self_edit',
      jsonb_build_object('correction_id', v_id, 'reason', v_reason));
    return jsonb_build_object('id', v_id, 'applied', true);
  end if;

  insert into public.attendance_corrections(workspace_id, person_id, date, want_clock_in, want_clock_out, want_breaks, reason)
    values (v_me.workspace_id, v_me.id, p_date, p_in, p_out, coalesce(p_breaks, '[]'::jsonb), v_reason)
    returning id into v_id;
  insert into public.attendance_events(day_id, person_id, actor_id, action, detail)
    values ((select id from public.attendance_days where person_id = v_me.id and date = p_date), v_me.id, v_me.id,
      'correction_requested', jsonb_build_object('correction_id', v_id, 'reason', v_reason));
  return jsonb_build_object('id', v_id, 'applied', false);
end $$;

create or replace function public.att_cancel_correction(p_id uuid)
returns void language plpgsql volatile security definer set search_path = public as $$
begin
  update public.attendance_corrections set status = 'cancelled', decided_at = now()
    where id = p_id and person_id = (public.me()).id and status = 'pending';
  if not found then raise exception 'That request is no longer pending'; end if;
end $$;

-- A lead approves or rejects. Approving writes the requested day exactly as asked.
create or replace function public.att_decide_correction(p_id uuid, p_approve boolean, p_note text)
returns void language plpgsql volatile security definer set search_path = public as $$
declare v_me public.people := public.me(); v_c public.attendance_corrections; v_note text := nullif(trim(coalesce(p_note, '')), '');
begin
  select * into v_c from public.attendance_corrections where id = p_id for update;
  if v_c.id is null or public.ws_org(v_c.workspace_id) <> public.my_org() or not public.can('attendance.manage') then
    raise exception 'Not allowed';
  end if;
  if v_c.status <> 'pending' then raise exception 'This request was already %', v_c.status; end if;
  if v_c.person_id = v_me.id and not public.att_person_can(v_me.id, 'attendance.self_edit') then
    raise exception 'Another lead has to decide your own request';
  end if;
  if p_approve then
    perform public.att_apply(v_c.person_id, v_c.date, v_c.want_clock_in, v_c.want_clock_out, v_c.want_breaks, v_me.id,
      'correction_approved', jsonb_build_object('correction_id', v_c.id, 'reason', v_c.reason, 'note', v_note));
  else
    insert into public.attendance_events(day_id, person_id, actor_id, action, detail)
      values ((select id from public.attendance_days where person_id = v_c.person_id and date = v_c.date), v_c.person_id, v_me.id,
        'correction_rejected', jsonb_build_object('correction_id', v_c.id, 'reason', v_c.reason, 'note', v_note));
  end if;
  update public.attendance_corrections
    set status = case when p_approve then 'approved' else 'rejected' end, decided_by = v_me.id, decided_at = now(), decision_note = v_note
    where id = v_c.id;
end $$;

-- A lead edits anyone's day directly (any date). Clearing clock-in empties the day.
create or replace function public.att_edit_day(
  p_person uuid, p_date date, p_in timestamptz, p_out timestamptz, p_breaks jsonb, p_note text
) returns jsonb language plpgsql volatile security definer set search_path = public as $$
declare v_me public.people := public.me(); v_p public.people; v_r jsonb;
begin
  select * into v_p from public.people where id = p_person;
  if v_me.id is null or v_p.org_id is distinct from v_me.org_id or not public.can('attendance.manage') then
    raise exception 'Not allowed';
  end if;
  if p_person = v_me.id and not public.att_person_can(v_me.id, 'attendance.self_edit') then
    raise exception 'Ask another lead to change your own day';
  end if;
  v_r := public.att_apply(p_person, p_date, p_in, p_out, coalesce(p_breaks, '[]'::jsonb), v_me.id, 'edit',
    jsonb_build_object('note', nullif(trim(coalesce(p_note, '')), '')));
  -- A direct edit settles any request for that day.
  update public.attendance_corrections set status = 'cancelled', decided_by = v_me.id, decided_at = now(),
    decision_note = 'Day edited directly by a lead'
    where person_id = p_person and date = p_date and status = 'pending';
  return v_r;
end $$;

-- Requests for the lead queue, with the day as it is now.
create or replace function public.att_corrections(p_ws uuid, p_pending boolean)
returns jsonb language plpgsql stable security definer set search_path = public as $$
begin
  if not public.can('attendance.manage') or public.ws_org(p_ws) <> public.my_org() then raise exception 'Not allowed'; end if;
  return coalesce((
    select jsonb_agg(x.j order by x.created_at desc) from (
      select c.created_at, to_jsonb(c) || jsonb_build_object(
        'shift', coalesce(ad.shift, public.att_shift(c.person_id, c.date)),
        'day', case when ad.id is null then null else to_jsonb(ad) end,
        'breaks', coalesce((select jsonb_agg(to_jsonb(b) order by b.started_at) from public.attendance_breaks b where b.day_id = ad.id), '[]'::jsonb)
      ) j
      from public.attendance_corrections c
      left join public.attendance_days ad on ad.person_id = c.person_id and ad.date = c.date
      where c.workspace_id = p_ws
        and (case when p_pending then c.status = 'pending' else c.status <> 'pending' and c.created_at > now() - interval '60 days' end)
      order by c.created_at desc limit 200
    ) x
  ), '[]'::jsonb);
end $$;

-- Board now says who doesn't have to clock in.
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
      'shift', coalesce(ad.shift, public.att_shift(p.id, p_date)),
      'day', case when ad.id is null then null else to_jsonb(ad) end,
      'breaks', coalesce((select jsonb_agg(to_jsonb(b) order by b.started_at) from public.attendance_breaks b where b.day_id = ad.id), '[]'::jsonb)
    ))
    from public.people p
    left join public.attendance_days ad on ad.person_id = p.id and ad.date = p_date
    where p.workspace_id = p_ws and p.active
  ), '[]'::jsonb);
end $$;

revoke execute on function public.att_person_can(uuid, text), public.att_check(uuid, date, timestamptz, timestamptz, jsonb),
  public.att_apply(uuid, date, timestamptz, timestamptz, jsonb, uuid, text, jsonb) from public, anon, authenticated;
revoke execute on function public.att_request_correction(date, timestamptz, timestamptz, jsonb, text),
  public.att_cancel_correction(uuid), public.att_decide_correction(uuid, boolean, text),
  public.att_edit_day(uuid, date, timestamptz, timestamptz, jsonb, text), public.att_corrections(uuid, boolean),
  public.att_board(uuid, date) from public, anon;
grant execute on function public.att_request_correction(date, timestamptz, timestamptz, jsonb, text),
  public.att_cancel_correction(uuid), public.att_decide_correction(uuid, boolean, text),
  public.att_edit_day(uuid, date, timestamptz, timestamptz, jsonb, text), public.att_corrections(uuid, boolean),
  public.att_board(uuid, date) to authenticated;

alter publication supabase_realtime add table public.attendance_corrections;
