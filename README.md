# Cadence

Schedules, office keys, shift preferences and attendance for the CS team.
Next.js (App Router) + Supabase (Postgres, Auth, Realtime) + Vercel.

## Structure

| Level | What it is |
|---|---|
| Organization | The company. Owns workspaces, roles, positions, leave types. |
| Workspace | A site, e.g. Beirut. Own timezone, shifts, tags, keys, staffing rules. |
| Team | A group in a workspace, e.g. CS, Emails, FF, CB. |
| Role | What someone can do: a list of permissions, editable in Settings. |
| Position | Job title. Doesn't change permissions. |

There are two orgs: **Quiqup (Test)**, seeded with the CS Beirut team for trying things out, and the real org, to be created later.

## What's in Phase 1

- **Schedule**: week grid, drag/shift/ctrl selection, right-click menus on cells, names and day headers, keyboard shortcuts, undo/redo, copy/paste, copy last week, draft → publish with versions. Cells can be a shift, a custom shift, a split shift, overtime, a day off, leave, sick leave or pending leave. Each cell can also be marked on site or remote, and carry a key, tags, a private note (planners only) and a public note (the agent sees it).
- **Keys**: keys are created in Settings. People claim them; managers can give or remove them. Every change is logged. Shifts can require a key holder, and the grid flags days without one.
- **Settings**: organization, workspaces, teams, roles and permissions, positions, shift categories and shifts, tags, keys, team shifts, staffing (min/max), coverage (max off), leave types, preference and scoring rules.
- **Access rules** are enforced in the database (row-level security). Agents only see published weeks and public notes.

Coming next: preferences (P1/P2) and the scoring engine with smart assign (Phase 2), then attendance and reports (Phase 3).

## Run locally

```bash
cp .env.example .env.local   # fill in the Supabase URL and publishable key
npm install
npm run dev
```

`ENABLE_TEST_PERSONAS=true` shows two test sign-ins (team lead, agent) on the sign-in page. They exist only in the test org. Keep it `false` in production.

## Turn on Google sign-in

1. In Google Cloud Console, create an OAuth client (Web application).
   Authorized redirect URI: `https://<project-ref>.supabase.co/auth/v1/callback`
2. In Supabase → Authentication → Providers → Google, paste the client ID and secret and enable it.
3. In Supabase → Authentication → URL Configuration, set the Site URL to `https://schedule-flax-phi.vercel.app` and add `https://schedule-flax-phi.vercel.app/**` and `http://localhost:3000/**` to the redirect URLs.
4. In the app, open People, edit yourself and set your @quiqup.com email. Your next Google sign-in links to that person.

Sign-ups from domains not listed under Settings → Organization are refused by the database.

## Database

`supabase/migrations/` holds the schema. `supabase/seed_test_org.sql` seeds the test org.
