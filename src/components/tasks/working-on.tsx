"use client";
// What a person is working on right now, as one chip line (Team status cards, list and the team view).
//
//  WorkingOn({ row, count, now, compact?, className? })
//    row: the person's current task from task_presence (use currentTaskFor), or null.
//    count: that person's tasks today ({ done, total }), or null/undefined.
//    - "Working on <title>" / "Assisting on <title>" / "Paused: <title>" / "Blocked: <title>", then the
//      time in that state ("· 4m"), like the platform chips. The tooltip gives the pause cause or the
//      blocked reason.
//    - No current task but tasks today: a quiet "2/5 tasks done".
//    - Nothing at all: renders nothing.
//    compact: one line only (no count next to the chip), for table cells.
//    hideAttendance: for viewers without attendance access (the everyone Team view).
//    Plain spans, never a button or link, so it is safe inside a clickable row.
import { useApp } from "../app-context";
import { cn } from "@/lib/cn";
import { fmtClock } from "@/lib/attendance";
import { ago } from "@/lib/integrations";
import { STATUS_TONE, type PauseCause, type TaskPresenceRow } from "@/lib/tasks";

// Past tense on purpose: a task never restarts by itself, so "on break" would still show long after the break.
const PAUSED_WHEN: Record<PauseCause, string> = {
  manual: "paused by hand", switched: "paused when another task was started", break: "paused when they went on break",
  meeting: "paused when they went into a meeting", check_out: "paused when they checked out", reassigned: "paused when it was reassigned",
};
// Causes that reveal attendance (breaks, meetings, check-out): only for people who can see attendance.
const ATTENDANCE_CAUSES: PauseCause[] = ["break", "meeting", "check_out"];

function wording(row: TaskPresenceRow, tz: string, hideAttendance: boolean): { lead: string; tip: string } {
  const since = `since ${fmtClock(row.since, tz)}`;
  if (row.role === "assisting") return { lead: "Assisting on", tip: `Assisting on “${row.title}” ${since}` };
  if (row.status === "blocked") {
    return { lead: "Blocked:", tip: `Blocked ${since}: ${row.blocked_reason?.trim() || "no reason given"} · ${row.title}` };
  }
  if (row.status === "paused") {
    if (hideAttendance) return { lead: "Paused:", tip: `Paused · ${row.title}` };
    const why = row.pause_cause ? ` (${PAUSED_WHEN[row.pause_cause]})` : "";
    return { lead: "Paused:", tip: `Paused${why} ${since} · ${row.title}` };
  }
  return { lead: "Working on", tip: `Working on “${row.title}” ${since}` };
}

export function WorkingOn({ row, count, now, compact = false, hideAttendance = false, className }: {
  row: TaskPresenceRow | null | undefined;
  count?: { done: number; total: number } | null;
  now: number;
  compact?: boolean;
  /** The viewer cannot see attendance: a task paused by a break, meeting or check-out shows just "Paused"
   *  (no cause, no clock time, no time in state). Other causes are about the task and still show. */
  hideAttendance?: boolean;
  className?: string;
}) {
  const { workspace } = useApp();
  const has = !!count && count.total > 0;
  if (!row) {
    if (!has) return null;
    return (
      <span className={cn("block truncate text-[11px] text-text-3", className)} title={`${count.done} of ${count.total} tasks done today`}>
        <span className="tabular-nums">{count.done}/{count.total}</span> tasks done
      </span>
    );
  }
  const tone = STATUS_TONE[row.status] ?? STATUS_TONE.in_progress;
  // A paused task's cause and time in state would tell this viewer when someone went on break or checked out.
  const hidden = hideAttendance && row.status === "paused" && !!row.pause_cause && ATTENDANCE_CAUSES.includes(row.pause_cause);
  const { lead, tip } = wording(row, workspace.timezone, hidden);
  return (
    <span className={cn("flex min-w-0 max-w-full items-center gap-1.5", className)}>
      <span title={tip} className={cn("flex min-w-0 items-center gap-1 whitespace-nowrap rounded-md px-1.5 py-0.5 text-[11px] font-medium", tone.chip)}>
        <span className={cn("size-1.5 shrink-0 rounded-full", tone.dot)} />
        <span className="shrink-0 font-normal opacity-75">{lead}</span>
        <span className="min-w-0 truncate">{row.title}</span>
        {!hidden && <span className="shrink-0 font-normal opacity-75">· {ago(row.since, now).replace(" ago", "").replace("just now", "now")}</span>}
      </span>
      {has && !compact && (
        <span className="shrink-0 whitespace-nowrap text-[11px] tabular-nums text-text-3" title={`${count.done} of ${count.total} tasks done today`}>
          {count.done}/{count.total} done
        </span>
      )}
    </span>
  );
}
