"use client";
// Tasks as a table: one row per task, grouped by team with the team colour dot like Team status.
// A row opens the task; the buttons at the end are the same actions as on the board.
import { useMemo } from "react";
import { AlertTriangle, ListChecks, MessageSquare } from "lucide-react";
import { useApp } from "../app-context";
import { cn } from "@/lib/cn";
import { fmtClock } from "@/lib/attendance";
import {
  fmtDuration, lateFor, sortTasks, workedSeconds, type Actor, type Task, type TeamTask,
} from "@/lib/tasks";
import type { Person, Team } from "@/lib/types";
import { TeamTaskRow } from "./team-task";
import { Avatar, PriorityFlag, StatusChip, TaskActions, focusTask, keepFocus, stoppedWhy } from "./task-bits";

const COLS = "min-w-[1160px] grid-cols-[minmax(0,2.4fr)_minmax(0,1.3fr)_minmax(0,1.1fr)_0.9fr_0.75fr_156px_1fr_168px]";

export function TaskList({
  tasks, groups: whole = [], people, teams, actor, now, onOpen, onOpenGroup, onChanged, groupBy = "team",
}: {
  tasks: Task[];
  /** Whole-team tasks: one row each, first in their team. */ groups?: TeamTask[]; onOpenGroup?: (key: string) => void;
  people: Person[]; teams: Team[]; actor: Actor; now: number;
  onOpen: (taskId: string) => void;
  /** Gets the updated task after a button press, before the list refreshes. */
  onChanged?: (task: Task) => void;
  /** "team" (default): one section per team, tasks of an unknown team under "No team". "none": one flat list. */
  groupBy?: "team" | "none";
}) {
  const { workspace } = useApp();
  const tz = workspace.timezone;
  const peopleById = useMemo(() => new Map(people.map((p) => [p.id, p])), [people]);
  const teamsById = useMemo(() => new Map(teams.map((t) => [t.id, t])), [teams]);
  const groups = useMemo(() => {
    const sorted = sortTasks(tasks, now);
    if (groupBy === "none") return [{ id: "all", name: "", color: "", items: sorted, whole }];
    const known = (t: Task) => (t.team_id && teamsById.has(t.team_id) ? t.team_id : "");
    return [...teams.map((t) => ({ id: t.id, name: t.name, color: t.color })), { id: "", name: "No team", color: "#8a8a8a" }]
      .map((g) => ({ ...g, items: sorted.filter((t) => known(t) === g.id), whole: whole.filter((w) => known(w.first) === g.id) }))
      .filter((g) => g.items.length + g.whole.length > 0);
  }, [tasks, whole, teams, teamsById, groupBy, now]);

  return (
    <div className="mt-3 overflow-x-auto rounded-2xl border border-line bg-surface">
      <div className={cn("grid gap-x-3 border-b border-line px-4 py-2.5 text-[11px] font-medium text-text-3", COLS)}>
        <span>Task</span><span>Assigned to</span><span>Team</span><span>Status</span><span>Priority</span><span>Time</span><span>Time spent</span><span />
      </div>
      {groups.map((g) => (
        <div key={g.id || "none"}>
          {groupBy === "team" && (
            <div className="flex min-w-[1160px] items-center gap-2 border-b border-line bg-surface-2/60 px-4 py-1.5 text-[12px] font-semibold">
              <span className="size-2 rounded-full" style={{ background: g.color }} />{g.name}<span className="font-normal text-text-3">{g.items.length + g.whole.length}</span>
            </div>
          )}
          {g.whole.map((w) => <TeamTaskRow key={w.key} g={w} cols={COLS} tz={tz} people={peopleById} team={teamsById.get(w.first.team_id ?? "")} onOpen={() => onOpenGroup?.(w.key)} />)}
          {g.items.map((t) => {
            const assignee = t.assignee_id ? peopleById.get(t.assignee_id) : null;
            const team = t.team_id ? teamsById.get(t.team_id) : undefined;
            const late = lateFor(t, now);
            const worked = workedSeconds(t, now);
            const running = t.status === "in_progress" && !!t.session_started_at;
            const why = stoppedWhy(t);
            return (
              // A click anywhere on the row opens it; for keyboards the title is the button (its click reaches the row).
              <div key={t.id} data-task-id={t.id} onClick={() => onOpen(t.id)}
                className={cn("grid w-full cursor-pointer items-center gap-x-3 border-b border-line px-4 py-2 text-left text-[13px] transition-colors last:border-b-0 hover:bg-surface-2", COLS)}>
                <span className="min-w-0">
                  <span className="flex min-w-0 items-center gap-2">
                    <button type="button" data-task-focus className="min-w-0 truncate text-left font-medium">{t.title}</button>
                    {t.checklist_total > 0 && (
                      <span title="Steps done" className={cn("flex shrink-0 items-center gap-1 text-[12px] tabular-nums text-text-3", t.checklist_done === t.checklist_total && "text-ok")}>
                        <ListChecks size={12} aria-hidden />{t.checklist_done}/{t.checklist_total}
                      </span>
                    )}
                    {t.comments > 0 && (
                      <span title={t.comments === 1 ? "1 comment" : `${t.comments} comments`} className="flex shrink-0 items-center gap-1 text-[12px] tabular-nums text-text-3">
                        <MessageSquare size={11} aria-hidden />{t.comments}
                      </span>
                    )}
                  </span>
                  {why && <span title={why} className={cn("block truncate text-[12px]", t.status === "blocked" ? "text-bad" : "text-warn")}>{why}</span>}
                </span>
                <span className="flex min-w-0 items-center gap-2">
                  <Avatar person={assignee} size="sm" title={t.assignee_id && !assignee ? "Someone" : undefined} />
                  <span className={cn("truncate", t.assignee_id ? "font-medium" : "text-text-3")}>
                    {t.assignee_id ? assignee?.display_name ?? "Someone" : "Open task"}
                  </span>
                  {t.assistants.length > 0 && (
                    <span className="shrink-0 text-[12px] tabular-nums text-text-3"
                      title={`Assisting: ${t.assistants.map((id) => peopleById.get(id)?.display_name ?? "Someone").join(", ")}`}>+{t.assistants.length}</span>
                  )}
                </span>
                <span className="flex min-w-0 items-center gap-1.5 text-text-2">
                  <span className="size-2 shrink-0 rounded-full" style={{ background: team?.color ?? "#8a8a8a" }} />
                  <span className="truncate">{team?.name ?? "No team"}</span>
                </span>
                <span><StatusChip status={t.status} /></span>
                <span><PriorityFlag priority={t.priority} always /></span>
                <span className="whitespace-nowrap tabular-nums">
                  {!t.start_at && !t.due_at && <span className="text-text-3">–</span>}
                  {t.start_at && (
                    <span className={cn("flex items-center gap-1", late === "start" && "font-medium text-bad")}>
                      {late === "start" && <AlertTriangle size={12} aria-hidden />}Start {fmtClock(t.start_at, tz)}{late === "start" && " · late"}
                    </span>
                  )}
                  {t.due_at && (
                    <span className={cn("flex items-center gap-1", late === "due" ? "font-medium text-bad" : t.start_at && "text-[12px] text-text-3")}>
                      {late === "due" && <AlertTriangle size={12} aria-hidden />}Due {fmtClock(t.due_at, tz)}{late === "due" && " · late"}
                    </span>
                  )}
                </span>
                <span className={cn("whitespace-nowrap tabular-nums", running ? "text-accent" : worked < 60 && "text-text-3")}>
                  {worked >= 60 || running
                    ? <>{fmtDuration(worked)}{t.est_minutes ? <span className="text-text-3"> of {fmtDuration(t.est_minutes * 60)}</span> : null}</>
                    : t.est_minutes ? `Est. ${fmtDuration(t.est_minutes * 60)}` : "–"}
                </span>
                <TaskActions task={t} actor={actor} compact onDone={(u) => { onChanged?.(u); keepFocus(focusTask(u.id)); }} className="flex-nowrap justify-end" />
              </div>
            );
          })}
        </div>
      ))}
    </div>
  );
}
