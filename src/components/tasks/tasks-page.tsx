"use client";
// Tasks page.
//  - My tasks (everyone): your own day, see my-tasks.tsx.
//  - All tasks (everyone can look; leads with tasks.manage assign): one day for the workspace as a board or a list,
//    with search and team / person / status filters. Leads get "Assign tasks", "Add a one-off task" and
//    "Copy from another day".
//  - Templates (leads): see templates-view.tsx.
// Unfinished tasks stay on their own day; "Unfinished from earlier days" lists the last 30 days of them.
// The tab and the view are in the URL (?tab=&view=); the view is also remembered per browser.
import { useEffect, useMemo, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import * as Dropdown from "@radix-ui/react-dropdown-menu";
import { addDays, format, parseISO } from "date-fns";
import { toast } from "sonner";
import {
  CalendarDays, ChevronLeft, ChevronRight, ClipboardList, Copy, History, LayoutGrid, List, MoreHorizontal, Plus, Search, User, Users,
} from "lucide-react";
import { useApp } from "../app-context";
import { Button, Empty, Field, Input, Modal, Segmented, Sheet, Skeleton, Switch, Textarea } from "../ui";
import { DatePicker, Select } from "../pickers";
import { cn } from "@/lib/cn";
import { can, type Person, type Team } from "@/lib/types";
import { iso } from "@/lib/time";
import { todayIn } from "@/lib/attendance";
import { useWorkspaceData } from "@/lib/use-workspace-data";
import { taskRpc, useTaskBacklog, useTasks, useTasksLive } from "@/lib/tasks-data";
import {
  BOARD_STATUSES, PRIORITY_LABEL, PRIORITY_ORDER, STATUS_LABEL, filterTasks, splitTeamTasks, type Actor, type Task, type TaskPriority, type TaskStatus,
} from "@/lib/tasks";
import { Avatar, StatusChip, TimeFields, timesBad, useNow } from "./task-bits";
import { TaskBoard, useFreshTasks } from "./task-board";
import { TaskList } from "./task-list";
import { MyTasks } from "./my-tasks";
import { QuickAssign } from "./quick-assign";
import { TaskSheet } from "./task-sheet";
import { TeamTaskSheet } from "./team-task";
import { TemplatesView } from "./templates-view";

type Tab = "mine" | "all" | "templates";
type View = "board" | "list";
const VIEW_KEY = "tasks-view";
const NO_TEAM = "none";
const dayLabel = (date: string) => format(parseISO(date), "EEE d MMM");

export function TasksPage() {
  const { me, workspace } = useApp();
  const params = useSearchParams();
  const router = useRouter();
  const manage = can(me, "tasks.manage");
  const tz = workspace.timezone;
  useTasksLive(workspace.id);

  const tabOf = (v: string | null): Tab => (v === "templates" && manage ? "templates" : v === "mine" || v === "all" ? v : manage ? "all" : "mine");
  const [tab, setTab] = useState<Tab>(() => tabOf(params.get("tab")));
  const [view, setView] = useState<View>(() => (params.get("view") === "list" ? "list" : "board"));
  // Links and the back button change the URL; follow it. No view in the link: use the one this browser used last.
  useEffect(() => {
    const v = params.get("view") ?? localStorage.getItem(VIEW_KEY);
    setTab(tabOf(params.get("tab")));
    if (v === "board" || v === "list") setView(v);
  }, [params]); // eslint-disable-line react-hooks/exhaustive-deps
  const go = (t: Tab, v: View) => router.replace(`/tasks?tab=${t}&view=${v}`, { scroll: false });
  const pickTab = (t: Tab) => { setTab(t); go(t, view); };
  const pickView = (v: View) => { setView(v); localStorage.setItem(VIEW_KEY, v); go(tab, v); };

  const [date, setDate] = useState(() => todayIn(tz));
  const [openTask, setOpenTask] = useState<string | null>(null);
  const [backlogOpen, setBacklogOpen] = useState(false);
  const now = useNow();
  const today = todayIn(tz);
  const isToday = date === today;
  const actor: Actor = useMemo(() => ({ id: me.id, manage, teamId: me.team_id }), [me.id, me.team_id, manage]);

  const { data: ws } = useWorkspaceData(workspace.id);
  // Everyone the workspace knows, so a task still shows the name of someone who has since left.
  const everyone = useMemo(() => ws?.people ?? [], [ws]);
  const people = useMemo(() => everyone.filter((p) => p.active && p.workspace_id === workspace.id), [everyone, workspace.id]);
  const teams = useMemo(() => (ws?.teams ?? []).filter((t) => !t.archived), [ws]);

  const { data: backlog, error: backlogError, loading: backlogLoading, reload: reloadBacklog } = useTaskBacklog(workspace.id, today);
  const backlogShown = useMemo(
    () => (tab === "mine" ? filterTasks(backlog ?? [], { mine: me.id }) : backlog ?? []), [backlog, tab, me.id]);

  const dayNav = (
    <>
      <Button size="sm" variant="secondary" aria-label="Previous day" onClick={() => setDate(iso(addDays(parseISO(date), -1)))}><ChevronLeft size={15} /></Button>
      <DatePicker value={date} onChange={setDate} align="end">
        <button className="press flex h-8 items-center gap-2 rounded-lg border border-line bg-surface-2 px-3 text-[13px] font-medium hover:border-line-strong">
          <CalendarDays size={14} className="text-text-3" />{dayLabel(date)}{isToday && <span className="text-text-3">· today</span>}
        </button>
      </DatePicker>
      <Button size="sm" variant="secondary" aria-label="Next day" onClick={() => setDate(iso(addDays(parseISO(date), 1)))}><ChevronRight size={15} /></Button>
      {!isToday && <Button size="sm" variant="ghost" onClick={() => setDate(today)}>Today</Button>}
    </>
  );
  const backlogLink = backlogShown.length > 0 && (
    <button onClick={() => setBacklogOpen(true)}
      className="press flex h-7 items-center gap-1.5 rounded-full border border-warn/40 bg-warn/10 px-2.5 text-[12px] hover:border-warn/70">
      <History size={12} className="text-warn" />
      {tab === "mine" ? "Your unfinished tasks from earlier days" : "Unfinished from earlier days"}:
      <span className="font-semibold tabular-nums">{backlogShown.length}</span>
    </button>
  );

  return (
    <div className="px-6 pb-12 pt-5">
      <div className="flex flex-wrap items-center gap-3">
        <h1 tabIndex={-1} data-tasks-home className="text-[24px] font-semibold tracking-tight">Tasks</h1>
        <span className="text-[13px] text-text-3">
          {tab === "templates" ? "The tasks your teams do again and again, ready to assign." : "The day's work: who has what, and where it stands."}
        </span>
        <div className="ml-auto">
          <Segmented size="sm" value={tab} onChange={pickTab} options={[
            { value: "mine" as Tab, label: <><User size={13} /> My tasks</> },
            { value: "all" as Tab, label: <><Users size={13} /> All tasks</> },
            ...(manage ? [{ value: "templates" as Tab, label: <><ClipboardList size={13} /> Templates</> }] : []),
          ]} />
        </div>
      </div>

      {tab === "mine" && (
        <>
          <div className="mt-5 flex flex-wrap items-center gap-2">
            {backlogLink}
            <div className="ml-auto flex flex-wrap items-center gap-2">{dayNav}</div>
          </div>
          <MyTasks date={date} onOpen={setOpenTask} />
        </>
      )}
      {tab === "all" && (
        <AllTasks date={date} today={today} view={view} pickView={pickView} actor={actor} now={now}
          everyone={everyone} people={people} teams={teams} ready={!!ws}
          dayNav={dayNav} backlogLink={backlogLink} onOpen={setOpenTask} />
      )}
      {tab === "templates" && manage && <TemplatesView />}

      {backlogOpen && (
        <BacklogSheet onClose={() => setBacklogOpen(false)} tasks={backlog ? backlogShown : undefined}
          error={backlogError} loading={backlogLoading} reload={reloadBacklog}
          people={everyone} mine={tab === "mine"} onOpen={setOpenTask} />
      )}
      <TaskSheet taskId={openTask} onClose={() => setOpenTask(null)} />
    </div>
  );
}

// ── All tasks: one day, the whole workspace ──
function AllTasks({
  date, today, view, pickView, actor, now, everyone, people, teams, ready, dayNav, backlogLink, onOpen,
}: {
  date: string; today: string; view: View; pickView: (v: View) => void; actor: Actor; now: number;
  everyone: Person[]; people: Person[]; teams: Team[]; ready: boolean;
  dayNav: React.ReactNode; backlogLink: React.ReactNode; onOpen: (taskId: string) => void;
}) {
  const { workspace } = useApp();
  const { data: listed, error, loading, reload } = useTasks(workspace.id, date);
  const [tasks, accept] = useFreshTasks(listed);
  const [q, setQ] = useState("");
  const [team, setTeam] = useState("all");
  const [person, setPerson] = useState("all");
  const [status, setStatus] = useState("all");
  const [assignOpen, setAssignOpen] = useState(false);
  const [oneOff, setOneOff] = useState(false);
  const [copying, setCopying] = useState(false);
  const isToday = date === today;

  const teamIds = useMemo(() => new Set(teams.map((t) => t.id)), [teams]);
  // Tasks whose team was archived or deleted still show, under "No team".
  const orphan = (t: Task) => !t.team_id || !teamIds.has(t.team_id);
  const hasOrphans = useMemo(() => (tasks ?? []).some((t) => !t.team_id || !teamIds.has(t.team_id)), [tasks, teamIds]);
  // A filter that no longer matches anything on offer falls back to "all".
  const teamValue = team === "all" || teamIds.has(team) || (team === NO_TEAM && hasOrphans) ? team : "all";
  const personValue = person === "all" || person === "open" || people.some((p) => p.id === person) ? person : "all";
  const shown = useMemo(() => {
    const byTeam = (tasks ?? []).filter((t) => teamValue === "all" || (teamValue === NO_TEAM ? !t.team_id || !teamIds.has(t.team_id) : t.team_id === teamValue));
    const statuses = status === "all" ? undefined : [status as TaskStatus];
    // One person picked: their own part is an ordinary task of theirs. Otherwise a whole-team task is one card.
    if (personValue !== "all") return { tasks: filterTasks(byTeam, { person: personValue, statuses, q }), groups: [] };
    const { groups, rest } = splitTeamTasks(filterTasks(byTeam, { q }));
    return { tasks: filterTasks(rest, { statuses }), groups: groups.filter((g) => !statuses || statuses.includes(g.status)) };
  }, [tasks, teamValue, teamIds, personValue, status, q]);
  const all = useMemo(() => splitTeamTasks(tasks ?? []), [tasks]);
  const total = all.rest.length + all.groups.length, count = shown.tasks.length + shown.groups.length;
  const [groupKey, setGroupKey] = useState<string | null>(null);
  const filtered = q.trim() !== "" || teamValue !== "all" || personValue !== "all" || status !== "all";
  const clear = () => { setQ(""); setTeam("all"); setPerson("all"); setStatus("all"); };
  const peopleOptions = useMemo(
    () => [...people].sort((a, b) => a.display_name.localeCompare(b.display_name)).map((p) => ({ value: p.id, label: p.display_name, color: p.color })), [people]);

  return (
    <>
      <div className="mt-5 flex flex-wrap items-center gap-2">
        <div className="relative">
          <Search size={14} className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-text-3" />
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Find a task…" aria-label="Find a task"
            className="h-8 w-52 rounded-lg border border-line bg-surface-2 pl-8 pr-2 text-[13px] outline-none placeholder:text-text-3 focus:border-accent/60" />
        </div>
        <Select size="sm" ariaLabel="Team" className="w-40" value={teamValue} onChange={setTeam}
          options={[{ value: "all", label: "All teams" }, ...teams.map((t) => ({ value: t.id, label: t.name, color: t.color })),
            ...(hasOrphans ? [{ value: NO_TEAM, label: "No team", color: "#8a8a8a" }] : [])]} />
        <Select size="sm" ariaLabel="Person" className="w-40" value={personValue} onChange={setPerson}
          options={[{ value: "all", label: "Everyone" }, { value: "open", label: "Open tasks" }, ...peopleOptions]} />
        <Select size="sm" ariaLabel="Status" className="w-36" value={status} onChange={setStatus}
          options={[{ value: "all", label: "Any status" }, ...(date < today || status === "not_done" ? [...BOARD_STATUSES, "not_done" as const] : BOARD_STATUSES).map((s) => ({ value: s, label: STATUS_LABEL[s] }))]} />
        <div className="ml-auto flex flex-wrap items-center gap-2">
          {isToday && <span className="flex items-center gap-1.5 text-[12px] text-text-2"><span className="size-1.5 animate-pulse rounded-full bg-ok" /> Live</span>}
          {dayNav}
          <Segmented size="sm" value={view} onChange={pickView} options={[
            { value: "board", label: <><LayoutGrid size={13} /> Board</> },
            { value: "list", label: <><List size={13} /> List</> },
          ]} />
          {actor.manage && (
            <>
              <Button size="sm" variant="primary" onClick={() => setAssignOpen(true)}><Plus size={14} /> Assign tasks</Button>
              <Dropdown.Root>
                <Dropdown.Trigger asChild>
                  <Button size="sm" variant="secondary" aria-label="More actions" title="More actions"><MoreHorizontal size={15} /></Button>
                </Dropdown.Trigger>
                <Dropdown.Portal>
                  <Dropdown.Content align="end" sideOffset={6} className="menu-panel anim-pop min-w-[220px]">
                    <Dropdown.Item className="menu-item" onSelect={() => setOneOff(true)}><Plus size={14} /> Add a one-off task…</Dropdown.Item>
                    <Dropdown.Item className="menu-item" onSelect={() => setCopying(true)}><Copy size={14} /> Copy from another day…</Dropdown.Item>
                  </Dropdown.Content>
                </Dropdown.Portal>
              </Dropdown.Root>
            </>
          )}
        </div>
      </div>

      <div className="mt-3 flex min-h-7 flex-wrap items-center gap-x-3 gap-y-2 text-[12px] text-text-3">
        <span>{!tasks ? "Loading tasks…" : filtered ? (personValue === "all" ? `${count} of ${total} tasks` : `${count} ${count === 1 ? "task" : "tasks"}`) : `${total} ${total === 1 ? "task" : "tasks"}`}</span>
        {filtered && tasks && <button onClick={clear} className="press rounded text-text-2 underline decoration-line-strong underline-offset-2 hover:text-text">Clear filters</button>}
        {backlogLink}
        <span className="ml-auto">Times in {workspace.timezone}</span>
      </div>

      {error && (
        <div className="mt-3 flex items-center justify-between gap-3 rounded-xl border border-bad/30 bg-bad/10 px-4 py-3 text-[13px]">
          <span>{tasks ? "Couldn't refresh the tasks, so this may be out of date." : "Couldn't load the tasks."} {error}</span>
          <Button size="sm" loading={loading} onClick={reload}>Try again</Button>
        </div>
      )}
      {!tasks || !ready ? (
        error && !tasks ? null : view === "board" ? (
          <div className="mt-3 overflow-x-auto"><div className="grid min-w-[1120px] grid-cols-5 gap-3">{Array.from({ length: 5 }).map((_, i) => <Skeleton key={i} className="h-64 rounded-2xl" />)}</div></div>
        ) : (
          <div className="mt-3 grid gap-2">{Array.from({ length: 6 }).map((_, i) => <Skeleton key={i} className="h-11 rounded-xl" />)}</div>
        )
      ) : tasks.length === 0 ? (
        <div className="mt-3">
          <Empty title={`No tasks for ${isToday ? "today" : dayLabel(date)} yet`}>
            {actor.manage ? (
              <>
                <p>Pick templates and people and hand out the day&apos;s work in one go.</p>
                <div className="mt-4 flex flex-wrap justify-center gap-2">
                  <Button size="sm" variant="primary" onClick={() => setAssignOpen(true)}><Plus size={14} /> Assign tasks</Button>
                  <Button size="sm" onClick={() => setCopying(true)}><Copy size={13} /> Copy from another day</Button>
                </div>
              </>
            ) : "When your team lead assigns the day's work, it shows up here."}
          </Empty>
        </div>
      ) : count === 0 ? (
        <div className="mt-3 rounded-2xl border border-dashed border-line p-10 text-center text-[13px] text-text-3">
          <p>No tasks match.</p>
          <Button size="sm" variant="ghost" className="mt-2" onClick={clear}>Clear filters</Button>
        </div>
      ) : view === "board" ? (
        <TaskBoard tasks={shown.tasks} groups={shown.groups} onOpenGroup={setGroupKey} people={everyone} teams={teams} actor={actor} now={now} onOpen={onOpen} onChanged={accept} />
      ) : (
        <TaskList tasks={shown.tasks} groups={shown.groups} onOpenGroup={setGroupKey} people={everyone} teams={teams} actor={actor} now={now} onOpen={onOpen} onChanged={accept} />
      )}

      <TeamTaskSheet group={all.groups.find((g) => g.key === groupKey) ?? null} people={everyone} now={now} manage={actor.manage}
        onClose={() => setGroupKey(null)} onOpen={onOpen} />

      {actor.manage && (
        <>
          <QuickAssign open={assignOpen} onOpenChange={setAssignOpen} date={date} team={teamValue === NO_TEAM ? "all" : teamValue} />
          {oneOff && (
            <OneOffSheet onClose={() => setOneOff(false)} date={date} team={teamValue === "all" || teamValue === NO_TEAM ? "" : teamValue}
              people={people} teams={teams} shownDate={date} />
          )}
          {copying && <CopyDayDialog onClose={() => setCopying(false)} to={date} team={teamValue === NO_TEAM ? "all" : teamValue} teams={teams} orphan={orphan} />}
        </>
      )}
    </>
  );
}

// ── Unfinished from earlier days ──
function BacklogSheet({ onClose, tasks, error, loading, reload, people, mine, onOpen }: {
  onClose: () => void; tasks: Task[] | undefined; error: string | null; loading: boolean; reload: () => void;
  people: Person[]; mine: boolean; onOpen: (taskId: string) => void;
}) {
  const byId = useMemo(() => new Map(people.map((p) => [p.id, p])), [people]);
  const days = useMemo(() => {
    const m = new Map<string, Task[]>();
    for (const t of tasks ?? []) m.set(t.date, [...(m.get(t.date) ?? []), t]);
    return [...m.entries()].sort((a, b) => b[0].localeCompare(a[0]));
  }, [tasks]);
  return (
    <Sheet open onOpenChange={(v) => !v && onClose()} width={460}
      title={mine ? "Your unfinished tasks" : "Unfinished from earlier days"}
      subtitle="Tasks given by hand stay open until someone finishes them. Repeating ones close as Not done when their day ends. The last 30 days are listed here.">
      {error && !tasks ? (
        <div className="flex items-center justify-between gap-3 rounded-xl border border-bad/30 bg-bad/10 px-4 py-3 text-[13px]">
          <span>Couldn&apos;t load the list. {error}</span>
          <Button size="sm" loading={loading} onClick={reload}>Try again</Button>
        </div>
      ) : !tasks ? (
        <div className="grid gap-2">{Array.from({ length: 5 }).map((_, i) => <Skeleton key={i} className="h-12 rounded-xl" />)}</div>
      ) : days.length === 0 ? (
        <Empty title="Nothing left over">No open tasks from the last 30 days.</Empty>
      ) : (
        <div className="grid gap-5">
          {days.map(([d, items]) => (
            <section key={d}>
              <div className="mb-2 flex items-center gap-2 border-b border-line pb-1.5">
                <h2 className="text-[13px] font-semibold">{format(parseISO(d), "EEE d MMM")}</h2>
                <span className="text-[12px] tabular-nums text-text-3">{items.length}</span>
              </div>
              <ul className="divide-y divide-line overflow-hidden rounded-xl border border-line">
                {items.map((t) => {
                  const who = t.assignee_id ? byId.get(t.assignee_id) : null;
                  return (
                    <li key={t.id}>
                      <button onClick={() => onOpen(t.id)} className="flex w-full items-center gap-2.5 px-3 py-2.5 text-left hover:bg-surface-2">
                        <Avatar person={who} size="sm" title={t.assignee_id && !who ? "Someone" : undefined} />
                        <span className="min-w-0 flex-1">
                          <span className="block truncate text-[13px] font-medium">{t.title}</span>
                          <span className="block truncate text-[12px] text-text-3">
                            {t.assignee_id ? who?.display_name ?? "Someone" : "Open task"}
                            {t.status === "blocked" && t.blocked_reason ? ` · ${t.blocked_reason}` : ""}
                          </span>
                        </span>
                        <StatusChip status={t.status} />
                      </button>
                    </li>
                  );
                })}
              </ul>
            </section>
          ))}
        </div>
      )}
    </Sheet>
  );
}

// ── One-off task ──
function OneOffSheet({ onClose, date, team, people, teams, shownDate }: {
  onClose: () => void; date: string; team: string; people: Person[]; teams: Team[]; shownDate: string;
}) {
  const { workspace } = useApp();
  const [d, setD] = useState({
    title: "", details: "", date, team, assignee: "", priority: "normal" as TaskPriority, start: "", due: "", est: "", steps: "", offline: true,
  });
  const [saving, setSaving] = useState(false);
  const set = (patch: Partial<typeof d>) => setD((cur) => ({ ...cur, ...patch }));
  const options = useMemo(() => [...people].sort((a, b) => a.display_name.localeCompare(b.display_name))
    .map((p) => ({ value: p.id, label: p.display_name, color: p.color })), [people]);

  const save = async () => {
    if (saving) return;
    if (!d.title.trim()) { toast.error("Give the task a name"); return; }
    if (!d.assignee && !d.team) { toast.error("Pick a team for an open task"); return; }
    const est = d.est.trim() ? Number(d.est) : null;
    if (est !== null && (!Number.isInteger(est) || est <= 0)) { toast.error("The estimate must be a whole number of minutes"); return; }
    if (timesBad(d.start, d.due)) { toast.error("The deadline must be after the start time"); return; }
    setSaving(true);
    const r = await taskRpc<string>("task_create", {
      p_ws: workspace.id, p_team: d.team || null, p_date: d.date, p_title: d.title.trim(), p_details: d.details.trim() || null,
      p_assignee: d.assignee || null, p_priority: d.priority, p_due_time: d.due || null, p_est_minutes: est,
      p_checklist: d.steps.split("\n").map((s) => s.trim()).filter(Boolean), p_assistants: [], p_offline: d.offline, p_start_time: d.start || null,
    });
    setSaving(false);
    if (!r.ok) { toast.error("Couldn't add the task", { description: r.error }); return; }
    // On the day in view the new task is on screen; on another day, say where it went.
    if (d.date !== shownDate) toast.success(`Task added for ${dayLabel(d.date)}`);
    onClose();
  };

  return (
    <Sheet open onOpenChange={(v) => !v && !saving && onClose()} title="Add a one-off task"
      subtitle="For work that isn't one of your templates."
      footer={<><Button variant="primary" loading={saving} onClick={save}>Add task</Button><Button variant="ghost" disabled={saving} onClick={onClose}>Cancel</Button></>}>
      <form className="grid gap-4" onSubmit={(e) => { e.preventDefault(); save(); }}>
        <Field label="Task">
          <Input autoFocus value={d.title} maxLength={200} onChange={(e) => set({ title: e.target.value })} placeholder="For example: call back the Friday returns" />
        </Field>
        <Field label="Details" hint="Optional. What done looks like, links, who to ask.">
          <Textarea value={d.details} onChange={(e) => set({ details: e.target.value })} rows={3} />
        </Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label="Assigned to">
            <Select value={d.assignee} onChange={(v) => set({ assignee: v })} ariaLabel="Assigned to"
              options={[{ value: "", label: "Open task (nobody yet)" }, ...options]} />
          </Field>
          <Field label="Team">
            <Select value={d.team} onChange={(v) => set({ team: v })} ariaLabel="Team"
              options={[{ value: "", label: d.assignee ? "Their own team" : "Choose a team" }, ...teams.map((t) => ({ value: t.id, label: t.name, color: t.color }))]} />
          </Field>
        </div>
        {!d.assignee && <p className="-mt-2 text-[11px] text-text-3">An open task needs a team: anyone in that team can take it.</p>}
        <div className="grid grid-cols-2 gap-3">
          <Field label="Day">
            <DatePicker value={d.date} onChange={(v) => set({ date: v })} align="start">
              <button type="button" className="press flex h-10 items-center gap-2 rounded-xl border border-line bg-surface-2 px-3 text-left text-[13px] hover:border-line-strong">
                <CalendarDays size={14} className="text-text-3" />{dayLabel(d.date)}
              </button>
            </DatePicker>
          </Field>
          <Field label="Priority">
            <Select value={d.priority} onChange={(v) => set({ priority: v as TaskPriority })} ariaLabel="Priority"
              options={[...PRIORITY_ORDER].reverse().map((p) => ({ value: p, label: PRIORITY_LABEL[p] }))} />
          </Field>
        </div>
        <TimeFields start={d.start} due={d.due} onChange={set} />
        <Field label="Estimate (minutes)" hint="Optional.">
          <Input type="number" min={1} step={5} inputMode="numeric" value={d.est} onChange={(e) => set({ est: e.target.value })} placeholder="30" />
        </Field>
        <Field label="Steps" hint="Optional. One step per line; they become a checklist on the task.">
          <Textarea value={d.steps} onChange={(e) => set({ steps: e.target.value })} rows={4} placeholder={"Check the returns sheet\nCall each customer\nLog the outcome"} />
        </Field>
        <label className="flex items-center justify-between gap-4 rounded-xl bg-surface-2 px-4 py-3">
          <span>
            <span className="block text-[13px] font-medium">Takes them off chats and calls</span>
            <span className="block text-[12px] text-text-3">Starting it warns them if few teammates would be left. Turn off for work done between chats.</span>
          </span>
          <Switch checked={d.offline} onChange={(v) => set({ offline: v })} label="Takes them off chats and calls" />
        </label>
        <button type="submit" hidden />
      </form>
    </Sheet>
  );
}

// ── Copy from another day ──
function CopyDayDialog({ onClose, to, team: startTeam, teams, orphan }: {
  onClose: () => void; to: string; team: string; teams: Team[]; orphan: (t: Task) => boolean;
}) {
  const { workspace } = useApp();
  const [from, setFrom] = useState(() => iso(addDays(parseISO(to), -1)));
  const [team, setTeam] = useState(startTeam);
  const [saving, setSaving] = useState(false);
  const source = useTasks(workspace.id, from);
  const count = source.data ? source.data.filter((t) => team === "all" || (t.team_id === team && !orphan(t))).length : null;
  const same = from === to;

  const copy = async () => {
    if (saving || same) return;
    setSaving(true);
    const r = await taskRpc<{ created: number; skipped: number }>("task_copy_day", {
      p_ws: workspace.id, p_from: from, p_to: to, p_team: team === "all" ? null : team,
    });
    setSaving(false);
    if (!r.ok) { toast.error("Couldn't copy the tasks", { description: r.error }); return; }
    const created = Number(r.data?.created) || 0, skipped = Number(r.data?.skipped) || 0;
    if (created === 0 && skipped === 0) toast.warning("Nothing to copy", { description: `There were no tasks on ${dayLabel(from)}.` });
    else toast.success(`Copied ${created} · skipped ${skipped}`, { description: skipped > 0 ? "Skipped tasks were already there." : undefined });
    onClose();
  };

  return (
    <Modal open onOpenChange={(v) => !v && !saving && onClose()} title={`Copy tasks to ${dayLabel(to)}`}
      description="Each task is copied as To do with the same person, steps and times. Tasks already there are skipped, and removed tasks are left out."
      footer={<><Button variant="ghost" disabled={saving} onClick={onClose}>Cancel</Button>
        <Button variant="primary" loading={saving} disabled={same || count === 0} onClick={copy}>{count ? `Copy ${count} ${count === 1 ? "task" : "tasks"}` : "Copy tasks"}</Button></>}>
      <div className="grid grid-cols-2 gap-3">
        <Field label="Copy from">
          <DatePicker value={from} onChange={setFrom} align="start">
            <button type="button" className="press flex h-10 items-center gap-2 rounded-xl border border-line bg-surface-2 px-3 text-left text-[13px] hover:border-line-strong">
              <CalendarDays size={14} className="text-text-3" />{dayLabel(from)}
            </button>
          </DatePicker>
        </Field>
        <Field label="Team">
          <Select value={team} onChange={setTeam} ariaLabel="Team"
            options={[{ value: "all", label: "All teams" }, ...teams.map((t) => ({ value: t.id, label: t.name, color: t.color }))]} />
        </Field>
      </div>
      <p className={cn("mt-3 text-[12px]", same || source.error ? "text-bad" : "text-text-3")}>
        {same ? "Pick a different day."
          : source.error && count === null ? `Couldn't check that day. ${source.error}`
          : count === null ? "Checking that day…"
          : count === 0 ? `No tasks on ${dayLabel(from)}${team === "all" ? "" : " for this team"}.`
          : `${count} ${count === 1 ? "task" : "tasks"} on ${dayLabel(from)}${team === "all" ? "" : " for this team"}.`}
      </p>
    </Modal>
  );
}
