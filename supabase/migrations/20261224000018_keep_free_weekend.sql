-- Weekends are usually quieter, so they can keep fewer people free every hour than weekdays.
-- null = the same as team_rules.min_free. 0 = no hourly rule on Saturday and Sunday. Unused while min_free is null.
-- The table's policies already cover the column, like min_free.
alter table public.team_rules add column min_free_weekend smallint check (min_free_weekend between 0 and 50);
comment on column public.team_rules.min_free_weekend is 'min_free on Saturday and Sunday. null = the same as weekdays.';
