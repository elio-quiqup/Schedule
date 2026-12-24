import { describe, expect, it } from "vitest";
import { breakClashes, breakMinute, minutesLeft, nextBreak, startOptions, type BreakBooking, type BreakDay } from "./breaks";
import type { Task } from "./tasks";

const at = (h: number, m = 0) => new Date(Date.UTC(2026, 11, 28, h, m)).toISOString();
const book = (id: string, start: string, minutes: 30 | 60, person_id = "me") => ({ id, person_id, starts_at: start, minutes, date: "2026-12-28" }) as BreakBooking;
const day = (p: Partial<BreakDay> = {}): BreakDay => ({
  date: "2026-12-28", now: at(6), shift_start: at(6), allowance: 60, max: 2, mine: [],
  slots: [at(8), at(8, 30), at(9), at(9, 30)].map((x) => ({ at: x, people: [] })), ...p,
});
const states = (d: BreakDay, min: 30 | 60, now = at(7), moving?: string) => startOptions(d, min, Date.parse(now), moving).map((o) => o.state);

describe("booking a break", () => {
  it("offers every half hour, and an hour only where both halves fit", () => {
    expect(states(day(), 30)).toEqual(["free", "free", "free", "free"]);
    expect(startOptions(day(), 60, Date.parse(at(7))).map((o) => o.at)).toEqual([at(8), at(8, 30), at(9)]);
    const split = day({ slots: [at(8), at(14)].map((x) => ({ at: x, people: [] })) });
    expect(states(split, 60)).toEqual([]);
  });
  it("is full when either half has the most people allowed, and says who is away", () => {
    const d = day({ slots: [{ at: at(8), people: ["a"] }, { at: at(8, 30), people: ["a", "b"] }, { at: at(9), people: [] }] });
    expect(states(d, 60)).toEqual(["full", "full"]);
    expect(states(d, 30)).toEqual(["free", "full", "free"]);
    expect(startOptions(d, 60, 0)[0].people).toEqual(["a", "b"]);
  });
  it("closes times that have passed and your own booking, unless it is the one being moved", () => {
    const d = day({ mine: [book("1", at(9), 30)] });
    expect(states(d, 30, at(8, 10))).toEqual(["past", "free", "mine", "free"]);
    expect(states(d, 30, at(7), "1")).toEqual(["free", "free", "free", "free"]);
    expect([minutesLeft(d), minutesLeft(d, "1")]).toEqual([30, 60]);
  });
  it("warns about your own task only when it takes you off chats and falls in the break", () => {
    const t = (p: Partial<Task>) => ({ title: "RTO", assignee_id: "me", offline: true, status: "todo", start_at: at(12), est_minutes: 45, ...p }) as Task;
    const n = (p: Partial<Task>, start = at(12, 30)) => breakClashes([t(p)], "me", start, 30).length;
    expect([n({}), n({}, at(13)), n({ offline: false }), n({ status: "done" }), n({ assignee_id: "x" }), n({ start_at: null })]).toEqual([1, 0, 0, 0, 0, 0]);
  });
  it("shows the next booking until it is over, and counts past midnight on a night shift", () => {
    const l = [book("2", at(12), 30), book("1", at(9), 30), book("x", at(8), 30, "other")];
    expect(nextBreak(l, "me", Date.parse(at(9, 29)))?.id).toBe("1");
    expect(nextBreak(l, "me", Date.parse(at(9, 30)))?.id).toBe("2");
    expect(nextBreak(l, "me", Date.parse(at(13)))).toBeNull();
    expect([breakMinute(book("1", at(9), 30), "UTC", "06:00"), breakMinute(book("1", at(1), 30), "UTC", "22:00")]).toEqual([540, 1500]);
  });
});
