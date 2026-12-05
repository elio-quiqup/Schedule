-- Shift counts (table + per-team "on shift") are for planners: grant to every role that can edit the schedule.
update public.roles set permissions = array_append(permissions, 'schedule.counts')
where 'schedule.edit' = any(permissions) and not 'schedule.counts' = any(permissions);
