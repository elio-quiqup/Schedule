import { describe, expect, it } from "vitest";
import { DEFAULT_SETTINGS, smartAssign, type Preference } from "./preferences";
import { cellKey } from "@/components/schedule/logic";
import type { Assignment, Person } from "./types";
import type { WorkspaceData } from "./use-workspace-data";

const WS = "ws", T = "team";
const days = ["2026-12-28", "2026-12-29", "2026-12-30", "2026-12-31", "2027-01-01", "2027-01-02", "2027-01-03"]; // Mon → Sun
const person = (id: string): Person => ({
  id, org_id: "o", workspace_id: WS, team_id: T, position_id: null, role_id: null, auth_user_id: null, email: null,
  full_name: id, display_name: id, color: "#888", sort: 0, active: true,
});
const people = ["a", "b", "c", "d"].map(person);
const data = {
  teams: [{ id: T, workspace_id: WS, name: "CS", color: "#888", sort: 0, archived: false }], categories: [],
  templates: [{ id: "early", workspace_id: WS, category_id: null, name: "Early", code: null, segments: [{ start: "07:00", end: "16:00" }], break_minutes: 0, color: "#888", requires_key: false, required_key_ids: [], sort: 0, archived: false }],
  tags: [], keys: [], holdings: [], leaveTypes: [], people, allPeople: people, roles: [], positions: [], staffing: [],
  coverage: [{ team_id: T, weekday: 0, max_off: 2 }], teamShifts: [], teamRules: [], fixedOff: null,
} as WorkspaceData;
const pref = (id: string, dayoff: number): Preference => ({
  person_id: id, week_start: days[0], shift_p1: "early", shift_p2: null, dayoff_p1: dayoff, dayoff_p2: null, location_pref: null, note: null, submitted_at: "2026-12-20",
});
const run = (fixedOff?: Set<string>, prefs = new Map<string, Preference>()) => smartAssign({
  workspaceId: WS, days, people, cells: new Map<string, Assignment>(), prefs, scores: new Map(), settings: DEFAULT_SETTINGS(WS), data, fixedOff,
});
const offDays = (r: ReturnType<typeof run>, id: string) => r.changes.filter((c) => c.after.person_id === id && c.after.kind === "off").map((c) => c.after.date);

describe("smart assign with fixed days off", () => {
  it("without fixed days off: one day off each, as before", () => {
    const r = run();
    for (const p of people) expect(offDays(r, p.id)).toHaveLength(1);
    expect(r.stats.offFixed).toBe(0);
  });

  it("places the fixed Sunday first, and the regular day off still follows the preference", () => {
    const prefs = new Map([["a", pref("a", 3)]]); // a wants Wednesday as the regular day off
    const r = run(new Set([cellKey("a", "2027-01-03")]), prefs);
    expect(offDays(r, "a").sort()).toEqual(["2026-12-30", "2027-01-03"]);
    expect(r.stats.offFixed).toBe(1);
    expect(r.stats.offP1).toBe(1);
  });

  it("fixed days count toward the Sunday max-off, so others' Sunday picks go elsewhere", () => {
    // max 2 off on Sunday; a and b have it fixed; c and d both prefer Sunday as their regular day off.
    const prefs = new Map([["c", pref("c", 0)], ["d", pref("d", 0)]]);
    const r = run(new Set([cellKey("a", "2027-01-03"), cellKey("b", "2027-01-03")]), prefs);
    const sundayOff = people.filter((p) => offDays(r, p.id).includes("2027-01-03")).map((p) => p.id);
    expect(sundayOff.sort()).toEqual(["a", "b"]);
    expect(offDays(r, "c")).toHaveLength(1);
    expect(offDays(r, "d")).toHaveLength(1);
  });

  it("never overwrites a cell that already has something", () => {
    const cells = new Map<string, Assignment>([[cellKey("a", "2027-01-03"), { workspace_id: WS, person_id: "a", date: "2027-01-03", kind: "shift", shift_template_id: "early", segments: null, overtime_segments: null, leave_type_id: null, location: "onsite", key_id: null, tag_ids: [] }]]);
    const r = smartAssign({ workspaceId: WS, days, people, cells, prefs: new Map(), scores: new Map(), settings: DEFAULT_SETTINGS(WS), data, fixedOff: new Set([cellKey("a", "2027-01-03")]) });
    expect(r.changes.some((c) => c.key === cellKey("a", "2027-01-03"))).toBe(false);
  });
});

describe("smart assign keeps the minimums and everyone's day off", () => {
  // The Chats & Calls week of 28 Dec 2026: 8 people, one on leave on Tuesday.
  const tpl = (id: string, sort: number) => ({ ...data.templates[0], id, name: id, sort });
  const names = ["ahmad", "alaa", "aya", "charbel", "maroun", "maya", "amar", "zahraa"];
  const team = names.map(person);
  const rule = (shift: string, weekday: number, min: number | null, max: number | null = null) =>
    ({ id: `${shift}${weekday}`, team_id: T, shift_template_id: shift, weekday, min_people: min, max_people: max });
  const weekdays = [1, 2, 3, 4, 5];
  const real = {
    ...data, people: team, allPeople: team, templates: ["6", "7", "8", "9", "10"].map(tpl),
    coverage: [0, 1, 2, 3, 4, 5, 6].map((weekday) => ({ team_id: T, weekday, max_off: 8 })),
    staffing: [
      ...weekdays.flatMap((d) => [rule("6", d, 3), rule("7", d, null, 1), rule("8", d, 2), rule("9", d, null, 1), rule("10", d, 2)]),
      rule("6", 6, 2), rule("7", 6, 1), rule("8", 6, 2), rule("9", 6, 1), rule("10", 6, 1),
      rule("6", 0, 2), rule("7", 0, 1), rule("8", 0, 1), rule("9", 0, 1), rule("10", 0, 1),
    ],
  } as WorkspaceData;
  const want = (id: string, p1: string, p2: string, o1: number, o2: number): [string, Preference] =>
    [id, { ...pref(id, o1), shift_p1: p1, shift_p2: p2, dayoff_p2: o2 }];
  const prefs = new Map([
    want("ahmad", "7", "8", 2, 3), want("maroun", "6", "7", 5, 6), want("alaa", "6", "7", 0, 0),
    want("aya", "7", "8", 0, 6), want("maya", "7", "8", 2, 4), want("amar", "7", "8", 6, 0),
  ]);
  const scores = new Map([["alaa", 9.3], ["charbel", 8.3], ["aya", 5.6], ["ahmad", 5.5], ["maya", 3.7], ["maroun", 0.9], ["amar", -0.1]]);
  const leave = (id: string, date: string): [string, Assignment] => [cellKey(id, date), {
    workspace_id: WS, person_id: id, date, kind: "leave", shift_template_id: null, segments: null, overtime_segments: null, leave_type_id: "al", location: "onsite", key_id: null, tag_ids: [],
  }];
  const plan = (cells: Map<string, Assignment>, d = real, ppl = team) =>
    smartAssign({ workspaceId: WS, days, people: ppl, cells, prefs, scores, settings: { ...DEFAULT_SETTINGS(WS), dayoff_choice_mode: "p1p2" }, data: d });
  const on = (r: ReturnType<typeof plan>, shift: string, date: string) => r.changes.filter((c) => c.after.date === date && c.after.shift_template_id === shift).length;

  it("gives everyone one day off, also the person with a leave day", () => {
    const r = plan(new Map([leave("zahraa", days[1])]));
    for (const n of names) expect(offDays(r, n), n).toHaveLength(1);
    expect(r.noDayOff).toEqual([]);
  });

  it("covers every minimum the head count allows, and lists the one it can't", () => {
    const r = plan(new Map([leave("zahraa", days[1])]));
    // 48 people needed over the week; 56 days - 8 days off - 1 leave = 47 available.
    expect(r.short.reduce((n, x) => n + x.min - x.have, 0)).toBe(1);
    expect(r.short[0].available).toBe(r.short[0].needed - 1);
    for (const d of days.slice(0, 5)) expect(on(r, "10", d) + r.short.filter((x) => x.date === d && x.shift_template_id === "10").length, d).toBe(2);
  });

  it("without the leave, everyone gets a day off and every minimum is met", () => {
    expect(plan(new Map()).short.reduce((n, x) => n + x.min - x.have, 0)).toBe(0);
  });

  it("uses the 2nd-choice day off when the 1st would break the minimums", () => {
    const r = plan(new Map([leave("zahraa", days[1])]));
    expect(offDays(r, "ahmad")).toEqual([days[2]]); // Tuesday is full with the leave, so Wednesday
    expect(offDays(r, "maya")).toEqual([days[3]]);
    expect(offDays(r, "aya")).toEqual([days[6]]); // Sunday has room, so the 1st choice stands
  });

  it("puts the spare day off on Saturday, not Monday, when both need the same people", () => {
    const r = plan(new Map([leave("zahraa", days[1])])); // Monday and Saturday both need 7
    const off = (d: string) => names.filter((n) => offDays(r, n).includes(d)).length;
    expect([off(days[0]), off(days[5])]).toEqual([1, 2]);
  });

  it("still follows a pick when every day is equally short", () => {
    const tight = { ...real, staffing: [0, 1, 2, 3, 4, 5, 6].map((d) => rule("6", d, 20)) } as WorkspaceData;
    expect(offDays(plan(new Map(), tight), "alaa")).toEqual([days[6]]);
  });

  it("gives a full week of leave no day off and no warning", () => {
    const r = plan(new Map(days.map((d) => leave("zahraa", d))));
    expect(r.changes.some((c) => c.after.person_id === "zahraa")).toBe(false);
    expect(r.noDayOff).toEqual([]);
  });

  it("names someone whose week is already full of shifts", () => {
    const busy = days.map((d): [string, Assignment] => [cellKey("amar", d), { ...leave("amar", d)[1], kind: "shift", shift_template_id: "8", leave_type_id: null }]);
    expect(plan(new Map(busy)).noDayOff.map((p) => p.id)).toEqual(["amar"]);
  });

  it("counts only the people being filled when the rest of the team isn't in view", () => {
    const r = plan(new Map(), real, team.slice(0, 2));
    expect(r.changes.filter((c) => c.after.kind === "shift")).toHaveLength(12);
    expect(r.short.length).toBeGreaterThan(0);
  });
});

describe("smart assign for a team that keeps people free every hour", () => {
  const shift = (id: string, start: string, end: string, sort: number) => ({ ...data.templates[0], id, name: id, sort, break_minutes: 60, segments: [{ start, end }] });
  const split = { ...data.templates[0], id: "split", name: "split", sort: 9, break_minutes: 60, segments: [{ start: "06:00", end: "13:00" }, { start: "17:00", end: "19:00" }] };
  const eight = ["a", "b", "c", "d", "e", "f", "g", "h"].map(person);
  const hourly = {
    ...data, people: eight, allPeople: eight, coverage: [], teamRules: [{ team_id: T, fixed_off_cap: null, dayoff_weekdays: null, min_free: 2 }],
    templates: [shift("6", "06:00", "15:00", 1), shift("7", "07:00", "16:00", 2), shift("8", "08:00", "17:00", 3), shift("10", "10:00", "19:00", 4), split],
    staffing: [1, 2, 3, 4, 5].map((weekday) => ({ id: `six${weekday}`, team_id: T, shift_template_id: "6", weekday, min_people: 3, max_people: null })),
  } as WorkspaceData;
  const wish = (id: string, p1: string, off: number): [string, Preference] => [id, { ...pref(id, off), shift_p1: p1 }];
  const plan = (prefs: Map<string, Preference>, cells = new Map<string, Assignment>(), d = hourly, ppl = eight) =>
    smartAssign({ workspaceId: WS, days, people: ppl, cells, prefs, scores: new Map([["h", 5]]), settings: DEFAULT_SETTINGS(WS), data: d, tasks: [] });
  const on = (r: ReturnType<typeof plan>, date: string) => r.changes.filter((c) => c.after.date === date && c.after.kind === "shift").map((c) => c.after.shift_template_id);
  const all7 = new Map(eight.map((p, i) => wish(p.id, "7", i % 7)));

  it("covers every hour and the minimums even when everyone asks for the same shift", () => {
    const r = plan(all7);
    expect(r.thin).toEqual([]);
    expect(r.short).toEqual([]);
    for (const d of days) expect(on(r, d).filter((s) => s === "10").length, d).toBeGreaterThanOrEqual(2);
  });

  it("gives the shift to whoever is owed the most, and everyone their day off", () => {
    const r = plan(all7);
    expect(r.changes.filter((c) => c.after.person_id === "h" && c.after.shift_template_id === "7").length).toBeGreaterThanOrEqual(5);
    for (const p of eight) expect(offDays(r, p.id), p.id).toHaveLength(1);
  });

  it("doesn't let everyone take the same day off, though the minimums alone would", () => {
    const r = plan(new Map(eight.map((p) => wish(p.id, "7", 0))));
    expect(on(r, days[6]).length).toBeGreaterThanOrEqual(4);
    expect(r.thin).toEqual([]);
  });

  it("only puts someone on a split shift when they asked for it", () => {
    expect(plan(all7).changes.some((c) => c.after.shift_template_id === "split")).toBe(false);
    const r = plan(new Map([wish("a", "split", 0)]));
    const splits = r.changes.filter((c) => c.after.shift_template_id === "split");
    expect(splits.length).toBeGreaterThan(0);
    expect(new Set(splits.map((c) => c.after.person_id))).toEqual(new Set(["a"]));
    expect(r.thin).toEqual([]);
  });

  it("lists the hours it can't cover, with who is working", () => {
    const three = eight.slice(0, 3);
    const r = plan(new Map(), new Map(), { ...hourly, people: three, allPeople: three }, three);
    expect(r.thin.length).toBeGreaterThan(0);
    expect(r.thin[0].working).toBeLessThanOrEqual(r.thin[0].needed);
  });

  it("works around cells that are already filled", () => {
    const early = ["a", "b", "c"].map((id): [string, Assignment] => [cellKey(id, days[0]), {
      workspace_id: WS, person_id: id, date: days[0], kind: "shift", shift_template_id: "6", segments: null, overtime_segments: null, leave_type_id: null, location: "onsite", key_id: null, tag_ids: [],
    }]);
    const r = plan(all7, new Map(early));
    expect(r.thin.filter((x) => x.date === days[0])).toEqual([]);
    expect(on(r, days[0]).filter((s) => s === "10").length).toBeGreaterThanOrEqual(2);
  });

  it("follows the shift numbers typed for a day, even when an hour stays low", () => {
    // Saturday: six work, and the minimums place all six with one closer. The hours ask for two.
    const saturday = { ...hourly, staffing: [["6", 2], ["7", 1], ["8", 2], ["10", 1]].map(([id, min]) => ({ id: `sat${id}`, team_id: T, shift_template_id: id as string, weekday: 6, min_people: min as number, max_people: null })) } as WorkspaceData;
    const off = ["a", "b"].map((id): [string, Assignment] => [cellKey(id, days[5]), {
      workspace_id: WS, person_id: id, date: days[5], kind: "off", shift_template_id: null, segments: null, overtime_segments: null, leave_type_id: null, location: "onsite", key_id: null, tag_ids: [],
    }]);
    const r = plan(all7, new Map(off), saturday);
    expect([...on(r, days[5])].sort()).toEqual(["10", "6", "6", "7", "8", "8"]);
    expect(r.short.filter((x) => x.date === days[5])).toEqual([]);
    expect(r.thin.filter((x) => x.date === days[5])[0].hours.map((h) => h.hour)).toEqual([17, 18]);
  });

  it("spares more days off on the weekend when it keeps fewer people free then", () => {
    const quiet = { ...hourly, teamRules: [{ ...hourly.teamRules[0], min_free_weekend: 1 }] } as WorkspaceData;
    const offs = (d: WorkspaceData) => { const r = plan(new Map(), new Map(), d); expect(r.thin).toEqual([]); return 16 - on(r, days[5]).length - on(r, days[6]).length; };
    expect(offs(quiet)).toBeGreaterThan(offs(hourly));
  });

  it("without the number, nothing changes", () => {
    const r = plan(all7, new Map(), { ...hourly, teamRules: [] });
    expect(r.thin).toEqual([]);
    expect(on(r, days[0]).filter((s) => s === "10").length).toBeLessThan(2);
  });
});

describe("smart assign says why", () => {
  const tpls = ["early", "late"].map((id, i) => ({ ...data.templates[0], id, name: id, segments: [{ start: i ? "10:00" : "07:00", end: i ? "19:00" : "16:00" }] }));
  const go = (patch: Partial<WorkspaceData>, prefs: Preference[] = [], extra: Partial<Parameters<typeof smartAssign>[0]> = {}) => smartAssign({
    workspaceId: WS, days, people, cells: new Map(), prefs: new Map(prefs.map((p) => [p.person_id, p])), scores: new Map([["a", 5]]), settings: DEFAULT_SETTINGS(WS),
    data: { ...data, templates: tpls, coverage: [], ...patch }, ...extra,
  });
  const why = (r: ReturnType<typeof go>, id: string, date: string) => r.changes.find((c) => c.key === cellKey(id, date))!.why;
  const max = (n: number) => tpls.map((t) => ({ id: t.id, team_id: T, shift_template_id: t.id, weekday: null, min_people: null, max_people: n }));

  it("gives every filled cell a reason, ending with the person's turn", () => {
    const r = go({}, [pref("a", 0)]);
    expect(r.changes).toHaveLength(28);
    for (const c of r.changes) expect(c.why.lines.at(-1)).toMatch(/^Went \d of 4 in the team/);
    expect(why(r, "a", days[6])).toMatchObject({ rule: "off-first", over: false });
    expect(why(r, "a", days[0]).rule).toBe("shift-first");
  });

  it("says why a wanted day off wasn't given, on that day and on the day given instead", () => {
    const r = go({ coverage: [{ team_id: T, weekday: 0, max_off: 1 }] }, [pref("a", 0), { ...pref("b", 0), dayoff_p2: 3 }]);
    const missed = "Wanted Sunday off (1st choice), but the limit of 1 off that day was already reached.";
    expect(why(r, "b", days[2])).toMatchObject({ rule: "off-second" });
    expect(why(r, "b", days[2]).lines[0]).toBe(missed);
    expect(why(r, "b", days[6]).lines[0]).toBe(missed); // they work that Sunday
  });

  it("says why a wanted shift wasn't given", () => {
    const r = go({ staffing: max(2) }, ["a", "b", "c"].map((id) => ({ ...pref(id, 0), dayoff_p1: null })));
    const late = r.changes.find((c) => c.after.person_id === "c" && c.after.shift_template_id === "late")!;
    expect(late.why.lines).toContain("Wanted early (1st choice), but it was already at its maximum of 2.");
  });

  it("marks the cells where a limit was passed", () => {
    const full = go({ staffing: max(1) }).changes.filter((c) => c.why.rule === "shift-full");
    expect(full.length).toBeGreaterThan(0);
    expect(full.every((c) => c.why.over)).toBe(true);
    const off = go({ coverage: [0, 1, 2, 3, 4, 5, 6].map((weekday) => ({ team_id: T, weekday, max_off: 0 })) }).changes.filter((c) => c.after.kind === "off");
    expect(off).toHaveLength(4);
    expect(off.every((c) => c.why.over && c.why.rule === "off-best")).toBe(true);
  });
});
