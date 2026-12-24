import { describe, expect, it } from "vitest";
import { weekLoad } from "./week-load";

const leaveTue = [0, 1, 0, 0, 0, 0, 0];

describe("week load", () => {
  it("28 Dec as it was set: the week fits, but Saturday asks for more than Monday", () => {
    const l = weekLoad({ headcount: 8, needed: [6, 7, 7, 7, 7, 7, 6], away: leaveTue, daysOff: 8 });
    expect([l.needed, l.capacity]).toEqual([47, 47]);
    expect(l.days.map((d) => d.canBeOff)).toEqual([2, 0, 1, 1, 1, 1, 2]);
    expect(l.warnings).toHaveLength(1);
    expect(l.warnings[0].text).toContain("Saturday needs 7 people, more than Monday (6)");
  });
  it("with Monday 7 and Saturday 6 there is nothing to warn about", () => {
    expect(weekLoad({ headcount: 8, needed: [7, 7, 7, 7, 7, 6, 6], away: leaveTue, daysOff: 8 }).warnings).toEqual([]);
  });
  it("the team defaults ask for more people than the team has", () => {
    const l = weekLoad({ headcount: 8, needed: [7, 9, 10, 9, 10, 8, 6], daysOff: 8 });
    expect(l.warnings.filter((w) => w.level === "bad")).toHaveLength(2);
    expect(l.warnings[1].text).toContain("needs 59 shifts");
    expect(l.warnings[1].text).toContain("can work 48. 11 will stay empty");
  });
  it("keeps to the max-off limit, and says nothing when no minimums are set", () => {
    expect(weekLoad({ headcount: 8, needed: [2, 2, 2, 2, 2, 2, 2], maxOff: [1, null, 0], daysOff: 8 }).days.slice(0, 3).map((d) => d.canBeOff)).toEqual([1, 6, 0]);
    expect(weekLoad({ headcount: 0, needed: [0, 0, 0, 0, 0, 0, 0], daysOff: 0 }).warnings).toEqual([]);
  });
});
