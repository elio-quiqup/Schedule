-- Booking a long break (30 or 60 minutes) for today or tomorrow.
--   break_bookings                     one row per booked break; the whole organization can see them
--   shift_templates.break_from/until   when long breaks may be taken on that shift. Empty = from 2 hours
--                                      after it starts to 2 hours before it ends
--   team_rules.max_breaks              how many people of a team can be on a booked break at once
-- Booking never starts a break: people still press Start break. Nothing here sends email.

alter table public.shift_templates add column break_from time, add column break_until time;
alter table public.team_rules add column max_breaks smallint not null default 2 check (max_breaks between 1 and 50);

create table public.break_bookings (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  person_id uuid not null references public.people(id) on delete cascade,
  date date not null,                       -- the shift's day
  starts_at timestamptz not null,
  minutes smallint not null check (minutes in (30, 60)),
  created_by uuid references public.people(id) on delete set null,
  created_at timestamptz not null default now(),
  reminded_at timestamptz
);
create index break_bookings_ws_date on public.break_bookings(workspace_id, date);
create index break_bookings_person on public.break_bookings(person_id, date);
create index break_bookings_start on public.break_bookings(starts_at);
create index break_bookings_created_by on public.break_bookings(created_by);
alter table public.break_bookings enable row level security;
-- Teammates see what is coming up. Older days: your own, or everyone's for people who manage attendance.
create policy bb_read on public.break_bookings for select to authenticated using (
  public.ws_org(workspace_id) = (select public.my_org())
  and (date >= current_date - 1 or person_id = (select (public.me()).id) or (select public.can('attendance.manage'))));
revoke all on public.break_bookings from anon, authenticated;
grant select on public.break_bookings to authenticated;   -- written by the functions only
alter publication supabase_realtime add table public.break_bookings;

-- ── The half hours a person could book on a day, and who in their team is already on a booked break then ──
-- null = no published shift that day. Internal: the callers check who is asking.
create function public.break_slots(p_person uuid, p_date date)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare
  v_pe public.people; v_shift jsonb := public.att_shift(p_person, p_date); v_tpl public.shift_templates; v_tz text;
  v_start timestamptz; v_end timestamptz; v_from timestamptz; v_until timestamptz; v_night boolean;
begin
  select * into v_pe from public.people where id = p_person and active;
  if v_pe.id is null or v_shift is null then return null; end if;
  select timezone into v_tz from public.workspaces where id = v_pe.workspace_id;
  select * into v_tpl from public.shift_templates where id = (v_shift->>'template_id')::uuid;
  v_start := (v_shift->>'start')::timestamptz; v_end := (v_shift->>'end')::timestamptz;
  v_night := (v_end at time zone v_tz)::date > p_date;   -- its times after midnight belong to the next day
  v_from := coalesce((p_date + v_tpl.break_from) at time zone v_tz, v_start + interval '2 hours');
  v_until := coalesce((p_date + v_tpl.break_until) at time zone v_tz, v_end - interval '2 hours');
  if v_night and v_from < v_start then v_from := v_from + interval '1 day'; end if;
  if v_night and v_until <= v_start then v_until := v_until + interval '1 day'; end if;
  v_from := greatest(v_from, v_start); v_until := least(v_until, v_end);

  return jsonb_build_object(
    'date', p_date, 'shift_start', v_start, 'shift_end', v_end, 'from', v_from, 'until', v_until,
    'allowance', (v_shift->>'break_minutes')::int,
    'max', (select coalesce((select r.max_breaks from public.team_rules r where r.team_id = v_pe.team_id), 2)),
    'slots', coalesce((
      select jsonb_agg(jsonb_build_object('at', x.at, 'people', coalesce((
          select jsonb_agg(distinct b.person_id)
          from public.break_bookings b join public.people o on o.id = b.person_id and o.active
          where o.team_id = v_pe.team_id and b.person_id <> p_person
            and b.starts_at < x.at + interval '30 minutes' and b.starts_at + make_interval(mins => b.minutes) > x.at), '[]'::jsonb)) order by x.at)
      from generate_series(to_timestamp(ceil(extract(epoch from v_from) / 1800) * 1800), v_until - interval '30 minutes', interval '30 minutes') x(at)
      -- on shift, not in the gap of a split one
      where exists (
        select 1 from jsonb_array_elements(v_shift->'segments') s,
          lateral (select (p_date + (s->>'start')::time) at time zone v_tz as a) q,
          lateral (select case when q.a < v_start then q.a + interval '1 day' else q.a end as a) st,
          lateral (select (st.a at time zone v_tz)::date + (s->>'end')::time as e) en
        where x.at >= st.a and x.at + interval '30 minutes' <=
          (case when en.e at time zone v_tz <= st.a then en.e + interval '1 day' else en.e end) at time zone v_tz)), '[]'::jsonb));
end $$;

-- ── One person's day for the booking window ──
create function public.break_day(p_date date, p_person uuid default null)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare v_me public.people := public.me(); v_pe public.people;
begin
  select * into v_pe from public.people where id = coalesce(p_person, v_me.id);
  if v_me.id is null or v_pe.id is null or v_pe.org_id is distinct from v_me.org_id
     or (v_pe.id <> v_me.id and not coalesce(public.can('attendance.manage'), false)) then raise exception 'Not allowed'; end if;
  return coalesce(public.break_slots(v_pe.id, p_date), jsonb_build_object('date', p_date, 'shift_start', null, 'slots', '[]'::jsonb))
    || jsonb_build_object('now', now(), 'mine', coalesce((
         select jsonb_agg(to_jsonb(b) order by b.starts_at) from public.break_bookings b where b.person_id = v_pe.id and b.date = p_date), '[]'::jsonb));
end $$;

create function public.break_text(p_start timestamptz, p_minutes int, p_tz text)
returns text language sql stable set search_path = public as $$
  select public.fmt_time12(to_char(p_start at time zone p_tz, 'HH24:MI')) || ' to ' ||
         public.fmt_time12(to_char((p_start + make_interval(mins => p_minutes)) at time zone p_tz, 'HH24:MI'))
$$;

-- ── Book, or move a booking (p_replace) ──
create function public.break_book(p_date date, p_start timestamptz, p_minutes int, p_person uuid default null, p_replace uuid default null)
returns uuid language plpgsql volatile security definer set search_path = public as $$
declare
  v_me public.people := public.me(); v_pe public.people; v_lead boolean := coalesce(public.can('attendance.manage'), false);
  v_day jsonb; v_today date; v_tz text; v_at timestamptz; v_slot jsonb; v_id uuid; v_used int;
begin
  select * into v_pe from public.people where id = coalesce(p_person, v_me.id);
  if v_me.id is null or v_pe.id is null or v_pe.org_id is distinct from v_me.org_id or v_pe.workspace_id is null
     or (v_pe.id <> v_me.id and not v_lead) then raise exception 'Not allowed'; end if;
  if p_minutes is null or p_minutes not in (30, 60) then raise exception 'A booked break is 30 or 60 minutes.'; end if;
  if p_date is null or p_start is null then raise exception 'Pick a time.'; end if;
  select timezone into v_tz from public.workspaces where id = v_pe.workspace_id;
  v_today := (now() at time zone v_tz)::date;
  if p_date > v_today + 1 or p_date < v_today - 1 then raise exception 'Breaks can be booked for today and tomorrow.'; end if;
  if p_start < now() then raise exception 'That time has already passed.'; end if;

  -- One booking at a time per team, so two people can't both take the last place.
  perform pg_advisory_xact_lock(hashtext('break:' || coalesce(v_pe.team_id, v_pe.id)::text));
  if p_replace is not null then
    delete from public.break_bookings where id = p_replace and person_id = v_pe.id and date = p_date and starts_at > now();
    if not found then raise exception 'This booking can''t be moved any more.'; end if;
  end if;

  v_day := public.break_slots(v_pe.id, p_date);
  if v_day is null then raise exception 'There is no shift on the published schedule that day.'; end if;
  select coalesce(sum(minutes), 0) into v_used from public.break_bookings where person_id = v_pe.id and date = p_date;
  if v_used + p_minutes > (v_day->>'allowance')::int then
    raise exception 'That is more than the shift''s % minutes of break.', v_day->>'allowance';
  end if;
  if exists (select 1 from public.break_bookings b where b.person_id = v_pe.id
             and b.starts_at < p_start + make_interval(mins => p_minutes) and b.starts_at + make_interval(mins => b.minutes) > p_start) then
    raise exception 'You already have a break booked then.';
  end if;
  for v_at in select generate_series(p_start, p_start + make_interval(mins => p_minutes - 30), interval '30 minutes') loop
    select s into v_slot from jsonb_array_elements(v_day->'slots') s where (s->>'at')::timestamptz = v_at;
    if v_slot is null then
      raise exception 'Breaks on this shift can be booked between % and %.',
        public.fmt_time12(to_char((v_day->>'from')::timestamptz at time zone v_tz, 'HH24:MI')),
        public.fmt_time12(to_char((v_day->>'until')::timestamptz at time zone v_tz, 'HH24:MI'));
    end if;
    -- A lead can still add someone when the time is full.
    if not v_lead and jsonb_array_length(v_slot->'people') >= (v_day->>'max')::int then
      raise exception 'That time is full. Pick another one.';
    end if;
  end loop;

  insert into public.break_bookings(workspace_id, person_id, date, starts_at, minutes, created_by)
    values (v_pe.workspace_id, v_pe.id, p_date, p_start, p_minutes, v_me.id) returning id into v_id;
  -- Says nothing when they booked it themself.
  perform public.notify_person(v_pe.id, 'break', v_me.display_name || case when p_replace is null then ' booked a break for you' else ' moved your break' end,
    to_char(p_date, 'Dy FMDD Mon') || ', ' || public.break_text(p_start, p_minutes, v_tz), '/home');
  return v_id;
end $$;

create function public.break_cancel(p_id uuid)
returns void language plpgsql volatile security definer set search_path = public as $$
declare v_me public.people := public.me(); v_b public.break_bookings;
begin
  select * into v_b from public.break_bookings where id = p_id for update;
  if v_me.id is null or v_b.id is null or public.ws_org(v_b.workspace_id) is distinct from v_me.org_id
     or (v_b.person_id <> v_me.id and not coalesce(public.can('attendance.manage'), false)) then raise exception 'Not allowed'; end if;
  if v_b.starts_at <= now() then raise exception 'This break''s time has already started.'; end if;
  delete from public.break_bookings where id = p_id;
  perform public.notify_person(v_b.person_id, 'break', v_me.display_name || ' removed your booked break',
    to_char(v_b.date, 'Dy FMDD Mon') || ', ' || public.break_text(v_b.starts_at, v_b.minutes, (select timezone from public.workspaces where id = v_b.workspace_id)), '/home');
end $$;

-- ── Every minute: remind people, and drop bookings their shift no longer covers ──
create function public.breaks_tick()
returns void language plpgsql volatile security definer set search_path = public as $$
declare r record; v_shift jsonb;
begin
  for r in select b.*, w.timezone from public.break_bookings b join public.workspaces w on w.id = b.workspace_id where b.starts_at > now() order by b.starts_at loop
    begin
      v_shift := public.att_shift(r.person_id, r.date);
      if v_shift is null or r.starts_at < (v_shift->>'start')::timestamptz
         or r.starts_at + make_interval(mins => r.minutes) > (v_shift->>'end')::timestamptz then
        delete from public.break_bookings where id = r.id;
        perform public.notify_person(r.person_id, 'break', 'Your booked break was removed', 'Your shift on ' || to_char(r.date, 'Dy FMDD Mon')
          || ' changed, so ' || public.break_text(r.starts_at, r.minutes, r.timezone) || ' no longer fits. Book a new time.', '/home', '{}'::jsonb, 'break-gone:' || r.id);
      elsif r.reminded_at is null and r.starts_at <= now() + interval '5 minutes' then
        update public.break_bookings set reminded_at = now() where id = r.id;
        perform public.notify_person(r.person_id, 'break', 'Your break is at ' || public.fmt_time12(to_char(r.starts_at at time zone r.timezone, 'HH24:MI')),
          'Booked for ' || public.break_text(r.starts_at, r.minutes, r.timezone) || '. Press Start break when you go.', '/home', '{}'::jsonb, 'break:' || r.id);
      end if;
    exception when others then raise warning 'breaks_tick: booking % skipped (%)', r.id, sqlstate;
    end;
  end loop;
end $$;

revoke all on function public.break_slots(uuid, date), public.break_day(date, uuid), public.break_text(timestamptz, int, text),
  public.break_book(date, timestamptz, int, uuid, uuid), public.break_cancel(uuid), public.breaks_tick() from public, anon, authenticated;
grant execute on function public.break_day(date, uuid), public.break_book(date, timestamptz, int, uuid, uuid), public.break_cancel(uuid) to authenticated;
grant execute on function public.break_slots(uuid, date), public.break_day(date, uuid), public.break_text(timestamptz, int, text),
  public.break_book(date, timestamptz, int, uuid, uuid), public.break_cancel(uuid), public.breaks_tick() to service_role;

select cron.schedule('breaks-tick', '* * * * *', 'select public.breaks_tick()');
