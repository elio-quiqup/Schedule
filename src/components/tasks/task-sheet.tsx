"use client";
// Tasks: the side sheet for one task. Open it with a task id; null closes it.
//
//  TaskSheet({ taskId, onClose })
//
// Top to bottom: title with status and priority, who has it and for how long, the action buttons,
// instructions, steps, people, details, comments, history, and for managers "Remove task".
// The data refreshes live while the sheet is open. Anything being typed (a comment, an edit, a new
// assignee) is kept in this file's own state, so a refresh never wipes it.
import { useMemo, useState } from "react";
import { format, parseISO } from "date-fns";
import { toast } from "sonner";
import { AlertTriangle, Pencil, Send, Trash2 } from "lucide-react";
import { useApp } from "../app-context";
import { Button, Dot, Empty, Field, Input, Modal, Sheet, Skeleton, Switch, Textarea } from "../ui";
import { Select } from "../pickers";
import { cn } from "@/lib/cn";
import { setCached } from "@/lib/cache";
import { can, type Person } from "@/lib/types";
import { fmtClock, hhmmIn } from "@/lib/attendance";
import { ago } from "@/lib/integrations";
import { useWorkspaceData } from "@/lib/use-workspace-data";
import { taskRpc, useTaskDetail, type TaskDetail } from "@/lib/tasks-data";
import {
  PRIORITY_LABEL, PRIORITY_ORDER, describeEvent, fmtDuration, isOverdue, lateFor, workedSeconds,
  type Actor, type Task, type TaskEvent, type TaskPriority,
} from "@/lib/tasks";
import { Avatar, PriorityFlag, StatusChip, TaskActions, TimeFields, focusTasksHome, keepFocus, personName, taskTimes, timesBad, useNow } from "./task-bits";

const SOURCE_TEXT: Record<Task["source"], string> = {
  quick: "Assigned from a template",
  recurring: "Created by a repeating template",
  copy: "Copied from another day",
  one_off: "Added as a one-off task",
};
const PRIORITY_OPTIONS = [...PRIORITY_ORDER].reverse().map((p) => ({ value: p, label: PRIORITY_LABEL[p] }));
const HISTORY_SHOWN = 8;

/** "15 Dec 2026, 3:05 PM" in the workspace's time zone, for hover titles. */
function exactTime(iso: string, tz: string): string {
  return new Intl.DateTimeFormat("en-GB", {
    day: "numeric", month: "short", year: "numeric", hour: "numeric", minute: "2-digit", hour12: true, timeZone: tz,
  }).format(new Date(iso));
}

export function TaskSheet({ taskId, onClose }: { taskId: string | null; onClose: () => void }) {
  const { data, error, reload } = useTaskDetail(taskId);
  // Keep the last task on screen while the sheet slides shut.
  const [kept, setKept] = useState<TaskDetail | null>(null);
  if (taskId && data && kept !== data) setKept(data);
  const detail = taskId ? data : kept;
  const task = detail?.task;

  return (
    <Sheet
      open={!!taskId}
      onOpenChange={(o) => { if (!o) onClose(); }}
      width={460}
      title={task ? <span className="block whitespace-normal break-words">{task.title}</span> : "Task"}
      subtitle={task ? (
        <span className="mt-1 flex flex-wrap items-center gap-2">
          <StatusChip status={task.status} />
          <PriorityFlag priority={task.priority} />
          <span>{format(parseISO(task.date), "EEE d MMM")}</span>
        </span>
      ) : undefined}
    >
      {detail ? (
        <TaskBody key={detail.task.id} detail={detail} onClose={onClose} />
      ) : detail === null ? (
        <Empty title="This task is no longer available.">
          <p>It may have been removed, or you can no longer see it.</p>
          <Button size="sm" className="mt-4" onClick={onClose}>Close</Button>
        </Empty>
      ) : error ? (
        <div className="flex items-center justify-between gap-3 rounded-xl border border-bad/30 bg-bad/10 px-4 py-3 text-[13px]">
          <span className="min-w-0">Couldn&apos;t load this task. {error}</span>
          <Button size="sm" onClick={reload}>Try again</Button>
        </div>
      ) : (
        <div className="grid gap-3" aria-busy="true" aria-label="Loading the task">
          <Skeleton className="h-12" />
          <Skeleton className="h-10 w-2/3" />
          <Skeleton className="h-28" />
          <Skeleton className="h-40" />
        </div>
      )}
    </Sheet>
  );
}

// ── The task ──
function TaskBody({ detail, onClose }: { detail: TaskDetail; onClose: () => void }) {
  const { me, workspace, workspaces } = useApp();
  const { task, events } = detail;
  const { data: ws } = useWorkspaceData(task.workspace_id);
  const now = useNow(30_000);
  const tz = workspaces.find((w) => w.id === task.workspace_id)?.timezone ?? workspace.timezone;

  const people = useMemo(() => new Map((ws?.people ?? []).map((p) => [p.id, p])), [ws?.people]);
  const name = (id: string | null) => (id === me.id ? me.display_name : personName(people, id));
  const actor: Actor = { id: me.id, manage: can(me, "tasks.manage"), teamId: me.team_id };

  // Show the answer of a change at once; the live refresh follows with the history.
  const putTask = (t: Task) =>
    setCached<TaskDetail | null>(`tasks:detail:${t.id}`, (old) => (old ? { ...old, task: t } : null));

  const closed = task.status === "done" || task.status === "not_done" || task.status === "cancelled";
  const involved = task.assignee_id === me.id || task.assistants.includes(me.id);
  const canTick = !closed && (actor.manage || involved);
  const tickWhy = task.status === "done" || task.status === "not_done" ? "Reopen the task to change its steps."
    : task.status === "cancelled" ? "This task was removed, so its steps can't change."
    : "Only the person doing the task, people assisting and managers can tick steps.";
  const team = ws?.teams.find((t) => t.id === task.team_id);
  const comments = events.filter((e) => e.action === "comment");
  const history = events.filter((e) => e.action !== "comment").reverse();

  return (
    <div className="grid gap-4">
      <StateLine task={task} now={now} tz={tz} meId={me.id} people={people} name={name} />
      <TaskActions task={task} actor={actor} size="md" onDone={(t) => putTask(t)} />

      {task.details && (
        <Section title="Instructions">
          <p className="whitespace-pre-wrap break-words text-[13px] leading-relaxed text-text">{task.details}</p>
        </Section>
      )}

      {task.checklist.length > 0 && (
        <Checklist task={task} canTick={canTick} why={tickWhy} tz={tz} name={name} onTask={putTask} />
      )}

      <PeopleSection task={task} people={people} canEdit={actor.manage} closed={closed} name={name} onTask={putTask} />

      <DetailsSection task={task} now={now} tz={tz} team={team} canEdit={actor.manage && task.status !== "cancelled"} onTask={putTask} />

      <Comments taskId={task.id} comments={comments} people={people} now={now} tz={tz} name={name} />

      <History events={history} now={now} tz={tz} name={name} />

      {actor.manage && <RemoveTask task={task} onClose={onClose} />}
    </div>
  );
}

function Section({ title, aside, children }: { title: string; aside?: React.ReactNode; children: React.ReactNode }) {
  return (
    <section className="border-t border-line pt-4">
      <div className="mb-2 flex min-h-6 items-center justify-between gap-2">
        <h3 className="text-[12px] font-medium text-text-2">{title}</h3>
        {aside}
      </div>
      {children}
    </section>
  );
}

// ── Who has it, since when, and why it stopped ──
function StateLine({
  task, now, tz, meId, people, name,
}: { task: Task; now: number; tz: string; meId: string; people: Map<string, Person>; name: (id: string | null) => string }) {
  const mine = task.assignee_id === meId;
  const who = task.assignee_id ? (mine ? "You" : name(task.assignee_id)) : null;
  const whom = mine ? "you" : who;
  const since = ago(task.status_since, now);
  const holder = who ? `${who} ${mine ? "have" : "has"} this.` : "Nobody has taken it yet.";

  let main: string;
  let note: string | null = null;
  switch (task.status) {
    case "todo":
      main = who ? `${holder} Not started yet.` : "Open task. Nobody has taken it yet.";
      break;
    case "in_progress":
      main = `${who ?? "Someone"} ${mine ? "are" : "is"} working on this, started ${since}.`;
      break;
    case "paused":
      main = `Paused ${since}. ${holder}`;
      note = task.pause_cause === "break" ? `It paused when ${whom ?? "they"} went on break. It will not restart by itself.`
        : task.pause_cause === "meeting" ? `It paused when ${whom ?? "they"} went into a meeting. It will not restart by itself.`
        : task.pause_cause === "check_out" ? `It paused when ${whom ?? "they"} checked out. It will not restart by itself.`
        : task.pause_cause === "switched" ? "It paused when another task was started."
        : task.pause_cause === "reassigned" ? (whom ? `It paused when it was given to ${whom}.` : "It paused when it was made an open task.")
        : null;
      break;
    case "blocked":
      main = `Blocked ${since}. ${holder}`;
      break;
    case "done":
      main = task.completed_by
        ? `Completed by ${task.completed_by === meId ? "you" : name(task.completed_by)} ${ago(task.completed_at ?? task.status_since, now)}.`
        : `Completed ${ago(task.completed_at ?? task.status_since, now)}.`;
      break;
    case "not_done":
      main = `Not done. ${who ? `${who} had this.` : "Nobody took it."}`;
      note = "It closed by itself when its day ended. If it was done after all, complete it.";
      break;
    default:
      main = `Removed ${since}.`;
  }

  return (
    <div className="flex items-start gap-2.5">
      <Avatar person={task.assignee_id ? people.get(task.assignee_id) : null} size="sm" className="mt-px" />
      <div className="min-w-0 flex-1 text-[13px]">
        <p title={exactTime(task.status_since, tz)}>{main}</p>
        {note && <p className="mt-0.5 text-[12px] text-warn">{note}</p>}
        {(task.status === "blocked" || task.status === "not_done") && task.blocked_reason && (
          <p className="mt-1.5 whitespace-pre-wrap break-words rounded-xl bg-bad/10 px-3 py-2 text-[13px] text-bad">
            <span className="font-medium">{task.status === "blocked" ? "What is blocking it:" : "What was blocking it:"}</span> {task.blocked_reason}
          </p>
        )}
        {isOverdue(task, now) && (
          <p className="mt-1 flex items-center gap-1 text-[12px] font-medium text-bad">
            <AlertTriangle size={12} aria-hidden /> {taskTimes(task, now, tz)}
          </p>
        )}
      </div>
    </div>
  );
}

// ── Steps ──
function Checklist({
  task, canTick, why, tz, name, onTask,
}: { task: Task; canTick: boolean; why: string; tz: string; name: (id: string | null) => string; onTask: (t: Task) => void }) {
  // Steps being saved: index → the value asked for.
  const [saving, setSaving] = useState<Record<number, boolean>>({});
  const done = task.checklist.filter((c) => c.done).length;

  const toggle = async (index: number, value: boolean) => {
    if (index in saving) return;
    setSaving((s) => ({ ...s, [index]: value }));
    const r = await taskRpc<Task>("task_checklist_set", { p_id: task.id, p_index: index, p_done: value });
    if (r.ok) onTask(r.data);
    else toast.error("Couldn't update the step", { description: r.error });
    setSaving((s) => { const next = { ...s }; delete next[index]; return next; });
  };

  return (
    <Section title="Steps"
      aside={<span className={cn("text-[12px] tabular-nums text-text-3", done === task.checklist.length && "text-ok")}>{done} of {task.checklist.length} done</span>}>
      <ul className="-mx-2 grid">
        {task.checklist.map((c, i) => {
          const checked = i in saving ? saving[i] : c.done;
          return (
            <li key={i}>
              <label
                title={c.done && c.at ? `Ticked by ${name(c.by)}, ${exactTime(c.at, tz)}` : undefined}
                className={cn("flex items-start gap-2.5 rounded-lg px-2 py-1.5 text-[13px]", canTick && "cursor-pointer hover:bg-surface-2")}>
                <input type="checkbox" checked={checked} disabled={!canTick || i in saving}
                  onChange={(e) => toggle(i, e.target.checked)}
                  className="mt-[3px] size-3.5 shrink-0 accent-[var(--accent)]" />
                <span className={cn("min-w-0 break-words", checked && "text-text-3 line-through")}>{c.text}</span>
              </label>
            </li>
          );
        })}
      </ul>
      {!canTick && <p className="mt-1.5 text-[11px] text-text-3">{why}</p>}
    </Section>
  );
}

// ── People ──
function PeopleSection({
  task, people, canEdit, closed, name, onTask,
}: {
  task: Task; people: Map<string, Person>; canEdit: boolean; closed: boolean;
  name: (id: string | null) => string; onTask: (t: Task) => void;
}) {
  // null = not editing. The draft is only set when "Change" is pressed, so live refreshes leave it alone.
  const [draft, setDraft] = useState<{ assignee: string; assistants: string[] } | null>(null);
  const [saving, setSaving] = useState(false);

  // Anyone active in the task's workspace, plus whoever is on the task already.
  const choices = useMemo(() => {
    const on = new Set([task.assignee_id, ...task.assistants]);
    return [...people.values()]
      .filter((p) => (p.active && p.workspace_id === task.workspace_id) || on.has(p.id))
      .sort((a, b) => a.display_name.localeCompare(b.display_name));
  }, [people, task.assignee_id, task.assistants, task.workspace_id]);

  const save = async () => {
    if (!draft || saving) return;
    setSaving(true);
    const r = await taskRpc<Task>("task_reassign", {
      p_id: task.id, p_assignee: draft.assignee || null,
      p_assistants: draft.assistants.filter((id) => id !== draft.assignee),
    });
    setSaving(false);
    if (!r.ok) { toast.error("Couldn't save who is on this task", { description: r.error }); return; }
    onTask(r.data);
    setDraft(null);
  };

  if (draft) {
    const moving = draft.assignee !== (task.assignee_id ?? "");
    const helpers = choices.filter((p) => p.id !== draft.assignee);
    return (
      <Section title="People">
        <form className="grid gap-3" onSubmit={(e) => { e.preventDefault(); save(); }}>
          <Field label="Assigned to"
            hint={moving && task.status === "in_progress" ? "The task is in progress. Moving it stops the timer and pauses it for the new person."
              : !draft.assignee ? "Anyone in the task's team can take an open task." : undefined}>
            <Select ariaLabel="Assigned to" value={draft.assignee}
              onChange={(v) => setDraft({ assignee: v, assistants: draft.assistants.filter((id) => id !== v) })}
              options={[{ value: "", label: "Open task (nobody yet)" }, ...choices.map((p) => ({ value: p.id, label: p.display_name, color: p.color }))]} />
          </Field>
          <div className="grid gap-1.5">
            <span className="text-[12px] font-medium text-text-2">
              Assisting{draft.assistants.length > 0 && <span className="font-normal text-text-3"> · {draft.assistants.length} picked</span>}
            </span>
            {helpers.length === 0 ? (
              <p className="rounded-xl border border-dashed border-line px-3 py-2.5 text-[12px] text-text-3">Nobody else is in this workspace.</p>
            ) : (
              <ul role="group" aria-label="Assisting" className="max-h-44 overflow-y-auto rounded-xl border border-line bg-surface-2 p-1">
                {helpers.map((p) => {
                  const on = draft.assistants.includes(p.id);
                  return (
                    <li key={p.id}>
                      <label className="flex cursor-pointer items-center gap-2.5 rounded-lg px-2 py-1.5 text-[13px] hover:bg-surface-3">
                        <input type="checkbox" checked={on} disabled={saving} className="size-3.5 shrink-0 accent-[var(--accent)]"
                          onChange={() => setDraft({ ...draft, assistants: on ? draft.assistants.filter((id) => id !== p.id) : [...draft.assistants, p.id] })} />
                        <Avatar person={p} size="xs" />
                        <span className="min-w-0 truncate" title={p.full_name !== p.display_name ? p.full_name : undefined}>{p.display_name}</span>
                      </label>
                    </li>
                  );
                })}
              </ul>
            )}
            <span className="text-[11px] text-text-3">People assisting can tick steps and comment. They can&apos;t change the status.</span>
          </div>
          <div className="flex justify-end gap-2">
            <Button type="button" size="sm" variant="ghost" disabled={saving} onClick={() => setDraft(null)}>Cancel</Button>
            <Button type="submit" size="sm" variant="primary" loading={saving}>Save</Button>
          </div>
        </form>
      </Section>
    );
  }

  return (
    <Section title="People"
      aside={canEdit && !closed && !task.team_wide && (
        <Button size="sm" variant="ghost" onClick={() => setDraft({ assignee: task.assignee_id ?? "", assistants: task.assistants })}>
          <Pencil size={13} aria-hidden /> Change
        </Button>
      )}>
      <div className="grid grid-cols-[104px_1fr] items-start gap-x-3 gap-y-2.5 text-[13px]">
        <span className="pt-0.5 text-text-3">Assigned to</span>
        <span className="flex min-w-0 items-center gap-2">
          <Avatar person={task.assignee_id ? people.get(task.assignee_id) : null} size="sm" />
          <span className={cn("min-w-0 truncate", !task.assignee_id && "text-text-2")}>{task.assignee_id ? name(task.assignee_id) : "Open task"}</span>
        </span>
        <span className="pt-0.5 text-text-3">Assisting</span>
        {task.assistants.length === 0 ? <span className="pt-0.5 text-text-3">Nobody</span> : (
          <ul className="grid gap-1.5">
            {task.assistants.map((id) => (
              <li key={id} className="flex min-w-0 items-center gap-2">
                <Avatar person={people.get(id) ?? { display_name: name(id), color: "var(--surface-3)" }} size="sm" />
                <span className="min-w-0 truncate">{name(id)}</span>
              </li>
            ))}
          </ul>
        )}
      </div>
      {task.team_wide && <p className="mt-2 text-[11px] text-text-3">Everyone on shift in the team has their own part of this task.</p>}
      {canEdit && closed && !task.team_wide && <p className="mt-2 text-[11px] text-text-3">Reopen the task to change who is on it.</p>}
    </Section>
  );
}

// ── Details ──
type EditDraft = { title: string; details: string; priority: TaskPriority; start: string; due: string; est: string; offline: boolean };

function DetailsSection({
  task, now, tz, team, canEdit, onTask,
}: {
  task: Task; now: number; tz: string; team: { name: string; color: string } | undefined;
  canEdit: boolean; onTask: (t: Task) => void;
}) {
  const [edit, setEdit] = useState<EditDraft | null>(null);
  const [saving, setSaving] = useState(false);

  if (edit) {
    const est = edit.est.trim() === "" ? null : Number(edit.est);
    const estBad = est !== null && (!Number.isInteger(est) || est <= 0);
    const ready = edit.title.trim().length > 0 && !estBad && !timesBad(edit.start, edit.due);
    const save = async () => {
      if (!ready || saving) return;
      setSaving(true);
      const r = await taskRpc<Task>("task_update", {
        p_id: task.id, p_title: edit.title.trim(), p_details: edit.details.trim() || null,
        p_priority: edit.priority, p_due_time: edit.due || null, p_est_minutes: est, p_offline: edit.offline, p_start_time: edit.start || null,
      });
      setSaving(false);
      if (!r.ok) { toast.error("Couldn't save the task", { description: r.error }); return; }
      onTask(r.data);
      setEdit(null);
    };
    return (
      <Section title="Edit the task">
        <form className="grid gap-3" onSubmit={(e) => { e.preventDefault(); save(); }}>
          <Field label="Title">
            <Input value={edit.title} maxLength={200} disabled={saving} onChange={(e) => setEdit({ ...edit, title: e.target.value })} />
          </Field>
          <Field label="Instructions">
            <Textarea value={edit.details} rows={3} disabled={saving} placeholder="What to do, and anything worth knowing"
              onChange={(e) => setEdit({ ...edit, details: e.target.value })} />
          </Field>
          <div className="grid grid-cols-2 gap-3">
            <Field label="Priority">
              <Select ariaLabel="Priority" value={edit.priority} options={PRIORITY_OPTIONS}
                onChange={(v) => setEdit({ ...edit, priority: v as TaskPriority })} />
            </Field>
            <Field label="Estimate, minutes">
              <Input type="number" inputMode="numeric" min={1} step={1} value={edit.est} disabled={saving} placeholder="None"
                aria-invalid={estBad} className={cn(estBad && "border-bad/60")}
                onChange={(e) => setEdit({ ...edit, est: e.target.value })} />
            </Field>
          </div>
          {estBad && <p className="-mt-1 text-[11px] text-bad">The estimate is a whole number of minutes, or leave it empty.</p>}
          <TimeFields start={edit.start} due={edit.due} disabled={saving} onChange={(p) => setEdit({ ...edit, ...p })} />
          <label className="flex items-center justify-between gap-4 rounded-xl bg-surface-2 px-4 py-3">
            <span>
              <span className="block text-[13px] font-medium">Takes them off chats and calls</span>
              <span className="block text-[12px] text-text-3">Starting it warns them if few teammates would be left. Turn off for work done between chats.</span>
            </span>
            <Switch checked={edit.offline} onChange={(v) => setEdit({ ...edit, offline: v })} label="Takes them off chats and calls" />
          </label>
          <div className="flex justify-end gap-2">
            <Button type="button" size="sm" variant="ghost" disabled={saving} onClick={() => setEdit(null)}>Cancel</Button>
            <Button type="submit" size="sm" variant="primary" loading={saving} disabled={!ready}>Save</Button>
          </div>
        </form>
      </Section>
    );
  }

  const worked = workedSeconds(task, now);
  const running = task.status === "in_progress" && !!task.session_started_at;
  const late = lateFor(task, now);
  return (
    <Section title="Details"
      aside={canEdit && (
        <Button size="sm" variant="ghost" onClick={() => setEdit({
          title: task.title, details: task.details ?? "", priority: task.priority,
          start: hhmmIn(task.start_at, tz), due: hhmmIn(task.due_at, tz), est: task.est_minutes ? String(task.est_minutes) : "", offline: task.offline,
        })}>
          <Pencil size={13} aria-hidden /> Edit
        </Button>
      )}>
      <dl className="grid grid-cols-[104px_1fr] gap-x-3 gap-y-2 text-[13px]">
        <dt className="text-text-3">Date</dt>
        <dd>{format(parseISO(task.date), "EEEE d MMM yyyy")}</dd>
        <dt className="text-text-3">Team</dt>
        <dd className="flex min-w-0 items-center gap-2">
          {team ? <><Dot color={team.color} /><span className="truncate">{team.name}</span></> : <span className="text-text-3">No team</span>}
        </dd>
        <dt className="text-text-3">Priority</dt>
        <dd><PriorityFlag priority={task.priority} always className="text-[13px]" /></dd>
        <dt className="text-text-3">Start at</dt>
        <dd className={cn("tabular-nums", late === "start" && "font-medium text-bad")}>
          {task.start_at ? <>{fmtClock(task.start_at, tz)}{late === "start" && " · not started"}</> : <span className="text-text-3">No time set</span>}
        </dd>
        <dt className="text-text-3">Deadline</dt>
        <dd className={cn("tabular-nums", late === "due" && "font-medium text-bad")}>
          {task.due_at ? <>{fmtClock(task.due_at, tz)}{late === "due" && " · overdue"}</> : <span className="text-text-3">None</span>}
        </dd>
        <dt className="text-text-3">Estimate</dt>
        <dd className="tabular-nums">{task.est_minutes ? fmtDuration(task.est_minutes * 60) : <span className="text-text-3">None</span>}</dd>
        <dt className="text-text-3">Time spent</dt>
        <dd className={cn("tabular-nums", running && "font-medium text-accent")}>
          {fmtDuration(worked)}{running && <span className="font-normal text-text-3"> · timer running</span>}
        </dd>
        <dt className="text-text-3">Chats and calls</dt>
        <dd>{task.offline ? "Off while doing it" : "Stays on"}</dd>
        <dt className="text-text-3">Where it came from</dt>
        <dd>{SOURCE_TEXT[task.source] ?? "Added by hand"}</dd>
      </dl>
    </Section>
  );
}

// ── Comments ──
function Comments({
  taskId, comments, people, now, tz, name,
}: {
  taskId: string; comments: TaskEvent[]; people: Map<string, Person>; now: number; tz: string;
  name: (id: string | null) => string;
}) {
  const [text, setText] = useState("");
  const [sending, setSending] = useState(false);
  const ready = text.trim().length > 0;

  const send = async () => {
    if (!ready || sending) return;
    setSending(true);
    const r = await taskRpc("task_comment", { p_id: taskId, p_body: text.trim() });
    setSending(false);
    if (!r.ok) { toast.error("Couldn't send the comment", { description: r.error }); return; }
    setText("");
  };

  return (
    <Section title="Comments" aside={comments.length > 0 && <span className="text-[12px] tabular-nums text-text-3">{comments.length}</span>}>
      {comments.length === 0 ? (
        <p className="text-[13px] text-text-3">No comments yet. Ask a question or leave a note for the team.</p>
      ) : (
        <ul className="grid gap-3">
          {comments.map((c) => {
            const body = typeof c.detail?.body === "string" ? c.detail.body : "";
            return (
              <li key={c.id} className="flex items-start gap-2.5">
                <Avatar person={c.actor_id ? people.get(c.actor_id) : null} size="sm" title={name(c.actor_id)} className="mt-0.5" />
                <div className="min-w-0 flex-1">
                  <div className="flex items-baseline gap-2 text-[12px]">
                    <span className="truncate font-medium">{name(c.actor_id)}</span>
                    <span className="shrink-0 text-text-3" title={exactTime(c.at, tz)}>{ago(c.at, now)}</span>
                  </div>
                  <p className="mt-0.5 whitespace-pre-wrap break-words text-[13px]">{body}</p>
                </div>
              </li>
            );
          })}
        </ul>
      )}
      <form className="mt-3" onSubmit={(e) => { e.preventDefault(); send(); }}>
        <Textarea value={text} rows={2} maxLength={2000} disabled={sending} aria-label="Write a comment" placeholder="Write a comment"
          className="min-h-16"
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => { if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) { e.preventDefault(); send(); } }} />
        <div className="mt-2 flex items-center justify-between gap-2">
          <span className="text-[11px] text-text-3">Ctrl + Enter sends</span>
          <Button type="submit" size="sm" loading={sending} disabled={!ready}>
            {!sending && <Send size={13} aria-hidden />} Send
          </Button>
        </div>
      </form>
    </Section>
  );
}

// ── History ──
function History({
  events, now, tz, name,
}: { events: TaskEvent[]; now: number; tz: string; name: (id: string | null) => string }) {
  const [all, setAll] = useState(false);
  const shown = all ? events : events.slice(0, HISTORY_SHOWN);
  return (
    <Section title="History">
      {events.length === 0 ? (
        <p className="text-[13px] text-text-3">Nothing has happened on this task yet.</p>
      ) : (
        <ul className="grid gap-2">
          {shown.map((e) => (
            <li key={e.id} className="flex items-baseline gap-3 text-[13px]">
              <span className="min-w-0 flex-1 break-words text-text-2">{describeEvent(e, name)}</span>
              <span className="shrink-0 whitespace-nowrap text-[12px] tabular-nums text-text-3" title={exactTime(e.at, tz)}>{ago(e.at, now)}</span>
            </li>
          ))}
        </ul>
      )}
      {events.length > HISTORY_SHOWN && (
        <button type="button" className="press mt-2 text-[12px] text-accent hover:underline" onClick={() => setAll(!all)}>
          {all ? "Show less" : `Show all ${events.length}`}
        </button>
      )}
    </Section>
  );
}

// ── Remove (managers) ──
function RemoveTask({ task, onClose }: { task: Task; onClose: () => void }) {
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);

  if (task.status === "cancelled") {
    return (
      <p className="border-t border-line pt-4 text-[12px] text-text-3">
        This task was removed, so it is not on the board or in the lists. Press Reopen at the top to bring it back.
      </p>
    );
  }

  const remove = async () => {
    if (busy) return;
    setBusy(true);
    const r = await taskRpc("task_action", { p_id: task.id, p_action: "cancel", p_reason: null });
    setBusy(false);
    if (!r.ok) { toast.error("Couldn't remove the task", { description: r.error }); return; }
    setConfirm(false);
    onClose();
    // The card that opened the sheet is gone, so focus would fall to the page: put it on the page heading.
    keepFocus(focusTasksHome);
    // The sheet closes, so say what happened and offer the way back.
    toast.success("Task removed", {
      description: task.title,
      action: {
        label: "Undo",
        onClick: async () => {
          // task_restore puts it back exactly as it was: status, blocked reason, pause cause, who completed it.
          const u = await taskRpc("task_restore", { p_id: task.id });
          if (!u.ok) toast.error("Couldn't bring the task back", { description: u.error });
        },
      },
    });
  };

  return (
    <div className="border-t border-line pt-3">
      <button type="button" onClick={() => setConfirm(true)}
        className="press flex h-8 items-center gap-1.5 rounded-lg text-[12px] text-text-3 hover:text-bad">
        <Trash2 size={13} aria-hidden /> Remove task
      </button>
      <Modal open={confirm} onOpenChange={(v) => { if (!busy) setConfirm(v); }} title="Remove this task?"
        description={`“${task.title}” leaves the board and the lists. Its history and time spent are kept. You can undo this straight after.`}
        footer={<>
          <Button variant="ghost" disabled={busy} onClick={() => setConfirm(false)}>Keep it</Button>
          <Button variant="danger" loading={busy} onClick={remove}>Remove task</Button>
        </>} />
    </div>
  );
}
