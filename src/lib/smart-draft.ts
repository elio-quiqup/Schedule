// A draft of Smart assign: only what differs from live. Nothing here saves anything: the live numbers change
// through smart_apply() in the database, which only the organization owner can call.
import type { WorkspaceData } from "./use-workspace-data";
import type { TaskTemplate } from "./tasks";
import { applyWeekOverrides, defaultCoverage, defaultStaffing, type MinMax } from "./week-staffing";
import { smartAssign, WEEK_ORDER, WEEKDAY_NAMES, WEEKDAY_SHORT, type Outcome, type Preference, type PrefSettings, type SmartResult } from "./preferences";
import { DEFAULT_RULES, OFF_STEPS, readRules, sameRules, SHIFT_STEPS, type SmartRules } from "./smart-rules";
import { crew, needed, OFF_LABEL, PEOPLE_LABEL, shifts, type StepId } from "./smart-map";
import { bestMixes, minFreeOn, mixShifts, teamHours } from "./cover-hours";
import { offChatTasks } from "./hour-coverage";
import { weekLoad } from "./week-load";
import type { Assignment } from "./types";

export const NUMBERS = {
  working_days_per_week: { label: "Working days a week", step: "off-owed", min: 1, max: 7, by: 1 },
  p1_miss_points: { label: "Points for missing the 1st choice", step: "order", min: 0, max: 100, by: 0.5 },
  p2_miss_points: { label: "Extra points for missing both", step: "order", min: 0, max: 100, by: 0.5 },
  granted_relief_points: { label: "Points taken off for getting the 1st", step: "order", min: 0, max: 100, by: 0.5 },
  shift_weight: { label: "How much the shift counts, in %", step: "order", min: 0, max: 100, by: 5 },
  lookback_weeks: { label: "Weeks counted", step: "order", min: 1, max: 52, by: 1 },
} as const satisfies Record<string, { label: string; step: StepId; min: number; max: number; by: number }>;
export type NumKey = keyof typeof NUMBERS;
export const NUM_KEYS = Object.keys(NUMBERS) as NumKey[];
type Free = { week: number | null; weekend: number | null };
export type Draft = {
  /** "team|shift|weekday" */ staffing: Record<string, MinMax>;
  /** "team|weekday" → most people off */ off: Record<string, number | null>;
  /** team → people free every hour */ free: Record<string, Free>;
  settings: Partial<Record<NumKey, number>>;
  rules?: SmartRules;
};
/** The numbers and rules Smart assign runs on. */
export type Setup = { data: WorkspaceData; settings: PrefSettings };

export const EMPTY: Draft = { staffing: {}, off: {}, free: {}, settings: {} };
export const isEmpty = (d: Draft) => !d.rules && [d.staffing, d.off, d.free, d.settings].every((x) => !Object.keys(x).length);
const freeOf = (data: WorkspaceData, team: string): Free => {
  const r = data.teamRules.find((x) => x.team_id === team);
  return { week: r?.min_free ?? null, weekend: r?.min_free_weekend ?? null };
};

/** A draft as stored (this browser, or a saved version), made safe to use. */
export function readDraft(raw: unknown): Draft {
  const d = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const n = (v: unknown, max = 200) => (typeof v === "number" && Number.isFinite(v) && v >= 0 && v <= max ? v : null);
  const each = <T>(v: unknown, f: (x: never) => T | undefined) => Object.fromEntries(
    Object.entries(v && typeof v === "object" ? v : {}).map(([k, x]) => [k, f(x as never)] as const).filter((e): e is readonly [string, NonNullable<T> | (T & null)] => e[1] !== undefined)) as Record<string, T>;
  return {
    staffing: each(d.staffing, (x: Partial<MinMax> | null) => (x ? { min: n(x.min), max: n(x.max) } : undefined)),
    off: each(d.off, (x: unknown) => n(x)),
    free: each(d.free, (x: Partial<Free> | null) => (x ? { week: n(x.week, 50) || null, weekend: n(x.weekend, 50) } : undefined)),
    settings: Object.fromEntries(NUM_KEYS.map((k) => [k, (d.settings as Record<string, unknown> | undefined)?.[k]] as const)
      .filter(([k, v]) => typeof v === "number" && v >= NUMBERS[k].min && v <= NUMBERS[k].max)) as Draft["settings"],
    ...(d.rules && typeof d.rules === "object" ? { rules: readRules(d.rules) } : {}),
  };
}

/** Live with the draft on top: what Smart assign would run on. */
export function withDraft(live: Setup, d: Draft): Setup {
  const data = applyWeekOverrides(live.data, {
    staffing: Object.entries(d.staffing).map(([k, v]) => { const [team_id, shift_template_id, wd] = k.split("|"); return { workspace_id: "", week_start: "", team_id, shift_template_id, weekday: +wd, min_people: v.min, max_people: v.max }; }),
    coverage: Object.entries(d.off).map(([k, max_off]) => { const [team_id, wd] = k.split("|"); return { workspace_id: "", week_start: "", team_id, weekday: +wd, max_off }; }),
  });
  const teams = Object.entries(d.free);
  return {
    settings: { ...live.settings, ...d.settings },
    data: {
      ...data,
      smartRules: d.rules ?? live.data.smartRules,
      teamRules: teams.length ? [
        ...data.teamRules.filter((r) => !d.free[r.team_id]),
        ...teams.map(([team_id, f]) => ({ fixed_off_cap: null, dayoff_weekdays: null, ...data.teamRules.find((r) => r.team_id === team_id), team_id, min_free: f.week, min_free_weekend: f.weekend })),
      ] : data.teamRules,
    },
  };
}

/** Drops what is the same as live, and what belongs to teams or shifts that are gone. */
export function tidy(d: Draft, live: Setup): Draft {
  const { data, settings } = live;
  const team = (id: string) => data.teams.some((t) => t.id === id && !t.archived), shift = (id: string) => data.templates.some((t) => t.id === id && !t.archived);
  const keep = <T>(o: Record<string, T>, f: (parts: string[], v: T) => boolean) => Object.fromEntries(Object.entries(o).filter(([k, v]) => f(k.split("|"), v)));
  return {
    staffing: keep(d.staffing, ([t, s, wd], v) => { const now = defaultStaffing(data, t, s, +wd); return team(t) && shift(s) && (now.min !== v.min || now.max !== v.max); }),
    off: keep(d.off, ([t, wd], v) => team(t) && defaultCoverage(data, t, +wd) !== v),
    free: keep(d.free, ([t], v) => { const now = freeOf(data, t); return team(t) && (now.week !== v.week || now.weekend !== v.weekend); }),
    settings: Object.fromEntries(Object.entries(d.settings).filter(([k, v]) => Number(settings[k as NumKey]) !== v)),
    ...(d.rules && !sameRules(d.rules, readRules(data.smartRules)) ? { rules: d.rules } : {}),
  };
}

/** The live values behind everything the draft changes: checked by Apply, and kept as the way back. */
export function liveBehind(d: Draft, { data, settings }: Setup): Omit<Draft, "rules"> & { rules?: unknown } {
  const at = <T>(o: Record<string, unknown>, f: (parts: string[]) => T) => Object.fromEntries(Object.keys(o).map((k) => [k, f(k.split("|"))]));
  return {
    staffing: at(d.staffing, ([t, s, wd]) => defaultStaffing(data, t, s, +wd)),
    off: at(d.off, ([t, wd]) => defaultCoverage(data, t, +wd)),
    free: at(d.free, ([t]) => freeOf(data, t)),
    settings: Object.fromEntries(Object.keys(d.settings).map((k) => [k, Number(settings[k as NumKey])])),
    ...(d.rules ? { rules: data.smartRules ?? DEFAULT_RULES } : {}),
  };
}

// ───────────── What changed ─────────────
export type Change = { id: string; steps: StepId[]; team: string | null; what: string; from: string; to: string; without: (d: Draft) => Draft };
const show = (n: number | null | undefined) => (n == null ? "none" : `${n}`);
const dayList = (days: number[]) => (days.length === 7 ? "every day" : WEEK_ORDER.filter((d) => days.includes(d)).map((d) => WEEKDAY_SHORT[d]).join(", "));

/** One line per change, with days that change the same way on one line. `d` must be tidy. */
export function changesOf(d: Draft, live: Setup): Change[] {
  const { data } = live, out: Change[] = [];
  const groups = new Map<string, Change & { keys: string[]; days: number[] }>();
  const group = (key: string, id: string, day: number, base: Omit<Change, "id" | "without">, without: (d: Draft, keys: string[]) => Draft) => {
    const g = groups.get(id) ?? { ...base, id, keys: [], days: [], without: (x: Draft) => without(x, groups.get(id)!.keys) };
    g.keys.push(key); g.days.push(day);
    groups.set(id, g);
  };
  for (const [key, v] of Object.entries(d.staffing)) {
    const [team, tpl, wd] = key.split("|"), now = defaultStaffing(data, team, tpl, +wd), name = data.templates.find((t) => t.id === tpl)?.name ?? "Shift";
    for (const side of ["min", "max"] as const) if (now[side] !== v[side]) {
      group(key, `${team}|${tpl}|${side}|${now[side]}|${v[side]}`, +wd, { steps: [side === "min" ? "minimums" : "max"], team, what: `${name}, ${side === "min" ? "minimum" : "maximum"}`, from: show(now[side]), to: show(v[side]) },
        (x, keys) => ({ ...x, staffing: { ...x.staffing, ...Object.fromEntries(keys.filter((k) => x.staffing[k]).map((k) => { const [t, s, w] = k.split("|"); return [k, { ...x.staffing[k], [side]: defaultStaffing(data, t, s, +w)[side] }]; })) } }));
    }
  }
  for (const [key, v] of Object.entries(d.off)) {
    const [team, wd] = key.split("|"), now = defaultCoverage(data, team, +wd);
    group(key, `${team}|off|${now}|${v}`, +wd, { steps: ["off-first", "off-second", "off-best"], team, what: "Most people off", from: show(now), to: show(v) },
      (x, keys) => ({ ...x, off: Object.fromEntries(Object.entries(x.off).filter(([k]) => !keys.includes(k))) }));
  }
  for (const { id, steps, team, what, from, to, without, days } of groups.values()) out.push({ id, steps, team, from, to, without, what: `${what}, ${dayList(days)}` });
  for (const [team, v] of Object.entries(d.free)) {
    const now = freeOf(data, team), say = (f: Free) => (f.week == null ? "not set" : `${f.week}${f.weekend == null ? "" : `, weekends ${f.weekend}`}`);
    out.push({ id: `${team}|free`, steps: ["hours"], team, what: "People free every hour", from: say(now), to: say(v), without: (x) => ({ ...x, free: Object.fromEntries(Object.entries(x.free).filter(([k]) => k !== team)) }) });
  }
  for (const [k, v] of Object.entries(d.settings) as [NumKey, number][]) out.push({
    id: k, steps: [NUMBERS[k].step], team: null, what: NUMBERS[k].label, from: `${Number(live.settings[k])}`, to: `${v}`,
    without: (x) => ({ ...x, settings: Object.fromEntries(Object.entries(x.settings).filter(([y]) => y !== k)) }),
  });
  if (d.rules) {
    const now = readRules(data.smartRules), next = d.rules;
    const rule = <K extends keyof SmartRules>(k: K, steps: StepId[], what: string, say: (v: SmartRules[K]) => string) => {
      if (JSON.stringify(now[k]) !== JSON.stringify(next[k])) out.push({ id: k, steps, team: null, what, from: say(now[k]), to: say(next[k]), without: (x) => ({ ...x, rules: x.rules && { ...x.rules, [k]: now[k] } }) });
    };
    const list = (xs: string[]) => xs.map((x, i) => `${i + 1}. ${x}`).join(" · ") || "none", onOff = (yes: string, no: string) => (v: boolean) => (v ? yes : no);
    const SHORT: Partial<Record<StepId, string>> = { "off-first": "1st choice", "off-second": "2nd choice", "shift-first": "1st choice", "shift-second": "2nd choice", "shift-steady": "steady shift" };
    rule("people", ["order"], "Who goes first", (v) => list(v.map((k) => PEOPLE_LABEL[k])));
    rule("offSteps", OFF_STEPS.filter((s) => now.offSteps.includes(s) !== next.offSteps.includes(s)), "Day-off choices tried", (v) => list(v.map((k) => SHORT[k]!)));
    rule("offNeedsSpare", ["off-first", "off-second"], "A day-off choice", onOff("needs a day that can spare someone", "is given even on a tight day"));
    rule("offOrder", ["off-best"], "How the best day off is picked", (v) => list(v.map((k) => OFF_LABEL[k])));
    rule("passOffLimit", ["off-best"], "When every free day is at its limit", onOff("pass the limit", "no day off that week"));
    rule("shiftSteps", SHIFT_STEPS.filter((s) => now.shiftSteps.indexOf(s) !== next.shiftSteps.indexOf(s)), "Tries for a shift", (v) => list(v.map((k) => SHORT[k]!)));
    rule("passMaximum", ["shift-full"], "When every shift is full", onOff("pass a maximum", "leave the day empty"));
    rule("coverFirst", ["minimums", "hours"], "When both can't be met", (v) => (v === "hours" ? "hours win over minimums" : "minimums win over hours"));
    rule("splitAsked", ["split"], "Split shifts", onOff("only for who asked, or with a minimum", "for anyone"));
  }
  return out;
}

// ───────────── What looks wrong ─────────────
export type Problem = { id: string; step: StepId; team: string | null; level: "bad" | "warn"; text: string };
const names = (days: number[]) => { const x = WEEK_ORDER.filter((d) => days.includes(d)).map((d) => WEEKDAY_NAMES[d]); return x.length < 2 ? x.join("") : `${x.slice(0, -1).join(", ")} and ${x[x.length - 1]}`; };

/** Numbers and rules that contradict each other, or ask for more than a team has. */
export function problemsOf({ data, settings }: Setup, tasks: TaskTemplate[]): Problem[] {
  const out: Problem[] = [], rules = readRules(data.smartRules);
  const daysOff = Math.max(0, 7 - settings.working_days_per_week);
  for (const t of data.teams.filter((x) => !x.archived)) {
    const c = { team: t.id, data, settings, tasks }, n = crew(c), tpls = shifts(c);
    if (!n || !tpls.length) continue;
    const add = (id: string, step: StepId, level: Problem["level"], text: string) => out.push({ id: `${t.id}|${id}`, step, team: t.id, level, text });
    const at = (tpl: string, wd: number) => defaultStaffing(data, t.id, tpl, wd), limit = (wd: number) => defaultCoverage(data, t.id, wd);
    for (const s of tpls) {
      const days = WEEK_ORDER.filter((wd) => { const { min, max } = at(s.id, wd); return min != null && max != null && min > max; });
      if (days.length) add(`cross|${s.id}`, "max", "bad", `${s.name} has a minimum above its maximum on ${names(days)}. The maximum wins, so the minimum can't be met.`);
    }
    const need = WEEK_ORDER.map((wd) => needed(c, wd));
    for (const w of weekLoad({ headcount: n, needed: need, maxOff: WEEK_ORDER.map(limit), daysOff: n * daysOff }).warnings) add(`load|${w.text.slice(0, 24)}`, "minimums", w.level, w.text);
    const free = (wd: number) => minFreeOn(data.teamRules, t.id, wd);
    const thin = WEEK_ORDER.filter((wd) => free(wd) != null && !bestMixes({ shifts: mixShifts(tpls, (id) => at(id, wd), rules.splitAsked), tasks: offChatTasks(tasks, t.id, wd).timed, hours: teamHours(tpls), minFree: free(wd)! }, n).covered);
    if (thin.length) add("thin", "hours", "warn", `Even with all ${n} people working, ${names(thin)} can't meet the minimums and keep enough people free every hour.`);
    const caps = WEEK_ORDER.map(limit);
    const slots = caps.reduce<number>((s, m) => s + (m == null ? Infinity : Math.min(m, n)), 0), offs = n * daysOff;
    if (offs > slots) add("slots", "off-best", rules.passOffLimit ? "warn" : "bad", `The team needs ${offs} days off a week, but the limits only leave ${slots}. ${rules.passOffLimit ? `The limit will be passed at least ${offs - slots} times.` : `At least ${offs - slots} ${offs - slots === 1 ? "person goes" : "people go"} without one.`}`);
    const full = WEEK_ORDER.filter((wd) => { const room = tpls.reduce((s, x) => s + (at(x.id, wd).max ?? Infinity), 0), m = limit(wd); return m != null && room < n - m; });
    if (full.length) add("full", "shift-full", rules.passMaximum ? "warn" : "bad", `On ${names(full)} the maximums have room for fewer people than must work. ${rules.passMaximum ? "A maximum will be passed." : "Some people will be left without a shift."}`);
  }
  const say = (id: string, step: StepId, text: string) => out.push({ id, step, team: null, level: "warn", text });
  if (rules.coverFirst === "hours" && data.teamRules.some((r) => r.min_free != null)) say("hours", "hours", "Hours win over the shift minimums, so a minimum you typed can be missed.");
  const steady = rules.shiftSteps.indexOf("shift-steady"), first = rules.shiftSteps.indexOf("shift-first"), second = rules.shiftSteps.indexOf("shift-second");
  if (steady >= 0 && steady < Math.max(first, second)) say("steady", "shift-steady", "The steady shift is tried before a choice of shift, so that choice will rarely be given.");
  if (first >= 0 && second >= 0 && second < first) say("second", "shift-second", "The 2nd choice of shift is tried before the 1st.");
  if (first < 0) say("first", "shift-first", "1st choices of shift are switched off, but people can still send them and still earn owed points for missing them.");
  if (!rules.offSteps.includes("off-first")) say("offfirst", "off-first", "1st choices of day off are switched off, but people can still send them and still earn owed points for missing them.");
  if (rules.passOffLimit && rules.offOrder[0] !== "limit") say("limit", "off-best", "The limit of people off isn't compared first, so it can be passed while another day still has room.");
  if (!rules.offNeedsSpare) say("spare", "off-first", "A day-off choice is given even when the day is already short of people.");
  if (settings.lookback_weeks === 0 || (settings.p1_miss_points === 0 && settings.p2_miss_points === 0)) say("points", "order", "Missing a choice earns no points, so owed points can't decide who goes first.");
  return out;
}

// ───────────── Trying it on a week ─────────────
export type PastResult = { person_id: string; week_start: string; shift_outcome: Outcome; dayoff_outcome: Outcome; counted: boolean; points: number };
export type PastPick = { person_id: string; week_start: string; shift_p2: string | null; dayoff_p2: number | null };
const WEIGHTS: NumKey[] = ["p1_miss_points", "p2_miss_points", "granted_relief_points", "shift_weight"];

/** Owed points before a week. With other weights than the live ones, past weeks are worked out again as if
 *  they had always applied (same sums as week_outcomes() in the database). */
export function owedPoints(past: PastResult[], picks: PastPick[], week: string, live: PrefSettings, s: PrefSettings): Map<string, number> {
  const again = WEIGHTS.some((k) => Number(live[k]) !== Number(s[k])), from = Date.parse(week) - 7 * 864e5 * s.lookback_weeks;
  const pick = new Map(picks.map((p) => [`${p.person_id}|${p.week_start}`, p])), out = new Map<string, number>();
  const part = (o: Outcome, two: boolean) => (o === "p1" ? -s.granted_relief_points : o === "p2" ? s.p1_miss_points : o === "missed" ? +s.p1_miss_points + (two ? +s.p2_miss_points : 0) : 0);
  for (const r of past) {
    const at = Date.parse(r.week_start);
    if (!r.counted || at >= Date.parse(week) || at < from) continue;
    const p = pick.get(`${r.person_id}|${r.week_start}`), w = s.shift_weight / 100;
    const points = again ? Math.round((w * part(r.shift_outcome, p?.shift_p2 != null) + (1 - w) * part(r.dayoff_outcome, p?.dayoff_p2 != null)) * 100) / 100 : Number(r.points);
    out.set(r.person_id, (out.get(r.person_id) ?? 0) + points);
  }
  return out;
}

/** A week as it is now, with what Smart assign reads next to it. */
export type WeekFacts = { days: string[]; cells: Map<string, Assignment>; prefs: Map<string, Preference>; fixedOff: Set<string>; past: PastResult[]; picks: PastPick[] };

/** One run on a week for one team, in memory only. `refill` empties the team's shifts and days off first; leave and sick days stay. */
export function tryWeek(setup: Setup, live: Setup, w: WeekFacts, team: string, tasks: TaskTemplate[], refill: boolean): { result: SmartResult; cells: Map<string, Assignment> } {
  const { data, settings } = setup;
  const people = data.people.filter((p) => p.active && p.workspace_id === settings.workspace_id && p.team_id === team), mine = new Set(people.map((p) => p.id));
  const cells = refill ? new Map([...w.cells].filter(([, a]) => !mine.has(a.person_id) || (a.kind !== "shift" && a.kind !== "off"))) : w.cells;
  return { cells, result: smartAssign({
    workspaceId: settings.workspace_id, days: w.days, people, cells, prefs: w.prefs, fixedOff: w.fixedOff, tasks, settings, data,
    scores: owedPoints(w.past, w.picks, w.days[0], live.settings, settings),
  }) };
}

export type Score = { id: string; label: string; hint: string; value: (r: SmartResult) => number; better: "more" | "less" };
/** What a run is judged on. Each side counts against its own numbers. */
export const SCORES: Score[] = [
  { id: "shift", label: "Got their 1st-choice shift", hint: "People who got it on most of their days", value: (r) => r.stats.shiftP1, better: "more" },
  { id: "off", label: "Got their 1st-choice day off", hint: "People", value: (r) => r.stats.offP1, better: "more" },
  { id: "short", label: "Missing from the minimums", hint: "People short, added up over the week", value: (r) => r.short.reduce((s, x) => s + x.min - x.have, 0), better: "less" },
  { id: "thin", label: "Hours with too few people free", hint: "Over the week, only for teams that cover every hour", value: (r) => r.thin.reduce((s, x) => s + x.hours.length, 0), better: "less" },
  { id: "over", label: "Limits passed", hint: "Cells filled over a maximum or a limit of people off", value: (r) => r.changes.filter((c) => c.why.over).length, better: "less" },
  { id: "nooff", label: "Without their day off", hint: "People", value: (r) => r.noDayOff.length, better: "less" },
  { id: "empty", label: "Days left empty", hint: "No shift had room", value: (r) => r.unfilled.length, better: "less" },
];
/** Cells the two runs fill differently. */
export function differences(a: SmartResult, b: SmartResult): Set<string> {
  const say = (r: SmartResult) => new Map(r.changes.map((c) => [c.key, `${c.after.kind}|${c.after.shift_template_id}`]));
  const x = say(a), y = say(b);
  return new Set([...new Set([...x.keys(), ...y.keys()])].filter((k) => x.get(k) !== y.get(k)));
}
