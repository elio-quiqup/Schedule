// Fixed day off: one extra day off per month on a set weekday (Sunday by default).
// Weekday convention: 0 = Sunday … 6 = Saturday. Weeks start on Monday.
// A fixed day belongs to the month its date falls in, so a month has 4 or 5 of them.
// The database enforces every rule (fixed_off_submit); these functions mirror it for
// the screens, for "Assign the rest", and for tests.
import { addDays, addMonths, format, parseISO, startOfMonth } from "date-fns";

export type FixedOffSettings = {
  workspace_id: string; enabled: boolean; days_per_month: number; weekday: number;
  opens_days_before: number; closes_days_before: number; default_cap: number; no_repeat_months: number;
};
export type TeamRule = { team_id: string; fixed_off_cap: number | null; dayoff_weekdays: number[] | null;
  /** Warn before a break or task when this many teammates or fewer would be left. null or missing = no warning. */
  warn_left?: number | null;
  /** People to keep free for chats and calls every hour. null or missing = the team only uses shift minimums. */
  min_free?: number | null;
  /** The same on Saturday and Sunday. null or missing = as many as on weekdays. */
  min_free_weekend?: number | null;
  /** How many can be on a booked break at once. */
  max_breaks?: number };
export type FixedDayOff = {
  id: string; workspace_id: string; person_id: string; team_id: string | null; month: string; date: string;
  source: "agent" | "lead" | "auto"; created_by: string | null; created_at: string;
};

export const DEFAULT_FIXED_OFF = (workspace_id: string): FixedOffSettings => ({
  workspace_id, enabled: true, days_per_month: 1, weekday: 0, opens_days_before: 7, closes_days_before: 2,
  default_cap: 3, no_repeat_months: 1,
});

const iso = (d: Date) => format(d, "yyyy-MM-dd");

/** First day of the month a date is in, as yyyy-MM-01. */
export const monthOf = (date: string | Date) => iso(startOfMonth(typeof date === "string" ? parseISO(date) : date));

/** Every date in the month that falls on the weekday. */
export function monthDates(month: string, weekday: number): string[] {
  const first = parseISO(monthOf(month));
  const next = addMonths(first, 1);
  const out: string[] = [];
  for (let d = addDays(first, (weekday - first.getDay() + 7) % 7); d < next; d = addDays(d, 7)) out.push(iso(d));
  return out;
}

/** 1st … 5th of that weekday in its month. */
export const monthPosition = (date: string) => Math.floor((parseISO(date).getDate() - 1) / 7) + 1;
export const ORDINAL = ["", "1st", "2nd", "3rd", "4th", "5th"];

/** Monday of the week a date is in. */
export const weekStartOf = (date: string) => { const d = parseISO(date); return iso(addDays(d, -((d.getDay() + 6) % 7))); };

/** When submissions open and close for a month (browser time; the database enforces the real window).
 *  Opens at 00:00 `opens_days_before` days before the month; closes at the end of the day
 *  `closes_days_before` days before it. */
export function fixedOffWindow(month: string, s: Pick<FixedOffSettings, "opens_days_before" | "closes_days_before">, now = new Date()) {
  const first = parseISO(monthOf(month));
  const opens = addDays(first, -s.opens_days_before);
  const lastDay = addDays(first, -s.closes_days_before);
  const closes = addDays(lastDay, 1);
  return { opens, lastDay, closes, state: now < opens ? "soon" : now >= closes ? "closed" : "open" } as const;
}

/** The team's cap if it has one, otherwise the workspace default. */
export function capFor(teamId: string | null, rules: TeamRule[], s: Pick<FixedOffSettings, "default_cap">) {
  const r = rules.find((x) => x.team_id === teamId);
  return r?.fixed_off_cap ?? s.default_cap;
}

/** Weekdays the team may pick as a regular day off; null = any day. */
export function allowedDayoffs(teamId: string | null, rules: TeamRule[]): number[] | null {
  const r = rules.find((x) => x.team_id === teamId);
  return r?.dayoff_weekdays?.length ? r.dayoff_weekdays : null;
}

/** Did the person have the same position (1st…5th) in one of the previous N months? */
export function isRepeat(personId: string, date: string, rows: Pick<FixedDayOff, "person_id" | "date" | "month">[], months: number) {
  if (!months) return false;
  const m = monthOf(date);
  const from = monthOf(addMonths(parseISO(m), -months));
  const pos = monthPosition(date);
  return rows.some((r) => r.person_id === personId && r.month >= from && r.month < m && monthPosition(r.date) === pos);
}

export type PickProblem = "weekday" | "closed" | "duplicate" | "limit" | "full" | "repeat" | "clash";
export const PROBLEM_TEXT: Record<PickProblem, string> = {
  weekday: "That day is not the fixed day off weekday.",
  closed: "Submissions for this month are closed.",
  duplicate: "You already have that day off.",
  limit: "You already have your fixed day off this month. Change it instead.",
  full: "That week is full. Pick a week that still has space.",
  repeat: "You had the same week of the month recently. Pick a different week.",
  clash: "Your preferred day off that week is the same day. Change your preference first.",
};

/**
 * Can this person take this date? Same checks, same order, as fixed_off_submit in the database.
 * `rows` = fixed days off for the team this month plus the person's own history.
 * `preferredOff(weekStart)` = the person's 1st/2nd preferred days off for that week.
 */
export function checkPick(args: {
  personId: string; teamId: string; date: string; replaceId?: string | null;
  rows: FixedDayOff[]; settings: FixedOffSettings; rules: TeamRule[];
  preferredOff?: (weekStart: string) => (number | null)[]; now?: Date;
}): PickProblem | null {
  const { personId, teamId, date, replaceId, rows, settings: s, rules } = args;
  const month = monthOf(date);
  if (parseISO(date).getDay() !== s.weekday) return "weekday";
  if (fixedOffWindow(month, s, args.now).state !== "open") return "closed";
  if (rows.some((r) => r.person_id === personId && r.date === date && r.id !== replaceId)) return "duplicate";
  const mine = rows.filter((r) => r.person_id === personId && r.month === month && r.id !== replaceId).length;
  if (mine >= s.days_per_month) return "limit";
  const taken = rows.filter((r) => r.team_id === teamId && r.date === date).length;
  if (taken >= capFor(teamId, rules, s)) return "full";
  if (isRepeat(personId, date, rows, s.no_repeat_months)) return "repeat";
  if (args.preferredOff?.(weekStartOf(date)).includes(s.weekday)) return "clash";
  return null;
}

type P = { id: string; display_name: string; team_id: string | null; active: boolean };

/** Per team: who has submitted a fixed day off for the month and who hasn't. */
export function submissionOverview<T extends P>(people: T[], rows: FixedDayOff[], month: string, teams: { id: string; name: string }[]) {
  const m = monthOf(month);
  const byPerson = new Map<string, FixedDayOff[]>();
  for (const r of rows) if (r.month === m) byPerson.set(r.person_id, [...(byPerson.get(r.person_id) ?? []), r]);
  return teams
    .map((t) => {
      const members = people.filter((p) => p.active && p.team_id === t.id).sort((a, b) => a.display_name.localeCompare(b.display_name));
      return {
        team: t,
        submitted: members.filter((p) => byPerson.has(p.id)).map((p) => ({ person: p, days: byPerson.get(p.id)! })),
        missing: members.filter((p) => !byPerson.has(p.id)),
      };
    })
    .filter((g) => g.submitted.length + g.missing.length > 0);
}

/**
 * "Assign the rest": a date for everyone in `missing`, one team at a time.
 * Each person gets the date with the most room under the cap, skipping repeats and clashes;
 * ties go to the earlier date. If nothing fits, the least-full date (over the cap; the lead sees a warning).
 */
export function planAssignRest<T extends P>(args: {
  missing: T[]; month: string; rows: FixedDayOff[]; settings: FixedOffSettings; rules: TeamRule[];
  preferredOff?: (personId: string, weekStart: string) => (number | null)[];
}): { person: T; date: string; overCap: boolean; repeat: boolean }[] {
  const { missing, month, rows, settings: s, rules } = args;
  const dates = monthDates(month, s.weekday);
  const taken = new Map<string, number>(); // team|date
  for (const r of rows) if (r.month === monthOf(month)) taken.set(`${r.team_id}|${r.date}`, (taken.get(`${r.team_id}|${r.date}`) ?? 0) + 1);
  const plan: { person: T; date: string; overCap: boolean; repeat: boolean }[] = [];
  for (const p of missing) {
    if (!p.team_id || !dates.length) continue;
    const cap = capFor(p.team_id, rules, s);
    const options = dates.map((d) => {
      const n = taken.get(`${p.team_id}|${d}`) ?? 0;
      const repeat = isRepeat(p.id, d, rows, s.no_repeat_months);
      const clash = !!args.preferredOff?.(p.id, weekStartOf(d)).includes(s.weekday);
      return { d, n, room: cap - n, repeat, clash };
    });
    const ok = options.filter((o) => o.room > 0 && !o.repeat && !o.clash);
    const pool = ok.length ? ok : options.filter((o) => !o.clash).length ? options.filter((o) => !o.clash) : options;
    pool.sort((a, b) => b.room - a.room || a.d.localeCompare(b.d));
    const best = pool[0];
    taken.set(`${p.team_id}|${best.d}`, best.n + 1);
    plan.push({ person: p, date: best.d, overCap: best.room <= 0, repeat: best.repeat });
  }
  return plan;
}

/** The month whose window is open, or the next one to open. */
export function currentFixedOffMonth(s: Pick<FixedOffSettings, "opens_days_before" | "closes_days_before">, now = new Date()) {
  const thisMonth = monthOf(now);
  const next = monthOf(addMonths(parseISO(thisMonth), 1));
  return fixedOffWindow(next, s, now).state === "open" ? next : fixedOffWindow(thisMonth, s, now).state === "open" ? thisMonth : next;
}
