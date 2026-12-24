// Preferences: types, submission window, and smart assign.
// Weekday convention: 0 = Sunday … 6 = Saturday (same as the database). Weeks start on Monday.
import { addDays, parseISO } from "date-fns";
import type { Assignment, Person, ShiftTemplate } from "./types";
import type { WorkspaceData } from "./use-workspace-data";
import type { TaskTemplate } from "./tasks";
import { offChatTasks, type HourShift } from "./hour-coverage";
import { bestMixes, cellShift, isSplit, minFreeOn, mixShifts, peopleNeeded, teamHours, thinHours, type ThinHour } from "./cover-hours";
import { readRules, type OffKey, type PeopleKey, type ShiftStep } from "./smart-rules";
import { toMin } from "./time";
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
/** The rule that filled a cell. Each one is a box on the Smart assign map (smart-map.ts), checked by the compiler. */
export type SmartRule = "off-fixed" | "off-first" | "off-second" | "off-best"
  | "shift-first" | "shift-second" | "shift-steady" | "shift-closest" | "shift-full";
/** Why a cell was filled the way it was, in sentences. `over` = a limit was passed to fill it. */
export type Why = { rule: SmartRule; lines: string[]; over: boolean };
export type SmartResult = {
  changes: { key: string; after: Assignment; why: Why }[];
  order: { person: Person; score: number }[];
  stats: { shiftP1: number; shiftP2: number; shiftOther: number; offP1: number; offP2: number; offOther: number; offFixed: number; noPref: number };
  /** Shifts still under their minimum once the plan is in. `available`/`needed` are for the whole team that day. */
  short: { date: string; team_id: string; shift_template_id: string; have: number; min: number; available: number; needed: number }[];
  /** Days with hours under the team's "keep free" number once the plan is in. */
  thin: { date: string; team_id: string; minFree: number; hours: ThinHour[]; working: number; needed: number }[];
  /** People who still have fewer days off than the week gives them, because nothing was free. */
  noDayOff: Person[];
  /** Days left empty: every shift was full and the rules don't go past a maximum, or the team has no shifts. */
  unfilled: { date: string; person: Person }[];
};

/**
 * Fills EMPTY cells for the people given. Highest owed points go first; earlier submission breaks ties.
 * Fixed days off (`fixedOff`, keys from cellKey) are placed first for everyone: they count toward the
 * max-off limit, and that week the person gets one more day off than usual (the regular one stays a preference).
 * Staffing minimums win over preferences; what can't be met is returned in `short`.
 * Days off first: P1, then P2, unless that takes the day below its minimums while another day has room.
 * Leave and sick days are not days off, so they never use up someone's day off.
 * A team with a "keep free every hour" number covers its hours right after the shift minimums: the mixes of shifts that
 * meet the most minimums, then leave the fewest thin hours, are worked out per day, and preferences choose among those.
 * Then shifts: P1, then P2, as long as the people left that day can still cover every minimum;
 * otherwise a shift that is short. Never touches a cell that already has something in it.
 * This is the built-in order. A workspace can have its own order and switches in `data.smartRules` (smart-rules.ts).
 */
export function smartAssign(args: {
  workspaceId: string; days: string[]; people: Person[]; cells: Map<string, Assignment>;
  prefs: Map<string, Preference>; scores: Map<string, number>; settings: PrefSettings; data: WorkspaceData;
  fixedOff?: Set<string>;
  /** The workspace's task templates: the ones that take someone off chats and calls count in the hours. */
  tasks?: TaskTemplate[];
}): SmartResult {
  const { workspaceId, days, people, cells, prefs, scores, settings, data } = args;
  const fixedOff = args.fixedOff ?? new Set<string>();
  const rules = readRules(data.smartRules);
  const out = new Map<string, Assignment>();
  const whys = new Map<string, Why>(); // the reasons: written next to each decision, never read by one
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

  // What each day needs, from the shifts a team can work.
  const teamTpls = new Map<string, ShiftTemplate[]>();
  const tplsOf = (team: string) => {
    if (!teamTpls.has(team)) teamTpls.set(team, allowedTemplates({ team_id: team === "none" ? null : team }, data));
    return teamTpls.get(team)!;
  };
  const count = (team: string, tpl: string, i: number) => tplCount.get(`${team}|${tpl}|${i}`) ?? 0;
  const gap = (team: string, tpl: string, i: number) => (rule(team, tpl, i)?.min_people ?? 0) - count(team, tpl, i);
  const minFree = (team: string, i: number) => (tplsOf(team).length ? minFreeOn(data.teamRules, team, weekdayOfIndex(i)) : null);
  const offChat = (team: string, i: number) => offChatTasks(args.tasks ?? [], team, weekdayOfIndex(i), days[i]).timed;
  const needed = (team: string, i: number) => {
    const free = minFree(team, i), tpls = tplsOf(team);
    if (free == null) return tpls.reduce((s, t) => s + (rule(team, t.id, i)?.min_people ?? 0), 0);
    const shifts = mixShifts(tpls, (id) => { const r = rule(team, id, i); return { min: r?.min_people ?? null, max: r?.max_people ?? null }; }, rules.splitAsked);
    return peopleNeeded({ shifts, tasks: offChat(team, i), hours: teamHours(tpls), minFree: free }, headcount.get(team) ?? 0);
  };
  const headcount = new Map<string, number>();
  for (const p of data.people) if (p.active && p.workspace_id === workspaceId) bump(headcount, p.team_id ?? "none");
  const available = (team: string, i: number) => (headcount.get(team) ?? 0) - (offCount.get(`${team}|${i}`) ?? 0);
  /** How many more people could be off that day without going under the minimums. */
  const room = (team: string, i: number) => available(team, i) - needed(team, i);

  const order = [...people]
    .map((p) => ({ person: p, score: scores.get(p.id) ?? 0, pref: prefs.get(p.id) }))
    .sort((a, b) => {
      const by: Record<PeopleKey, () => number> = {
        sent: () => Number(!!b.pref) - Number(!!a.pref),
        points: () => b.score - a.score,
        // Someone who sent nothing isn't early.
        earliest: () => (a.pref && b.pref ? (a.pref.submitted_at ?? "").localeCompare(b.pref.submitted_at ?? "") : Number(!!b.pref) - Number(!!a.pref)),
      };
      for (const k of rules.people) { const d = by[k](); if (d) return d; }
      return a.person.display_name.localeCompare(b.person.display_name);
    });

  const dayName = (i: number) => WEEKDAY_NAMES[weekdayOfIndex(i)];
  const shiftName = (id: string) => data.templates.find((t) => t.id === id)?.name ?? "That shift";
  const turns = new Map<string, number>();
  /** "Went 3rd of 8 in the team, with 5.6 owed points." */
  const turn = new Map(order.map(({ person: p, score, pref }) => {
    const team = teamOf.get(p.id) ?? "none", n = (turns.get(team) ?? 0) + 1;
    turns.set(team, n);
    const of = order.filter((o) => (teamOf.get(o.person.id) ?? "none") === team).length;
    return [p.id, `Went ${n} of ${of} in the team, with ${+score.toFixed(1)} owed points.${pref || rules.people[0] !== "sent" ? "" : " People who sent preferences go first."}`];
  }));
  const missedOff = new Map<string, string>(); // cellKey → why they work on a day they asked to have off

  const offsWanted = Math.max(0, 7 - settings.working_days_per_week);
  const hasFixed = (pid: string) => days.some((d) => fixedOff.has(cellKey(pid, d)));

  // 0) Fixed days off, for everyone, before anyone's picks.
  for (const { person: p } of order) {
    const team = teamOf.get(p.id) ?? "none";
    days.forEach((d, i) => {
      if (!fixedOff.has(cellKey(p.id, d)) || get(p.id, i)) return;
      const most = maxOff(team, i), over = most != null && (offCount.get(`${team}|${i}`) ?? 0) >= most;
      whys.set(cellKey(p.id, d), { rule: "off-fixed", over, lines: ["Their fixed day off. These go in before anyone's choices.", ...(over ? [`This passes the limit of ${most} off that day.`] : [])] });
      out.set(cellKey(p.id, d), blankAssignment(workspaceId, p.id, d));
      bump(offCount, `${team}|${i}`);
      stats.offFixed++;
    });
  }

  // 1) Days off
  for (const { person: p, pref } of order) {
    const team = teamOf.get(p.id) ?? "none";
    const have = days.filter((_, i) => { const a = get(p.id, i); return a?.kind === "off"; }).length;
    let need = offsWanted + (hasFixed(p.id) ? 1 : 0) - have;
    const empty = (i: number) => !get(p.id, i);
    const underLimit = (i: number) => { const m = maxOff(team, i); return m == null || (offCount.get(`${team}|${i}`) ?? 0) < m; };
    // A pick is fine if the day keeps its minimums, or if no other free day would do better.
    const fits = (i: number) => underLimit(i)
      && (!rules.offNeedsSpare || room(team, i) > 0 || days.every((_, j) => !empty(j) || !underLimit(j) || room(team, j) <= room(team, i)));
    const numbers = (i: number) => `${available(team, i)} available, ${needed(team, i)} needed`;
    const missed: string[] = [];
    /** Notes why a pick wasn't given, for the day off they get instead and for the shift that day. */
    const miss = (i: number, nth: string) => {
      const why = !empty(i) ? "that day was already filled"
        : !underLimit(i) ? `the limit of ${maxOff(team, i)} off that day was already reached`
        : `another day could better spare someone (${numbers(i)} on ${dayName(i)})`;
      missed.push(`Wanted ${dayName(i)} off (${nth} choice), but ${why}.`);
      missedOff.set(cellKey(p.id, days[i]), missed[missed.length - 1]);
    };
    const give = (i: number, kind: "p1" | "p2" | "other") => {
      const most = maxOff(team, i), over = !underLimit(i);
      const spare = room(team, i) > 0 ? `The day could spare someone: ${numbers(i)}.` : kind !== "other" && !rules.offNeedsSpare ? `The day was tight (${numbers(i)}). The rules let a choice through anyway.` : `The day was tight (${numbers(i)}), but no other free day was better.`;
      whys.set(cellKey(p.id, days[i]), {
        rule: kind === "p1" ? "off-first" : kind === "p2" ? "off-second" : "off-best", over,
        lines: [
          ...missed,
          kind === "p1" ? "Their 1st choice of day off." : kind === "p2" ? "Their 2nd choice of day off."
            : !pref ? "No preferences sent, so they got the day that could best spare someone."
            : missed.length ? "They got the day that could best spare someone." : "No day off picked, so they got the day that could best spare someone.",
          !over ? spare : days.some((_, j) => empty(j) && underLimit(j)) ? `This passes the limit of ${most} off that day: the rules don't put the limit first.`
            : `Every free day was already at its limit, so this passes the limit of ${most} off that day.`,
          turn.get(p.id)!,
        ],
      });
      missedOff.delete(cellKey(p.id, days[i]));
      out.set(cellKey(p.id, days[i]), blankAssignment(workspaceId, p.id, days[i]));
      bump(offCount, `${team}|${i}`);
      need--;
      if (kind === "p1") stats.offP1++; else if (kind === "p2") stats.offP2++; else stats.offOther++;
    };
    if (!pref) stats.noPref++;
    const picks = [pref?.dayoff_p1, pref?.dayoff_p2].map((wd) => (wd == null ? null : indexOfWeekday(wd)));
    picks.forEach((i, n) => {
      if (need <= 0 || i == null || (n === 1 && i === picks[0] && !empty(i))) return;
      const nth = n ? "2nd" : "1st";
      if (!rules.offSteps.includes(n ? "off-second" : "off-first")) {
        if (!empty(i)) return;
        missed.push(`Wanted ${dayName(i)} off (${nth} choice), but ${nth} choices of day off are switched off.`);
        missedOff.set(cellKey(p.id, days[i]), missed[missed.length - 1]);
      } else if (empty(i) && fits(i)) give(i, n ? "p2" : "p1");
      else if (n === 0 || i !== picks[0]) miss(i, nth);
    });
    while (need > 0) {
      const free = days.map((_, i) => i).filter((i) => empty(i) && (rules.passOffLimit || underLimit(i)));
      if (!free.length) break;
      // Built in: under the max-off limit first, then the day that can best spare someone, then the weekend, then the fewest people off
      const by: Record<OffKey, (a: number, b: number) => number> = {
        limit: (a, b) => Number(underLimit(b)) - Number(underLimit(a)),
        spare: (a, b) => room(team, b) - room(team, a),
        weekend: (a, b) => Number(b >= 5) - Number(a >= 5),
        fewest: (a, b) => (offCount.get(`${team}|${a}`) ?? 0) - (offCount.get(`${team}|${b}`) ?? 0),
      };
      free.sort((a, b) => { for (const k of rules.offOrder) { const d = by[k](a, b); if (d) return d; } return 0; });
      give(free[0], "other");
    }
  }

  // 2) Shifts on the remaining empty days
  const unfilled: SmartResult["unfilled"] = [];
  const left = new Map<string, number>(); // team|i → people in the plan who still need a shift that day
  for (const { person: p } of order) days.forEach((_, i) => { if (!get(p.id, i)) bump(left, `${teamOf.get(p.id) ?? "none"}|${i}`); });
  /** People left that day beyond what the shifts under their minimum still need. */
  const spare = (team: string, i: number) =>
    (left.get(`${team}|${i}`) ?? 0) - tplsOf(team).reduce((s, t) => s + Math.max(0, gap(team, t.id, i)), 0);

  // For a team that covers hours: the mixes still open per day, and what has been handed out since they were worked out.
  const byId = new Map(data.templates.map((t) => [t.id, t]));
  const members = new Map<string, Person[]>();
  for (const p of data.people) if (p.active && p.workspace_id === workspaceId) { const t = p.team_id ?? "none"; members.set(t, [...(members.get(t) ?? []), p]); }
  const onShift = (team: string, i: number) => (members.get(team) ?? []).map((p) => cellShift(get(p.id, i), byId)).filter((x): x is HourShift => !!x);
  type Open = { ids: string[]; mixes: number[][]; given: number[] };
  const open = new Map<string, Open>(); // team|i
  const planDay = (team: string, i: number): Open => {
    const asks = (tpl: string) => order.filter(({ person: p, pref }) => teamOf.get(p.id) === team && pref?.shift_p1 === tpl && !get(p.id, i)).length;
    const choices = tplsOf(team).map((t) => {
      const lack = Math.max(0, gap(team, t.id, i)), max = rule(team, t.id, i)?.max_people;
      const room = max == null ? Infinity : Math.max(0, max - count(team, t.id, i));
      return { id: t.id, shift: t, lack, room: isSplit(t) && rules.splitAsked ? Math.min(room, lack + asks(t.id)) : room };
    }).filter((c) => !rules.splitAsked || !isSplit(c.shift) || c.room > 0);
    const { mixes } = bestMixes({ shifts: choices, fixed: onShift(team, i), tasks: offChat(team, i), hours: teamHours(tplsOf(team)), minFree: minFree(team, i)!, hoursFirst: rules.coverFirst === "hours" }, left.get(`${team}|${i}`) ?? 0);
    return { ids: choices.map((c) => c.id), mixes, given: choices.map(() => 0) };
  };
  /** Mixes the people still left that day can complete, if one of them takes `tpl` now. */
  const reachable = (o: Open, people: number, tpl?: string) =>
    o.mixes.filter((m) => m.reduce((s, x, k) => s + Math.max(0, x - o.given[k] - (o.ids[k] === tpl ? 1 : 0)), 0) <= people - (tpl ? 1 : 0));
  const openDay = (team: string, i: number) => {
    const k = `${team}|${i}`, o = open.get(k);
    if (o && reachable(o, left.get(k) ?? 0).length) return o;
    const fresh = planDay(team, i); // the first look, or the last pick closed every mix
    open.set(k, fresh);
    return fresh;
  };

  for (const { person: p, pref } of order) {
    const team = teamOf.get(p.id) ?? "none";
    const allowed = tplsOf(team);
    const hourly = minFree(team, 0) != null;
    const allowedIds = new Set(allowed.map((t) => t.id));
    let p1Days = 0, p2Days = 0, otherDays = 0;
    const underMax = (tpl: string, i: number) => { const r = rule(team, tpl, i); return r?.max_people == null || count(team, tpl, i) < r.max_people; };
    // Free to take: either the shift needs someone, or everyone else can still cover what's short.
    // In a team that covers hours: the day can still be covered as well as possible afterwards.
    const blocked = (tpl: string, i: number): "max" | "minimums" | "split" | "hours" | null => {
      if (!underMax(tpl, i)) return "max";
      const short = gap(team, tpl, i) > 0;
      if (!hourly) return short || spare(team, i) > 0 ? null : "minimums";
      if (rules.splitAsked && isSplit(byId.get(tpl)!) && pref?.shift_p1 !== tpl && !short) return "split";
      if (reachable(openDay(team, i), left.get(`${team}|${i}`) ?? 0, tpl).length > 0) return null;
      return rules.coverFirst === "minimums" && !short && spare(team, i) <= 0 ? "minimums" : "hours";
    };
    const ok = (tpl: string, i: number) => blocked(tpl, i) === null;
    /** Why they can't have a shift that day, to follow "but". */
    const whyNot = (tpl: string, i: number, step?: ShiftStep, by?: SmartRule) => {
      if (!allowedIds.has(tpl)) return "it isn't one of the team's shifts";
      if (step && !rules.shiftSteps.includes(step)) return step === "shift-steady" ? "steady shifts are switched off" : `${step === "shift-first" ? "1st" : "2nd"} choices of shift are switched off`;
      const b = blocked(tpl, i);
      if (!b && by) return `the rules try their ${by === "shift-steady" ? "steady shift" : by === "shift-first" ? "1st choice" : "2nd choice"} first`;
      return b === "max" ? `it was already at its maximum of ${rule(team, tpl, i)?.max_people}`
        : b === "minimums" ? "everyone left that day was needed on shifts still under their minimum"
        : b === "split" ? "a split shift is only given as a 1st choice, or where it has a minimum"
        : `another shift covered the day better (at least ${minFree(team, i)} free every hour)`;
    };
    const startOf = (tpl: string) => Math.min(...byId.get(tpl)!.segments.map((s) => toMin(s.start)));
    /** Hours between a shift and the one they asked for, so a missed pick lands close to it. */
    const far = (tpl: string, from: string | null | undefined) => (from && allowedIds.has(from) ? Math.abs(startOf(tpl) - startOf(from)) : 0);
    // One fallback shift for the whole week, so people without a pick (or who can't get it) keep a steady pattern.
    const openDays = days.map((_, i) => i).filter((i) => !get(p.id, i));
    const total = (f: (i: number) => number) => openDays.reduce((s, i) => s + f(i), 0);
    const fallback = [...allowed].sort((a, b) =>
      (hourly ? total((i) => Number(ok(b.id, i))) - total((i) => Number(ok(a.id, i))) || far(a.id, pref?.shift_p1) - far(b.id, pref?.shift_p1) : 0) ||
      total((i) => (underMax(b.id, i) ? gap(team, b.id, i) : -99)) - total((i) => (underMax(a.id, i) ? gap(team, a.id, i) : -99)) ||
      total((i) => count(team, a.id, i)) - total((i) => count(team, b.id, i)))[0]?.id ?? null;
    const explain = (tpl: string, i: number, by: SmartRule): string[] => {
      const p1 = pref?.shift_p1, p2 = pref?.shift_p2, r = rule(team, tpl, i), near = p1 ?? fallback;
      const wanted = [
        ...(p1 && by !== "shift-first" ? [`Wanted ${shiftName(p1)} (1st choice), but ${whyNot(p1, i, "shift-first", by)}.`] : []),
        ...(p2 && p2 !== p1 && by !== "shift-first" && by !== "shift-second" ? [`Wanted ${shiftName(p2)} (2nd choice), but ${whyNot(p2, i, "shift-second", by)}.`] : []),
      ];
      const steady = fallback && fallback !== p1 && fallback !== p2 && by === "shift-closest" ? [`Their steady shift for the week is ${shiftName(fallback)}, but ${whyNot(fallback, i, "shift-steady")}.`] : [];
      const chosen = by === "shift-first" ? "Their 1st choice of shift, and the day can still be covered."
        : by === "shift-second" ? "Their 2nd choice of shift, and the day can still be covered."
        : by === "shift-steady" ? `${wanted.length ? "They" : pref ? "No shift picked, so they" : "No preferences sent, so they"} got one steady shift for the week: ${hourly ? "the one that fits the most of their days" : "the one most short of people"}.`
        : by === "shift-full" ? "Every shift was already at its maximum. This passes the limit so the day isn't left empty."
        : !hourly || !near ? (gap(team, tpl, i) > 0 ? "They got the shift most short of people that day." : "They got the shift with the fewest people that day.")
        : ok(tpl, i) ? `They got the shift closest to ${shiftName(near)} that still covers the day.`
        : `No shift covered the day as well as possible, so they got the one closest to ${shiftName(near)}.`;
      const limits = [r?.min_people != null && `minimum ${r.min_people}`, r?.max_people != null && `maximum ${r.max_people}`].filter(Boolean).join(", ");
      const n = count(team, tpl, i) + 1, off = missedOff.get(cellKey(p.id, days[i]));
      return [...(off ? [off] : []), ...wanted, ...steady, chosen, ...(limits ? [`${n === 1 ? "1 person" : `${n} people`} on this shift at that point (${limits}).`] : []), turn.get(p.id)!];
    };
    days.forEach((d, i) => {
      if (get(p.id, i)) return;
      let pick: string | null = null, kind: "p1" | "p2" | "other" = "other", by: SmartRule = "shift-closest";
      const tries: Record<ShiftStep, string | null | undefined> = { "shift-first": pref?.shift_p1, "shift-second": pref?.shift_p2, "shift-steady": fallback };
      for (const step of rules.shiftSteps) {
        const tpl = tries[step];
        if (tpl && allowedIds.has(tpl) && ok(tpl, i)) { pick = tpl; by = step; break; }
      }
      // Whichever step gave it, a shift they asked for counts as the choice it is.
      if (pick) kind = pick === pref?.shift_p1 ? "p1" : pick === pref?.shift_p2 ? "p2" : "other";
      else {
        const near = pref?.shift_p1 ?? fallback;
        const ranked = allowed.filter((t) => underMax(t.id, i)).sort((a, b) =>
          (hourly ? Number(ok(b.id, i)) - Number(ok(a.id, i)) || (rules.splitAsked ? Number(isSplit(a)) - Number(isSplit(b)) : 0) || far(a.id, near) - far(b.id, near) : 0) || gap(team, b.id, i) - gap(team, a.id, i) || count(team, a.id, i) - count(team, b.id, i));
        pick = ranked[0]?.id ?? (rules.passMaximum ? pref?.shift_p1 ?? fallback : null) ?? null;
        if (!ranked.length) by = "shift-full";
      }
      if (!pick) { unfilled.push({ date: d, person: p }); return; }
      whys.set(cellKey(p.id, d), { rule: by, over: by === "shift-full", lines: explain(pick, i, by) });
      out.set(cellKey(p.id, d), { ...blankAssignment(workspaceId, p.id, d), kind: "shift", shift_template_id: pick });
      bump(tplCount, `${team}|${pick}|${i}`);
      bump(left, `${team}|${i}`, -1);
      const o = open.get(`${team}|${i}`), at = o?.ids.indexOf(pick) ?? -1;
      if (o && at >= 0) o.given[at]++;
      if (kind === "p1") p1Days++; else if (kind === "p2") p2Days++; else otherDays++;
    });
    if (p1Days + p2Days + otherDays > 0) {
      if (p1Days >= Math.max(p2Days, otherDays)) stats.shiftP1++;
      else if (p2Days >= otherDays) stats.shiftP2++;
      else stats.shiftOther++;
    }
  }

  const short: SmartResult["short"] = [], thin: SmartResult["thin"] = [];
  for (const team of new Set(order.map(({ person: p }) => teamOf.get(p.id) ?? "none"))) {
    days.forEach((date, i) => {
      const free = minFree(team, i);
      if (free != null) {
        const on = onShift(team, i), hours = thinHours(on, offChat(team, i), teamHours(tplsOf(team)), free);
        if (hours.length) thin.push({ date, team_id: team, minFree: free, hours, working: on.length, needed: needed(team, i) });
      }
      for (const t of tplsOf(team)) {
        if (gap(team, t.id, i) <= 0) continue;
        const have = count(team, t.id, i);
        short.push({ date, team_id: team, shift_template_id: t.id, have, min: have + gap(team, t.id, i), available: available(team, i), needed: needed(team, i) });
      }
    });
  }
  const noDayOff = order.map(({ person }) => person).filter((p) => {
    const kinds = days.map((_, i) => get(p.id, i)?.kind);
    return kinds.includes("shift") && kinds.filter((k) => k === "off").length < offsWanted;
  });

  return {
    short, thin, noDayOff, unfilled,
    changes: [...out.entries()].map(([key, after]) => ({ key, after, why: whys.get(key)! })),
    order: order.map(({ person, score }) => ({ person, score })),
    stats,
  };
}
