import { describe, expect, it } from "vitest";
import { hourCoverage, offChatTasks, type HourShift, type HourTask } from "./hour-coverage";
import type { TaskTemplate } from "./tasks";

const shift = (start: string, end: string, people: number, break_minutes = 60): HourShift => ({ segments: [{ start, end }], break_minutes, people });
const six = (n: number) => shift("06:00", "15:00", n), seven = (n: number) => shift("07:00", "16:00", n);
const eight = (n: number) => shift("08:00", "17:00", n), ten = (n: number) => shift("10:00", "19:00", n);
const RTO: HourTask[] = [
  { title: "RTO 1", minutes: 105, start: 600 }, { title: "RTO 2", minutes: 45, start: 720 },
  { title: "RTO 3", minutes: 15, start: 840 }, { title: "RTO 4", minutes: 15, start: 900 },
];
const row = (cells: ReturnType<typeof hourCoverage>, k: "free" | "onShift") => cells.map((c) => c[k]);

describe("people free per hour", () => {
  it("counts who is on shift, 6 AM to 7 PM", () => {
    const c = hourCoverage([six(3), eight(1), ten(2)], []);
    expect(c.map((x) => x.hour)).toEqual([6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18]);
    expect(row(c, "onShift")).toEqual([3, 3, 4, 4, 6, 6, 6, 6, 6, 3, 3, 2, 2]);
  });
  it("moving one opener to 7 AM only helps 3-4 PM", () => {
    const now = row(hourCoverage([six(3), eight(1), ten(2)], []), "onShift");
    const moved = row(hourCoverage([six(2), seven(1), eight(1), ten(2)], []), "onShift");
    expect(moved.map((n, i) => n - now[i])).toEqual([-1, 0, 0, 0, 0, 0, 0, 0, 0, 1, 0, 0, 0]);
  });
  it("takes a task out of the hours from its start time", () => {
    const c = hourCoverage([shift("06:00", "15:00", 3, 0)], RTO.slice(0, 1)); // 10:00 to 11:45
    expect(row(c, "free")).toEqual([3, 3, 3, 3, 2, 2, 3, 3, 3]);
    expect(c[4].tasks).toEqual(["RTO 1"]);
  });
  it("puts every break where most people are free, never at the start or end of a shift", () => {
    const c = hourCoverage([six(3), eight(1), ten(2)], RTO);
    expect([c[0].free, c[1].free, c.slice(-1)[0].free]).toEqual([3, 3, 2]);
    // The last round starts at 3 PM, just as the three openers leave.
    expect([c[9].hour, c[9].onShift, c[9].free]).toEqual([15, 3, 2]);
    expect(Math.min(...row(c, "free"))).toBe(2);
  });
  it("no hour in the middle of the day is thinner than it has to be", () => {
    const c = hourCoverage([six(3), eight(1), ten(2)], [...RTO, { title: "OSC", minutes: 30, start: 810 }]);
    expect(Math.min(...c.filter((x) => x.hour >= 10 && x.hour < 15).map((x) => x.free))).toBe(4);
  });
  it("everyone gets their full break", () => {
    const c = hourCoverage([shift("08:00", "17:00", 1)], []);
    expect(row(c, "free")).toEqual([1, 1, 0, 1, 1, 1, 1, 1, 1]);
  });
  it("a split shift is empty in its gap and has its break while on shift, and a night shift runs past midnight", () => {
    const split: HourShift = { segments: [{ start: "06:00", end: "13:00" }, { start: "17:00", end: "19:00" }], break_minutes: 60, people: 1 };
    expect(row(hourCoverage([split], []), "free")).toEqual([1, 1, 0, 1, 1, 1, 1, 0, 0, 0, 0, 1, 1]);
    expect(hourCoverage([shift("22:00", "02:00", 1, 0)], []).map((x) => x.hour)).toEqual([22, 23, 24, 25]);
  });
  it("is empty when nobody is needed", () => expect(hourCoverage([six(0)], RTO)).toEqual([]));
});

describe("tasks that take someone off chats and calls", () => {
  const t = (p: Partial<TaskTemplate>) => ({ title: "x", team_id: "cs", offline: true, archived: false, est_minutes: 30, due_time: "10:00:00",
    repeat_weekdays: [1], repeat_person_ids: [], repeat_from: null, repeat_until: null, start_time: null, ...p }) as TaskTemplate;
  it("keeps this team's repeating ones, and names those without an estimate", () => {
    const r = offChatTasks([t({}), t({ title: "chat", offline: false }), t({ title: "other", team_id: "em" }), t({ title: "old", archived: true }),
      t({ title: "OSC", est_minutes: null }), t({ title: "sunday", repeat_weekdays: [0] }), t({ title: "any", due_time: null }), t({ title: "rto", start_time: "10:00:00", due_time: null }), t({ title: "both", start_time: "09:00:00", est_minutes: null }), t({ title: "over", repeat_until: "2026-12-20" })], "cs", 1, "2026-12-28");
    expect(r.timed).toEqual([{ title: "x", minutes: 30, start: 570 }, { title: "any", minutes: 30, start: null }, { title: "rto", minutes: 30, start: 600 }, { title: "both", minutes: 60, start: 540 }]);
    expect(r.noEstimate).toEqual(["OSC"]);
  });
});

describe("booked breaks", () => {
  const shift = { segments: [{ start: "09:00", end: "18:00" }], break_minutes: 60, people: 2 };
  const away = (c: ReturnType<typeof hourCoverage>, h: number) => c.find((x) => x.hour === h)!.onBreak;
  it("stay where they were booked, and nobody goes on break in the last two hours", () => {
    const both = hourCoverage([{ ...shift, booked: [[{ start: 720, minutes: 60 }], [{ start: 720, minutes: 60 }]] }], []);
    expect([away(both, 12), both.reduce((n, c) => n + c.onBreak, 0)]).toEqual([2, 2]);
    const guessed = hourCoverage([shift], []);
    expect([away(guessed, 16), away(guessed, 17)]).toEqual([0, 0]);
  });
  it("use the shift's own allowed times for the rest", () => {
    const c = hourCoverage([{ ...shift, people: 1, break_from: "13:00", break_until: "14:00" }], []);
    expect(c.filter((x) => x.onBreak).map((x) => x.hour)).toEqual([13]);
  });
});
