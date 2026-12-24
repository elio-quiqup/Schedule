"use client";
// Tasks board: one column per status, cards you can drag between them.
//  - A card can be dragged only when this person may move it somewhere; while dragging, the columns it
//    may go to are outlined and the others fade. Dropping on Blocked asks for the reason first.
//  - Nothing moves until the database says yes: the card stays where it is (dimmed) while the move is
//    saved, and stays there with a message if the move is refused.
//  - Every move is also on the card's buttons and "More actions" menu, for keyboard and touch.
import { useCallback, useMemo, useState } from "react";
import { toast } from "sonner";
import { Loader2 } from "lucide-react";
import { cn } from "@/lib/cn";
import { okToGo } from "@/lib/availability";
import { taskRpc } from "@/lib/tasks-data";
import {
  BOARD_STATUSES, STATUS_LABEL, STATUS_TONE, canDrop, groupByStatus, sortTasks,
  type Actor, type Task, type TaskAction, type TaskStatus, type TeamTask,
} from "@/lib/tasks";
import type { Person, Team } from "@/lib/types";
import { TeamTaskCard } from "./team-task";
import { Avatar, BlockDialog, PriorityFlag, TaskActions, TaskMeta, focusTask, keepFocus } from "./task-bits";

/** The listed tasks, each replaced by the copy a just-finished action returned when that copy is newer.
 *  Lets a view show the result at once instead of waiting for the list to refresh.
 *  Returns [tasks, accept]; pass accept as onChanged / onDone. */
export function useFreshTasks(tasks: Task[] | undefined): [Task[] | undefined, (t: Task) => void] {
  const [newer, setNewer] = useState<Record<string, Task>>({});
  const accept = useCallback((t: Task) => { if (t?.id) setNewer((m) => ({ ...m, [t.id]: t })); }, []);
  const merged = useMemo(() => tasks?.map((t) => {
    const n = newer[t.id];
    return n && Date.parse(n.updated_at) > Date.parse(t.updated_at) ? n : t;
  }), [tasks, newer]);
  return [merged, accept];
}

const EMPTY_HINT: Record<TaskStatus, string> = {
  todo: "Nothing waiting to start", in_progress: "Nobody is working on a task", paused: "Nothing paused",
  blocked: "Nothing blocked", done: "Nothing finished yet", not_done: "", cancelled: "",
};
const DROP_HINT: Partial<Record<TaskAction, string>> = {
  start: "Drop here to start", pause: "Drop here to pause", block: "Drop here to mark it blocked",
  unblock: "Drop here to unblock", complete: "Drop here to complete", reopen: "Drop here to reopen",
};

export function TaskBoard({
  tasks, groups = [], people, teams, actor, now, onOpen, onOpenGroup, onChanged,
}: {
  tasks: Task[];
  /** Whole-team tasks: one card each, first in their column. */ groups?: TeamTask[]; onOpenGroup?: (key: string) => void;
  people: Person[]; teams: Team[]; actor: Actor; now: number;
  onOpen: (taskId: string) => void;
  /** Gets the updated task after a move or a button press, before the list refreshes. */
  onChanged?: (task: Task) => void;
}) {
  const peopleById = useMemo(() => new Map(people.map((p) => [p.id, p])), [people]);
  const teamsById = useMemo(() => new Map(teams.map((t) => [t.id, t])), [teams]);
  const columns = useMemo(() => groupByStatus(tasks), [tasks]);
  // First, because it is what is left to look at on a day that has ended.
  const shown = columns.not_done.length || groups.some((g) => g.status === "not_done") ? ["not_done" as const, ...BOARD_STATUSES] : BOARD_STATUSES;
  const [dragId, setDragId] = useState<string | null>(null);
  const [over, setOver] = useState<TaskStatus | null>(null);
  const [moving, setMoving] = useState<Set<string>>(() => new Set());
  const [blocking, setBlocking] = useState<Task | null>(null);

  const dragged = dragId ? tasks.find((t) => t.id === dragId) ?? null : null;
  // A moved card is drawn again in its new column; keep keyboard focus on it.
  const changed = (t: Task) => { onChanged?.(t); keepFocus(focusTask(t.id)); };
  const endDrag = () => { setDragId(null); setOver(null); };

  const move = async (task: Task, to: TaskStatus) => {
    const action = canDrop(task, to, actor);
    if (!action || moving.has(task.id)) return;
    if (action === "block") { setBlocking(task); return; }
    setMoving((s) => new Set(s).add(task.id));
    if (action === "start" && task.assignee_id === actor.id && !(await okToGo("task", task.workspace_id, task))) {
      setMoving((s) => { const n = new Set(s); n.delete(task.id); return n; });
      return;
    }
    const r = await taskRpc<Task>("task_action", { p_id: task.id, p_action: action, p_reason: null });
    setMoving((s) => { const n = new Set(s); n.delete(task.id); return n; });
    if (!r.ok) { toast.error(`Couldn't move “${task.title}” to ${STATUS_LABEL[to]}`, { description: r.error }); return; }
    changed(r.data);
  };

  return (
    <div className="mt-3 snap-x snap-mandatory overflow-x-auto scroll-px-1 pb-2 md:snap-none">
      <div className={cn("grid gap-3", shown.length > 5 ? "min-w-[1340px] grid-cols-6" : "min-w-[1120px] grid-cols-5")}>
        {shown.map((status) => {
          const items = sortTasks(columns[status], now), whole = groups.filter((g) => g.status === status), count = items.length + whole.length;
          const action = dragged ? canDrop(dragged, status, actor) : null;
          const legal = !!action;
          const home = dragged?.status === status;
          return (
            <section key={status} aria-label={`${STATUS_LABEL[status]}, ${count}`}
              onDragOver={(e) => {
                if (!legal) return;
                e.preventDefault();
                e.dataTransfer.dropEffect = "move";
                if (over !== status) setOver(status);
              }}
              onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setOver((o) => (o === status ? null : o)); }}
              onDrop={(e) => {
                if (!legal || !dragged) return;
                e.preventDefault();
                const task = dragged;
                endDrag();
                void move(task, status);
              }}
              className={cn("flex min-h-64 snap-start flex-col rounded-2xl border p-2 transition-colors",
                !dragged ? "border-line bg-surface-2/40"
                  : legal ? (over === status ? "border-accent/60 bg-accent/10" : "border-dashed border-accent/40 bg-surface-2/40")
                  : home ? "border-line bg-surface-2/40" : "border-line bg-surface-2/40 opacity-50")}>
              <header className="flex items-center gap-2 px-1.5 pb-2 pt-1">
                <span className={cn("size-2 rounded-full", STATUS_TONE[status].dot)} />
                <h2 className="text-[13px] font-semibold">{STATUS_LABEL[status]}</h2>
                <span className="text-[12px] tabular-nums text-text-3">{count}</span>
              </header>
              <div className="flex flex-1 flex-col gap-2">
                {legal && (
                  <p className={cn("rounded-xl border border-dashed px-3 py-2.5 text-center text-[12px]",
                    over === status ? "border-accent/60 text-text" : "border-line-strong text-text-3")}>{DROP_HINT[action!]}</p>
                )}
                {whole.map((g) => <TeamTaskCard key={g.key} g={g} people={peopleById} team={teamsById.get(g.first.team_id ?? "")} onOpen={() => onOpenGroup?.(g.key)} />)}
                {items.map((t) => {
                  const canDrag = !moving.has(t.id) && BOARD_STATUSES.some((s) => canDrop(t, s, actor));
                  return (
                    <TaskCard key={t.id} task={t} people={peopleById} team={t.team_id ? teamsById.get(t.team_id) : undefined}
                      actor={actor} now={now} onOpen={onOpen} onChanged={changed}
                      busy={moving.has(t.id)} dragging={dragId === t.id} draggable={canDrag}
                      onDragStart={(e) => {
                        e.dataTransfer.setData("text/plain", t.id);
                        e.dataTransfer.effectAllowed = "move";
                        // After the browser has taken its picture of the card, so the fade doesn't cancel the drag.
                        setTimeout(() => setDragId(t.id), 0);
                      }}
                      onDragEnd={endDrag} />
                  );
                })}
                {count === 0 && !legal && (
                  <p className="px-3 py-6 text-center text-[12px] text-text-3">{EMPTY_HINT[status]}</p>
                )}
              </div>
            </section>
          );
        })}
      </div>
      <BlockDialog task={blocking} open={!!blocking} onDone={changed}
        onOpenChange={(v) => {
          if (v || !blocking) return;
          // Opened by a drop, so there is no button to hand focus back to: use the card.
          keepFocus(focusTask(blocking.id));
          setBlocking(null);
        }} />
    </div>
  );
}

export function TaskCard({
  task, people, team, actor, now, onOpen, onChanged, draggable = false, dragging = false, busy = false, onDragStart, onDragEnd,
}: {
  task: Task; people: Map<string, Person>; team?: Team; actor: Actor; now: number;
  onOpen: (taskId: string) => void; onChanged?: (task: Task) => void;
  draggable?: boolean; dragging?: boolean; busy?: boolean;
  onDragStart?: (e: React.DragEvent<HTMLDivElement>) => void; onDragEnd?: () => void;
}) {
  const assignee = task.assignee_id ? people.get(task.assignee_id) : null;
  const helpers = task.assistants.map((id) => people.get(id)).filter((p): p is Person => !!p);
  return (
    // A click anywhere on the card opens it. For keyboards and screen readers the title is the button, so the
    // team, status, due time and who has it are read as they are, and the action buttons stay real buttons.
    <div data-task-id={task.id} aria-busy={busy}
      draggable={draggable} onDragStart={onDragStart} onDragEnd={onDragEnd}
      onClick={() => onOpen(task.id)}
      className={cn("rounded-xl border border-line bg-surface p-3 text-left transition-colors hover:border-line-strong",
        draggable ? "cursor-grab active:cursor-grabbing" : "cursor-pointer", (dragging || busy) && "opacity-50")}>
      <div className="flex items-center gap-1.5 text-[11px] text-text-3">
        <span className="size-1.5 shrink-0 rounded-full" style={{ background: team?.color ?? "#8a8a8a" }} />
        <span className="min-w-0 truncate">{team?.name ?? "No team"}</span>
        <span className="ml-auto flex shrink-0 items-center gap-1.5">
          {busy && <Loader2 size={12} className="animate-spin" aria-label="Saving" />}
          <PriorityFlag priority={task.priority} label={false} />
        </span>
      </div>
      {/* No handler of its own: its click (mouse, Enter or Space) reaches the card's. */}
      <button type="button" data-task-focus className="mt-1 line-clamp-2 w-full break-words text-left text-[13px] font-medium leading-snug">{task.title}</button>
      <TaskMeta task={task} now={now} reason className="mt-1.5" />
      {/* The buttons move to their own line when the name and helpers need the room. */}
      <div className="mt-2.5 flex flex-wrap items-center gap-2">
        <div className="flex max-w-full items-center gap-2">
        <Avatar person={assignee} size="sm" title={task.assignee_id && !assignee ? "Someone" : undefined} />
        <span className={cn("min-w-0 truncate text-[12px]", task.assignee_id ? "text-text-2" : "text-text-3")}>
          {task.assignee_id ? assignee?.display_name ?? "Someone" : "Open task"}
        </span>
        {helpers.length > 0 && (
          <span className="flex shrink-0 items-center -space-x-1" title={`Assisting: ${helpers.map((p) => p.display_name).join(", ")}`}>
            {helpers.slice(0, 3).map((p) => <Avatar key={p.id} person={p} size="xs" className="ring-2 ring-surface" />)}
            {helpers.length > 3 && <span className="pl-2 text-[11px] tabular-nums text-text-3">+{helpers.length - 3}</span>}
          </span>
        )}
        </div>
        <TaskActions task={task} actor={actor} compact onDone={(t) => onChanged?.(t)} className="ml-auto flex-nowrap" />
      </div>
    </div>
  );
}
