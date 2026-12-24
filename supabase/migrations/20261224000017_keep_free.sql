-- Keep at least this many people free for chats and calls every hour the team covers.
-- null = the team only uses its shift minimums. Smart assign reads it, and the staffing screens and the schedule show it.
-- The table's policies already cover the column: the organization reads it, "settings.manage" changes it.
alter table public.team_rules add column min_free smallint check (min_free between 1 and 50);
comment on column public.team_rules.min_free is 'People to keep free for chats and calls every hour. null = shift minimums only.';
-- The policies already keep signed-out visitors out; they don't need the table rights either.
revoke all on public.team_rules from anon;
