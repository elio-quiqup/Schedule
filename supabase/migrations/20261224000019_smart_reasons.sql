-- Why Smart assign filled a cell the way it did, for the people who edit the schedule.
-- The sentences mention preferences, points and limits, so teammates never see them: they are not part of
-- assignments (which publishing copies) and only schedule.edit can read or write them.
-- A reason belongs to what was placed then. The app shows it only while the cell still has that kind and shift.
create table public.smart_reasons (
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  person_id uuid not null references public.people(id) on delete cascade,
  date date not null,
  kind text not null check (kind in ('shift', 'off')),
  shift_template_id uuid references public.shift_templates(id) on delete cascade,
  rule text not null check (length(rule) <= 40),
  lines text[] not null check (cardinality(lines) between 1 and 12 and length(array_to_string(lines, ' ')) <= 3000),
  over_limit boolean not null default false,
  created_at timestamptz not null default now(),
  primary key (person_id, date)
);
create index smart_reasons_ws_date on public.smart_reasons (workspace_id, date);

alter table public.smart_reasons enable row level security;
revoke all on public.smart_reasons from anon, authenticated;
grant select, insert, update, delete on public.smart_reasons to authenticated;

create policy smr_read on public.smart_reasons for select to authenticated using (
  public.ws_org(workspace_id) = public.my_org() and public.can('schedule.edit'));
create policy smr_write on public.smart_reasons for all to authenticated
  using (public.ws_org(workspace_id) = public.my_org() and public.can('schedule.edit'))
  with check (public.ws_org(workspace_id) = public.my_org() and public.can('schedule.edit')
    and exists (select 1 from public.people p where p.id = person_id and p.workspace_id = smart_reasons.workspace_id)
    and (shift_template_id is null or exists (
      select 1 from public.shift_templates t where t.id = shift_template_id and t.workspace_id = smart_reasons.workspace_id)));
