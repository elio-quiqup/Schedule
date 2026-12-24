"use client";
// Tasks: the small shared pieces every Tasks view uses. Keep these exports stable; other files import them.
//
//  useNow(ms = 30_000): number
//    The current time in ms, refreshed every `ms`. Pass it down as `now` so timers tick.
//
//  personName(people, id, fallback = "Someone"): string
//    people: Map<string, { display_name }> or an array of { id, display_name }. id null/unknown → fallback.
//
//  Avatar({ person, size = "md", title?, className? })
//    person: { display_name, color } | null | undefined. null/undefined draws the dashed "nobody yet" circle
//    (an open task). size "md" = 36px with two initials (Team status cards), "sm" = 24px with one letter
//    (Team status list), "xs" = 20px with one letter (stacked assistants).
//
//  StatusChip({ status, className? })
//    The task status in the same chip shell as the attendance state chip.
//
//  PriorityFlag({ priority, always = false, label = true, className? })
//    Flag icon + label in the priority's tone. "normal" renders nothing unless `always` (use `always` in a
//    table column). label={false} shows the icon only (with a tooltip title).
//
//  TaskMeta({ task, now, tz?, reason = false, className? })
//    One wrapping line of small facts: start time and deadline (red when missed), checklist n/m, comments n,
//    time spent (ticks from `now`; "of 30m" when there is an estimate, "Est. 30m" before any work).
//    tz defaults to the current workspace's time zone. reason adds "Blocked: …" / "Paused: on break".
//    Renders nothing when there is nothing to show.
//
//  stoppedWhy(task): string | null
//    "Blocked: <reason>" or "Paused: on break" for a task that is held up; null otherwise (a pause by hand says nothing).
//
//  TaskActions({ task, actor, size = "sm", compact = false, onDone?, className? })
//    Buttons for allowedActions(task, actor), never "cancel" (the task sheet owns "Remove task").
//    One primary: Start (Resume after a pause) when startable, else Complete when in progress, else
//    Take it on an open task. Then Pause, Complete, Blocked…, Unblock, Reopen.
//    compact: the primary stays a button, the rest go in a "More actions" menu.
//    Clicks and key presses do not reach a parent (safe inside a clickable or draggable card).
//    Calls task_action; errors show a toast; onDone(task, action) gets the updated task on success.
//    Renders nothing when this person can do nothing.
//
//  keepFocus(find) / focusTask(id) / focusTasksHome()
//    After a change moves a card to another column, or removes it, keyboard focus would fall to the page.
//    keepFocus puts it on find() instead, but only when focus was actually lost. focusTask(id) finds the
//    element marked data-task-focus inside the element marked data-task-id={id}; focusTasksHome() finds the
//    page heading (data-tasks-home).
//
//  BlockDialog({ task, open, onOpenChange, onDone? })
//    The "What is blocking this task?" reason modal. task may be null (renders nothing). The board opens
//    it after a drop on Blocked; TaskActions uses the same one for "Blocked…". onDone(task) on success.
import { useEffect, useState } from "react";
import * as Dropdown from "@radix-ui/react-dropdown-menu";
import { toast } from "sonner";
import {
  AlertTriangle, Ban, Check, Clock3, Flag, Hand, ListChecks, MessageSquare, MoreHorizontal, Pause, Play, RotateCcw, Timer,
  type LucideIcon,
} from "lucide-react";
import { useApp } from "../app-context";
import { Button, Field, Modal, Textarea } from "../ui";
import { TimeInput, time12 } from "../pickers";
import { cn } from "@/lib/cn";
import { fmtClock } from "@/lib/attendance";
import { okToGo } from "@/lib/availability";
import { taskRpc } from "@/lib/tasks-data";
import {
  PAUSE_CAUSE_LABEL, PRIORITY_LABEL, PRIORITY_TONE, STATUS_LABEL, STATUS_TONE, allowedActions, fmtDuration, isOverdue, lateFor, workedSeconds,
  type Actor, type Task, type TaskAction, type TaskPriority, type TaskStatus,
} from "@/lib/tasks";

// ── Time ──
export function useNow(ms = 30_000): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => { const id = setInterval(() => setNow(Date.now()), ms); return () => clearInterval(id); }, [ms]);
  return now;
}

// ── Focus ──
export function keepFocus(find: () => HTMLElement | null): void {
  const put = () => {
    const a = document.activeElement;
    if (a && a !== document.body) return;
    find()?.focus();
  };
  requestAnimationFrame(put);
  // Again once a closing dialog has handed focus back (to an element that may be gone).
  setTimeout(put, 400);
}
export const focusTask = (id: string) => () =>
  document.querySelector<HTMLElement>(`[data-task-id="${CSS.escape(id)}"] [data-task-focus]`);
export const focusTasksHome = () => document.querySelector<HTMLElement>("[data-tasks-home]");

// ── People ──
type Named = { display_name: string };
export function personName(
  people: Map<string, Named> | readonly (Named & { id: string })[] | null | undefined,
  id: string | null | undefined,
  fallback = "Someone",
): string {
  if (!id || !people) return fallback;
  const p = people instanceof Map ? people.get(id) : (people as readonly (Named & { id: string })[]).find((x) => x.id === id);
  return p?.display_name ?? fallback;
}

const AVATAR = { md: "size-9 text-[12px]", sm: "size-6 text-[10px]", xs: "size-5 text-[10px]" } as const;
export function Avatar({
  person, size = "md", title, className,
}: { person: { display_name: string; color: string } | null | undefined; size?: keyof typeof AVATAR; title?: string; className?: string }) {
  if (!person) {
    return <span title={title ?? "Open task"} aria-label={title ?? "Open task"}
      className={cn("grid shrink-0 place-items-center rounded-full border border-dashed border-line-strong text-text-3", AVATAR[size], className)}>?</span>;
  }
  const words = person.display_name.trim().split(/\s+/);
  const initials = (size === "md" ? words.slice(0, 2).map((w) => w[0]).join("") : words[0]?.[0] ?? "").toUpperCase();
  return (
    <span title={title ?? person.display_name}
      className={cn("grid shrink-0 place-items-center rounded-full font-semibold text-black/75", AVATAR[size], className)}
      style={{ background: person.color }}>{initials}</span>
  );
}

// ── Chips ──
export function StatusChip({ status, className }: { status: TaskStatus; className?: string }) {
  return <span className={cn("shrink-0 whitespace-nowrap rounded-md px-1.5 py-0.5 text-[11px] font-medium", STATUS_TONE[status].chip, className)}>{STATUS_LABEL[status]}</span>;
}

export function PriorityFlag({
  priority, always = false, label = true, className,
}: { priority: TaskPriority; always?: boolean; label?: boolean; className?: string }) {
  if (priority === "normal" && !always) return null;
  return (
    <span title={label ? undefined : `${PRIORITY_LABEL[priority]} priority`}
      className={cn("inline-flex shrink-0 items-center gap-1 whitespace-nowrap text-[12px] font-medium", PRIORITY_TONE[priority].text, className)}>
      <Flag size={11} aria-hidden />
      {label ? PRIORITY_LABEL[priority] : <span className="sr-only">{PRIORITY_LABEL[priority]} priority</span>}
    </span>
  );
}

/** Why a task is held up, for a card or a row: "Blocked: …" / "Paused: on break". */
export function stoppedWhy(task: Pick<Task, "status" | "blocked_reason" | "pause_cause">): string | null {
  if (task.status === "blocked" && task.blocked_reason) return `Blocked: ${task.blocked_reason}`;
  if (task.status === "paused" && task.pause_cause && task.pause_cause !== "manual") return `Paused: ${PAUSE_CAUSE_LABEL[task.pause_cause]}`;
  return null;
}

/** "Start at 12:00 PM, due 2:00 PM", either one alone, or what was missed. Null when it has neither. */
export function timeText(start: string | null, due: string | null, late: "due" | "start" | null = null): string | null {
  if (late === "due") return `Overdue, was due ${due}`;
  const from = start && (late ? `Late to start, ${start}` : `Start at ${start}`);
  return from && due ? `${from}, due ${due}` : from || (due && `Due ${due}`) || null;
}
/** The same, for a task's own times. */
export const taskTimes = (t: Task, now: number, tz: string) =>
  timeText(t.start_at && fmtClock(t.start_at, tz), t.due_at && fmtClock(t.due_at, tz), lateFor(t, now));
/** And for a template's. */
export const templateTimes = (t: { start_time: string | null; due_time: string | null }) =>
  timeText(t.start_time && time12(t.start_time.slice(0, 5)), t.due_time && time12(t.due_time.slice(0, 5)));

/** "10:00" and "12:00" from the form fields: the deadline has to come after the start. */
export const timesBad = (start: string, due: string) => !!start && !!due && due <= start;

/** The two time fields of the task forms. Both are optional. */
export function TimeFields({ start, due, disabled, onChange }: {
  start: string; due: string; disabled?: boolean; onChange: (patch: { start?: string; due?: string }) => void;
}) {
  const bad = timesBad(start, due);
  return (
    <div className="grid gap-1.5">
      <div className="grid grid-cols-2 gap-3">
        <Field label="Start at">
          <TimeInput size="md" allowEmpty placeholder="No time" ariaLabel="Start at" value={start} disabled={disabled} onChange={(v) => onChange({ start: v })} />
        </Field>
        <Field label="Finish by">
          <TimeInput size="md" allowEmpty placeholder="No deadline" ariaLabel="Finish by" value={due} disabled={disabled} onChange={(v) => onChange({ due: v })} />
        </Field>
      </div>
      <p className={cn("text-[11px]", bad ? "text-bad" : "text-text-3")}>
        {bad ? "The deadline must be after the start time." : "Both optional. It shows as late if nobody has started 5 minutes after the start, or it isn't done by the deadline."}
      </p>
    </div>
  );
}

export function TaskMeta({
  task, now, tz, reason = false, className,
}: { task: Task; now: number; tz?: string; reason?: boolean; className?: string }) {
  const { workspace } = useApp();
  const zone = tz ?? workspace.timezone;
  const overdue = isOverdue(task, now), times = taskTimes(task, now, zone);
  const worked = workedSeconds(task, now);
  const est = task.est_minutes ? fmtDuration(task.est_minutes * 60) : null;
  const running = task.status === "in_progress" && !!task.session_started_at;
  const why = reason ? stoppedWhy(task) : null;
  const showTime = worked >= 60 || running || !!est;
  if (!times && !task.checklist_total && !task.comments && !showTime && !why) return null;
  return (
    <div className={cn("flex flex-wrap items-center gap-x-3 gap-y-1 text-[12px] text-text-3", className)}>
      {times && (
        <span className={cn("flex items-center gap-1 tabular-nums", overdue && "font-medium text-bad")}>
          {overdue ? <AlertTriangle size={11} aria-hidden /> : <Clock3 size={11} aria-hidden />}
          {times}
        </span>
      )}
      {task.checklist_total > 0 && (
        <span title="Steps done" className={cn("flex items-center gap-1 whitespace-nowrap tabular-nums", task.checklist_done === task.checklist_total && "text-ok")}>
          <ListChecks size={12} aria-hidden />{task.checklist_done}/{task.checklist_total}
        </span>
      )}
      {task.comments > 0 && (
        <span title={task.comments === 1 ? "1 comment" : `${task.comments} comments`} className="flex items-center gap-1 whitespace-nowrap tabular-nums">
          <MessageSquare size={11} aria-hidden />{task.comments}
        </span>
      )}
      {showTime && (
        <span title={worked >= 60 || running ? "Time spent" : "Estimate"} className={cn("flex items-center gap-1 whitespace-nowrap tabular-nums", running && "text-accent")}>
          <Timer size={12} aria-hidden />
          {worked >= 60 || running ? <>{fmtDuration(worked)}{est && <span className="text-text-3"> of {est}</span>}</> : <>Est. {est}</>}
        </span>
      )}
      {why && <span className={cn("min-w-0 basis-full truncate", task.status === "blocked" ? "text-bad" : "text-warn")} title={why}>{why}</span>}
    </div>
  );
}

// ── Actions ──
type Shown = Exclude<TaskAction, "cancel">;
const ICON: Record<Shown, LucideIcon> = {
  claim: Hand, start: Play, pause: Pause, block: Ban, unblock: Check, complete: Check, reopen: RotateCcw,
};
const FAILED: Record<Shown, string> = {
  claim: "Couldn't take the task", start: "Couldn't start the task", pause: "Couldn't pause the task", block: "Couldn't mark the task blocked",
  unblock: "Couldn't unblock the task", complete: "Couldn't complete the task", reopen: "Couldn't reopen the task",
};
const ORDER: Shown[] = ["start", "claim", "pause", "complete", "block", "unblock", "reopen"];
function actionLabel(a: Shown, task: Task): string {
  switch (a) {
    case "claim": return "Take it";
    case "start": return task.status === "paused" ? "Resume" : "Start";
    case "pause": return "Pause";
    case "block": return "Blocked…";
    case "unblock": return "Unblock";
    case "complete": return "Complete";
    case "reopen": return "Reopen";
  }
}

export function TaskActions({
  task, actor, size = "sm", compact = false, onDone, className,
}: {
  task: Task; actor: Actor; size?: "sm" | "md"; compact?: boolean;
  onDone?: (task: Task, action: TaskAction) => void; className?: string;
}) {
  const { me } = useApp();
  const [busy, setBusy] = useState<Shown | null>(null);
  const [blocking, setBlocking] = useState(false);

  const allowed = allowedActions(task, actor);
  // The database refuses a claim from someone whose own workspace is another one.
  const foreign = !!me.workspace_id && me.workspace_id !== task.workspace_id;
  const actions = ORDER.filter((a) => allowed.includes(a) && !(a === "claim" && foreign));
  if (!actions.length && !blocking) return null;

  const primary: Shown | null = actions.includes("start") ? "start"
    : task.status === "in_progress" && actions.includes("complete") ? "complete"
    : actions.includes("claim") ? "claim"
    : null;
  const rest = actions.filter((a) => a !== primary);

  const run = async (a: Shown) => {
    if (busy) return;
    if (a === "block") { setBlocking(true); return; }
    setBusy(a);
    if (a === "start" && task.assignee_id === me.id && !(await okToGo("task", task.workspace_id, task))) { setBusy(null); return; }
    const r = await taskRpc<Task>("task_action", { p_id: task.id, p_action: a, p_reason: null });
    setBusy(null);
    if (!r.ok) { toast.error(FAILED[a], { description: r.error }); return; }
    onDone?.(r.data, a);
  };

  const icon = size === "sm" ? 13 : 14;
  const button = (a: Shown) => {
    const Icon = ICON[a];
    return (
      <Button key={a} size={size} variant={a === primary ? "primary" : "secondary"} loading={busy === a} disabled={!!busy} onClick={() => run(a)}>
        {busy !== a && <Icon size={icon} aria-hidden />}{actionLabel(a, task)}
      </Button>
    );
  };
  const inMenu = compact && (primary ? rest.length > 0 : rest.length > 1);
  const stop = (e: React.SyntheticEvent) => e.stopPropagation();

  return (
    // Menus and the reason dialog render in a portal but still bubble through here, so the card never sees them.
    <div className={cn("flex shrink-0 flex-wrap items-center gap-1.5", className)}
      onClick={stop} onKeyDown={stop} onPointerDown={stop} onDoubleClick={stop}>
      {primary && button(primary)}
      {!inMenu && rest.map(button)}
      {inMenu && (
        <Dropdown.Root>
          <Dropdown.Trigger asChild>
            <Button size={size} variant={primary ? "ghost" : "secondary"} disabled={!!busy} loading={!!busy && busy !== primary}
              aria-label="More actions" title="More actions" className={size === "sm" ? "px-2" : "px-2.5"}>
              {!(busy && busy !== primary) && <MoreHorizontal size={15} aria-hidden />}
            </Button>
          </Dropdown.Trigger>
          <Dropdown.Portal>
            <Dropdown.Content align="end" sideOffset={6} collisionPadding={8} className="menu-panel anim-pop !min-w-[168px]">
              {rest.map((a) => {
                const Icon = ICON[a];
                return <Dropdown.Item key={a} className="menu-item" onSelect={() => run(a)}><Icon size={14} aria-hidden /> {actionLabel(a, task)}</Dropdown.Item>;
              })}
            </Dropdown.Content>
          </Dropdown.Portal>
        </Dropdown.Root>
      )}
      <BlockDialog task={task} open={blocking} onOpenChange={setBlocking} onDone={(t) => onDone?.(t, "block")} />
    </div>
  );
}

// ── "Blocked…" reason ──
export function BlockDialog({
  task, open, onOpenChange, onDone,
}: { task: Task | null; open: boolean; onOpenChange: (v: boolean) => void; onDone?: (task: Task) => void }) {
  if (!task) return null;
  return (
    <Modal open={open} onOpenChange={onOpenChange} title="What is blocking this task?" description={task.title}>
      {/* Mounted fresh each time the dialog opens, so the box starts empty. */}
      <BlockForm task={task} onClose={() => onOpenChange(false)} onDone={onDone} />
    </Modal>
  );
}

function BlockForm({ task, onClose, onDone }: { task: Task; onClose: () => void; onDone?: (task: Task) => void }) {
  const [reason, setReason] = useState("");
  const [saving, setSaving] = useState(false);
  const ready = reason.trim().length > 0;
  const save = async () => {
    if (!ready || saving) return;
    setSaving(true);
    const r = await taskRpc<Task>("task_action", { p_id: task.id, p_action: "block", p_reason: reason.trim() });
    setSaving(false);
    if (!r.ok) { toast.error(FAILED.block, { description: r.error }); return; }
    onClose();
    onDone?.(r.data);
  };
  return (
    <form onSubmit={(e) => { e.preventDefault(); save(); }}>
      <Textarea autoFocus value={reason} maxLength={500} disabled={saving} aria-label="What is blocking this task?"
        placeholder="For example: waiting for the supplier to reply"
        onChange={(e) => setReason(e.target.value)}
        onKeyDown={(e) => { if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) { e.preventDefault(); save(); } }} />
      <p className="mt-1.5 text-[11px] text-text-3">Your team lead sees this on the task and on Team status.</p>
      <div className="mt-5 flex justify-end gap-2">
        <Button type="button" variant="ghost" disabled={saving} onClick={onClose}>Cancel</Button>
        <Button type="submit" variant="primary" loading={saving} disabled={!ready}>Mark as blocked</Button>
      </div>
    </form>
  );
}
