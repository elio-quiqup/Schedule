// Task reports (Reports → Tasks): turn what task_report returns into the four views and their exports.
// Definitions (also shown on the page):
//  - Done on time: started by its start time (5 minutes of grace) and finished by its deadline, whichever it has.
//    Tasks with neither aren't counted, nor ones with only a start time that were ticked off without the timer:
//    nobody knows when those were started.
//  - Unfinished: not done by the end of its day (today's open tasks count from tomorrow).
//  - Ran late: started or finished late, or still waiting once that time has passed.
//  - Time spent: the task's timer only (runs while in progress; stops on pause, break, meeting, check-out).
import { fmtClock, todayIn } from "./attendance";
import type { Cell, Table } from "./attendance-report";
import { START_GRACE_MS, STATUS_LABEL, type TaskPriority, type TaskStatus } from "./tasks";

export type ReportTask = {
  id: string; date: string; title: string; team_id: string | null; template_id: string | null;
  assignee_id: string | null; status: TaskStatus; priority: TaskPriority; source: string;
  start_at: string | null; due_at: string | null; est_minutes: number | null; blocked_reason: string | null;
  started_at: string | null; completed_at: string | null; completed_by: string | null;
  assistant_ids: string[]; spent_sec: number; spent_by: Record<string, number>; times_blocked: number;
};
export type ReportBlock = { task_id: string; person_id: string | null; by: string | null; reason: string | null; at: string; ended_at: string | null };
export type TaskReport = { tasks: ReportTask[]; blocks: ReportBlock[] };

export const isDone = (t: ReportTask) => t.status === "done";
/** Whether it kept its times: true, false, or null when it has none or there is nothing to judge yet. */
export function keptTime(t: ReportTask, nowMs: number): boolean | null {
  const by = (at: string | null, limit: string | null, grace: number) =>
    !limit ? null : at ? Date.parse(at) <= Date.parse(limit) + grace : !isDone(t) && nowMs > Date.parse(limit) + grace ? false : null;
  const start = by(t.started_at, t.start_at, START_GRACE_MS), end = by(isDone(t) ? t.completed_at : null, t.due_at, 0);
  return start === false || end === false ? false : start || end ? true : null;
}
export const onTime = (t: ReportTask) => isDone(t) && keptTime(t, 0) === true;
/** Done, with a time it can be judged by: what the on-time % is out of. */
export const timed = (t: ReportTask) => isDone(t) && keptTime(t, 0) !== null;
export const unfinished = (t: ReportTask, today: string) => !isDone(t) && t.date < today;
export const ranLate = (t: ReportTask, nowMs: number) => keptTime(t, nowMs) === false;
const avg = (sum: number, n: number) => (n ? sum / n : null);

export type PersonRow = {
  person_id: string; assigned: number; done: number; onTime: number; withDue: number; onTimePct: number | null;
  unfinished: number; spentSec: number; avgSec: number | null; blocked: number; assisted: number;
};
/** One row per person who had, worked on or assisted a task in the period. */
export function byPerson(r: TaskReport, today: string): PersonRow[] {
  const rows = new Map<string, PersonRow>();
  const row = (id: string) => {
    let p = rows.get(id);
    if (!p) rows.set(id, p = { person_id: id, assigned: 0, done: 0, onTime: 0, withDue: 0, onTimePct: null, unfinished: 0, spentSec: 0, avgSec: null, blocked: 0, assisted: 0 });
    return p;
  };
  const doneSpent = new Map<string, number>();
  for (const t of r.tasks) {
    if (t.assignee_id) {
      const p = row(t.assignee_id);
      p.assigned++;
      if (isDone(t)) {
        p.done++;
        doneSpent.set(p.person_id, (doneSpent.get(p.person_id) ?? 0) + t.spent_sec);
        if (timed(t)) { p.withDue++; if (onTime(t)) p.onTime++; }
      }
      if (unfinished(t, today)) p.unfinished++;
    }
    for (const [id, sec] of Object.entries(t.spent_by)) row(id).spentSec += sec;
    for (const id of t.assistant_ids) row(id).assisted++;
  }
  for (const b of r.blocks) if (b.person_id) row(b.person_id).blocked++;
  for (const p of rows.values()) {
    p.onTimePct = p.withDue ? p.onTime / p.withDue : null;
    p.avgSec = avg(doneSpent.get(p.person_id) ?? 0, p.done);
  }
  return [...rows.values()];
}

export type TemplateRow = {
  key: string; template_id: string | null; title: string; given: number; done: number; donePct: number | null;
  avgSec: number | null; estMin: number | null; late: number;
};
/** One row per template; tasks made without one are grouped as "One-off tasks". */
export function byTemplate(r: TaskReport, nowMs: number, templateTitle: (id: string) => { title: string; est: number | null } | null): TemplateRow[] {
  const rows = new Map<string, TemplateRow & { doneSec: number; estSum: number; estN: number }>();
  for (const t of r.tasks) {
    const key = t.template_id ?? "none";
    let g = rows.get(key);
    if (!g) {
      const tpl = t.template_id ? templateTitle(t.template_id) : null;
      g = { key, template_id: t.template_id, title: t.template_id ? (tpl?.title ?? t.title) : "One-off tasks",
        given: 0, done: 0, donePct: null, avgSec: null, estMin: tpl?.est ?? null, late: 0, doneSec: 0, estSum: 0, estN: 0 };
      rows.set(key, g);
    }
    g.given++;
    if (isDone(t)) { g.done++; g.doneSec += t.spent_sec; }
    if (ranLate(t, nowMs)) g.late++;
    if (t.est_minutes) { g.estSum += t.est_minutes; g.estN++; }
  }
  return [...rows.values()].map(({ doneSec, estSum, estN, ...g }) => ({
    ...g, donePct: g.given ? g.done / g.given : null, avgSec: avg(doneSec, g.done),
    estMin: g.estMin ?? (estN ? Math.round(estSum / estN) : null),
  })).sort((a, b) => (a.template_id ? 0 : 1) - (b.template_id ? 0 : 1) || b.given - a.given || a.title.localeCompare(b.title));
}

/** How long a block lasted, in seconds (up to now while it is still blocked). */
export const blockSec = (b: ReportBlock, nowMs: number) => Math.max(0, ((b.ended_at ? Date.parse(b.ended_at) : nowMs) - Date.parse(b.at)) / 1000);

// ── Export tables (same shape as the attendance ones, so CSV / Excel code is shared) ──
const hrs = (sec: number | null) => (sec === null ? null : Math.round((sec / 3600) * 100) / 100);
const mins = (sec: number | null) => (sec === null ? null : Math.round(sec / 60));

export function personTable(rows: PersonRow[], name: (id: string) => string, team: (id: string) => string): Table {
  return {
    name: "By person",
    header: ["Person", "Team", "Assigned", "Done", "Done on time", "Could be checked", "On time %", "Unfinished",
      "Time spent (h)", "Avg per done task (min)", "Times blocked", "Assisted on"],
    widths: [20, 16, 9, 8, 11, 11, 9, 10, 11, 12, 10, 10],
    formats: [undefined, undefined, undefined, undefined, undefined, undefined, "0%", undefined, "0.00"],
    rows: rows.map((p) => [name(p.person_id), team(p.person_id), p.assigned, p.done, p.onTime, p.withDue, p.onTimePct,
      p.unfinished, hrs(p.spentSec), mins(p.avgSec), p.blocked, p.assisted]),
  };
}

export function templateTable(rows: TemplateRow[]): Table {
  return {
    name: "By template",
    header: ["Template", "Given out", "Done", "Done %", "Avg time (min)", "Estimate (min)", "Ran late"],
    widths: [30, 10, 8, 8, 12, 12, 9],
    formats: [undefined, undefined, undefined, "0%"],
    rows: rows.map((g) => [g.title, g.given, g.done, g.donePct, mins(g.avgSec), g.estMin, g.late]),
  };
}

export function blockTable(blocks: ReportBlock[], title: (taskId: string) => string, name: (id: string) => string, tz: string, nowMs: number): Table {
  const when = (s: string | null) => (s ? `${todayIn(tz, new Date(s))} ${fmtClock(s, tz)}` : "");
  return {
    name: "Blocked log",
    header: ["Task", "Person", "Blocked by", "Reason", "Blocked at", "Ended at", "Blocked for (min)", "Still blocked"],
    widths: [30, 20, 20, 36, 18, 18, 12, 10],
    rows: blocks.map((b) => [title(b.task_id), b.person_id ? name(b.person_id) : "Open task", b.by ? name(b.by) : "",
      b.reason ?? "", when(b.at), when(b.ended_at), mins(blockSec(b, nowMs)), b.ended_at ? "" : "Yes"]),
  };
}

export function taskTable(tasks: ReportTask[], name: (id: string) => string, teamName: (teamId: string | null) => string,
  template: (id: string) => string, tz: string): Table {
  const t = (s: string | null) => (s ? fmtClock(s, tz) : "");
  const when = (s: string | null) => (s ? `${todayIn(tz, new Date(s))} ${fmtClock(s, tz)}` : "");
  return {
    name: "All tasks",
    header: ["Date", "Task", "Status", "Assignee", "Assisting", "Team", "Template", "Priority", "Start at", "Due", "Started", "Finished",
      "Time spent (min)", "Estimate (min)", "On time", "Blocked reason"],
    widths: [11, 30, 11, 20, 24, 14, 24, 9, 10, 10, 18, 18, 11, 11, 9, 30],
    rows: tasks.map((k): Cell[] => [
      k.date, k.title, STATUS_LABEL[k.status], k.assignee_id ? name(k.assignee_id) : "Open task",
      k.assistant_ids.map(name).join(", "), teamName(k.team_id), k.template_id ? template(k.template_id) : "",
      k.priority[0].toUpperCase() + k.priority.slice(1), t(k.start_at), t(k.due_at), when(k.started_at), when(k.completed_at),
      mins(k.spent_sec), k.est_minutes, !timed(k) ? "" : onTime(k) ? "Yes" : "No",
      k.status === "blocked" || k.status === "not_done" ? (k.blocked_reason ?? "") : "",
    ]),
  };
}
