import { describe, expect, it } from "vitest";
import { STAGES, STEPS, byDays, type MapContext, type StepId } from "./smart-map";
import { DEFAULT_SETTINGS } from "./preferences";
import type { WorkspaceData } from "./use-workspace-data";

const shift = (id: string, name: string, start: string, end: string) => ({ id, name, archived: false, segments: [{ start, end }], break_minutes: 60 });
const rule = (tpl: string, weekday: number | null, min_people: number | null, max_people: number | null = null) => ({ id: `${tpl}${weekday}`, team_id: "t", shift_template_id: tpl, weekday, min_people, max_people });
const data = {
  people: Array.from({ length: 8 }, (_, i) => ({ id: `${i}`, active: true, workspace_id: "w", team_id: "t" })),
  templates: [shift("6", "6 AM", "06:00", "15:00"), shift("10", "10 AM", "10:00", "19:00")], teamShifts: [], fixedOff: null,
  staffing: [...[1, 2, 3, 4, 5].map((d) => rule("6", d, 3)), rule("10", 6, 1, 1), rule("10", 0, 1, 1)],
  coverage: [0, 1, 2, 3, 4, 5, 6].map((weekday) => ({ team_id: "t", weekday, max_off: 2 })),
  teamRules: [{ team_id: "t", min_free: 2, min_free_weekend: 1 }],
} as unknown as WorkspaceData;
const ctx = (team = "t"): MapContext => ({ team, data, settings: DEFAULT_SETTINGS("w"), tasks: [] });
const live = (id: StepId, team?: string) => STEPS[id].live!(ctx(team));

describe("the Smart assign map", () => {
  it("shows every step exactly once", () => {
    expect(STAGES.flatMap((s) => s.steps).sort()).toEqual(Object.keys(STEPS).sort());
  });
  it("shows the live numbers", () => {
    expect(live("minimums")).toEqual(["6 AM · Mon–Fri: 3", "10 AM · Sat–Sun: 1"]);
    expect(live("max")).toEqual(["10 AM · Sat–Sun: 1"]);
    expect(live("hours")).toEqual(["Mon–Fri: 2 free · Sat–Sun: 1 free", "Hours covered · 6 AM to 7 PM"]);
    expect(live("off-first")[1]).toBe("Most people off · Every day: 2");
    expect(live("off-owed")[0]).toContain("1 day off a week (6 working days)");
  });
  it("says so when a team has no numbers", () => {
    expect(live("minimums", "x")).toEqual(["No shift has a minimum"]);
    expect(live("hours", "x")).toEqual(["This team has no number set, so this check is skipped"]);
    expect(live("off-first", "x")[1]).toBe("Most people off · no limit");
    for (const s of Object.values(STEPS)) for (const l of s.live?.(ctx("x")) ?? []) expect(l).not.toMatch(/undefined|NaN|null/);
  });
  it("joins days that say the same", () => {
    expect(byDays((d) => (d === 3 ? "1" : "2"))).toBe("Mon–Tue: 2 · Wed: 1 · Thu–Sun: 2");
    expect(byDays(() => null)).toBe("");
  });
});
