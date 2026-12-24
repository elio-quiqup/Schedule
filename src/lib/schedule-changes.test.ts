import { describe, expect, it } from "vitest";
import { netChanges, wasText, workText, type ChangeRow, type Work } from "./schedule-changes";
import type { ShiftTemplate } from "./types";

const w = (over: Partial<Work> = {}): Work => ({ kind: "shift", shift_template_id: "m", segments: null, overtime_segments: null, leave_type_id: null, location: "onsite", key_id: null, tag_ids: [], ...over });
const off = { kind: "off", leave_type_id: null } as unknown as Work;
const row = (id: number, before: Work | null, after: Work | null, o: Partial<ChangeRow> = {}): ChangeRow =>
  ({ id, person_id: "p", date: "2026-12-29", before, after, note_changed: false, actor_id: "lead", at: "", ...o });
const maps = { templates: new Map([["m", { segments: [{ start: "08:00", end: "17:00" }] } as ShiftTemplate], ["e", { segments: [{ start: "12:00", end: "21:00" }] } as ShiftTemplate]]), leaveTypes: new Map() };

describe("netChanges", () => {
  it("joins several changes to one day", () => {
    const [c] = netChanges([row(2, off, w({ shift_template_id: "e" })), row(1, w(), off)]);
    expect(c.before).toEqual(w()); expect(c.after?.shift_template_id).toBe("e"); expect(c.lastId).toBe(2);
  });
  it("drops a day that was changed back, whatever the key order", () => {
    const back = Object.fromEntries(Object.entries(w()).reverse()) as Work;
    expect(netChanges([row(1, w(), off), row(2, off, back)])).toEqual([]);
  });
  it("starts from what the person last saw", () => {
    const [c] = netChanges([row(1, w(), off), row(2, off, w({ shift_template_id: "e" }))], 1);
    expect(c.before).toEqual(off);
    expect(netChanges([row(1, w(), off)], 1)).toEqual([]);
  });
  it("leaves out the viewer's own changes and keeps note-only ones", () => {
    expect(netChanges([row(1, w(), off)], 0, "lead")).toEqual([]);
    expect(netChanges([row(1, w(), w(), { note_changed: true })])).toHaveLength(1);
  });
});

describe("wording", () => {
  it("shows the old hours, or what else changed", () => {
    const [a] = netChanges([row(1, w(), w({ shift_template_id: "e" }))]);
    expect(wasText(a, maps)).toBe("Was 8 AM–5 PM");
    const [b] = netChanges([row(1, w(), w({ key_id: "k", location: "onsite" }), { note_changed: true })]);
    expect(wasText(b, maps)).toBe("Key, note changed");
    const [c] = netChanges([row(1, null, w({ location: "remote" }))]);
    expect(wasText(c, maps)).toBe("Was Nothing planned");
    expect(workText(c.after, maps)).toBe("8 AM–5 PM (WFH)");
  });
});
