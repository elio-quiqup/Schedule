import { describe, expect, it } from "vitest";
import { bestMixes, cellShift, minFreeOn, peopleNeeded, teamHours, templateShift, thinHours, thinText } from "./cover-hours";
import type { Assignment, ShiftTemplate } from "./types";

const t = (start: string, end: string, brk = 60) => ({ segments: [{ start, end }], break_minutes: brk });
const early = t("06:00", "15:00"), mid = t("08:00", "17:00"), late = t("10:00", "19:00");
const hours = teamHours([early, mid, late]);
const shifts = [early, mid, late].map((shift) => ({ shift, lack: 0, room: Infinity }));
const day = { shifts, tasks: [], hours, minFree: 2 };

describe("covering every hour", () => {
  it("covers the hours the team's shifts reach, not the gap between them", () => {
    expect(hours).toEqual([6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18]);
    expect(teamHours([t("06:00", "08:00"), t("10:00", "12:00")])).toEqual([6, 7, 10, 11]);
  });

  it("counts hours with nobody on shift as thin", () => {
    expect(thinHours([templateShift(early, 3)], [], hours, 2)).toEqual([15, 16, 17, 18].map((hour) => ({ hour, free: 0 })));
    expect(thinHours([], [], [6], 1)).toEqual([{ hour: 6, free: 0 }]);
  });

  it("puts two on the opening and two on the closing shift, and leaves the rest open", () => {
    const { mixes, covered } = bestMixes(day, 5);
    expect(covered).toBe(true);
    for (const [e, , l] of mixes) { expect(e).toBeGreaterThanOrEqual(2); expect(l).toBeGreaterThanOrEqual(2); }
    expect(mixes.length).toBeGreaterThan(1);
  });

  it("follows shift minimums before hours, and never goes over a maximum when it can help it", () => {
    const wants = shifts.map((s, k) => (k === 1 ? { ...s, lack: 3 } : s));
    expect(bestMixes({ ...day, shifts: wants }, 5).mixes).toEqual([[1, 3, 1]]);
    const capped = shifts.map((s, k) => (k === 2 ? { ...s, room: 1 } : s));
    expect(bestMixes({ ...day, shifts: capped }, 5).mixes.every((m) => m[2] <= 1)).toBe(true);
  });

  it("counts a task that takes someone offline", () => {
    const alone = peopleNeeded(day, 10);
    expect(alone).toBe(4);
    expect(peopleNeeded({ ...day, tasks: [{ title: "Reports", minutes: 60, start: 6 * 60 }] }, 10)).toBe(5);
  });

  it("asks for the whole team when even that can't cover the day", () => {
    expect(peopleNeeded(day, 3)).toBe(3);
    expect(bestMixes(day, 3).covered).toBe(false);
  });

  it("copes with a big team quickly", () => {
    const many = Array.from({ length: 9 }, (_, i) => ({ shift: t(`${String(6 + (i % 5)).padStart(2, "0")}:00`, `${15 + (i % 5)}:00`), lack: i === 0 ? 6 : 0, room: Infinity }));
    const { mixes, covered } = bestMixes({ shifts: many, tasks: [], hours: teamHours(many.map((m) => m.shift)), minFree: 3 }, 30);
    expect(covered).toBe(true);
    expect(mixes[0].reduce((a, b) => a + b)).toBeLessThanOrEqual(30);
    expect(mixes[0][0]).toBeGreaterThanOrEqual(6);
  });

  it("uses the hours someone really works", () => {
    const tpl = new Map([["e", { id: "e", ...early } as ShiftTemplate]]);
    const cell = (x: Partial<Assignment>) => ({ kind: "shift", shift_template_id: "e", segments: null, overtime_segments: null, ...x }) as Assignment;
    expect(cellShift(cell({ kind: "leave" }), tpl)).toBeNull();
    expect(cellShift(cell({ segments: [{ start: "06:00", end: "10:00" }] }), tpl)?.segments).toEqual([{ start: "06:00", end: "10:00" }]);
    expect(cellShift(cell({ overtime_segments: [{ start: "15:00", end: "17:00" }] }), tpl)?.segments).toHaveLength(2);
    // Overtime inside the shift doesn't make two people of one.
    expect(cellShift(cell({ overtime_segments: [{ start: "14:00", end: "15:00" }] }), tpl)?.segments).toHaveLength(1);
  });

  it("can keep fewer people free on weekends", () => {
    const rule = (min_free: number | null, min_free_weekend?: number | null) => [{ team_id: "t", fixed_off_cap: null, dayoff_weekdays: null, min_free, min_free_weekend }];
    const week = (r: ReturnType<typeof rule>) => [1, 5, 6, 0].map((wd) => minFreeOn(r, "t", wd));
    expect(week(rule(2, 1))).toEqual([2, 2, 1, 1]);
    expect(week(rule(2, 0))).toEqual([2, 2, 0, 0]);
    expect(week(rule(2))).toEqual([2, 2, 2, 2]);
    expect(week(rule(null, 1))).toEqual([null, null, null, null]);
    expect(minFreeOn(rule(2), "another", 1)).toBeNull();
  });

  it("reads hours in a row as one", () => {
    expect(thinText([{ hour: 17, free: 1 }, { hour: 18, free: 1 }, { hour: 6, free: 0 }])).toBe("5 PM – 7 PM (1 free), 6 AM – 7 AM (nobody free)");
  });
});
