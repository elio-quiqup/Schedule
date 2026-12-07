import { describe, expect, it } from "vitest";
import {
  DEFAULT_FIXED_OFF, capFor, checkPick, fixedOffWindow, isRepeat, monthDates, monthPosition, planAssignRest,
  submissionOverview, type FixedDayOff, type TeamRule,
} from "./fixed-off";

const WS = "ws";
const S = DEFAULT_FIXED_OFF(WS); // Sunday, 1 a month, cap 3, opens 7 days before, closes 2 days before, no repeat 1 month
const CS = "team-cs", FF = "team-ff";
const OPEN = new Date(2026, 11, 27, 12); // 27 Dec 2026, inside January's window
let n = 0;
const row = (person: string, date: string, team = CS, source: FixedDayOff["source"] = "agent"): FixedDayOff => ({
  id: `r${++n}`, workspace_id: WS, person_id: person, team_id: team, month: `${date.slice(0, 7)}-01`, date, source,
  created_by: person, created_at: "",
});
const pick = (personId: string, date: string, rows: FixedDayOff[], extra: Partial<Parameters<typeof checkPick>[0]> = {}) =>
  checkPick({ personId, teamId: CS, date, rows, settings: S, rules: [], now: OPEN, ...extra });

describe("months and weeks", () => {
  it("lists every Sunday of the month (a week belongs to the month its Sunday is in)", () => {
    expect(monthDates("2027-01-01", 0)).toEqual(["2027-01-03", "2027-01-10", "2027-01-17", "2027-01-24", "2027-01-31"]);
    expect(monthDates("2027-02-01", 0)).toEqual(["2027-02-07", "2027-02-14", "2027-02-21", "2027-02-28"]);
  });
  it("numbers the Sundays 1st to 5th", () => {
    expect(["2027-01-03", "2027-01-10", "2027-01-31"].map(monthPosition)).toEqual([1, 2, 5]);
  });
});

describe("submission window", () => {
  const w = fixedOffWindow("2027-01-01", S, new Date(2026, 11, 7));
  it("opens 7 days before the month and closes at the end of the day 2 days before", () => {
    expect(w.opens).toEqual(new Date(2026, 11, 25));
    expect(w.lastDay).toEqual(new Date(2026, 11, 30));
    expect(w.closes).toEqual(new Date(2026, 11, 31));
  });
  it("is soon before, open during, closed after", () => {
    expect(w.state).toBe("soon");
    expect(fixedOffWindow("2027-01-01", S, new Date(2026, 11, 25, 0, 0)).state).toBe("open");
    expect(fixedOffWindow("2027-01-01", S, new Date(2026, 11, 30, 23, 59)).state).toBe("open");
    expect(fixedOffWindow("2027-01-01", S, new Date(2026, 11, 31, 0, 0)).state).toBe("closed");
  });
  it("follows the settings", () => {
    const w2 = fixedOffWindow("2027-01-01", { opens_days_before: 14, closes_days_before: 0 }, new Date(2026, 11, 20));
    expect(w2.state).toBe("open");
    expect(w2.lastDay).toEqual(new Date(2027, 0, 1));
  });
  it("refuses picks outside the window", () => {
    expect(pick("a", "2027-01-03", [], { now: new Date(2026, 11, 7) })).toBe("closed");
    expect(pick("a", "2027-01-03", [], { now: new Date(2026, 11, 31, 9) })).toBe("closed");
  });
});

describe("cap per team", () => {
  const three = [row("a", "2027-01-03"), row("b", "2027-01-03"), row("c", "2027-01-03")];
  it("defaults to 3", () => {
    expect(capFor(CS, [], S)).toBe(3);
    expect(pick("d", "2027-01-03", three.slice(0, 2))).toBeNull();
    expect(pick("d", "2027-01-03", three)).toBe("full");
  });
  it("uses the team's own number when set, the default otherwise", () => {
    const rules: TeamRule[] = [{ team_id: CS, fixed_off_cap: 4, dayoff_weekdays: null }, { team_id: FF, fixed_off_cap: null, dayoff_weekdays: null }];
    expect(capFor(CS, rules, S)).toBe(4);
    expect(capFor(FF, rules, S)).toBe(3);
    expect(pick("d", "2027-01-03", three, { rules })).toBeNull();
    expect(pick("e", "2027-01-03", [...three, row("d", "2027-01-03")], { rules })).toBe("full");
  });
  it("counts only the same team", () => {
    const ff = [row("x", "2027-01-03", FF), row("y", "2027-01-03", FF), row("z", "2027-01-03", FF)];
    expect(pick("d", "2027-01-03", ff)).toBeNull();
  });
  it("still lets other weeks fill when one is full", () => {
    expect(pick("d", "2027-01-10", three)).toBeNull();
  });
});

describe("the Sunday rule", () => {
  it("only accepts the configured weekday", () => {
    expect(pick("a", "2027-01-04", [])).toBe("weekday");
    expect(pick("a", "2027-01-08", [], { settings: { ...S, weekday: 5 } })).toBeNull();
  });
  it("allows one fixed day a month; moving it keeps the count", () => {
    const mine = row("a", "2027-01-03");
    expect(pick("a", "2027-01-10", [mine])).toBe("limit");
    expect(pick("a", "2027-01-10", [mine], { replaceId: mine.id })).toBeNull();
    expect(pick("a", "2027-01-03", [mine])).toBe("duplicate");
  });
  it("does not clash with the preferred (second) day off", () => {
    // 3 Jan is in the week starting Mon 28 Dec.
    const pref = (p1: number | null, p2: number | null) => (ws: string) => (ws === "2026-12-28" ? [p1, p2] : []);
    expect(pick("a", "2027-01-03", [], { preferredOff: pref(0, null) })).toBe("clash");
    expect(pick("a", "2027-01-03", [], { preferredOff: pref(3, 0) })).toBe("clash");
    expect(pick("a", "2027-01-03", [], { preferredOff: pref(3, 5) })).toBeNull();
    expect(pick("a", "2027-01-10", [], { preferredOff: pref(0, null) })).toBeNull(); // other week
  });
});

describe("fairness: no repeat", () => {
  const dec = [row("a", "2026-12-06")]; // 1st Sunday of December
  it("blocks the same week of the month as last month", () => {
    expect(isRepeat("a", "2027-01-03", dec, 1)).toBe(true);
    expect(pick("a", "2027-01-03", dec)).toBe("repeat");
    expect(pick("a", "2027-01-10", dec)).toBeNull();
    expect(pick("b", "2027-01-03", dec)).toBeNull();
  });
  it("0 months turns it off; older months fall out", () => {
    expect(pick("a", "2027-01-03", dec, { settings: { ...S, no_repeat_months: 0 } })).toBeNull();
    expect(isRepeat("a", "2027-02-07", dec, 1)).toBe(false);
    expect(isRepeat("a", "2027-02-07", dec, 2)).toBe(true);
  });
});

describe("submitted / not submitted view", () => {
  const people = [
    { id: "a", display_name: "Ahmad", team_id: CS, active: true },
    { id: "b", display_name: "Ali", team_id: CS, active: true },
    { id: "c", display_name: "Charbel", team_id: CS, active: true },
    { id: "z", display_name: "Zed", team_id: CS, active: false },
    { id: "j", display_name: "Jamila", team_id: FF, active: true },
  ];
  const teams = [{ id: CS, name: "CS" }, { id: FF, name: "FF" }, { id: "empty", name: "Empty" }];
  const rows = [row("a", "2027-01-03"), row("j", "2027-01-10", FF), row("b", "2026-12-06")]; // Ali only has December
  const ov = submissionOverview(people, rows, "2027-01-01", teams);
  it("groups by team and leaves out empty teams and inactive people", () => {
    expect(ov.map((g) => g.team.name)).toEqual(["CS", "FF"]);
    expect(ov[0].submitted.map((x) => x.person.id)).toEqual(["a"]);
    expect(ov[0].missing.map((x) => x.id)).toEqual(["b", "c"]);
    expect(ov[1].submitted.map((x) => x.person.id)).toEqual(["j"]);
    expect(ov[1].missing).toEqual([]);
  });
});

describe("assign the rest", () => {
  const p = (id: string) => ({ id, display_name: id, team_id: CS, active: true });
  it("spreads people into weeks with room and avoids repeats and full weeks", () => {
    const rows = [row("a", "2027-01-03"), row("b", "2027-01-03"), row("c", "2027-01-03"), row("d", "2026-12-13")]; // d had the 2nd Sunday in Dec
    const plan = planAssignRest({ missing: [p("d"), p("e"), p("f")], month: "2027-01-01", rows, settings: S, rules: [] });
    expect(plan.every((x) => x.date !== "2027-01-03")).toBe(true);
    expect(plan.find((x) => x.person.id === "d")!.date).not.toBe("2027-01-10");
    expect(plan.every((x) => !x.overCap && !x.repeat)).toBe(true);
  });
  it("goes over the cap only when every week is full, and says so", () => {
    const rows = ["2027-02-07", "2027-02-14", "2027-02-21", "2027-02-28"].flatMap((d, i) => [0, 1, 2].map((k) => row(`x${i}${k}`, d)));
    const [only] = planAssignRest({ missing: [p("late")], month: "2027-02-01", rows, settings: S, rules: [] });
    expect(only.overCap).toBe(true);
  });
});
