// Tasks: types and the rules for statuses, who may do what, quick assign and sorting.
// The database enforces every rule (task_action, task_assign, task_ensure_day); these functions
// mirror it for button states, the board, the quick-assign preview, and for tests.
// Times are ISO strings from the server; "now" is passed in so views can tick.

export type TaskStatus = "todo" | "in_progress" | "paused" | "blocked" | "done" | "not_done" | "cancelled";
export type TaskPriority = "low" | "normal" | "high" | "urgent";
export type TaskAction = "claim" | "start" | "pause" | "block" | "unblock" | "complete" | "reopen" | "cancel";
export type PauseCause = "manual" | "switched" | "break" | "meeting" | "check_out" | "reassigned";
export type ChecklistItem = { text: string; done: boolean; by: string | null; at: string | null };
export type Task = {
  id: string; workspace_id: string; team_id: string | null; template_id: string | null; title: string; details: string | null; date: string;
  /** null = an open task anyone in the task's team can take. */
  assignee_id: string | null; status: TaskStatus; priority: TaskPriority; due_at: string | null; est_minutes: number | null;
  blocked_reason: string | null; pause_cause: PauseCause | null; checklist: ChecklistItem[]; skill_ids: string[];
  /** Takes the person off chats and calls, so starting it can warn when few teammates are left. */
  offline: boolean;
  /** One person's part of a task that everyone on shift in the team does. */
  team_wide?: boolean;
  /** When to start it. due_at is the deadline; a task can have either, both or neither. */
  start_at: string | null;
  source: "quick" | "recurring" | "copy" | "one_off";
  status_since: string; started_at: string | null; completed_at: string | null; completed_by: string | null;
  created_by: string | null; created_at: string; updated_at: string;
  /** People assisting (they tick steps and comment, never change the status). */
  assistants: string[];
  /** Seconds in finished work sessions; the running one starts at session_started_at. */
  worked_seconds: number; session_started_at: string | null;
  comments: number; checklist_done: number; checklist_total: number;
};
export type TaskTemplate = {
  id: string; workspace_id: string; team_id: string; title: string; instructions: string | null; priority: TaskPriority;
  due_time: string | null; est_minutes: number | null; checklist: string[]; skill_ids: string[];
  /** 0 = Sunday … 6 = Saturday. Empty = does not repeat. */
  repeat_weekdays: number[]; repeat_person_ids: string[]; repeat_from: string | null; repeat_until: string | null;
  sort: number; archived: boolean; offline: boolean;
  /** When to start it. due_time is the deadline. */
  start_time: string | null;
  /** Everyone on shift in the team gets their own part of it. */
  team_wide?: boolean;
};
export type TaskSkill = { id: string; workspace_id: string; name: string; color: string; sort: number; archived: boolean };
/** working: true/false from the published schedule, null when nothing is published for that day. */
export type TaskPerson = { person_id: string; working: boolean | null; open_tasks: number; skill_ids: string[] };
export type TaskEvent = { id: number; action: string; at: string; actor_id: string | null; detail: Record<string, unknown> | null };
export type TaskPresenceRow = {
  person_id: string; task_id: string; title: string; status: TaskStatus; since: string; role: "assignee" | "assisting";
  blocked_reason: string | null; pause_cause: PauseCause | null;
};
export type TaskPresence = { date: string; rows: TaskPresenceRow[]; counts: { person_id: string; done: number; total: number }[] };
/** The signed-in person as the rules see them: manage = has tasks.manage. */
export type Actor = { id: string; manage: boolean; teamId: string | null };

/** The board's columns, left to right (removed tasks are not shown). "Not done" only gets a column on a day that has some. */
export const BOARD_STATUSES: TaskStatus[] = ["todo", "in_progress", "paused", "blocked", "done"];
export const STATUS_LABEL: Record<TaskStatus, string> = {
  todo: "To do", in_progress: "In progress", paused: "Paused", blocked: "Blocked", done: "Done", not_done: "Not done", cancelled: "Removed",
};
export const STATUS_TONE: Record<TaskStatus, { chip: string; dot: string }> = {
  todo: { chip: "bg-surface-3 text-text-2", dot: "bg-text-3" },
  in_progress: { chip: "bg-accent/15 text-accent", dot: "bg-accent" },
  paused: { chip: "bg-warn/15 text-warn", dot: "bg-warn" },
  blocked: { chip: "bg-bad/15 text-bad", dot: "bg-bad" },
  done: { chip: "bg-ok/15 text-ok", dot: "bg-ok" },
  not_done: { chip: "bg-text/10 text-text", dot: "bg-text" },
  cancelled: { chip: "bg-surface-2 text-text-3", dot: "bg-surface-3" },
};

export const PRIORITY_LABEL: Record<TaskPriority, string> = { low: "Low", normal: "Normal", high: "High", urgent: "Urgent" };
/** Most pressing first. Sort with PRIORITY_ORDER.indexOf(priority). */
export const PRIORITY_ORDER: TaskPriority[] = ["urgent", "high", "normal", "low"];
export const PRIORITY_TONE: Record<TaskPriority, { chip: string; dot: string; text: string }> = {
  low: { chip: "bg-surface-2 text-text-3", dot: "bg-surface-3", text: "text-text-3" },
  normal: { chip: "bg-surface-3 text-text-2", dot: "bg-text-3", text: "text-text-2" },
  high: { chip: "bg-warn/15 text-warn", dot: "bg-warn", text: "text-warn" },
  urgent: { chip: "bg-bad/15 text-bad", dot: "bg-bad", text: "text-bad" },
};
/** Why a task is paused, as the end of a sentence: "Paused: on break". */
export const PAUSE_CAUSE_LABEL: Record<PauseCause, string> = {
  manual: "paused by hand", switched: "started another task", break: "on break", meeting: "in a meeting",
  check_out: "checked out", reassigned: "given to someone else",
};

// ── Status rules (mirror task_action) ──
const CLAIMABLE: TaskStatus[] = ["todo", "paused", "blocked"];

/** The status after an action, or null when the action is not possible from here.
 *  claim keeps the status (it only sets the assignee). */
export function nextStatus(task: Pick<Task, "status" | "started_at" | "assignee_id">, action: TaskAction): TaskStatus | null {
  const s = task.status;
  const resumed: TaskStatus = task.started_at ? "paused" : "todo";
  switch (action) {
    case "claim": return task.assignee_id === null && CLAIMABLE.includes(s) ? s : null;
    case "start": return task.assignee_id !== null && (s === "todo" || s === "paused" || s === "blocked") ? "in_progress" : null;
    case "pause": return s === "in_progress" ? "paused" : null;
    case "block": return s === "todo" || s === "in_progress" || s === "paused" ? "blocked" : null;
    case "unblock": return s === "blocked" ? resumed : null;
    case "complete": return s === "todo" || s === "in_progress" || s === "paused" || s === "blocked" || s === "not_done" ? "done" : null;
    case "reopen": return s === "done" || s === "not_done" || s === "cancelled" ? resumed : null;
    case "cancel": return s !== "cancelled" ? "cancelled" : null;
    default: return null;
  }
}

const ACTIONS: TaskAction[] = ["claim", "start", "pause", "block", "unblock", "complete", "reopen", "cancel"];

/** What this person may do to this task right now.
 *  Status changes: the assignee or a manager. Take an open task: someone in the task's team, or a manager.
 *  Remove, and reopening a removed task: managers only. Assisting people get nothing here. */
export function allowedActions(task: Task, actor: Actor): TaskAction[] {
  const own = task.assignee_id !== null && task.assignee_id === actor.id;
  return ACTIONS.filter((a) => {
    if (nextStatus(task, a) === null) return false;
    if (a === "claim") return actor.manage || (actor.teamId !== null && actor.teamId === task.team_id);
    if (a === "cancel") return actor.manage;
    if (a === "reopen" && task.status === "cancelled") return actor.manage;
    return actor.manage || own;
  });
}

/** Board: the action that moves this card to that column for this person, or null when it can't go there. */
export function canDrop(task: Task, to: TaskStatus, actor: Actor): TaskAction | null {
  if (to === task.status) return null;
  return allowedActions(task, actor).find((a) => a !== "claim" && nextStatus(task, a) === to) ?? null;
}

// ── Quick assign (mirrors task_assign) ──
const byName = (a: { id: string; name: string }, b: { id: string; name: string }) =>
  a.name.localeCompare(b.name) || a.id.localeCompare(b.id);

/** Which tasks an assign would create, and how many it would skip.
 *  each / open: one task per template and person (or one open task); a pair that already exists is skipped.
 *  spread ("Share out evenly"): each template goes to ONE ticked person: the lightest-loaded one in the
 *  template's team (loads include what this batch already gave out; ties go by name), or the
 *  lightest of everyone ticked when nobody from that team is ticked. A template that any ticked
 *  person already has that day is skipped, so assigning twice never makes more tasks.
 *  existing: that date's tasks that are not removed. people.load: their unfinished tasks on that date. */
export function planAssign(
  mode: "each" | "spread" | "open",
  templates: { id: string; team_id: string | null }[],
  people: { id: string; name: string; load: number; team_id: string | null }[],
  existing: { template_id: string | null; assignee_id: string | null }[],
): { pairs: { template_id: string; assignee_id: string | null }[]; skipped: number } {
  const key = (template: string, assignee: string | null) => `${template}|${assignee ?? ""}`;
  const taken = new Set(existing.filter((e) => e.template_id).map((e) => key(e.template_id!, e.assignee_id)));
  const tpls = templates.filter((t, i) => templates.findIndex((x) => x.id === t.id) === i);
  const who = people.filter((p, i) => people.findIndex((x) => x.id === p.id) === i);
  const pairs: { template_id: string; assignee_id: string | null }[] = [];
  let skipped = 0;
  const add = (template_id: string, assignee_id: string | null) => {
    const k = key(template_id, assignee_id);
    if (taken.has(k)) { skipped++; return; }
    taken.add(k);
    pairs.push({ template_id, assignee_id });
  };
  if (mode === "open") tpls.forEach((t) => add(t.id, null));
  else if (who.length === 0) return { pairs, skipped };
  else if (mode === "each") tpls.forEach((t) => who.forEach((p) => add(t.id, p.id)));
  else {
    const slots = [...who].sort(byName).map((p) => ({ ...p }));
    for (const t of tpls) {
      if (slots.some((p) => taken.has(key(t.id, p.id)))) { skipped++; continue; }
      const inTeam = slots.some((p) => p.team_id === t.team_id);
      let best: (typeof slots)[number] | null = null;
      for (const p of slots) if ((!inTeam || p.team_id === t.team_id) && (!best || p.load < best.load)) best = p;
      best!.load++;
      add(t.id, best!.id);
    }
  }
  return { pairs, skipped };
}

/** Whole-team tasks go to everyone on shift in the task's team, whoever is ticked: one part per person.
 *  working null = nothing is published for that day, so the whole team counts. */
export function planTeamWide(
  templates: { id: string; team_id: string | null }[],
  people: { id: string; team_id: string | null; working: boolean | null }[],
  existing: { template_id: string | null; assignee_id: string | null }[],
): { pairs: { template_id: string; assignee_id: string }[]; skipped: number } {
  const has = new Set(existing.map((e) => `${e.template_id}|${e.assignee_id}`));
  const pairs: { template_id: string; assignee_id: string }[] = [];
  let skipped = 0;
  for (const t of templates) {
    const mine = people.filter((p) => p.team_id === t.team_id && p.working !== false && !has.has(`${t.id}|${p.id}`));
    if (!mine.length) skipped++;
    for (const p of mine) pairs.push({ template_id: t.id, assignee_id: p.id });
  }
  return { pairs, skipped };
}

// ── Whole-team tasks: many parts, one card ──
/** Everyone's parts of the same task on the same day, shown as one. */
export type TeamTask = { key: string; status: TaskStatus; done: number; parts: Task[]; first: Task };

/** To do until somebody starts, Done when everyone has finished, Not done when the day closed on somebody. */
export function teamTaskStatus(parts: Task[]): TaskStatus {
  if (parts.every((t) => t.status === "done")) return "done";
  if (parts.every((t) => t.status === "todo")) return "todo";
  return parts.every((t) => t.status === "done" || t.status === "not_done") ? "not_done" : "in_progress";
}

export function splitTeamTasks(tasks: Task[]): { groups: TeamTask[]; rest: Task[] } {
  const by = new Map<string, Task[]>(), rest: Task[] = [];
  for (const t of tasks) {
    if (!t.team_wide || !t.template_id) { rest.push(t); continue; }
    const key = `${t.template_id}|${t.date}`;
    by.set(key, [...(by.get(key) ?? []), t]);
  }
  const groups = [...by].map(([key, parts]) => ({ key, status: teamTaskStatus(parts), done: parts.filter((t) => t.status === "done").length, parts, first: parts[0] }));
  return { groups: groups.sort((a, b) => a.first.title.localeCompare(b.first.title)), rest };
}

/** "2 working on it · 3 not started" */
export function teamTaskLine(parts: Task[]): string {
  const n = (...s: TaskStatus[]) => parts.filter((t) => s.includes(t.status)).length;
  return ([[n("in_progress"), "working on it"], [n("paused"), "paused"], [n("blocked"), "blocked"], [n("todo"), "not started"], [n("not_done"), "not done"]] as const)
    .filter(([k]) => k > 0).map(([k, w]) => `${k} ${w}`).join(" · ");
}

// ── Lists ──
/** team / person: an id; "" or "all" means no filter. person "open" = tasks nobody has yet.
 *  mine: a person id; keeps tasks they own or assist on. q searches title and details. */
export type TaskFilter = { team?: string; person?: string; statuses?: TaskStatus[]; q?: string; mine?: string };
const any = (v: string | undefined) => !v || v === "all";

export function filterTasks(tasks: Task[], f: TaskFilter): Task[] {
  const q = f.q?.trim().toLowerCase();
  return tasks.filter((t) => {
    if (!any(f.team) && t.team_id !== f.team) return false;
    if (!any(f.person) && (f.person === "open" ? t.assignee_id !== null : t.assignee_id !== f.person)) return false;
    if (f.statuses?.length && !f.statuses.includes(t.status)) return false;
    if (f.mine && t.assignee_id !== f.mine && !t.assistants.includes(f.mine)) return false;
    if (q && !t.title.toLowerCase().includes(q) && !(t.details ?? "").toLowerCase().includes(q)) return false;
    return true;
  });
}

const ms = (iso: string) => new Date(iso).getTime();

/** A start time counts as kept up to this long after it, the same as checking in for a shift. */
export const START_GRACE_MS = 5 * 60_000;

/** What an open task has missed: its deadline ("due"), or its start time while nobody has started it ("start"). */
export function lateFor(task: Task, now: number): "due" | "start" | null {
  if (task.status === "done" || task.status === "not_done" || task.status === "cancelled") return null;
  if (task.due_at && now > ms(task.due_at)) return "due";
  return task.start_at && !task.started_at && now > ms(task.start_at) + START_GRACE_MS ? "start" : null;
}
export const isOverdue = (task: Task, now: number): boolean => lateFor(task, now) !== null;

/** In progress first, then overdue, then by priority, time (start, else deadline; none last) and title. Returns a new array. */
export function sortTasks(tasks: Task[], now: number = Date.now()): Task[] {
  const rank = (t: Task) => (t.status === "in_progress" ? 0 : isOverdue(t, now) ? 1 : 2);
  const time = (t: Task) => (t.start_at ?? t.due_at ? ms((t.start_at ?? t.due_at)!) : Number.POSITIVE_INFINITY);
  return [...tasks].sort((a, b) =>
    rank(a) - rank(b)
    || PRIORITY_ORDER.indexOf(a.priority) - PRIORITY_ORDER.indexOf(b.priority)
    || (time(a) === time(b) ? 0 : time(a) < time(b) ? -1 : 1)
    || a.title.localeCompare(b.title)
    || a.id.localeCompare(b.id));
}

export function groupByStatus(tasks: Task[]): Record<TaskStatus, Task[]> {
  const out: Record<TaskStatus, Task[]> = { todo: [], in_progress: [], paused: [], blocked: [], done: [], not_done: [], cancelled: [] };
  for (const t of tasks) out[t.status]?.push(t);
  return out;
}

// ── Time ──
/** Seconds worked so far: finished sessions plus the one running now. */
export function workedSeconds(task: Task, now: number): number {
  const open = task.session_started_at ? Math.max(0, Math.floor((now - ms(task.session_started_at)) / 1000)) : 0;
  return Math.max(0, task.worked_seconds ?? 0) + open;
}

/** "45m", "1h 05m". */
export function fmtDuration(seconds: number): string {
  const m = Math.floor(Math.max(0, seconds) / 60);
  if (m < 60) return `${m}m`;
  return `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, "0")}m`;
}

// ── Who to give a task to ──
/** People ordered for a set of skills: has every skill, then on shift (yes, unknown, no), then lightest load,
 *  then name. suggested = has the skills and is not off that day. Suggest only; the manager confirms. */
export function rankAgents(skillIds: string[], people: (TaskPerson & { name: string })[]):
  { person_id: string; hasSkills: boolean; working: boolean | null; load: number; suggested: boolean }[] {
  const shift = (w: boolean | null) => (w === true ? 0 : w === null ? 1 : 2);
  return people
    .map((p) => {
      const hasSkills = skillIds.every((s) => p.skill_ids.includes(s));
      return { person_id: p.person_id, hasSkills, working: p.working, load: p.open_tasks, suggested: hasSkills && p.working !== false, name: p.name };
    })
    .sort((a, b) =>
      Number(b.hasSkills) - Number(a.hasSkills) || shift(a.working) - shift(b.working) || a.load - b.load
      || a.name.localeCompare(b.name) || a.person_id.localeCompare(b.person_id))
    .map(({ person_id, hasSkills, working, load, suggested }) => ({ person_id, hasSkills, working, load, suggested }));
}

// ── Repeating templates (mirrors task_ensure_day) ──
/** Does this template create a task on that date (yyyy-mm-dd)? */
export function recursOn(t: TaskTemplate, date: string): boolean {
  if (t.archived || !t.repeat_weekdays.length) return false;
  const [y, m, d] = date.split("-").map(Number);
  const weekday = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
  if (!t.repeat_weekdays.includes(weekday)) return false;
  if (t.repeat_from && date < t.repeat_from) return false;
  if (t.repeat_until && date > t.repeat_until) return false;
  return true;
}

// ── Team status ──
/** The one task to show for a person: the task they are working on, else one they assist on,
 *  else their latest paused or blocked task. */
export function currentTaskFor(p: TaskPresence | undefined, personId: string): TaskPresenceRow | null {
  const rows = (p?.rows ?? []).filter((r) => r.person_id === personId);
  return rows.find((r) => r.role === "assignee" && r.status === "in_progress")
    ?? rows.find((r) => r.role === "assisting")
    ?? rows.find((r) => r.role === "assignee" && (r.status === "paused" || r.status === "blocked"))
    ?? null;
}

// ── History ──
/** "2 teammates left on chats and calls": how the history says someone went despite the warning. */
export const leftText = (n: number) => `${n === 0 ? "nobody" : n === 1 ? "1 teammate" : `${n} teammates`} left on chats and calls`;
const str = (v: unknown): string | null => (typeof v === "string" && v ? v : null);

/** One line of a task's history. name turns a person id (or null) into a display name. */
export function describeEvent(e: TaskEvent, name: (id: string | null) => string): string {
  const who = name(e.actor_id);
  const d = e.detail ?? {};
  switch (e.action) {
    case "created": {
      if (e.actor_id) return `${who} created this task`;
      const skipped = str(d.skipped_person);
      return skipped
        ? `Created from a repeating template. ${name(skipped)} is not scheduled that day, so it was left open`
        : "Created from a repeating template";
    }
    case "assigned": {
      const to = str(d.to);
      // No actor: the day's repeating tasks were created by the database, not by a person.
      if (!e.actor_id) return to ? `Given to ${name(to)} by the repeating template` : "Left open by the repeating template";
      return to ? `${who} gave this to ${name(to)}` : `${who} left this open`;
    }
    case "reassigned": {
      const from = str(d.from), to = str(d.to);
      if (from && to) return `${who} moved this from ${name(from)} to ${name(to)}`;
      if (to) return `${who} gave this to ${name(to)}`;
      if (from) return `${who} made this an open task (it was with ${name(from)})`;
      return `${who} changed who this is with`;
    }
    case "assistants_changed": return `${who} changed who is assisting`;
    case "claimed": return `${who} took this task`;
    case "started": return `${who} started${typeof d.left === "number" ? ` with ${leftText(d.left)}` : ""}`;
    case "paused": {
      const cause = str(d.cause) as PauseCause | null;
      if (!cause || cause === "manual") return `${who} paused`;
      if (cause === "reassigned") return `Paused: ${PAUSE_CAUSE_LABEL.reassigned}`;
      // The actor here is whoever pressed Start on the other task, which can be a manager, not the assignee.
      if (cause === "switched") return "Paused: another task was started";
      return `Paused: ${who} ${PAUSE_CAUSE_LABEL[cause] ?? cause}`;
    }
    case "blocked": return str(d.reason) ? `${who} marked this blocked: ${str(d.reason)}` : `${who} marked this blocked`;
    case "unblocked": return `${who} unblocked this`;
    case "completed": return `${who} completed this`;
    case "day_closed": return "Closed as Not done: its day ended";
    case "reopened": return `${who} reopened this`;
    case "cancelled": return `${who} removed this task`;
    case "restored": return `${who} brought this task back`;
    case "edited": return `${who} edited the details`;
    case "checklist": {
      const step = typeof d.index === "number" ? ` ${d.index + 1}` : "";
      return `${who} ${d.done === false ? "unticked" : "ticked"} step${step}`;
    }
    case "comment": return `${who}: ${str(d.body) ?? ""}`;
    default: return `${who} ${e.action.replace(/_/g, " ")}`;
  }
}
