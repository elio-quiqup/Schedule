"use client";
// My tasks: the signed-in person's day.
//  - "Working on": the one task in progress, with a running timer, its steps to tick, and Pause / Complete / Blocked.
//  - Then Up next, Paused or blocked (with why), Assisting, Open tasks for my team (Take it), and Done (folded).
import { useMemo, useState } from "react";
import { format, parseISO } from "date-fns";
import { toast } from "sonner";
import { Check, ChevronDown, ChevronRight, Loader2 } from "lucide-react";
import { useApp } from "../app-context";
import { Button, Empty, Skeleton } from "../ui";
import { cn } from "@/lib/cn";
import { can } from "@/lib/types";
import { todayIn } from "@/lib/attendance";
import { taskRpc, useTasks } from "@/lib/tasks-data";
import { useWorkspaceData } from "@/lib/use-workspace-data";
import { fmtDuration, sortTasks, workedSeconds, type Actor, type PauseCause, type Task } from "@/lib/tasks";
import { Avatar, PriorityFlag, StatusChip, TaskActions, TaskMeta, focusTask, keepFocus, personName, useNow } from "./task-bits";
import { useFreshTasks } from "./task-board";

// Why a task of mine is paused. "manual" and "switched" can be a manager's doing, so they never say "you".
// No cause: it was unblocked or reopened, and is ready to pick up again.
const PAUSED_WHY: Record<PauseCause, string> = {
  manual: "Paused by hand",
  switched: "Paused when another task was started",
  break: "Paused when you went on break",
  meeting: "Paused when you went into a meeting",
  check_out: "Paused when you checked out",
  reassigned: "Paused when it was given to you",
};
const pausedWhy = (cause: PauseCause | null) => (cause ? PAUSED_WHY[cause] : "Paused, ready to pick up again");

export function MyTasks({ date, onOpen }: { date: string; onOpen: (taskId: string) => void }) {
  const { me, workspace } = useApp();
  const { data: ws } = useWorkspaceData(workspace.id);
  const { data: listed, error, loading, reload } = useTasks(workspace.id, date);
  const [tasks, accept] = useFreshTasks(listed);
  // Start, Pause, Blocked… move a task to another section; keep keyboard focus on it there.
  const changed = (t: Task) => { accept(t); keepFocus(focusTask(t.id)); };
  const now = useNow();
  const [showDone, setShowDone] = useState(false);
  const actor: Actor = useMemo(() => ({ id: me.id, manage: can(me, "tasks.manage"), teamId: me.team_id }), [me]);
  const isToday = date === todayIn(workspace.timezone);

  const s = useMemo(() => {
    const all = sortTasks(tasks ?? [], now);
    const own = all.filter((t) => t.assignee_id === me.id);
    return {
      working: own.find((t) => t.status === "in_progress") ?? null,
      next: own.filter((t) => t.status === "todo"),
      held: own.filter((t) => t.status === "paused" || t.status === "blocked"),
      assisting: all.filter((t) => t.assistants.includes(me.id) && t.status !== "done" && t.status !== "not_done"),
      open: all.filter((t) => t.assignee_id === null && t.status !== "done" && t.status !== "not_done" && !!me.team_id && t.team_id === me.team_id),
      done: own.filter((t) => t.status === "done"),
      notDone: own.filter((t) => t.status === "not_done"),
    };
  }, [tasks, now, me.id, me.team_id]);

  if (error && !tasks) {
    return (
      <div className="mt-5 flex items-center justify-between gap-3 rounded-xl border border-bad/30 bg-bad/10 px-4 py-3 text-[13px]">
        <span>Couldn&apos;t load your tasks. {error}</span>
        <Button size="sm" loading={loading} onClick={reload}>Try again</Button>
      </div>
    );
  }
  if (!tasks) {
    return (
      <div className="mt-5 grid gap-3">
        <Skeleton className="h-40 rounded-2xl" />
        <Skeleton className="h-14 rounded-2xl" /><Skeleton className="h-14 rounded-2xl" /><Skeleton className="h-14 rounded-2xl" />
      </div>
    );
  }

  const mineCount = (s.working ? 1 : 0) + s.next.length + s.held.length + s.assisting.length + s.done.length + s.notDone.length;
  const left = (s.working ? 1 : 0) + s.next.length + s.held.length;
  const day = isToday ? "today" : `on ${format(parseISO(date), "EEE d MMM")}`;
  const name = (id: string | null) => personName(ws?.people, id);
  const row = (t: Task, opts: { why?: string | null; who?: boolean } = {}) => (
    <TaskRow key={t.id} task={t} actor={actor} now={now} onOpen={onOpen} onChanged={changed} why={opts.why}
      who={opts.who ? { label: t.assignee_id ? name(t.assignee_id) : "Open task", person: t.assignee_id ? ws?.people.find((p) => p.id === t.assignee_id) ?? null : null } : undefined} />
  );

  return (
    <div className="mt-5 grid gap-6">
      {mineCount === 0 ? (
        <Empty title={`Nothing assigned to you ${day}`}>
          {s.open.length > 0
            ? "There are open tasks for your team below. Take one to get going."
            : "When your team lead gives you a task, it shows up here."}
        </Empty>
      ) : (
        <p className="-mb-3 text-[12px] text-text-3">
          {left === 0 && !s.notDone.length ? `All done ${day}.` : [
            left > 0 && `${left} ${left === 1 ? "task" : "tasks"} left ${day}`,
            s.done.length > 0 && `${s.done.length} done`,
            s.notDone.length > 0 && `${s.notDone.length} not done`,
          ].filter(Boolean).join(" · ")}
        </p>
      )}

      {/* Wide screens: your own work on the left, assisting / open / done on the right. */}
      <div className="grid items-start gap-6 xl:grid-cols-[minmax(0,1.5fr)_minmax(0,1fr)]">
      <div className="grid gap-6">
      {s.working && <WorkingCard task={s.working} actor={actor} onOpen={onOpen} onChanged={changed} />}
      {!s.working && isToday && s.next.length + s.held.length > 0 && (
        <p className="rounded-2xl border border-dashed border-line-strong px-4 py-3 text-[13px] text-text-2">
          You&apos;re not working on a task right now. Start one below.
        </p>
      )}

      {s.next.length > 0 && <Section title="Up next" count={s.next.length}>{s.next.map((t) => row(t))}</Section>}
      {s.held.length > 0 && (
        <Section title="Paused or blocked" count={s.held.length}>
          {s.held.map((t) => row(t, {
            why: t.status === "blocked" ? `Blocked: ${t.blocked_reason ?? "no reason given"}` : pausedWhy(t.pause_cause),
          }))}
        </Section>
      )}
      {s.notDone.length > 0 && (
        <Section title="Not done" count={s.notDone.length} hint="Closed when the day ended. Did one after all? Complete it.">
          {s.notDone.map((t) => row(t, { why: t.blocked_reason ? `Was blocked: ${t.blocked_reason}` : null }))}
        </Section>
      )}
      </div>
      <div className="grid gap-6">
      {s.assisting.length > 0 && (
        <Section title="Assisting" count={s.assisting.length} hint="You can tick steps and comment. The person who has the task changes its status.">
          {s.assisting.map((t) => row(t, { who: true }))}
        </Section>
      )}
      {s.open.length > 0 && (
        <Section title="Open tasks for my team" count={s.open.length} hint="Nobody has these yet.">
          {s.open.map((t) => row(t))}
        </Section>
      )}
      {s.done.length > 0 && (
        <section>
          <button onClick={() => setShowDone((v) => !v)} aria-expanded={showDone}
            className="press flex items-center gap-1.5 rounded-lg py-1 pr-2 text-[13px] font-semibold hover:text-text">
            {showDone ? <ChevronDown size={14} className="text-text-3" /> : <ChevronRight size={14} className="text-text-3" />}
            Done <span className="font-normal tabular-nums text-text-3">{s.done.length}</span>
          </button>
          {showDone && <div className="mt-2 overflow-hidden rounded-2xl border border-line bg-surface">{s.done.map((t) => row(t))}</div>}
        </section>
      )}
      </div>
      </div>
    </div>
  );
}

function Section({ title, count, hint, children }: { title: string; count: number; hint?: string; children: React.ReactNode }) {
  return (
    <section>
      <div className="mb-2 flex items-baseline gap-2">
        <h2 className="text-[13px] font-semibold">{title}</h2>
        <span className="text-[12px] tabular-nums text-text-3">{count}</span>
        {hint && <span className="min-w-0 truncate text-[12px] text-text-3">· {hint}</span>}
      </div>
      <div className="overflow-hidden rounded-2xl border border-line bg-surface">{children}</div>
    </section>
  );
}

function TaskRow({ task, actor, now, onOpen, onChanged, why, who }: {
  task: Task; actor: Actor; now: number; onOpen: (taskId: string) => void; onChanged: (t: Task) => void;
  why?: string | null; who?: { label: string; person: { display_name: string; color: string } | null };
}) {
  return (
    // A click anywhere on the row opens it; for keyboards the title is the button (its click reaches the row).
    <div data-task-id={task.id} onClick={() => onOpen(task.id)}
      className="flex cursor-pointer flex-wrap items-center gap-x-3 gap-y-2 border-b border-line px-4 py-3 text-left transition-colors last:border-b-0 hover:bg-surface-2">
      <div className="min-w-0 flex-1 basis-64">
        <div className="flex min-w-0 items-center gap-2">
          <button type="button" data-task-focus
            className={cn("min-w-0 truncate text-left text-[13px] font-medium", task.status === "done" && "text-text-2 line-through decoration-text-3")}>{task.title}</button>
          <PriorityFlag priority={task.priority} label={false} />
          {(task.status === "blocked" || task.status === "paused" || who) && <StatusChip status={task.status} />}
        </div>
        {why && <p className={cn("mt-0.5 truncate text-[12px]", task.status === "blocked" ? "text-bad" : "text-warn")} title={why}>{why}</p>}
        {who && (
          <p className="mt-1 flex items-center gap-1.5 text-[12px] text-text-2">
            <Avatar person={who.person} size="xs" title={who.label} />{who.label}
          </p>
        )}
        <TaskMeta task={task} now={now} className="mt-1" />
      </div>
      <TaskActions task={task} actor={actor} compact onDone={(t) => onChanged(t)} className="ml-auto flex-nowrap" />
    </div>
  );
}

// ── The task in progress ──
function clock(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${Math.floor(s / 3600)}:${pad(Math.floor((s % 3600) / 60))}:${pad(s % 60)}`;
}
function Timer({ task }: { task: Task }) {
  const now = useNow(1000);
  const worked = workedSeconds(task, now);
  const over = !!task.est_minutes && worked > task.est_minutes * 60;
  return (
    <div className="shrink-0 text-right">
      <div role="timer" aria-label="Time spent" className="text-[28px] font-semibold leading-none tabular-nums">{clock(worked)}</div>
      <div className={cn("mt-1 text-[12px]", over ? "text-warn" : "text-text-3")}>
        {task.est_minutes ? `${over ? "over the" : "of"} ${fmtDuration(task.est_minutes * 60)} estimate` : "time spent"}
      </div>
    </div>
  );
}

function WorkingCard({ task, actor, onOpen, onChanged }: {
  task: Task; actor: Actor; onOpen: (taskId: string) => void; onChanged: (t: Task) => void;
}) {
  const now = useNow();
  const [saving, setSaving] = useState<number | null>(null);
  const tick = async (index: number, done: boolean) => {
    if (saving !== null) return;
    setSaving(index);
    const r = await taskRpc<Task>("task_checklist_set", { p_id: task.id, p_index: index, p_done: done });
    setSaving(null);
    if (!r.ok) { toast.error("Couldn't save that step", { description: r.error }); return; }
    onChanged(r.data);
  };
  return (
    <section aria-label="Working on" data-task-id={task.id} className="rounded-2xl border border-accent/40 bg-accent/5 p-5">
      <div className="flex items-start gap-4">
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2 text-[12px] font-medium text-accent">
            <span className="size-1.5 animate-pulse rounded-full bg-accent" /> Working on
            <PriorityFlag priority={task.priority} />
          </div>
          {/* Focus lands here when a task has just been started from the list below. */}
          <h2 tabIndex={-1} data-task-focus className="mt-1.5 break-words text-[18px] font-semibold leading-snug tracking-tight">{task.title}</h2>
          {task.details && <p className="mt-1 line-clamp-3 whitespace-pre-line text-[13px] text-text-2">{task.details}</p>}
        </div>
        <Timer task={task} />
      </div>
      {/* Due time and comments only: the timer and the steps are already on this card. */}
      <TaskMeta task={{ ...task, est_minutes: null, worked_seconds: 0, session_started_at: null, status: "todo", checklist_total: 0 }} now={now} className="mt-2" />

      {task.checklist.length > 0 && (
        <ul className="mt-4 divide-y divide-line overflow-hidden rounded-xl border border-line bg-surface">
          {task.checklist.map((c, i) => (
            <li key={i}>
              <button role="checkbox" aria-checked={c.done} disabled={saving !== null} onClick={() => tick(i, !c.done)}
                className="flex w-full items-center gap-2.5 px-3 py-2 text-left text-[13px] hover:bg-surface-2 disabled:cursor-default">
                <span className={cn("grid size-4 shrink-0 place-items-center rounded border", c.done ? "border-accent bg-accent text-accent-ink" : "border-line-strong")}>
                  {saving === i ? <Loader2 size={10} className="animate-spin" /> : c.done && <Check size={11} />}
                </span>
                <span className={cn("min-w-0 break-words", c.done && "text-text-3 line-through")}>{c.text}</span>
              </button>
            </li>
          ))}
        </ul>
      )}

      <div className="mt-4 flex flex-wrap items-center gap-2">
        <TaskActions task={task} actor={actor} size="md" onDone={(t) => onChanged(t)} />
        <Button variant="ghost" className="ml-auto" onClick={() => onOpen(task.id)}>Details</Button>
      </div>
    </section>
  );
}
