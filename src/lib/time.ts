import { addDays, format, parseISO, startOfWeek } from "date-fns";
import type { Segment } from "./types";

export const iso = (d: Date) => format(d, "yyyy-MM-dd");
export const weekStartOf = (d: Date) => startOfWeek(d, { weekStartsOn: 1 });
export const weekDays = (start: string) => Array.from({ length: 7 }, (_, i) => iso(addDays(parseISO(start), i)));
export const weekdayIndex = (isoDate: string) => parseISO(isoDate).getDay(); // 0 = Sunday

export function fmtTime(t: string) {
  const [h, m] = t.split(":").map(Number);
  const ap = h >= 12 && h < 24 ? "PM" : "AM";
  const hh = h % 12 === 0 ? 12 : h % 12;
  return m ? `${hh}:${String(m).padStart(2, "0")} ${ap}` : `${hh} ${ap}`;
}
export const fmtSeg = (s: Segment) => `${fmtTime(s.start)}–${fmtTime(s.end)}`;
export const toMin = (t: string) => { const [h, m] = t.split(":").map(Number); return h * 60 + m; };
export function segMinutes(s: Segment) { let d = toMin(s.end) - toMin(s.start); if (d <= 0) d += 1440; return d; }
export const hours = (min: number) => (min % 60 === 0 ? `${min / 60}h` : `${(min / 60).toFixed(1)}h`);
