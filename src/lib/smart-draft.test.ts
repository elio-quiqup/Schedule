import { describe, expect, it } from "vitest";
import { DEFAULT_SETTINGS, smartAssign, type Preference } from "./preferences";
import { DEFAULT_RULES, readRules, sameRules, type SmartRules } from "./smart-rules";
import { stagesFor, stepFor, STEPS, type StepId } from "./smart-map";
import { changesOf, differences, EMPTY, isEmpty, liveBehind, owedPoints, problemsOf, readDraft, SCORES, tidy, tryWeek, withDraft, type Draft, type Setup, type WeekFacts } from "./smart-draft";
import { cellKey } from "@/components/schedule/logic";
import type { Assignment, Person } from "./types";
import type { WorkspaceData } from "./use-workspace-data";

const WS = "ws", T = "team";
const days = ["2026-12-28", "2026-12-29", "2026-12-30", "2026-12-31", "2027-01-01", "2027-01-02", "2027-01-03"]; // Mon → Sun
const people = ["a", "b", "c", "d"].map((id) => ({ id, workspace_id: WS, team_id: T, full_name: id, display_name: id, active: true, sort: 0 }) as unknown as Person);
const shift = (id: string, start: string, end: string) => ({ id, workspace_id: WS, name: id, segments: [{ start, end }], break_minutes: 0, sort: 0, archived: false });
const rule = (tpl: string, weekday: number | null, min_people: number | null, max_people: number | null) => ({ id: `${tpl}${weekday}`, team_id: T, shift_template_id: tpl, weekday, min_people, max_people });
const data = {
  teams: [{ id: T, workspace_id: WS, name: "CS", sort: 0, archived: false }], templates: [shift("early", "07:00", "16:00"), shift("late", "13:00", "22:00")],
  people, allPeople: people, staffing: [rule("early", null, 1, null), rule("late", 6, 1, 1)],
  coverage: [{ team_id: T, weekday: 0, max_off: 2 }], teamShifts: [], teamRules: [{ team_id: T, fixed_off_cap: 2, dayoff_weekdays: null }], fixedOff: null,
} as unknown as WorkspaceData;
const live: Setup = { data, settings: DEFAULT_SETTINGS(WS) };
const pref = (id: string, p: Partial<Preference>): [string, Preference] => [id, { person_id: id, week_start: days[0], shift_p1: null, shift_p2: null, dayoff_p1: null, dayoff_p2: null, location_pref: null, note: null, submitted_at: "2026-12-20", ...p }];
const run = (rules: Partial<SmartRules>, prefs: [string, Preference][] = [], over: Partial<WorkspaceData> = {}, scores: [string, number][] = []) => smartAssign({
  workspaceId: WS, days, people, cells: new Map(), prefs: new Map(prefs), scores: new Map(scores), settings: live.settings, data: { ...data, ...over, smartRules: { ...DEFAULT_RULES, ...rules } },
});
const names = (r: ReturnType<typeof run>) => r.order.map((o) => o.person.id).join("");
const shiftsOf = (r: ReturnType<typeof run>, id: string) => r.changes.filter((c) => c.after.person_id === id && c.after.kind === "shift").map((c) => c.after.shift_template_id);
const offOf = (r: ReturnType<typeof run>, id: string) => r.changes.filter((c) => c.after.person_id === id && c.after.kind === "off").map((c) => c.after.date);

describe("adjustable rules", () => {
  it("reads anything saved into rules that can run", () => {
    for (const bad of [null, 5, "x", [], {}, { people: "x", shiftSteps: null, coverFirst: "?" }]) expect(readRules(bad)).toEqual(DEFAULT_RULES);
    expect(readRules({ people: ["points", "nope", "points"] }).people).toEqual(["points", "sent", "earliest"]);
    expect(readRules({ shiftSteps: ["shift-steady"], offSteps: [] })).toMatchObject({ shiftSteps: ["shift-steady"], offSteps: [] });
    expect(sameRules(readRules({}), DEFAULT_RULES)).toBe(true);
  });
  it("who goes first", () => {
    const prefs = [pref("c", { shift_p1: "early" })], scores: [string, number][] = [["b", 5], ["c", 1]];
    expect(names(run({}, prefs, {}, scores))).toBe("cbad");
    expect(names(run({ people: ["points", "sent", "earliest"] }, prefs, {}, scores))).toBe("bcad");
  });
  it("switching a day-off choice off, or not needing to spare anyone", () => {
    const wants = [pref("a", { dayoff_p1: 3 })];
    expect(offOf(run({}, wants), "a")).toEqual([days[2]]);
    expect(run({ offSteps: [] }, wants).stats.offP1).toBe(0);
    const tight = { staffing: [rule("early", 3, 4, null)] } as Partial<WorkspaceData>; // Wednesday needs everyone
    expect(offOf(run({}, wants, tight), "a")).not.toEqual([days[2]]);
    expect(offOf(run({ offNeedsSpare: false }, wants, tight), "a")).toEqual([days[2]]);
  });
  it("keeping to the limit of people off leaves someone without a day off", () => {
    const none = { coverage: [0, 1, 2, 3, 4, 5, 6].map((weekday) => ({ team_id: T, weekday, max_off: 0 })) } as Partial<WorkspaceData>;
    expect(run({}, [], none).noDayOff).toHaveLength(0);
    expect(run({ passOffLimit: false }, [], none).noDayOff).toHaveLength(4);
  });
  it("the tries for a shift, on, off and in order", () => {
    const wants = [pref("a", { shift_p1: "late", shift_p2: "early" })], open = { staffing: [] } as Partial<WorkspaceData>;
    expect(new Set(shiftsOf(run({}, wants, open), "a"))).toEqual(new Set(["late"]));
    expect(new Set(shiftsOf(run({ shiftSteps: ["shift-second", "shift-first", "shift-steady"] }, wants, open), "a"))).toEqual(new Set(["early"]));
    expect(run({ shiftSteps: ["shift-steady"] }, wants, open).changes.some((c) => c.why.rule === "shift-first")).toBe(false);
  });
  it("never passing a maximum leaves the day empty and says so", () => {
    const small = { staffing: [rule("early", null, null, 1), rule("late", null, null, 1)] } as Partial<WorkspaceData>;
    expect(run({}, [], small).unfilled).toHaveLength(0);
    const r = run({ passMaximum: false }, [], small);
    expect(r.unfilled.length).toBeGreaterThan(0);
    expect(r.changes.some((c) => c.why.rule === "shift-full")).toBe(false);
    expect(r.changes.length + r.unfilled.length).toBe(28);
  });
  it("the map keeps every step once, in the order the rules run them", () => {
    const r: SmartRules = { ...DEFAULT_RULES, offSteps: ["off-second"], shiftSteps: ["shift-steady", "shift-first"], coverFirst: "hours", passMaximum: false };
    const s = stagesFor(r);
    expect(s.flatMap((x) => [...x.steps, ...(x.off ?? [])]).sort()).toEqual(Object.keys(STEPS).sort());
    expect(s[2].steps.slice(0, 2)).toEqual(["shift-steady", "shift-first"]);
    expect(s[3].steps.indexOf("hours")).toBeLessThan(s[3].steps.indexOf("minimums"));
    expect(stepFor("shift-full", r).title).toBe("Leave the day empty");
    for (const id of Object.keys(STEPS) as StepId[]) for (const t of stepFor(id, r).text) expect(t).not.toMatch(/undefined/);
  });
});

const key = `${T}|late|6`;
const draft: Draft = { staffing: { [key]: { min: 2, max: 1 } }, off: { [`${T}|0`]: 1 }, free: { [T]: { week: 2, weekend: 1 } }, settings: { p1_miss_points: 3 }, rules: { ...DEFAULT_RULES, coverFirst: "hours" } };

describe("a draft", () => {
  it("keeps only what differs from live", () => {
    expect(tidy(draft, live)).toEqual(draft);
    expect(isEmpty(tidy({ staffing: { [key]: { min: 1, max: 1 }, [`gone|late|6`]: { min: 5, max: null } }, off: { [`${T}|0`]: 2 }, free: { [T]: { week: null, weekend: null } }, settings: { p1_miss_points: 2 }, rules: DEFAULT_RULES }, live))).toBe(true);
  });
  it("survives being stored, and broken storage gives an empty one", () => {
    expect(readDraft(JSON.parse(JSON.stringify(draft)))).toEqual(draft);
    for (const bad of [null, 3, [], { staffing: 4, settings: { p1_miss_points: "x", closes_weekday: 1 } }]) expect(readDraft(bad)).toEqual(EMPTY);
  });
  it("sits on top of live without touching it, and going back gives live again", () => {
    const before = JSON.stringify(live), now = withDraft(live, draft);
    expect(now.data.staffing.find((r) => r.shift_template_id === "late" && r.weekday === 6)).toMatchObject({ min_people: 2, max_people: 1 });
    expect(now.data.teamRules[0]).toMatchObject({ min_free: 2, min_free_weekend: 1, fixed_off_cap: 2 });
    expect(now.settings.p1_miss_points).toBe(3);
    expect(JSON.stringify(live)).toBe(before);
    const back = tidy(readDraft(liveBehind(draft, live)), now);
    expect(changesOf(back, now)).toHaveLength(changesOf(draft, live).length);
    expect(isEmpty(tidy(readDraft(liveBehind(draft, live)), live))).toBe(true);
  });
  it("lists each change, and undoing them one by one empties the draft", () => {
    const list = changesOf(draft, live);
    expect(list.map((c) => `${c.what}: ${c.from} → ${c.to}`)).toEqual([
      "late, minimum, Sat: 1 → 2", "Most people off, Sun: 2 → 1", "People free every hour: not set → 2, weekends 1", "Points for missing the 1st choice: 2 → 3", "When both can't be met: minimums win over hours → hours win over minimums",
    ]);
    expect(isEmpty(list.reduce((d, c) => tidy(c.without(d), live), draft))).toBe(true);
  });
  it("warns about numbers that contradict each other", () => {
    const text = problemsOf(withDraft(live, draft), []).map((p) => p.text).join("\n");
    expect(text).toContain("late has a minimum above its maximum on Saturday");
    expect(text).toContain("Hours win over the shift minimums");
    expect(problemsOf(live, []).filter((p) => p.level === "bad")).toEqual([]);
  });
});

describe("trying a week", () => {
  const past = [{ person_id: "a", week_start: "2026-12-21", shift_outcome: "missed", dayoff_outcome: "p2", counted: true, points: 2.7 }, { person_id: "a", week_start: "2026-11-02", shift_outcome: "missed", dayoff_outcome: "none", counted: true, points: 9 }, { person_id: "b", week_start: "2026-12-21", shift_outcome: "p1", dayoff_outcome: "p1", counted: false, points: -1 }] as const;
  const picks = [{ person_id: "a", week_start: "2026-12-21", shift_p2: "late", dayoff_p2: 3 }];
  it("uses saved points with today's weights and works them out again with other ones", () => {
    const s = live.settings;
    expect([...owedPoints([...past], picks, days[0], s, s)]).toEqual([["a", 2.7]]);
    // 70% × (3 + 1) + 30% × 3
    expect(owedPoints([...past], picks, days[0], s, { ...s, p1_miss_points: 3 }).get("a")).toBeCloseTo(3.7);
    expect(owedPoints([...past], picks, days[0], s, { ...s, p1_miss_points: 2, lookback_weeks: 8 }).get("a")).toBeCloseTo(11.7);
  });
  const cell = (person_id: string, date: string, kind: Assignment["kind"]) => [cellKey(person_id, date), { workspace_id: WS, person_id, date, kind, shift_template_id: kind === "shift" ? "early" : null }] as [string, Assignment];
  const facts: WeekFacts = { days, cells: new Map([cell("a", days[0], "sick"), cell("a", days[1], "shift")]), prefs: new Map(), fixedOff: new Set(), past: [], picks: [] };
  it("refills around leave, or fills only empty days, and changes nothing it was given", () => {
    const size = facts.cells.size;
    expect(tryWeek(live, live, facts, T, [], true).result.changes).toHaveLength(27);
    expect(tryWeek(live, live, facts, T, [], false).result.changes).toHaveLength(26);
    expect(facts.cells.size).toBe(size);
  });
  it("finds no difference without a draft, and shows one with it", () => {
    const a = tryWeek(live, live, facts, T, [], true).result;
    expect(differences(a, tryWeek(withDraft(live, EMPTY), live, facts, T, [], true).result).size).toBe(0);
    const b = tryWeek(withDraft(live, { ...EMPTY, staffing: { [key]: { min: 2, max: 2 } } }), live, facts, T, [], true).result;
    expect(differences(a, b).size).toBeGreaterThan(0);
    for (const s of SCORES) expect(Number.isFinite(s.value(b))).toBe(true);
  });
});
