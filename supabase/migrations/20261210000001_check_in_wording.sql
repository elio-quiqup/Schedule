-- Wording: "check in / check out" instead of "clock in / clock out" in error messages people see.
-- Only the message text changes; function names, columns and actions ('in', 'out') stay the same.
do $$
declare
  f record; src text; pairs text[][] := array[
    ['You are already clocked in', 'You are already checked in'],
    ['you can clock in from', 'you can check in from'],
    ['You already clocked out for this shift', 'You already checked out for this shift'],
    ['You are not clocked in', 'You are not checked in'],
    ['Add a clock-in time first', 'Add a check-in time first'],
    ['The clock-in time must be', 'The check-in time must be'],
    ['Clock-out must be after clock-in', 'Check-out must be after check-in'],
    ['Add a clock-out time', 'Add a check-out time'],
    ['must end before clock-out', 'must end before check-out']];
  i int;
begin
  for f in select p.oid from pg_proc p join pg_namespace n on n.oid = p.pronamespace
           where n.nspname = 'public' and p.proname in ('att_clock', 'att_check') loop
    src := pg_get_functiondef(f.oid);
    for i in 1 .. array_length(pairs, 1) loop src := replace(src, pairs[i][1], pairs[i][2]); end loop;
    execute src;
  end loop;
end $$;
