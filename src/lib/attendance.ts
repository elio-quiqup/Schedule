// Attendance: types and the rules that turn clock times into statuses and flags.
// Times are ISO strings from the server; "now" is passed in so views can tick.

export type AttSettings = {
  workspace_id: string;
  late_grace_min: number;
  early_leave_grace_min: number;
  clock_in_early_min: number;
  missed_out_after_min: number;
  break_grace_min: number;
  allow_unscheduled: boolean;
  correction_window_days: number;
  /** Minutes after checking out during which it can be undone. */
  undo_checkout_min: number;
};
export const DEFAULT_ATT_SETTINGS = (workspace_id: string): AttSettings => ({
  workspace_id, late_grace_min: 5, early_leave_grace_min: 5, clock_in_early_min: 120,
  missed_out_after_min: 240, break_grace_min: 5, allow_unscheduled: true, correction_window_days: 7,
  undo_checkout_min: 10,
});

/** The scheduled shift snapshot (from the published schedule). */
export type AttShift = {
  start: string; end: string; break_minutes: number; location: "onsite" | "remote";
  template_id: string | null; segments: { start: string; end: string }[];
};
export type AttDay = {
  id: string; workspace_id: string; person_id: string; date: string;
  clock_in: string | null; clock_out: string | null; shift: AttShift | null;
};
export type SegKind = "break" | "meeting";
/** A pause in the day: a break (unpaid, has an allowance) or a meeting (counts as work). */
export type AttBreak = { id: string; day_id: string; started_at: string; ended_at: string | null; kind?: SegKind };
export type WantSeg = { start: string; end: string | null; kind?: SegKind };
export const isMeeting = (b: { kind?: SegKind }) => b.kind === "meeting";
export type AttToday = {
  now: string; date: string; timezone: string; shift: AttShift | null; day: AttDay | null;
  open_break: AttBreak | null; breaks?: AttBreak[]; break_used_min: number; meeting_used_min?: number; settings: AttSettings | null;
};

/** A correction: the whole day as the person wants it. */
export type AttCorrection = {
  id: string; workspace_id: string; person_id: string; date: string;
  want_clock_in: string | null; want_clock_out: string | null; want_breaks: WantSeg[];
  reason: string; status: "pending" | "approved" | "rejected" | "cancelled";
  created_at: string; decided_by: string | null; decided_at: string | null; decision_note: string | null;
};

export type AttState = "upcoming" | "not_in" | "working" | "on_break" | "in_meeting" | "done" | "absent" | "off" | "optional";
export const STATE_LABEL: Record<AttState, string> = {
  upcoming: "Not started", not_in: "Not checked in", working: "Checked in", on_break: "On break", in_meeting: "In a meeting",
  done: "Checked out", absent: "No-show", off: "Not scheduled", optional: "Optional",
};
export const STATE_TONE: Record<AttState, string> = {
  upcoming: "bg-surface-3 text-text-2", not_in: "bg-warn/15 text-warn", working: "bg-ok/15 text-ok",
  on_break: "bg-accent/15 text-accent", in_meeting: "bg-sky-500/15 text-sky-500", done: "bg-surface-3 text-text-2", absent: "bg-bad/15 text-bad", off: "bg-surface-2 text-text-3",
  optional: "bg-surface-2 text-text-3",
};

export type FlagKind = "late" | "early" | "missed_out" | "break_over" | "unscheduled" | "absent";
export type Flag = { kind: FlagKind; text: string; minutes?: number };
export const FLAG_LABEL: Record<FlagKind, string> = {
  late: "Late", early: "Left early", missed_out: "Missed check-out", break_over: "Long break",
  unscheduled: "Not on schedule", absent: "No-show",
};

const MIN = 60_000;
const t = (s: string) => new Date(s).getTime();
export const minsBetween = (a: number, b: number) => Math.round((b - a) / MIN);

function segMinutes(breaks: AttBreak[], now: number, meeting: boolean): number {
  return breaks.filter((b) => isMeeting(b) === meeting)
    .reduce((n, b) => n + Math.max(0, (b.ended_at ? t(b.ended_at) : now) - t(b.started_at)) / MIN, 0);
}
/** Break minutes (meetings don't count: they're work). */
export function breakMinutes(breaks: AttBreak[], now: number): number { return segMinutes(breaks, now, false); }
export function meetingMinutes(breaks: AttBreak[], now: number): number { return segMinutes(breaks, now, true); }

/** Minutes worked = time checked in minus breaks (meetings stay in). */
export function workedMinutes(day: AttDay | null, breaks: AttBreak[], now: number): number {
  if (!day?.clock_in) return 0;
  const end = day.clock_out ? t(day.clock_out) : now;
  return Math.max(0, Math.round((end - t(day.clock_in)) / MIN - breakMinutes(breaks, now)));
}

export function scheduledMinutes(shift: AttShift | null): number {
  if (!shift) return 0;
  return Math.max(0, minsBetween(t(shift.start), t(shift.end)) - (shift.break_minutes ?? 0));
}

/** Where someone is right now, and what needs attention, given the rules.
 *  exempt: their role doesn't have to check in, so nothing is flagged. */
export function evaluate(
  shift: AttShift | null, day: AttDay | null, breaks: AttBreak[], s: AttSettings, nowMs: number, exempt = false,
): { state: AttState; flags: Flag[]; worked: number; breakUsed: number; meetingUsed: number } {
  const flags: Flag[] = [];
  const breakUsed = Math.round(breakMinutes(breaks, nowMs));
  const worked = workedMinutes(day, breaks, nowMs);
  const meetingUsed = Math.round(meetingMinutes(breaks, nowMs));
  const open = breaks.find((b) => !b.ended_at);

  let state: AttState;
  if (day?.clock_in && !day.clock_out) state = open ? (isMeeting(open) ? "in_meeting" : "on_break") : "working";
  else if (day?.clock_in && day.clock_out) state = "done";
  else if (exempt) state = "optional";
  else if (!shift) state = "off";
  else if (nowMs < t(shift.start) + s.late_grace_min * MIN) state = "upcoming";
  else if (nowMs < t(shift.end)) state = "not_in";
  else state = "absent";

  if (shift && day?.clock_in) {
    const late = minsBetween(t(shift.start), t(day.clock_in));
    if (late > s.late_grace_min) flags.push({ kind: "late", minutes: late, text: `Late ${fmtMins(late)}` });
    if (day.clock_out) {
      const early = minsBetween(t(day.clock_out), t(shift.end));
      if (early > s.early_leave_grace_min) flags.push({ kind: "early", minutes: early, text: `Left ${fmtMins(early)} early` });
    } else if (nowMs > t(shift.end) + s.missed_out_after_min * MIN) {
      flags.push({ kind: "missed_out", text: "Missed check-out" });
    }
    const over = breakUsed - (shift.break_minutes ?? 0);
    if (over > s.break_grace_min) flags.push({ kind: "break_over", minutes: over, text: `Break ${fmtMins(over)} over` });
  }
  if (!shift && day?.clock_in) flags.push({ kind: "unscheduled", text: "Not on the schedule" });
  if (state === "absent") flags.push({ kind: "absent", text: "No-show" });
  return { state, flags: exempt ? [] : flags, worked, breakUsed, meetingUsed };
}

/** "10:00 AM–10:15 AM, Meeting 2:00 PM–2:30 PM" for history and requests. */
export function segList(bs: WantSeg[], fmt: (iso: string | null) => string): string {
  return bs.map((b) => `${isMeeting(b) ? "Meeting " : ""}${fmt(b.start)}–${fmt(b.end)}`).join(", ") || "None";
}

export function fmtMins(m: number): string {
  const a = Math.abs(Math.round(m));
  if (a < 60) return `${a}m`;
  const h = Math.floor(a / 60), r = a % 60;
  return r ? `${h}h ${r}m` : `${h}h`;
}
/** Clock time like "7:05 AM" in the workspace's time zone. */
export function fmtClock(iso: string | null | undefined, tz: string): string {
  if (!iso) return "–";
  return new Intl.DateTimeFormat("en-US", { hour: "numeric", minute: "2-digit", hour12: true, timeZone: tz }).format(new Date(iso));
}
/** Today's date (yyyy-mm-dd) in a time zone. */
export function todayIn(tz: string, d = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" }).format(d);
}

/** "07:05" (24h, for time inputs) in a time zone. */
export function hhmmIn(iso: string | null | undefined, tz: string): string {
  if (!iso) return "";
  return new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit", hourCycle: "h23", timeZone: tz }).format(new Date(iso));
}
function tzOffsetMs(ms: number, tz: string): number {
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-US", {
    timeZone: tz, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit",
  }).formatToParts(new Date(ms)).map((x) => [x.type, x.value]));
  return Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute, +p.second) - Math.floor(ms / 1000) * 1000;
}
/** The ISO instant for a wall-clock time on a date in a time zone (plus whole days). */
export function zonedIso(date: string, hhmm: string, tz: string, plusDays = 0): string {
  const [y, m, d] = date.split("-").map(Number);
  const [h, mi] = hhmm.split(":").map(Number);
  const guess = Date.UTC(y, m - 1, d + plusDays, h, mi);
  let ms = guess - tzOffsetMs(guess, tz);
  ms = guess - tzOffsetMs(ms, tz);
  return new Date(ms).toISOString();
}
