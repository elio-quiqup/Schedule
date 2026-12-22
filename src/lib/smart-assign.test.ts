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
