-- Per-person settings. Starts with the notification opt-in; nothing is sent yet.
create table if not exists public.user_settings (
  person_id uuid primary key references public.people(id) on delete cascade,
  notifications_enabled boolean not null default false,
  -- last browser permission seen when they chose: 'granted' | 'denied' | 'default' | 'unsupported'
  notifications_permission text,
  updated_at timestamptz not null default now()
);
alter table public.user_settings enable row level security;
create policy us_self on public.user_settings for all
  using (person_id = (public.me()).id)
  with check (person_id = (public.me()).id);
