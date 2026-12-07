// Attendance reports: turn per-day rows into the daily list and per-person totals,
// using the same rules (evaluate) as the Team view. Shared by the page and the exports.
import {
  evaluate, fmtClock, scheduledMinutes, todayIn,
  type AttBreak, type AttCorrection, type AttDay, type AttSettings, type AttShift, type AttState, type FlagKind,
} from "./attendance";

export type ReportRow = {
  person_id: string; date: string; exempt: boolean; corrected: boolean;
  shift: AttShift | null; day: AttDay | null; breaks: AttBreak[];
};

/** One person, one day, worked out. */
export type DayRec = {
  date: string; person_id: string; exempt: boolean; corrected: boolean;
  shift: AttShift | null; day: AttDay | null;
  state: AttState; flags: FlagKind[];
  schedMin: number; workedMin: number; breakMin: number; meetingMin: number;
  lateMin: number; earlyMin: number; breakOverMin: number;
  missedOut: boolean; location: "onsite" | "remote" | null;
  /** Today, shift not over and not checked out: shown, but not in hour totals yet. */
  inProgress: boolean;
};

/** One person's totals for the period. */
export type PersonSum = {
  person_id: string;
  schedDays: number; workedDays: number; noShows: number;
  schedMin: number; workedMin: number;
  late: number; lateMin: number; early: number; earlyMin: number; longBreaks: number; missedOut: number; unscheduled: number;
  onsite: number; remote: number; fixedDays: number;
  asked: number; approved: number; rejected: number;
  onTimePct: number | null; // share of scheduled days worked that started on time
};

/** Days up to today only: future days aren't counted as missed or scheduled yet. */
export function buildDays(rows: ReportRow[], s: AttSettings, nowMs: number, today: string): DayRec[] {
  return rows.filter((r) => r.date <= today).map((r) => {
    const ev = evaluate(r.shift, r.day, r.breaks, s, nowMs, r.exempt);
    const f = (k: FlagKind) => ev.flags.find((x) => x.kind === k);
    // A past day still open has no real end: count no hours and flag it to be fixed.
    const open = !!r.day?.clock_in && !r.day.clock_out;
    const missedOut = open && (r.date < today || !!f("missed_out"));
    const flags = ev.flags.map((x) => x.kind);
    const inProgress = r.date === today && !r.day?.clock_out && !missedOut && (!r.shift || nowMs < new Date(r.shift.end).getTime());
    if (missedOut && !flags.includes("missed_out") && !r.exempt) flags.push("missed_out");
    return {
      date: r.date, person_id: r.person_id, exempt: r.exempt, corrected: r.corrected, shift: r.shift, day: r.day,
      state: ev.state, flags,
      schedMin: scheduledMinutes(r.shift),
      workedMin: missedOut ? 0 : ev.worked,
      breakMin: ev.breakUsed, meetingMin: ev.meetingUsed,
      lateMin: f("late")?.minutes ?? 0, earlyMin: f("early")?.minutes ?? 0, breakOverMin: f("break_over")?.minutes ?? 0,
      missedOut, location: r.shift?.location ?? null, inProgress,
    };
  });
}

export function summarize(days: DayRec[], corrections: AttCorrection[], personIds: string[]): PersonSum[] {
  const by = new Map<string, PersonSum>(personIds.map((id) => [id, {
    person_id: id, schedDays: 0, workedDays: 0, noShows: 0, schedMin: 0, workedMin: 0,
    late: 0, lateMin: 0, early: 0, earlyMin: 0, longBreaks: 0, missedOut: 0, unscheduled: 0,
    onsite: 0, remote: 0, fixedDays: 0, asked: 0, approved: 0, rejected: 0, onTimePct: null,
  }]));
  const workedSched = new Map<string, number>();
  for (const d of days) {
    const p = by.get(d.person_id);
    if (!p) continue;
    const worked = !!d.day?.clock_in;
    if (d.shift) { p.schedDays++; if (!d.inProgress) p.schedMin += d.schedMin; }
    if (worked) {
      p.workedDays++; if (!d.inProgress) p.workedMin += d.workedMin;
      if (d.location === "remote") p.remote++; else if (d.location === "onsite") p.onsite++;
      // People whose attendance is optional aren't measured for punctuality.
      if (d.shift && !d.exempt) workedSched.set(d.person_id, (workedSched.get(d.person_id) ?? 0) + 1);
    }
    if (d.state === "absent") p.noShows++;
    if (d.flags.includes("late")) { p.late++; p.lateMin += d.lateMin; }
    if (d.flags.includes("early")) { p.early++; p.earlyMin += d.earlyMin; }
    if (d.flags.includes("break_over")) p.longBreaks++;
    if (d.flags.includes("missed_out")) p.missedOut++;
    if (d.flags.includes("unscheduled")) p.unscheduled++;
    if (d.corrected) p.fixedDays++;
  }
  for (const c of corrections) {
    const p = by.get(c.person_id);
    if (!p) continue;
    // Self fixes are counted under "fixed days", not as requests.
    if (c.decision_note?.startsWith("Fixed by themselves")) continue;
    p.asked++;
    if (c.status === "approved") p.approved++;
    if (c.status === "rejected") p.rejected++;
  }
  for (const p of by.values()) {
    const n = workedSched.get(p.person_id) ?? 0;
    p.onTimePct = n ? (n - p.late) / n : null;
  }
  return [...by.values()];
}

// ── Export tables (shared by Excel and CSV) ──
export type Cell = string | number | null;
export type Table = { name: string; header: string[]; rows: Cell[][]; widths: number[]; formats?: (string | undefined)[] };

const hrs = (m: number) => Math.round((m / 60) * 100) / 100;
const FLAG_TEXT: Record<FlagKind, string> = {
  late: "Late", early: "Left early", missed_out: "Missed check-out", break_over: "Long break", unscheduled: "Not on schedule", absent: "No-show",
};
const STATE_TEXT: Record<AttState, string> = {
  upcoming: "Not started", not_in: "Not checked in", working: "Checked in", on_break: "On break", in_meeting: "In a meeting",
  done: "Checked out", absent: "No-show", off: "Not scheduled", optional: "Optional",
};

export function summaryTable(sums: PersonSum[], name: (id: string) => string, team: (id: string) => string): Table {
  return {
    name: "Summary",
    header: ["Person", "Team", "Scheduled days", "Days worked", "No-shows", "Scheduled hours", "Worked hours", "Difference (h)",
      "On time %", "Late (times)", "Late (min)", "Left early (times)", "Left early (min)", "Long breaks", "Missed check-outs",
      "Not on schedule", "Onsite days", "Remote days", "Days fixed later", "Corrections asked", "Approved", "Rejected"],
    widths: [20, 16, 10, 10, 9, 10, 10, 10, 9, 9, 9, 10, 10, 9, 10, 10, 9, 9, 10, 10, 9, 9],
    formats: [undefined, undefined, undefined, undefined, undefined, "0.00", "0.00", "0.00", "0%"],
    rows: sums.map((p) => [
      name(p.person_id), team(p.person_id), p.schedDays, p.workedDays, p.noShows,
      hrs(p.schedMin), hrs(p.workedMin), hrs(p.workedMin - p.schedMin),
      p.onTimePct, p.late, p.lateMin, p.early, p.earlyMin, p.longBreaks, p.missedOut,
      p.unscheduled, p.onsite, p.remote, p.fixedDays, p.asked, p.approved, p.rejected,
    ]),
  };
}

export function dailyTable(days: DayRec[], name: (id: string) => string, team: (id: string) => string, tz: string): Table {
  const t = (s: string | null | undefined) => (s ? fmtClock(s, tz) : "");
  return {
    name: "Daily",
    header: ["Date", "Person", "Team", "Shift start", "Shift end", "Where", "Check in", "Check out", "Break (min)", "Meetings (min)",
      "Scheduled hours", "Worked hours", "Status", "Flags", "Late (min)", "Left early (min)", "Fixed later", "Attendance optional"],
    widths: [11, 20, 16, 10, 10, 8, 10, 10, 9, 10, 10, 10, 14, 28, 9, 10, 9, 10],
    formats: [undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, "0.00", "0.00"],
    rows: days.map((d) => [
      d.date, name(d.person_id), team(d.person_id), t(d.shift?.start), t(d.shift?.end),
      d.location === "remote" ? "Remote" : d.location === "onsite" ? "Onsite" : "",
      t(d.day?.clock_in), t(d.day?.clock_out), Math.round(d.breakMin), Math.round(d.meetingMin),
      hrs(d.schedMin), hrs(d.workedMin), STATE_TEXT[d.state], d.flags.map((f) => FLAG_TEXT[f]).join(", "),
      d.lateMin || null, d.earlyMin || null, d.corrected ? "Yes" : "", d.exempt ? "Yes" : "",
    ]),
  };
}

export function correctionsTable(cs: AttCorrection[], name: (id: string) => string, tz: string): Table {
  const t = (s: string | null | undefined) => (s ? fmtClock(s, tz) : "");
  const when = (s: string | null) => (s ? `${todayIn(tz, new Date(s))} ${fmtClock(s, tz)}` : "");
  return {
    name: "Corrections",
    header: ["Day", "Person", "Asked at", "Check in asked", "Check out asked", "Breaks / meetings asked", "Reason", "Status", "Decided by", "Decided at", "Note"],
    widths: [11, 20, 18, 12, 12, 22, 36, 10, 18, 18, 30],
    rows: cs.map((c) => [
      c.date, name(c.person_id), when(c.created_at), t(c.want_clock_in), t(c.want_clock_out),
      c.want_breaks.map((b) => `${b.kind === "meeting" ? "Meeting " : ""}${t(b.start)}–${t(b.end)}`).join(", "), c.reason,
      c.status === "approved" ? (c.decided_by === c.person_id ? "Self-fixed" : "Approved") : c.status === "rejected" ? "Rejected" : "Waiting",
      c.decided_by && c.decided_by !== c.person_id ? name(c.decided_by) : "", when(c.decided_at), c.decision_note ?? "",
    ]),
  };
}

/** CSV with a BOM so Excel opens UTF-8 (names, dashes) correctly. */
export function toCsv(t: Table): string {
  const esc = (v: Cell) => {
    if (v === null || v === undefined) return "";
    const s = String(v);
    return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  return "﻿" + [t.header, ...t.rows].map((r) => r.map(esc).join(",")).join("\r\n");
}

export function download(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url; a.download = filename; document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** One .xlsx with a sheet per table: bold, frozen header row and set column widths. */
export async function downloadXlsx(tables: Table[], filename: string) {
  const { default: writeXlsxFile } = await import("write-excel-file/browser");
  const sheets = tables.map((t) => ({
    sheet: t.name,
    stickyRowsCount: 1,
    columns: t.widths.map((width) => ({ width })),
    data: [
      t.header.map((h) => ({ value: h, fontWeight: "bold" as const, backgroundColor: "#EEF0F4" })),
      ...t.rows.map((r) => r.map((v, i) => (v === null || v === undefined ? null
        : typeof v === "number" ? { value: v, type: Number, format: t.formats?.[i] } : { value: v, type: String }))),
    ],
  }));
  await writeXlsxFile(sheets).toFile(filename);
}
