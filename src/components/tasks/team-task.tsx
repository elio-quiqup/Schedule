"use client";
// A task everyone on the team does. The board and the list show it once, with how many have finished;
// opening it lists everyone's own part. In My tasks each person just sees their own.
import { useState } from "react";
import { format, parseISO } from "date-fns";
import { toast } from "sonner";
import { ChevronRight, Trash2, Users } from "lucide-react";
import { useApp } from "../app-context";
import { Button, Modal, Sheet } from "../ui";
import { cn } from "@/lib/cn";
import { fmtClock } from "@/lib/attendance";
import { taskRpc } from "@/lib/tasks-data";
import { fmtDuration, teamTaskLine, workedSeconds, type Task, type TaskStatus, type TeamTask } from "@/lib/tasks";
import type { Person, Team } from "@/lib/types";
import { Avatar, PriorityFlag, StatusChip } from "./task-bits";

const ORDER: TaskStatus[] = ["blocked", "in_progress", "paused", "todo", "not_done", "done", "cancelled"];
const OPEN: TaskStatus[] = ["todo", "in_progress", "paused", "blocked"];
const nameOf = (people: Map<string, Person>, t: Task) => people.get(t.assignee_id ?? "")?.display_name ?? "Someone";
const sorted = (parts: Task[], people: Map<string, Person>) =>
  [...parts].sort((a, b) => ORDER.indexOf(a.status) - ORDER.indexOf(b.status) || nameOf(people, a).localeCompare(nameOf(people, b)));

function Progress({ g, className }: { g: TeamTask; className?: string }) {
  return (
    <span aria-hidden className={cn("block h-1 overflow-hidden rounded-full bg-surface-3", className)}>
      <span className="block h-full rounded-full bg-ok" style={{ width: `${(g.done / g.parts.length) * 100}%` }} />
    </span>
  );
}

export function TeamTaskCard({ g, people, team, onOpen }: { g: TeamTask; people: Map<string, Person>; team?: Team; onOpen: () => void }) {
  const { workspace } = useApp();
  const t = g.first, line = teamTaskLine(g.parts);
  return (
    <div onClick={onOpen} className="cursor-pointer rounded-xl border border-line bg-surface p-3 text-left transition-colors hover:border-line-strong">
      <div className="flex items-center gap-1.5 text-[11px] text-text-3">
        <span className="size-1.5 shrink-0 rounded-full" style={{ background: team?.color ?? "#8a8a8a" }} />
        <span className="min-w-0 truncate">{team?.name ?? "No team"}</span>
        <span className="ml-auto flex shrink-0 items-center gap-1.5"><Users size={12} aria-label="Everyone on the team" /><PriorityFlag priority={t.priority} label={false} /></span>
      </div>
      <button type="button" className="mt-1 line-clamp-2 w-full break-words text-left text-[13px] font-medium leading-snug">{t.title}</button>
      <p className="mt-1.5 text-[12px] font-medium tabular-nums">{g.done} of {g.parts.length} done</p>
      <Progress g={g} className="mt-1.5" />
      {(line || t.start_at) && <p className="mt-1.5 text-[12px] tabular-nums text-text-3">{[t.start_at && `Start ${fmtClock(t.start_at, workspace.timezone)}`, line].filter(Boolean).join(" · ")}</p>}
      <span className="mt-2.5 flex flex-wrap items-center gap-1">
        {sorted(g.parts, people).map((p) => (
          <Avatar key={p.id} person={people.get(p.assignee_id ?? "") ?? { display_name: "Someone", color: "var(--surface-3)" }} size="xs"
            title={nameOf(people, p)} className={cn(p.status === "done" && "opacity-35")} />
        ))}
      </span>
    </div>
  );
}

export function TeamTaskRow({ g, cols, tz, people, team, onOpen }: { g: TeamTask; cols: string; tz: string; people: Map<string, Person>; team?: Team; onOpen: () => void }) {
  const t = g.first, line = teamTaskLine(g.parts);
  return (
    <div onClick={onOpen} className={cn("grid w-full cursor-pointer items-center gap-x-3 border-b border-line px-4 py-2 text-left text-[13px] transition-colors last:border-b-0 hover:bg-surface-2", cols)}>
      <span className="min-w-0">
        <button type="button" className="block max-w-full truncate text-left font-medium">{t.title}</button>
        {line && <span className="block truncate text-[12px] text-text-3" title={line}>{line}</span>}
      </span>
      <span className="min-w-0" title={`Done: ${g.parts.filter((p) => p.status === "done").map((p) => nameOf(people, p)).join(", ") || "nobody yet"}`}>
        <span className="flex items-center gap-1.5 whitespace-nowrap font-medium tabular-nums"><Users size={13} aria-hidden className="text-text-3" />{g.done} of {g.parts.length} done</span>
        <Progress g={g} className="mt-1 max-w-28" />
      </span>
      <span className="flex min-w-0 items-center gap-1.5 text-text-2">
        <span className="size-2 shrink-0 rounded-full" style={{ background: team?.color ?? "#8a8a8a" }} /><span className="truncate">{team?.name ?? "No team"}</span>
      </span>
      <span><StatusChip status={g.status} /></span>
      <span><PriorityFlag priority={t.priority} always /></span>
      <span className="whitespace-nowrap tabular-nums">{t.start_at ? `Start ${fmtClock(t.start_at, tz)}` : t.due_at ? `Due ${fmtClock(t.due_at, tz)}` : <span className="text-text-3">–</span>}</span>
      <span className="text-text-3">{t.est_minutes ? `Est. ${fmtDuration(t.est_minutes * 60)} each` : "–"}</span>
      <span className="flex justify-end text-text-3"><ChevronRight size={15} aria-hidden /></span>
    </div>
  );
}

export function TeamTaskSheet({ group, people, now, manage, onClose, onOpen }: {
  group: TeamTask | null; people: Person[]; now: number; manage: boolean; onClose: () => void; onOpen: (taskId: string) => void;
}) {
  const { workspace } = useApp();
  const [kept, setKept] = useState<TeamTask | null>(null); // stays on screen while the sheet slides shut
  if (group && group !== kept) setKept(group);
  const g = group ?? kept;
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  if (!g) return null;
  const byId = new Map(people.map((p) => [p.id, p]));
  const tz = workspace.timezone, t = g.first;
  const open = g.parts.filter((p) => OPEN.includes(p.status));

  async function remove() {
    if (busy) return;
    setBusy(true);
    const results = await Promise.all(open.map((p) => taskRpc("task_action", { p_id: p.id, p_action: "cancel", p_reason: null })));
    setBusy(false);
    setConfirm(false);
    const failed = results.filter((r) => !r.ok).length;
    if (failed) { toast.error(`Couldn't remove it for ${failed} of ${open.length} people. Try again.`); return; }
    toast.success("Removed for everyone who hadn't finished", { description: t.title });
    onClose();
  }

  return (
    <Sheet open={!!group} onOpenChange={(v) => { if (!v) onClose(); }} width={460}
      title={<span className="block whitespace-normal break-words">{t.title}</span>}
      subtitle={<span className="mt-1 flex flex-wrap items-center gap-2"><StatusChip status={g.status} /><PriorityFlag priority={t.priority} />
        <span className="tabular-nums">{format(parseISO(t.date), "EEE d MMM")} · {g.done} of {g.parts.length} done</span></span>}>
      <div className="grid gap-4">
        <Progress g={g} />
        {t.details && <p className="whitespace-pre-wrap break-words text-[13px] leading-relaxed">{t.details}</p>}
        <ul className="divide-y divide-line overflow-hidden rounded-xl border border-line">
          {sorted(g.parts, byId).map((p) => {
            const worked = workedSeconds(p, now);
            const note = p.status === "blocked" && p.blocked_reason ? p.blocked_reason
              : [p.completed_at && p.status === "done" ? `Finished ${fmtClock(p.completed_at, tz)}` : p.started_at ? `Started ${fmtClock(p.started_at, tz)}` : null,
                worked >= 60 ? fmtDuration(worked) : null, p.comments ? `${p.comments} ${p.comments === 1 ? "comment" : "comments"}` : null].filter(Boolean).join(" · ");
            return (
              <li key={p.id}>
                <button type="button" onClick={() => onOpen(p.id)} className="flex w-full items-center gap-2.5 px-3 py-2.5 text-left hover:bg-surface-2">
                  <Avatar person={byId.get(p.assignee_id ?? "") ?? { display_name: "Someone", color: "var(--surface-3)" }} size="sm" />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-[13px] font-medium">{nameOf(byId, p)}</span>
                    {note && <span className="block truncate text-[12px] tabular-nums text-text-3" title={note}>{note}</span>}
                  </span>
                  <StatusChip status={p.status} />
                  <ChevronRight size={14} aria-hidden className="shrink-0 text-text-3" />
                </button>
              </li>
            );
          })}
        </ul>
        <p className="text-[12px] text-text-3">Only people on shift that day are here. Each one starts and completes their own part.</p>
        {manage && open.length > 0 && (
          <button type="button" onClick={() => setConfirm(true)} className="press flex h-8 w-fit items-center gap-1.5 rounded-lg text-[12px] text-text-3 hover:text-bad">
            <Trash2 size={13} aria-hidden /> Remove for everyone
          </button>
        )}
      </div>
      <Modal open={confirm} onOpenChange={(v) => { if (!busy) setConfirm(v); }} title="Remove this task for everyone?"
        description={`“${t.title}” goes away for the ${open.length} ${open.length === 1 ? "person who hasn't" : "people who haven't"} finished it. Parts already done stay.`}
        footer={<><Button variant="ghost" disabled={busy} onClick={() => setConfirm(false)}>Keep it</Button><Button variant="danger" loading={busy} onClick={remove}>Remove for everyone</Button></>} />
    </Sheet>
  );
}
