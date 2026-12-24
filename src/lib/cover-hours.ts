// "Keep at least N people free every hour": which hours a team covers, which of them are thin,
// and which mixes of shifts cover a day best. Smart assign, the staffing screens and the schedule all use this.
import type { Assignment, Segment, ShiftTemplate } from "./types";
import { hourCoverage, type HourShift, type HourTask } from "./hour-coverage";
import type { TeamRule } from "./fixed-off";
import { fmtTime, toMin } from "./time";

export type ThinHour = { hour: number; free: number };

/** People a team keeps free every hour on a weekday (0 = Sunday). null = it only uses shift minimums. */
export function minFreeOn(rules: TeamRule[], team: string, weekday: number): number | null {
  const r = rules.find((x) => x.team_id === team);
  if (r?.min_free == null) return null;
  return weekday === 0 || weekday === 6 ? r.min_free_weekend ?? r.min_free : r.min_free;
}
type ShiftTimes = Pick<ShiftTemplate, "segments" | "break_minutes" | "break_from" | "break_until">;

export const templateShift = (t: ShiftTimes, people: number): HourShift =>
  ({ segments: t.segments, break_minutes: t.break_minutes, break_from: t.break_from, break_until: t.break_until, people });

/** One person's cell as the hours they really work: changed times, half days and overtime included. */
export function cellShift(a: Assignment | undefined, templates: Map<string, ShiftTemplate>): HourShift | null {
  if (a?.kind !== "shift") return null;
  const t = a.shift_template_id ? templates.get(a.shift_template_id) : undefined;
  const own = a.segments?.length ? a.segments : t?.segments ?? [];
  const apart = (x: Segment) => own.every((s) => toMin(x.end) <= toMin(s.start) || toMin(x.start) >= toMin(s.end));
  const segments = [...own, ...(a.overtime_segments ?? []).filter(apart)];
  if (!segments.length) return null;
  return templateShift({ segments, break_minutes: t?.break_minutes ?? 0, break_from: t?.break_from, break_until: t?.break_until }, 1);
}

/** The hours a team's shifts can cover. */
export const teamHours = (tpls: Pick<ShiftTemplate, "segments">[]): number[] =>
  hourCoverage(tpls.map((t) => ({ segments: t.segments, break_minutes: 0, people: 1 })), []).filter((c) => c.free > 0).map((c) => c.hour);

export function thinHours(shifts: HourShift[], tasks: HourTask[], hours: number[], minFree: number): ThinHour[] {
  const free = new Map(hourCoverage(shifts, tasks).map((c) => [c.hour, c.free]));
  return hours.map((hour) => ({ hour, free: free.get(hour) ?? 0 })).filter((x) => x.free < minFree);
}

/** "5:00 PM – 7:00 PM (1 free)": hours in a row with the same number read as one. */
export function thinText(thin: ThinHour[]): string {
  const runs: { from: number; to: number; free: number }[] = [];
  for (const { hour, free } of thin) {
    const r = runs[runs.length - 1];
    if (r && r.to === hour && r.free === free) r.to++; else runs.push({ from: hour, to: hour + 1, free });
  }
  const clock = (h: number) => fmtTime(`${String(h % 24).padStart(2, "0")}:00`);
  return runs.map((r) => `${clock(r.from)} – ${clock(r.to)} (${r.free || "nobody"} free)`).join(", ");
}

/** A shift to choose from. `lack` = people still under its minimum; `room` = how many more its maximum allows. */
export type MixShift = { shift: ShiftTimes; lack: number; room: number };
type Day = { shifts: MixShift[]; fixed?: HourShift[]; tasks: HourTask[]; hours: number[]; minFree: number; /** The hours win over the minimums. */ hoursFirst?: boolean };

const MAX_MIXES = 4000;
/** How many ways `n` people can be spread over `k` shifts. */
const ways = (n: number, k: number) => { let w = 1; for (let i = 1; i < k; i++) w = (w * (n + i)) / i; return w; };

/**
 * The best ways to spread `n` more people over the shifts, as people per shift. In this order: no shift over its
 * maximum, the shift minimums, then as few thin hours as possible (nobody free counts more than one). Numbers someone
 * typed for a shift win; the hours decide where everyone else goes. `hoursFirst` swaps those two.
 * All of them are returned, so preferences can choose. A mix with fewer than `n` people leaves the rest free to go anywhere.
 */
export function bestMixes(day: Day, n: number): { mixes: number[][]; covered: boolean } {
  const { shifts, fixed = [], tasks, hours, minFree, hoursFirst } = day;
  if (!shifts.length) return { mixes: [], covered: false };
  const cost = (v: number[]) => {
    const over = v.reduce((s, x, k) => s + Math.max(0, x - shifts[k].room), 0);
    const lack = v.reduce((s, x, k) => s + Math.max(0, shifts[k].lack - x), 0);
    const thin = thinHours([...fixed, ...v.map((x, k) => templateShift(shifts[k].shift, x))], tasks, hours, minFree)
      .reduce((s, h) => s + (minFree - h.free) ** 2, 0);
    return over * 1e12 + (hoursFirst ? thin * 1e6 + lack : lack * 1e6 + thin);
  };
  // A big team has too many mixes to try them all: spread as many as we can, then add the others one by one.
  let size = n;
  while (size > 1 && ways(size, shifts.length) > MAX_MIXES) size--;
  let low = Infinity, mixes: number[][] = [];
  const spread = (left: number, v: number[]) => {
    if (v.length === shifts.length - 1) {
      const mix = [...v, left], c = cost(mix);
      if (c < low) { low = c; mixes = [mix]; } else if (c === low) mixes.push(mix);
      return;
    }
    for (let x = 0; x <= left; x++) spread(left - x, [...v, x]);
  };
  spread(size, []);
  for (let more = n - size; more > 0 && low > 0; more--) {
    let next: number[][] = [], best = Infinity;
    for (const m of mixes.slice(0, 50)) for (let k = 0; k < shifts.length; k++) {
      const v = m.map((x, j) => (j === k ? x + 1 : x)), c = cost(v);
      if (c < best) { best = c; next = [v]; } else if (c === best) next.push(v);
    }
    low = best;
    mixes = [...new Map(next.map((v) => [v.join(), v])).values()];
  }
  return { mixes, covered: low === 0 };
}

/** The fewest people who cover every hour and every shift minimum. The whole team when even that isn't enough. */
export function peopleNeeded(day: Omit<Day, "fixed">, headcount: number): number {
  // Most days of a week ask for the same thing, and screens ask again on every change: work each one out once.
  const key = JSON.stringify([day.shifts.map((s) => [templateShift(s.shift, 1), s.lack, `${s.room}`]), day.tasks, day.hours, day.minFree, headcount]);
  const known = needs.get(key);
  if (known != null) return known;
  let n = 0;
  while (n < headcount && !bestMixes(day, n).covered) n++;
  if (needs.size > 500) needs.clear();
  needs.set(key, n);
  return n;
}
const needs = new Map<string, number>();

/** A split shift is only for whoever asks for it, or where it has a minimum. */
export const isSplit = (t: Pick<ShiftTemplate, "segments">) => t.segments.length > 1;

/** A team's shifts under its minimums and maximums, before anyone is placed. */
export const mixShifts = (tpls: ShiftTemplate[], rule: (tpl: string) => { min: number | null; max: number | null }, splitAsked = true): MixShift[] =>
  tpls.map((t) => ({ t, r: rule(t.id) })).filter(({ t, r }) => !splitAsked || !isSplit(t) || (r.min ?? 0) > 0)
    .map(({ t, r }) => ({ shift: t, lack: r.min ?? 0, room: r.max ?? Infinity }));
