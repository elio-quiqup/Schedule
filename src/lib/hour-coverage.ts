// How many people are really free each hour: on shift, minus tasks that take someone
// off chats and calls, minus breaks. Worked out in half-hour steps; an hour shows its thinnest half.
//
// Nobody books breaks yet, so they go where the most people are free. That makes this the best case:
// an hour that is thin here is thin however well breaks are planned.
import type { Segment } from "./types";
import type { TaskTemplate } from "./tasks";
import { toMin } from "./time";

const STEP = 30;
/** No break in the first two hours of a shift or the last one. */
const BREAK_FROM = 120, BREAK_UNTIL = 60;

export type HourShift = { segments: Segment[]; break_minutes: number; people: number };
/** `end` = the minute of the day it must be done by; null = any time. */
export type HourTask = { title: string; minutes: number; end: number | null };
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
    if (t.end == null) continue;
    for (const x of slots) if (x.at < t.end && x.at + STEP > t.end - t.minutes) x.tasks.push(t.title);
  }
  for (const t of tasks) {
    if (t.end != null) continue;
    for (let left = t.minutes; left > 0; left -= STEP) best(slots.filter((x) => !x.tasks.includes(t.title)))?.tasks.push(t.title);
  }
  working.forEach((s, i) => {
    if (spans[i].length > 1) return; // a split shift has its break in the gap
    const [a, b] = spans[i][0];
    const window = slots.filter((x) => x.at >= a + BREAK_FROM && x.at + STEP <= b - BREAK_UNTIL);
    for (let p = 0; p < s.people; p++) {
      const mine = new Set<number>();
      for (let left = s.break_minutes; left > 0; left -= STEP) {
        const x = best(window.filter((w) => !mine.has(w.at)));
        if (!x) break;
        mine.add(x.at); x.breaks++;
      }
    }
  });

  return Array.from({ length: slots.length / 2 }, (_, i) => {
    const pair = [slots[2 * i], slots[2 * i + 1]];
    const x = free(pair[1]) < free(pair[0]) ? pair[1] : pair[0];
    return { hour: (x.at - (x.at % 60)) / 60, onShift: x.on, free: Math.max(0, free(x)), onBreak: x.breaks, tasks: [...x.tasks] };
  });
}

/** A team's repeating tasks that take someone off chats and calls on one weekday (0 = Sunday). */
export function offChatTasks(templates: TaskTemplate[], team: string, weekday: number, date?: string): { timed: HourTask[]; noEstimate: string[] } {
  const timed: HourTask[] = [], noEstimate: string[] = [];
  for (const t of templates) {
    if (t.archived || !t.offline || t.team_id !== team || !t.repeat_weekdays.includes(weekday)) continue;
    if (date && ((t.repeat_from && date < t.repeat_from) || (t.repeat_until && date > t.repeat_until))) continue;
    if (!t.est_minutes) { noEstimate.push(t.title); continue; }
    const end = t.due_time ? toMin(t.due_time) : null;
    // Each person it repeats for gets their own copy.
    for (let i = 0; i < Math.max(1, t.repeat_person_ids.length); i++) timed.push({ title: t.title, minutes: t.est_minutes, end });
  }
  return { timed, noEstimate };
}
