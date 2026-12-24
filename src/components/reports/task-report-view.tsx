"use client";
// Reports → Tasks (tasks.manage): By person, By template, Blocked log and All tasks for the period.
// Export: one Excel file with all four sheets, or a CSV of the view you're on.
import { useCallback, useEffect, useMemo, useState } from "react";
import { format, parseISO } from "date-fns";
import { toast } from "sonner";
import { Download, FileSpreadsheet, X } from "lucide-react";
import { useApp } from "../app-context";
import { Button, HeadHint, Segmented, Skeleton } from "../ui";

const H = {
  onTime: "Started within 5 minutes of its start time and finished by its deadline, whichever it has. Tasks with neither, or ticked off without pressing Start and with no deadline, aren't in the %.",
  unfinished: "Not done by the end of its day, so today's open tasks count from tomorrow.",
  spent: "The task's timer only: it stops on pause, break, meeting and check-out. A task handed over counts each person's share.",
  late: "Started or finished late, or still waiting once that time passed.",
};
import { Pagination } from "../pagination";
import { useWorkspaceData } from "@/lib/use-workspace-data";
import { cn } from "@/lib/cn";
import { fmtClock, fmtMins } from "@/lib/attendance";
import { download, downloadXlsx, toCsv } from "@/lib/attendance-report";
import { useTaskReport, useTaskTemplates, useTasksLive } from "@/lib/tasks-data";
import { STATUS_LABEL, STATUS_TONE } from "@/lib/tasks";
import {
  blockSec, blockTable, byPerson, byTemplate, isDone, keptTime, onTime, personTable, taskTable, templateTable, timed, unfinished,
  type TaskReport,
} from "@/lib/task-report";
import { Chip, Num, Tile, type ReportFrame } from "./reports-page";

type View = "people" | "templates" | "blocks" | "tasks";

export function TaskReportView({ from, to, team, today, header }: ReportFrame) {
  const { workspace } = useApp();
  const ws = workspace.id, tz = workspace.timezone;
  const { data } = useWorkspaceData(ws);
  useTasksLive(ws);
  const { data: report, error, reload } = useTaskReport<TaskReport>(ws, from, to, true);
  const { data: templates } = useTaskTemplates(ws);
  const [view, setView] = useState<View>("people");
  const [person, setPerson] = useState<string | null>(null);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(25);
  const [exporting, setExporting] = useState(false);
  const [now] = useState(() => Date.now());
  useEffect(() => { setPage(1); }, [from, to, team, person, view]);

  const people = useMemo(() => new Map((data?.people ?? []).map((p) => [p.id, p])), [data]);
  const teams = useMemo(() => new Map((data?.teams ?? []).map((t) => [t.id, t])), [data]);
  const tpls = useMemo(() => new Map((templates ?? []).map((t) => [t.id, t])), [templates]);
  const name = useCallback((id: string) => people.get(id)?.display_name ?? "Someone", [people]);
  const personTeam = useCallback((id: string) => teams.get(people.get(id)?.team_id ?? "")?.name ?? "", [people, teams]);
  const teamName = useCallback((id: string | null) => (id ? teams.get(id)?.name ?? "" : ""), [teams]);
  const tplTitle = useCallback((id: string) => tpls.get(id)?.title ?? "", [tpls]);

  // The team filter is the task's team.
  const shown: TaskReport = useMemo(() => {
    const tasks = (report?.tasks ?? []).filter((t) => team === "all" || t.team_id === team);
    const ids = new Set(tasks.map((t) => t.id));
    return { tasks, blocks: (report?.blocks ?? []).filter((b) => ids.has(b.task_id)) };
  }, [report, team]);
  const titleOf = useMemo(() => { const m = new Map(shown.tasks.map((t) => [t.id, t.title])); return (id: string) => m.get(id) ?? ""; }, [shown]);

  const personRows = useMemo(() => byPerson(shown, today)
    .sort((a, b) => name(a.person_id).localeCompare(name(b.person_id))), [shown, today, name]);
  const tplRows = useMemo(() => byTemplate(shown, now,
    (id) => { const t = tpls.get(id); return t ? { title: t.title, est: t.est_minutes } : null; }), [shown, now, tpls]);
  const blocks = useMemo(() => [...shown.blocks].reverse().filter((b) => !person || b.person_id === person), [shown, person]);
  const tasks = useMemo(() => shown.tasks
    .filter((t) => !person || t.assignee_id === person || t.assistant_ids.includes(person) || person in t.spent_by)
    .sort((a, b) => b.date.localeCompare(a.date) || a.title.localeCompare(b.title)), [shown, person]);

  const tot = useMemo(() => {
    const t = shown.tasks;
    const done = t.filter(isDone).length, withDue = t.filter(timed).length;
    return {
      n: t.length, done, withDue, onTime: t.filter(onTime).length, unfinished: t.filter((k) => unfinished(k, today)).length,
      spent: t.reduce((a, k) => a + k.spent_sec, 0), blocks: shown.blocks.length, stillBlocked: shown.blocks.filter((b) => !b.ended_at).length,
    };
  }, [shown, today]);

  const loading = (!report && !error) || !data;
  const fileBase = `tasks_${workspace.name.replace(/\W+/g, "-").toLowerCase()}_${from}_to_${to}`;
  const tables = (all: boolean) => {
    const bt = all ? [...shown.blocks] : blocks;
    const tt = all ? [...shown.tasks].sort((a, b) => a.date.localeCompare(b.date) || a.title.localeCompare(b.title)) : tasks;
    return {
      people: personTable(personRows, name, personTeam),
      templates: templateTable(tplRows),
      blocks: blockTable(bt, titleOf, name, tz, now),
      tasks: taskTable(tt, name, teamName, tplTitle, tz),
    };
  };
  async function exportXlsx() {
    setExporting(true);
    try { const t = tables(true); await downloadXlsx([t.people, t.templates, t.blocks, t.tasks], `${fileBase}.xlsx`); }
    catch (e) { toast.error("Couldn't build the Excel file", { description: String(e) }); }
    setExporting(false);
  }
  function exportCsv() {
    const t = tables(false)[view];
    download(new Blob([toCsv(t)], { type: "text/csv;charset=utf-8" }), `${fileBase}_${t.name.toLowerCase().replace(/\s+/g, "-")}.csv`);
  }
  const pct = (v: number | null) => (v === null ? "–" : `${Math.round(v * 100)}%`);
  const secs = (s: number | null) => (s === null ? "–" : s < 60 && s > 0 ? "<1m" : fmtMins(s / 60));
  const when = (iso: string | null) => (iso ? `${format(new Date(iso), "d MMM")} ${fmtClock(iso, tz)}` : "–");
  const Avatar = ({ id }: { id: string }) => (
    <span className="grid size-6 shrink-0 place-items-center rounded-full text-[10px] font-semibold text-black/75" style={{ background: people.get(id)?.color ?? "#888" }}>{name(id)[0]}</span>
  );

  const pc = "grid-cols-[1.5fr_1fr_0.8fr_0.8fr_0.9fr_0.9fr_0.9fr_0.9fr_0.8fr_0.8fr]";
  const gc = "grid-cols-[2fr_0.8fr_0.8fr_0.8fr_1fr_1fr_0.8fr]";
  const bc = "grid-cols-[1.8fr_1.2fr_2fr_1fr_1fr_0.9fr]";
  const tc = "grid-cols-[0.8fr_1.7fr_0.8fr_0.9fr_0.9fr_0.75fr_0.75fr_0.75fr_0.75fr_0.75fr]";

  return (
    <div className="px-6 pb-12 pt-5">
      {header("Tasks given out in the period, by the day they were for.", <>
        <Button size="sm" onClick={exportCsv} disabled={loading}><Download size={14} /> CSV</Button>
        <Button size="sm" variant="primary" onClick={exportXlsx} loading={exporting} disabled={loading}><FileSpreadsheet size={14} /> Export to Excel</Button>
      </>)}

      {error && !report && (
        <div className="mt-4 flex items-center justify-between gap-3 rounded-xl border border-bad/30 bg-bad/10 px-4 py-3 text-[13px]">
          <span>Couldn&rsquo;t load the report. {error}</span>
          <Button size="sm" onClick={reload}>Try again</Button>
        </div>
      )}
      {loading ? <Skeleton className="mt-4 h-24" /> : (
        <div className="mt-4 grid grid-cols-2 gap-3 lg:grid-cols-5">
          <Tile label="Tasks" value={String(tot.n)} sub={`${tot.done} done (${pct(tot.n ? tot.done / tot.n : null)})`} />
          <Tile label="Done on time" value={pct(tot.withDue ? tot.onTime / tot.withDue : null)} sub={tot.withDue ? `${tot.onTime} of ${tot.withDue} that can be checked` : "None can be checked yet"} />
          <Tile label="Unfinished" value={String(tot.unfinished)} sub="Not done by the end of their day" tone={tot.unfinished ? "warn" : undefined} />
          <Tile label="Time spent" value={secs(tot.spent)} sub={tot.done ? `${secs(shown.tasks.filter(isDone).reduce((a, k) => a + k.spent_sec, 0) / tot.done)} per done task` : "On the task timers"} />
          <Tile label="Blocked" value={String(tot.blocks)} sub={`${tot.stillBlocked} still blocked`} tone={tot.stillBlocked ? "warn" : undefined} />
        </div>
      )}

      <div className="mt-5 flex flex-wrap items-center gap-2">
        <Segmented size="sm" value={view} onChange={setView} options={[
          { value: "people", label: "By person" }, { value: "templates", label: "By template" },
          { value: "blocks", label: "Blocked log" }, { value: "tasks", label: "All tasks" },
        ]} />
        {person && (view === "blocks" || view === "tasks") && (
          <button onClick={() => setPerson(null)} className="press flex h-7 items-center gap-1.5 rounded-full border border-accent/60 bg-accent/10 px-2.5 text-[12px]">
            {name(person)} <X size={12} />
          </button>
        )}
      </div>

      <div className="mt-3 overflow-x-auto rounded-2xl border border-line bg-surface">
        {loading ? <div className="p-4"><Skeleton className="h-40" /></div> : view === "people" ? (
          personRows.length === 0 ? <p className="p-10 text-center text-[13px] text-text-3">No tasks were given to anyone in this period.</p> : <>
            <div className={cn("grid min-w-[980px] border-b border-line px-4 py-2.5 text-[11px] font-medium text-text-3", pc)}>
              <span>Person</span><span>Team</span><span>Assigned</span><span>Done</span><span><HeadHint hint={H.onTime}>On time</HeadHint></span><span><HeadHint hint={H.unfinished}>Unfinished</HeadHint></span>
              <span><HeadHint hint={H.spent}>Time spent</HeadHint></span><span>Avg per task</span><span>Blocked</span><span>Assisted</span>
            </div>
            {personRows.map((p) => (
              <button key={p.person_id} onClick={() => { setPerson(p.person_id); setView("tasks"); }} title="See their tasks"
                className={cn("grid w-full min-w-[980px] items-center border-b border-line px-4 py-2 text-left text-[13px] last:border-b-0 hover:bg-surface-2", pc)}>
                <span className="flex min-w-0 items-center gap-2"><Avatar id={p.person_id} /><span className="truncate font-medium">{name(p.person_id)}</span></span>
                <span className="truncate text-text-2">{personTeam(p.person_id) || "–"}</span>
                <span className="tabular-nums">{p.assigned}</span>
                <span className="tabular-nums">{p.done}</span>
                <span className={cn("tabular-nums", p.onTimePct !== null && p.onTimePct < 0.8 && "text-warn")}>
                  {pct(p.onTimePct)}{p.withDue > 0 && <span className="text-[12px] text-text-3"> · {p.onTime}/{p.withDue}</span>}
                </span>
                <Num n={p.unfinished} />
                <span className="tabular-nums">{p.spentSec ? secs(p.spentSec) : "–"}</span>
                <span className="tabular-nums text-text-2">{secs(p.avgSec)}</span>
                <Num n={p.blocked} />
                <span className="tabular-nums text-text-2">{p.assisted || "–"}</span>
              </button>
            ))}
          </>
        ) : view === "templates" ? (
          tplRows.length === 0 ? <p className="p-10 text-center text-[13px] text-text-3">No tasks in this period.</p> : <>
            <div className={cn("grid min-w-[760px] border-b border-line px-4 py-2.5 text-[11px] font-medium text-text-3", gc)}>
              <span>Template</span><span>Given out</span><span>Done</span><span>Done %</span><span>Avg time</span><span>Estimate</span><span><HeadHint hint={H.late}>Ran late</HeadHint></span>
            </div>
            {tplRows.map((g) => {
              const over = g.avgSec !== null && g.estMin !== null && g.avgSec / 60 > g.estMin * 1.2;
              return (
                <div key={g.key} className={cn("grid min-w-[760px] items-center border-b border-line px-4 py-2 text-[13px] last:border-b-0", gc)}>
                  <span className={cn("truncate font-medium", !g.template_id && "text-text-2")}>{g.title}</span>
                  <span className="tabular-nums">{g.given}</span>
                  <span className="tabular-nums">{g.done}</span>
                  <span className={cn("tabular-nums", g.donePct !== null && g.donePct < 0.8 && "text-warn")}>{pct(g.donePct)}</span>
                  <span className={cn("tabular-nums", over && "text-warn")}>{secs(g.avgSec)}</span>
                  <span className="tabular-nums text-text-2">{g.estMin ? fmtMins(g.estMin) : "–"}</span>
                  <Num n={g.late} />
                </div>
              );
            })}
          </>
        ) : view === "blocks" ? (
          blocks.length === 0 ? <p className="p-10 text-center text-[13px] text-text-3">{person ? `Nothing of ${name(person)}’s was blocked in this period.` : "Nothing was blocked in this period."}</p> : <>
            <div className={cn("grid min-w-[900px] border-b border-line px-4 py-2.5 text-[11px] font-medium text-text-3", bc)}>
              <span>Task</span><span>Person</span><span>Reason</span><span>Blocked at</span><span>Ended</span><span>For</span>
            </div>
            {blocks.slice((page - 1) * pageSize, page * pageSize).map((b, i) => (
              <div key={b.task_id + b.at + i} className={cn("grid min-w-[900px] items-center border-b border-line px-4 py-2 text-[13px] last:border-b-0", bc)}>
                <span className="truncate font-medium">{titleOf(b.task_id)}</span>
                <span className="truncate">{b.person_id ? name(b.person_id) : <span className="text-text-3">Open task</span>}</span>
                <span className="truncate text-text-2" title={b.reason ?? undefined}>{b.reason || "–"}</span>
                <span className="tabular-nums text-text-2">{when(b.at)}</span>
                <span className="tabular-nums text-text-2">{b.ended_at ? when(b.ended_at) : <Chip>Still blocked</Chip>}</span>
                <span className="tabular-nums">{secs(blockSec(b, now))}</span>
              </div>
            ))}
            <Pagination className="border-t border-line px-4 py-2" page={page} pageSize={pageSize} total={blocks.length} onPage={setPage} onPageSize={setPageSize} label="blocks" />
          </>
        ) : (
          tasks.length === 0 ? <p className="p-10 text-center text-[13px] text-text-3">{person ? `No tasks for ${name(person)} in this period.` : "No tasks in this period."}</p> : <>
            <div className={cn("grid min-w-[980px] border-b border-line px-4 py-2.5 text-[11px] font-medium text-text-3", tc)}>
              <span>Date</span><span>Task</span><span>Status</span><span>Assignee</span><span>Assisting</span><span>Start at</span><span>Due</span><span>Started</span><span>Finished</span><span><HeadHint hint={H.spent}>Time spent</HeadHint></span>
            </div>
            {tasks.slice((page - 1) * pageSize, page * pageSize).map((t) => (
              <div key={t.id} className={cn("grid min-w-[980px] items-center border-b border-line px-4 py-2 text-[13px] last:border-b-0", tc)}>
                <span className="font-medium">{format(parseISO(t.date), "EEE d MMM")}</span>
                <span className="min-w-0">
                  <span className="block truncate">{t.title}</span>
                  {t.status === "blocked" && t.blocked_reason && <span className="block truncate text-[12px] text-text-3">{t.blocked_reason}</span>}
                </span>
                <span><span className={cn("whitespace-nowrap rounded-md px-1.5 py-0.5 text-[11px] font-medium", STATUS_TONE[t.status].chip)}>{STATUS_LABEL[t.status]}</span></span>
                <span className="truncate">{t.assignee_id ? name(t.assignee_id) : <span className="text-text-3">Open task</span>}</span>
                <span className="truncate text-text-2">{t.assistant_ids.length ? t.assistant_ids.map(name).join(", ") : "–"}</span>
                <span className="tabular-nums text-text-2">{t.start_at ? fmtClock(t.start_at, tz) : "–"}</span>
                <span className="tabular-nums text-text-2">{t.due_at ? fmtClock(t.due_at, tz) : "–"}</span>
                <span className={cn("tabular-nums", t.start_at && keptTime({ ...t, due_at: null }, 0) === false && "text-warn")}>{t.started_at ? fmtClock(t.started_at, tz) : "–"}</span>
                <span className="tabular-nums">
                  {t.completed_at ? <span className={cn(keptTime({ ...t, start_at: null }, 0) === false && "text-warn")}>{fmtClock(t.completed_at, tz)}</span> : "–"}
                </span>
                <span className="tabular-nums">{t.spent_sec ? secs(t.spent_sec) : "–"}</span>
              </div>
            ))}
            <Pagination className="border-t border-line px-4 py-2" page={page} pageSize={pageSize} total={tasks.length} onPage={setPage} onPageSize={setPageSize} label="tasks" />
          </>
        )}
      </div>
      <p className="mt-2 text-[12px] text-text-3">Removed tasks aren&rsquo;t counted. Point at an underlined column name to see how it&rsquo;s counted.</p>
    </div>
  );
}
