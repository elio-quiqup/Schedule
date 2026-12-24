// What a week of staffing minimums adds up to, next to the people a team really has.
// Days run Mon..Sun (index 0 = Monday), like the schedule.
export type WeekLoad = {
  /** `canBeOff` is negative when the day needs more people than there are. */
  days: { needed: number; available: number; canBeOff: number }[];
  /** Shifts the minimums ask for over the week, and shifts the team can work after days off and leave. */
  needed: number; capacity: number;
  warnings: { level: "bad" | "warn"; text: string }[];
};

const DAY = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];
const WEEKEND = [5, 6];
const people = (n: number) => `${n} ${n === 1 ? "person" : "people"}`;
const list = (xs: string[]) => (xs.length < 2 ? xs.join("") : `${xs.slice(0, -1).join(", ")} and ${xs[xs.length - 1]}`);

export function weekLoad({ headcount, needed, away = [0, 0, 0, 0, 0, 0, 0], maxOff = [], daysOff }: {
  headcount: number; needed: number[];
  /** People on leave or sick, per day. */ away?: number[];
  /** Most people allowed off, per day. */ maxOff?: (number | null)[];
  /** Days off the team gets in total this week. */ daysOff: number;
}): WeekLoad {
  const days = needed.map((n, i) => {
    const available = headcount - away[i];
    // Max off counts people on leave too, the same way Smart assign does.
    const limit = maxOff[i] == null ? Infinity : Math.max(0, maxOff[i]! - away[i]);
    return { needed: n, available, canBeOff: Math.min(available - n, limit) };
  });
  const total = needed.reduce((a, b) => a + b, 0);
  const capacity = Math.max(0, days.reduce((s, d) => s + d.available, 0) - daysOff);
  const warnings: WeekLoad["warnings"] = [];
  if (total > 0) {
    const over = days.map((d, i) => ({ ...d, i })).filter((d) => d.needed > d.available);
    if (over.length) warnings.push({ level: "bad", text: `More people needed than you have: ${list(over.map((d) => `${DAY[d.i]} (${d.needed} needed, ${d.available} available)`))}.` });
    if (total > capacity) warnings.push({ level: "bad", text: `The week needs ${total} shifts, but after days off and leave the team can work ${capacity}. ${total - capacity} will stay empty.` });
    const lowest = Math.min(...needed.slice(0, 5));
    const quiet = DAY.slice(0, 5).filter((_, i) => needed[i] === lowest);
    const heavy = WEEKEND.filter((i) => needed[i] > lowest);
    if (heavy.length) warnings.push({
      level: "warn",
      text: `${list(heavy.map((i) => `${DAY[i]} needs ${people(needed[i])}`))}, more than ${list(quiet)} (${lowest}). Days off go to the days that need the fewest people, so check this if your weekends are quieter.`,
    });
  }
  return { days, needed: total, capacity, warnings };
}
