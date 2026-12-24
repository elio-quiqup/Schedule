# Quiqshift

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

## What's in Phase 2

- **Preferences**: each week agents pick a 1st and 2nd choice shift and day off, plus where they'd like to work, inside the window set in Settings. Planners see everyone's picks, ordered by who is served first, and how each person does in the current draft.
- **Scoring**: when a week is published, each person's picks are compared with the schedule and points are saved. Getting the 1st choice takes points off; getting the 2nd or neither adds points. Every number is set in Settings → Preferences and scoring.
- **Smart assign**: on the schedule, fills the empty cells for the people in view. Everyone gets their day off (leave doesn't count as one) and the staffing minimums are covered first; then preferences, highest score first, 1st choice, then 2nd. A team with a "keep at least N people free every hour" number (Settings → Staffing, `team_rules.min_free`) covers its hours right after its shift minimums, with the people those leave free; Saturday and Sunday can have their own number (`min_free_weekend`). `cover-hours.ts` works out the mixes of shifts that meet the most minimums and then leave the fewest thin hours each day, after breaks and off-chat tasks, and preferences choose among those. Split shifts only go to people who asked for one, or where one has a minimum. Limits it passed, and hours and minimums it can't meet, are listed before you confirm. It can be undone.
- **How Smart assign decides**: the Smart assign tab on the schedule (people who can edit the schedule) shows every step as a map. Pick a step for the rule in plain words, the chosen team's current numbers, a link to its setting, and where it is in the code. Live is for reading; Draft is for trying changes (next point). In the preview, pick any day to see why it was filled that way; afterwards, right-click a filled cell → "Why this?", or open the day. Reasons are saved per person and day in `smart_reasons`, which only schedule editors can read, and one stops showing when the day is changed. The steps live in `smart-map.ts`. A new rule in `smartAssign()` that fills cells won't compile until it has a step there; other changes to the logic need the text updated by hand.
- **Trying other Smart assign rules**: the Draft side of that map. Pick a step to change its numbers, its order or its switches; warnings show numbers and rules that contradict each other; "Test on a real week" runs the same `smartAssign()` twice in the browser, with the live rules and with the draft, and writes nothing. The draft only holds what differs from live and stays in the browser (`smart-draft.ts`); versions are saved in `smart_versions` for everyone who edits the schedule. Only the organization owner can apply a draft: `smart_apply()` checks that, refuses when a live number moved in the meantime, changes everything or nothing, keeps what was live before as a version, and writes an audit line. Applied numbers are the same ones as in Settings → Staffing and Preferences. The rule order is in `smart_rules` (`smart-rules.ts` has the built-in one, used when a workspace has none) and is only changed by Apply. Access is tested in `supabase/tests/smart_apply.sql`.

## Since Phase 2

- **One key, one holder**: the database allows one open holding per key. Every hand-over goes through `key_move()`, which locks the key, checks who the caller saw holding it (first one wins), moves it and logs it in one step. If someone else holds a key, the button reads "Take key"; the log records who took it from whom.
- **Pagination**: one `Pagination` component (25 per page by default). The key log and score history page on the server; Settings → Users pages in memory after filters.
- **Weekly staffing**: the Staffing button on the schedule edits this week's staffing and max-off numbers without changing the team defaults. Weeks with custom numbers show a "Custom staffing" chip and can be reset. Smart assign uses the week's numbers. The numbers are added up per day next to who is available, here and in Settings → Staffing, with warnings when a day or the week asks for more people than there are, or a weekend day asks for more than a weekday (`week-load.ts`). Under them, each hour shows how many people are free for chats and calls: on shift, minus repeating tasks that take someone offline (from their start time, or just before the deadline when that's all they have, using the template's estimate), minus breaks (`hour-coverage.ts`). Booked breaks count at their booked time; the others are placed where most people are free, inside the shift's allowed break times: the best case. Red means the team's "warn before a break" number or fewer are free (2 when none is set). For a team that keeps people free every hour, those rows count the people really on the week's schedule, red means fewer than its number, "people needed" follows from the hours, and the day headers on the schedule show how many hours are low.
- **Top bar**: search (pages, people, keys and, for planners, shifts; Ctrl K), a notifications bell (placeholder), and a profile menu with the theme switch and "Enable notifications" (asks the browser, saves each person's choice in `user_settings`; nothing is sent yet). The workspace switcher is at the bottom of the sidebar.
- **Shift counts** need the new `schedule.counts` permission (planners have it, agents don't).
- Themed scrollbars that hide when you're not scrolling, and clicking outside the schedule clears the selection.

## People, users and ownership

- **People** is the directory everyone can open: name, team, position and work email, nothing to edit. **Settings → Users** (`people.manage`) is where people are added, moved, given a role or deactivated, with filters and who has signed in. Nothing here sends an email or an invitation.
- **Roles** are the only place permissions live; there are no switches per person. For an exception, copy a role and change the copy. A role someone still has (also someone deactivated) can't be deleted. Positions are job titles only.
- **One owner** per organization, shown in Settings → Organization. The Owner role can't be picked, copied, edited or removed; it moves with `transfer_ownership()`, called by the owner, to someone active who has signed in for real. The old owner takes a role with `org.manage`, normally Admin. It is written to `audit_log`, which only database functions can write to.
- **Workspace managers**: whoever has `people.manage` without `org.manage`. They change people and teams in their own workspace only, enforced by `people_access_guard` and the `teams_write` policy. Schedules, tasks, attendance and the other settings are not limited per workspace yet: do that before adding a second workspace.
- SQL test: `supabase/tests/role_guard.sql`.

## Attendance (slice 1)

- **Check-in card on Home**: Check in, Start/End break and Check out. All times are server time (`att_clock()`); nobody types a time. Each check-in is matched to the person's shift on the **published** schedule, which also gives onsite/remote, so agents never choose. An overnight shift stays on the date it started.
- **Rules**: no check-in more than 2h before the shift; one check-in per day (a second one needs a correction); checking out ends an open break. Checking in without a shift is allowed and flagged, unless switched off.
- **Flags**: late, left early, long break, missed check-out, no-show and not on schedule. Tolerances are set per workspace in Settings → Attendance rules.
- **Team status page** (`/team-status`, was Attendance): leads (`attendance.manage`) see the team for any day, with live updates, team and status filters. Everyone sees their own week against the schedule.
- Tables: `attendance_days`, `attendance_breaks`, `attendance_events` (audit log), `attendance_settings`, `attendance_corrections` (used in slice 2). No direct writes; everything goes through the RPCs.

## Attendance (slice 2): corrections

- **Fix a day**: on My attendance, click a day (or "Fix times" on the check-in card) to set the real check-in, check-out and breaks. A time earlier than the check-in counts as the next day. Agents can fix the last 7 days (Settings → Attendance rules → Corrections) and need a reason; the lead approves. Sending again replaces a waiting request; it can be cancelled.
- **Requests** tab for leads: now vs asked for, side by side, with Approve, Reject (with a note the agent sees) or "Edit the times instead". The tab shows how many are waiting.
- **Lead edits**: click anyone's row on the Team view to change their day directly, or clear it. A direct edit settles any waiting request.
- **History**: every day shows who did what and when, with before → after for each change.
- **Role permissions** (Settings → Roles and positions): `attendance.exempt` ("Attendance optional": no need to check in, never flagged; they can hide the check-in card from Home) and `attendance.self_edit` ("Fix own attendance": saved without approval, still logged). Roles with Manage attendance start with both.
- RPCs: `att_request_correction`, `att_cancel_correction`, `att_decide_correction`, `att_edit_day`, `att_corrections`. All changes go through `att_apply`, which checks the times (`att_check`) and logs them.

## Attendance (slice 3): reports

- **Reports** page (sidebar, for roles with Manage attendance): this/last week, this/last month or a custom range (up to 3 months), filtered by team.
- **Headline numbers**: on time %, hours worked vs scheduled, no-shows and missed check-outs, onsite/remote days worked, corrections.
- **People** tab (sortable; click a person to see their days), **Days** tab (one row per person per day, with flags) and **Corrections** tab.
- **Export**: "Export to Excel" gives one .xlsx with Summary, Daily and Corrections sheets (hours as numbers, frozen header). "CSV" exports the tab you're on.
- **Rules**: the same rules as the Team view (`evaluate`), in `src/lib/attendance-report.ts`. Later days aren't counted. Hours count once a shift is over. A day with no check-out counts no hours until it's fixed. People whose attendance is optional aren't measured for punctuality.
- Data comes from `att_report(workspace, from, to)`: one row per person per day that had a shift or a check-in.

## Attendance: meetings, "Your time" and team cards

- **Meetings**: a pause in the day is a break or a meeting (`attendance_breaks.kind`). Meeting time counts as work: it is never taken off worked hours and never makes a break "long". Only one pause can be open at a time. `att_clock` takes `meeting_start` / `meeting_end`.
- **Your time** (Home and My attendance): live clock, the session timer (time since check-in, breaks and meetings included), worked / break / meeting totals, Check in, Start/End break, Start/End meeting and Check out each with their times, and today's activity.
- **Long breaks** can be booked for today or tomorrow from the check-in card (one 60 minute break, or two of 30, up to the shift's break allowance). Booking is optional and doesn't start the break: people still press Start break, and get a bell / desktop reminder 5 minutes before (cron `breaks-tick`), never an email. Each shift has allowed times (Settings → Shifts; empty = 2 h after the start to 2 h before the end, and the break must end by then) and each team a limit of people on a booked break at once (Settings → Attendance rules, default 2). A full time can't be picked by agents; leads (`attendance.manage`) can still add someone, from Team status. A clash with the person's own task is a warning only. Code: `src/lib/breaks.ts`, `break_bookings`, `break_day` / `break_book` / `break_cancel`, SQL test `supabase/tests/break_booking.sql`.
- **Adjust times**: a pop-up in three steps: pick the category (check-in, check-out, break, meeting), pick the event (or add a missing one), then set the right time and a reason. Leads save it straight away; agents send it to their lead. "Whole day & history" opens the full day editor.
- **Team board**: cards grouped by team (or a list), with status tiles (checked in, on break, in a meeting, not checked in, no-show, checked out, leave, off), search, cards per row, and "Adjust times" on every card. `att_board` now returns the schedule cell, so day off and leave show.

Coming next: leave requests.

## Tasks

- **Tasks page** (`/tasks`, sidebar → Work): what the team has to do on a day. Managers (`tasks.manage`) get **All tasks** as a board (drag a card between columns) or a list, with search, team, person and status filters, any date, and "Unfinished from earlier days". Agents get **My tasks**: the task in progress with its timer, what is next, paused or blocked tasks, tasks they assist on, and open tasks of their team to take.
- **For managers**: "Assign tasks" picks templates and people in one go (everyone gets each, share out evenly, or leave open) and shows how many tasks it will create before saving; people with the right skills who are on shift and have the lightest load are suggested, the manager confirms. Also: add a one-off task, copy another day, reassign, add assistants, edit, and remove a task. Unfinished tasks stay on their day.
- **For agents**: Start, Pause, Blocked… (with a reason), Unblock, Complete and Reopen on their own tasks; "Take it" on an open task of their team. Assistants tick checklist steps and comment but do not change the status. Everyone in the org can read tasks and comment.
- **Statuses**: To do, In progress, Paused, Blocked, Done (and Removed, which managers set). One task in progress per person: starting another pauses the first.
- **Auto-pause**: starting a break or a meeting, or checking out, pauses the person's task in progress and records why ("on break", "in a meeting", "checked out"). It never restarts by itself. Time spent is the sum of the task's work sessions, so breaks are not counted.
- **Templates** belong to a team: title, instructions, priority, start time, deadline, estimate, checklist steps and skills. A **recurring template** has weekdays, optional people and optional from/until dates; its tasks are created once per day, the first time anyone opens Tasks or Team status for that date. A listed person who is off on the published schedule is skipped and the task is left open.
- **Whole-team tasks**: a template with "Everyone on the team does this" gives each person on shift that day (published schedule) their own part, with their own Start and Complete. Managers see one card ("3 of 7 done") that opens the list of people; it is done when everyone is. At the end of the day unfinished parts show Not done under that person's name, and reports count per person. In the database each part is a normal task with `team_wide = true`; `task_team_sync` adds and removes parts when the schedule changes, and never touches a part someone started. SQL test: `supabase/tests/team_wide_tasks.sql`.
- **Skills**: a list per workspace; people and templates are tagged, and Assign tasks uses them for its suggestions.
- **Team status** shows what each person is working on (or paused / blocked on, with the reason) and how many of today's tasks are done: on the lead's cards and list, and on the read-only Team view every agent now has. **Home** has "Your tasks today".
- **Permission** `tasks.manage` ("Manage tasks"): templates, skills, assigning, reassigning, editing and removing. Roles with Manage attendance start with it.
- Tables: `tasks`, `task_templates`, `task_skills`, `person_skills`, `task_assistants`, `task_sessions` (time spent), `task_events` (history and comments), `task_recurring_applied`. No direct writes; everything goes through the RPCs (`task_action`, `task_assign`, `task_create`, `task_update`, `task_reassign`, `task_copy_day`, `task_checklist_set`, `task_comment`, `task_ensure_day`, `task_template_save`…). The rules live twice on purpose: in SQL, and in `src/lib/tasks.ts` for the buttons and the board (`src/lib/tasks.test.ts`).
- Data hooks are in `src/lib/tasks-data.ts`; every key starts with `tasks:` and refreshes after a change, on live database changes and when returning to the tab.
- SQL test: `supabase/tests/tasks.sql` (one block against the test org; it rolls itself back and ends with `TESTS PASSED`).

## Data in the browser: shared cache
- `src/lib/cache.ts` (no library): one entry per key, shared by every view that uses it. A cached result shows at once and refreshes in the background when it is older than its limit.
- Keys carry what the data depends on (`ws:<workspace>`, `att:board:<workspace>:<date>`, `att:range:<person>:<from>:<to>`…), so a different workspace or date never shows old data.
- After any attendance change (check in/out, breaks, meetings, adjustments, approvals) the app calls `attendanceChanged()`, which refreshes every `att:` key here and in the user's other tabs. Live database changes and returning to the tab do the same.
- Attendance hooks live in `src/lib/attendance-data.ts`; workspace data in `src/lib/use-workspace-data.ts`.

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
4. In the app, open Settings → Users, edit yourself and set your @quiqup.com email. Your next Google sign-in links to that person.

Sign-ups from domains not listed under Settings → Organization are refused by the database.

## Database

`supabase/migrations/` holds the schema. `supabase/seed_test_org.sql` seeds the test org.
