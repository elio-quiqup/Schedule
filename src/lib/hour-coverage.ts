// How many people are really free each hour: on shift, minus tasks that take someone
// off chats and calls, minus breaks. Worked out in half-hour steps; an hour shows its thinnest half.
//
// Booked breaks count when they are. The rest go where the most people are free, inside the times the shift
// allows. That makes this the best case: an hour that is thin here is thin however well breaks are planned.
import type { Segment } from "./types";
import type { TaskTemplate } from "./tasks";
import { toMin } from "./time";

const STEP = 30;
/** Unless the shift says otherwise, no break in its first or last two hours. The same rule as booking one. */
const BREAK_FROM = 120, BREAK_UNTIL = 120;

export type HourShift = {
  segments: Segment[]; break_minutes: number; people: number;
  break_from?: string | null; break_until?: string | null;
  /** Breaks already booked, one list per person: the minute of the day each starts, and how long it is. */
  booked?: { start: number; minutes: number }[][];
};
/** `start` = the minute of the day it starts; null = any time. */
export type HourTask = { title: string; minutes: number; start: number | null };
export type HourCell = { hour: number; onShift: number; free: number; onBreak: number; tasks: string[] };

export function hourCoverage(shifts: HourShift[], tasks: HourTask[]): HourCell[] {
  const working = shifts.filter((s) => s.people > 0 && s.segments.length);
  if (!working.length) return [];
  const spans = working.map((s) => s.segments.map((g) => {
    const a = toMin(g.start), b = toMin(g.end);
    return [a, b <= a ? b + 1440 : b] as const;
  }));
  const first = Math.floor(Math.min(...spans.flat().map((x) => x[0])) / 60) * 60;
  const last = Math.ceil(Math.max(...spans.flat().map((x) => x[1])) / 60) * 60;
  const slots = Array.from({ length: (last - first) / STEP }, (_, i) => ({ at: first + i * STEP, on: 0, breaks: 0, tasks: [] as string[] }));
  const free = (s: (typeof slots)[number]) => s.on - s.breaks - s.tasks.length;
  /** The slot with the most people free, the earliest one on a tie. */
  const best = (xs: typeof slots) => xs.reduce<(typeof slots)[number] | null>((b, s) => (!b || free(s) > free(b) ? s : b), null);

  working.forEach((s, i) => {
    for (const [a, b] of spans[i]) for (const x of slots) if (x.at < b && x.at + STEP > a) x.on += s.people;
  });
  // Fixed times first, then what can move: tasks for any time of the day, then breaks.
  for (const t of tasks) {
    if (t.start == null) continue;
    for (const x of slots) if (x.at < t.start + t.minutes && x.at + STEP > t.start) x.tasks.push(t.title);
  }
  for (const t of tasks) {
    if (t.start != null) continue;
    for (let left = t.minutes; left > 0; left -= STEP) best(slots.filter((x) => !x.tasks.includes(t.title)))?.tasks.push(t.title);
  }
  const breaks: { window: typeof slots; mine: Set<number> }[] = [];
  working.forEach((s, i) => {
    const a = Math.min(...spans[i].map((x) => x[0])), b = Math.max(...spans[i].map((x) => x[1]));
    const clock = (t: string) => { const m = toMin(t); return m < a ? m + 1440 : m; }; // after midnight on a night shift
    const from0 = s.break_from ? clock(s.break_from) : a + BREAK_FROM, until = s.break_until ? clock(s.break_until) : b - BREAK_UNTIL;
    const window = slots.filter((x) => x.at >= from0 && x.at + STEP <= until
      && spans[i].some(([from, to]) => x.at >= from && x.at + STEP <= to)); // on shift, not in the gap of a split one
    for (let p = 0; p < s.people; p++) {
      const mine = new Set<number>();
      const fixed = slots.filter((x) => s.booked?.[p]?.some((k) => x.at < k.start + k.minutes && x.at + STEP > k.start));
      for (const x of fixed) x.breaks++; // stays where it was booked
      for (let left = s.break_minutes - fixed.length * STEP; left > 0; left -= STEP) {
        const x = best(window.filter((w) => !mine.has(w.at) && !fixed.includes(w)));
        if (!x) break;
        mine.add(x.at); x.breaks++;
      }
      breaks.push({ window: window.filter((w) => !fixed.includes(w)), mine });
    }
  });

  // Later shifts were placed after earlier ones, so move breaks to better slots until none is left.
  // Every move evens the slots out, so this always ends.
  for (let moved = true; moved;) {
    moved = false;
    for (const { window, mine } of breaks) for (const at of [...mine]) {
      const from = slots.find((x) => x.at === at)!, to = best(window.filter((w) => !mine.has(w.at)));
      if (!to || free(to) <= free(from) + 1) continue;
      mine.delete(at); from.breaks--; mine.add(to.at); to.breaks++; moved = true;
    }
  }

  return Array.from({ length: slots.length / 2 }, (_, i) => {
    const pair = [slots[2 * i], slots[2 * i + 1]];
    const x = free(pair[1]) < free(pair[0]) ? pair[1] : pair[0];
    return { hour: (x.at - (x.at % 60)) / 60, onShift: x.on, free: Math.max(0, free(x)), onBreak: x.breaks, tasks: [...x.tasks] };
  });
}

/** A team's repeating tasks that take someone off chats and calls on one weekday (0 = Sunday). */
export function offChatTasks(templates: TaskTemplate[], team: string, weekday: number, date?: string): { timed: HourTask[]; noEstimate: string[]; wholeTeam: string[] } {
  const timed: HourTask[] = [], noEstimate: string[] = [], wholeTeam: string[] = [];
  for (const t of templates) {
    if (t.archived || !t.offline || t.team_id !== team || !t.repeat_weekdays.includes(weekday)) continue;
    if (date && ((t.repeat_from && date < t.repeat_from) || (t.repeat_until && date > t.repeat_until))) continue;
    // Everyone does their own part when they can, so it belongs to no hour.
    if (t.team_wide) { wholeTeam.push(t.title); continue; }
    const from = t.start_time ? toMin(t.start_time) : null, due = t.due_time ? toMin(t.due_time) : null;
    const minutes = t.est_minutes || (from != null && due != null ? due - from : 0);
    if (!minutes) { noEstimate.push(t.title); continue; }
    const start = from ?? (due != null ? due - minutes : null); // only a deadline: just before it
    // Each person it repeats for gets their own copy.
    for (let i = 0; i < Math.max(1, t.repeat_person_ids.length); i++) timed.push({ title: t.title, minutes, start });
  }
  return { timed, noEstimate, wholeTeam };
}
