-- People kept off rosters (e.g. the Test Lead persona): they can still sign in and use the app,
-- but aren't counted or listed on the schedule, team status, reports or pickers.
alter table public.people add column if not exists off_rosters boolean not null default false;
comment on column public.people.off_rosters is 'Left out of schedules, team status, reports and pickers. Still signs in.';

-- Only test organisations may keep someone off rosters, so the mark can't hide a real agent from reports.
create or replace function public.people_off_rosters_test_only() returns trigger
language plpgsql set search_path = public as $$
begin
  if new.off_rosters and not exists (select 1 from public.organizations o where o.id = new.org_id and o.is_test) then
    raise exception 'Only people in a test organisation can be kept off rosters';
  end if;
  return new;
end $$;
revoke all on function public.people_off_rosters_test_only() from public, anon, authenticated;
drop trigger if exists people_off_rosters_test_only on public.people;
create trigger people_off_rosters_test_only before insert or update of off_rosters, org_id on public.people
  for each row execute function public.people_off_rosters_test_only();
