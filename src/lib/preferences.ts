// Preferences: types, submission window, and smart assign.
// Weekday convention: 0 = Sunday … 6 = Saturday (same as the database). Weeks start on Monday.
import { addDays, parseISO } from "date-fns";
import type { Assignment, Person, ShiftTemplate } from "./types";
import type { WorkspaceData } from "./use-workspace-data";
import { blankAssignment, cellKey } from "@/components/schedule/logic";

export type Preference = {
  id?: string; person_id: string; week_start: string;
  shift_p1: string | null; shift_p2: string | null; dayoff_p1: number | null; dayoff_p2: number | null;
  location_pref: "onsite" | "remote" | null; note: string | null; submitted_at?: string; updated_at?: string;
};
export type ChoiceMode = "optional" | "p1" | "p1p2";
export type PrefSettings = {
  workspace_id: string; opens_days_before: number; closes_weekday: number; shift_choice_mode: ChoiceMode;
  dayoff_choice_mode: ChoiceMode; working_days_per_week: number; remote_days_allowed: number; shift_weight: number;
  p1_miss_points: number; p2_miss_points: number; granted_relief_points: number; lookback_weeks: number; min_working_days: number;
  /** Warn on the schedule when someone has more remote days in a week than allowed. */
  remote_warning: boolean;
};
export const DEFAULT_SETTINGS = (workspace_id: string): PrefSettings => ({
  workspace_id, opens_days_before: 14, closes_weekday: 4, shift_choice_mode: "optional", dayoff_choice_mode: "optional",
  working_days_per_week: 6, remote_days_allowed: 2, shift_weight: 70, p1_miss_points: 2, p2_miss_points: 1,
  granted_relief_points: 1, lookback_weeks: 4, min_working_days: 3, remote_warning: false,
});
export type Outcome = "p1" | "p2" | "missed" | "none" | "unset";
export type OutcomeRow = { person_id: string; shift_outcome: Outcome; dayoff_outcome: Outcome; worked_days: number; counted: boolean; points: number };
export type ResultRow = OutcomeRow & { week_start: string };

export const WEEKDAY_NAMES = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
export const WEEKDAY_SHORT = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
/** Mon → Sun, as weekday numbers. */
export const WEEK_ORDER = [1, 2, 3, 4, 5, 6, 0];
/** Day index inside a Monday-start week (0 = Mon) → weekday number. */
export const weekdayOfIndex = (i: number) => (i + 1) % 7;
export const indexOfWeekday = (wd: number) => (wd + 6) % 7;

/** When submissions open and close for a week (browser time; the database enforces the real window). */
export function prefWindow(weekStart: string, s: PrefSettings) {
  const ws = parseISO(weekStart);
  const opens = addDays(ws, -s.opens_days_before);
  const lastDay = addDays(ws, -7 + indexOfWeekday(s.closes_weekday));
  const closes = addDays(lastDay, 1); // end of that day
  const now = new Date();
  return { opens, lastDay, closes, state: now < opens ? "soon" : now >= closes ? "closed" : "open" } as const;
}

export const OUTCOME_LABEL: Record<Outcome, string> = { p1: "Got 1st", p2: "Got 2nd", missed: "Missed", none: "No pick", unset: "Not set" };
export const OUTCOME_TONE: Record<Outcome, string> = {
  p1: "bg-ok/15 text-ok", p2: "bg-accent/15 text-accent", missed: "bg-bad/15 text-bad", none: "bg-surface-3 text-text-3", unset: "bg-surface-3 text-text-3",
};

/** Shifts a person may pick: their team's shifts, or every active shift if the team has none set. */
export function allowedTemplates(person: Pick<Person, "team_id"> | undefined, data: WorkspaceData): ShiftTemplate[] {
  const active = data.templates.filter((t) => !t.archived);
  if (!person?.team_id) return active;
  const ids = new Set(data.teamShifts.filter((x) => x.team_id === person.team_id).map((x) => x.shift_template_id));
  return ids.size ? active.filter((t) => ids.has(t.id)) : active;
}

export function validatePref(p: Preference, s: PrefSettings): string | null {
  if (s.shift_choice_mode !== "optional" && !p.shift_p1) return "Pick a 1st-choice shift.";
  if (s.shift_choice_mode === "p1p2" && !p.shift_p2) return "Pick a 2nd-choice shift.";
  if (s.dayoff_choice_mode !== "optional" && p.dayoff_p1 == null) return "Pick a 1st-choice day off.";
  if (s.dayoff_choice_mode === "p1p2" && p.dayoff_p2 == null) return "Pick a 2nd-choice day off.";
  if (p.shift_p1 && p.shift_p1 === p.shift_p2) return "Your two shift choices must be different.";
  if (p.dayoff_p1 != null && p.dayoff_p1 === p.dayoff_p2) return "Your two day-off choices must be different.";
  return null;
}

// ───────────── Smart assign ─────────────
export type SmartResult = {
  changes: { key: string; after: Assignment }[];
  order: { person: Person; score: number }[];
  stats: { shiftP1: number; shiftP2: number; shiftOther: number; offP1: number; offP2: number; offOther: number; offFixed: number; noPref: number };
};

/**
 * Fills EMPTY cells for the people given. Highest owed points go first; earlier submission breaks ties.
 * Fixed days off (`fixedOff`, keys from cellKey) are placed first for everyone: they count toward the
 * max-off limit, and that week the person gets one more day off than usual (the regular one stays a preference).
 * Days off first (P1, then P2, within the max-off limit), then shifts (P1, then P2, within staffing max;
 * otherwise the shift most below its minimum). Never touches a cell that already has something in it.
 */
export function smartAssign(args: {
  workspaceId: string; days: string[]; people: Person[]; cells: Map<string, Assignment>;
  prefs: Map<string, Preference>; scores: Map<string, number>; settings: PrefSettings; data: WorkspaceData;
  fixedOff?: Set<string>;
}): SmartResult {
  const { workspaceId, days, people, cells, prefs, scores, settings, data } = args;
  const fixedOff = args.fixedOff ?? new Set<string>();
  const out = new Map<string, Assignment>();
  const get = (pid: string, i: number) => out.get(cellKey(pid, days[i])) ?? cells.get(cellKey(pid, days[i]));
  const stats = { shiftP1: 0, shiftP2: 0, shiftOther: 0, offP1: 0, offP2: 0, offOther: 0, offFixed: 0, noPref: 0 };

  // Running counts per team per day (everyone in the team, not just people in view).
  const teamOf = new Map(data.people.map((p) => [p.id, p.team_id ?? "none"]));
  const offCount = new Map<string, number>(); // team|i
  const tplCount = new Map<string, number>(); // team|tpl|i
  const bump = (m: Map<string, number>, k: string, n = 1) => m.set(k, (m.get(k) ?? 0) + n);
  for (const p of data.people.filter((x) => x.active && x.workspace_id === workspaceId)) {
    days.forEach((d, i) => {
      const a = cells.get(cellKey(p.id, d));
      if (!a) return;
      const t = teamOf.get(p.id);
      if (a.kind === "shift") { if (a.shift_template_id) bump(tplCount, `${t}|${a.shift_template_id}|${i}`); }
      else bump(offCount, `${t}|${i}`);
    });
  }
  const maxOff = (team: string, i: number) => data.coverage.find((c) => c.team_id === team && c.weekday === weekdayOfIndex(i))?.max_off ?? null;
  const rule = (team: string, tpl: string, i: number) => {
    const wd = weekdayOfIndex(i);
    return data.staffing.find((r) => r.team_id === team && r.shift_template_id === tpl && r.weekday === wd)
      ?? data.staffing.find((r) => r.team_id === team && r.shift_template_id === tpl && r.weekday === null);
  };

  const order = [...people]
    .map((p) => ({ person: p, score: scores.get(p.id) ?? 0, pref: prefs.get(p.id) }))
    .sort((a, b) =>
      Number(!!b.pref) - Number(!!a.pref) ||
      b.score - a.score ||
      (a.pref?.submitted_at ?? "").localeCompare(b.pref?.submitted_at ?? "") ||
      a.person.display_name.localeCompare(b.person.display_name));

  const offsWanted = Math.max(0, 7 - settings.working_days_per_week);
  const hasFixed = (pid: string) => days.some((d) => fixedOff.has(cellKey(pid, d)));

  // 0) Fixed days off, for everyone, before anyone's picks.
  for (const { person: p } of order) {
    const team = teamOf.get(p.id) ?? "none";
    days.forEach((d, i) => {
      if (!fixedOff.has(cellKey(p.id, d)) || get(p.id, i)) return;
      out.set(cellKey(p.id, d), blankAssignment(workspaceId, p.id, d));
      bump(offCount, `${team}|${i}`);
      stats.offFixed++;
    });
  }

  // 1) Days off
  for (const { person: p, pref } of order) {
    const team = teamOf.get(p.id) ?? "none";
    const have = days.filter((_, i) => { const a = get(p.id, i); return a && a.kind !== "shift"; }).length;
    let need = offsWanted + (hasFixed(p.id) ? 1 : 0) - have;
    const empty = (i: number) => !get(p.id, i);
    const fits = (i: number) => { const m = maxOff(team, i); return m == null || (offCount.get(`${team}|${i}`) ?? 0) < m; };
    const give = (i: number, kind: "p1" | "p2" | "other") => {
      out.set(cellKey(p.id, days[i]), blankAssignment(workspaceId, p.id, days[i]));
      bump(offCount, `${team}|${i}`);
      need--;
      if (kind === "p1") stats.offP1++; else if (kind === "p2") stats.offP2++; else stats.offOther++;
    };
    if (!pref) stats.noPref++;
    const picks = [pref?.dayoff_p1, pref?.dayoff_p2].map((wd) => (wd == null ? null : indexOfWeekday(wd)));
    if (need > 0 && picks[0] != null && empty(picks[0]) && fits(picks[0])) give(picks[0], "p1");
    if (need > 0 && picks[1] != null && empty(picks[1]) && fits(picks[1])) give(picks[1], "p2");
    while (need > 0) {
      const free = days.map((_, i) => i).filter(empty);
      if (!free.length) break;
      // fewest people off that day; prefer days with room under the limit
      free.sort((a, b) => Number(fits(b)) - Number(fits(a)) || (offCount.get(`${team}|${a}`) ?? 0) - (offCount.get(`${team}|${b}`) ?? 0));
      give(free[0], "other");
    }
  }

  // 2) Shifts on the remaining empty days
  for (const { person: p, pref } of order) {
    const team = teamOf.get(p.id) ?? "none";
    const allowed = allowedTemplates(p, data);
    const allowedIds = new Set(allowed.map((t) => t.id));
    let p1Days = 0, p2Days = 0, otherDays = 0;
    const count = (tpl: string, i: number) => tplCount.get(`${team}|${tpl}|${i}`) ?? 0;
    const underMax = (tpl: string, i: number) => { const r = rule(team, tpl, i); return r?.max_people == null || count(tpl, i) < r.max_people; };
    const gap = (tpl: string, i: number) => (rule(team, tpl, i)?.min_people ?? 0) - count(tpl, i);
    // One fallback shift for the whole week, so people without a pick (or who can't get it) keep a steady pattern.
    const openDays = days.map((_, i) => i).filter((i) => !get(p.id, i));
    const fallback = [...allowed].sort((a, b) =>
      openDays.reduce((s, i) => s + (underMax(b.id, i) ? gap(b.id, i) : -99), 0) - openDays.reduce((s, i) => s + (underMax(a.id, i) ? gap(a.id, i) : -99), 0) ||
      openDays.reduce((s, i) => s + count(a.id, i), 0) - openDays.reduce((s, i) => s + count(b.id, i), 0))[0]?.id ?? null;
    days.forEach((d, i) => {
      if (get(p.id, i)) return;
      let pick: string | null = null, kind: "p1" | "p2" | "other" = "other";
      if (pref?.shift_p1 && allowedIds.has(pref.shift_p1) && underMax(pref.shift_p1, i)) { pick = pref.shift_p1; kind = "p1"; }
      else if (pref?.shift_p2 && allowedIds.has(pref.shift_p2) && underMax(pref.shift_p2, i)) { pick = pref.shift_p2; kind = "p2"; }
      else if (fallback && underMax(fallback, i)) pick = fallback;
      else {
        const ranked = allowed.filter((t) => underMax(t.id, i)).sort((a, b) => gap(b.id, i) - gap(a.id, i) || count(a.id, i) - count(b.id, i));
        pick = ranked[0]?.id ?? pref?.shift_p1 ?? fallback ?? null;
      }
      if (!pick) return;
      out.set(cellKey(p.id, d), { ...blankAssignment(workspaceId, p.id, d), kind: "shift", shift_template_id: pick });
      bump(tplCount, `${team}|${pick}|${i}`);
      if (kind === "p1") p1Days++; else if (kind === "p2") p2Days++; else otherDays++;
    });
    if (p1Days + p2Days + otherDays > 0) {
      if (p1Days >= Math.max(p2Days, otherDays)) stats.shiftP1++;
      else if (p2Days >= otherDays) stats.shiftP2++;
      else stats.shiftOther++;
    }
  }

  return {
    changes: [...out.entries()].map(([key, after]) => ({ key, after })),
    order: order.map(({ person, score }) => ({ person, score })),
    stats,
  };
}
