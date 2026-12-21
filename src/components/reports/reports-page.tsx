"use client";
// Reports (leads with attendance.manage): attendance over a period.
// People = one row per person; Days = one row per person per day; Corrections = requests.
// Export: one Excel file with all three sheets, or a CSV of the tab you're on.
import { useCallback, useEffect, useMemo, useState } from "react";
import { addDays, endOfMonth, format, parseISO, startOfMonth, subMonths } from "date-fns";
import { toast } from "sonner";
import { ArrowDown, ArrowUp, CalendarDays, Download, FileSpreadsheet, X } from "lucide-react";
import { useApp } from "../app-context";
import { Button, Empty, HeadHint, Segmented, Skeleton } from "../ui";
import { DatePicker, Select } from "../pickers";
import { Pagination } from "../pagination";
import { useWorkspaceData } from "@/lib/use-workspace-data";
import { cn } from "@/lib/cn";
import { can } from "@/lib/types";
import { iso, weekStartOf } from "@/lib/time";
import { fmtClock, fmtMins, todayIn, type AttCorrection } from "@/lib/attendance";
import { useAttReport, useAttSettings } from "@/lib/attendance-data";
import { TaskReportView } from "./task-report-view";
import {
  buildDays, correctionsTable, dailyTable, download, downloadXlsx, summarize, summaryTable, toCsv,
  type DayRec, type PersonSum, type ReportRow,
} from "@/lib/attendance-report";

type Preset = "this_week" | "last_week" | "this_month" | "last_month" | "custom";
type Tab = "people" | "days" | "corrections";

function rangeFor(p: Preset, today: string): [string, string] {
  const t = parseISO(today);
  const wk = weekStartOf(t);
  switch (p) {
    case "this_week": return [iso(wk), iso(addDays(wk, 6))];
    case "last_week": return [iso(addDays(wk, -7)), iso(addDays(wk, -1))];
    case "this_month": return [iso(startOfMonth(t)), iso(endOfMonth(t))];
    case "last_month": { const m = subMonths(t, 1); return [iso(startOfMonth(m)), iso(endOfMonth(m))]; }
    default: return [iso(wk), iso(addDays(wk, 6))];
  }
}

type Kind = "attendance" | "tasks";
export type ReportFrame = {
  from: string; to: string; team: string; today: string;
  /** The page's title row and period / team controls, with this report's export buttons on the right. */
  header: (subtitle: string, actions: React.ReactNode) => React.ReactNode;
};

/** Reports: Attendance (attendance.manage) and Tasks (tasks.manage) share the period and team filter. */
export function ReportsPage() {
  const { me, workspace } = useApp();
  const { data } = useWorkspaceData(workspace.id);
  const today = todayIn(workspace.timezone);
  const canAtt = can(me, "attendance.manage"), canTasks = can(me, "tasks.manage");
  const [kind, setKind] = useState<Kind>(canAtt ? "attendance" : "tasks");
  const [preset, setPreset] = useState<Preset>("this_month");
  const [[from, to], setRange] = useState<[string, string]>(() => rangeFor("this_month", today));
  const [team, setTeam] = useState("all");
  const pick = (p: Preset) => { setPreset(p); if (p !== "custom") setRange(rangeFor(p, today)); };
  if (!canAtt && !canTasks) {
    return <div className="px-6 pt-10"><Empty title="Reports are for team leads">Ask a manager if you need access.</Empty></div>;
  }
  const label = `${format(parseISO(from), "d MMM")} – ${format(parseISO(to), "d MMM yyyy")}`;
  const header = (subtitle: string, actions: React.ReactNode) => (
    <>
      <div className="flex flex-wrap items-center gap-3">
        <h1 className="text-[24px] font-semibold tracking-tight">Reports</h1>
        {canAtt && canTasks && (
          <Segmented size="sm" value={kind} onChange={setKind} options={[
            { value: "attendance", label: "Attendance" }, { value: "tasks", label: "Tasks" },
          ]} />
        )}
        <span className="text-[13px] text-text-3">{subtitle}</span>
        <div className="ml-auto flex gap-2">{actions}</div>
      </div>

      <div className="mt-5 flex flex-wrap items-center gap-2">
        <Segmented size="sm" value={preset} onChange={pick} options={[
          { value: "this_week", label: "This week" }, { value: "last_week", label: "Last week" },
          { value: "this_month", label: "This month" }, { value: "last_month", label: "Last month" },
          { value: "custom", label: "Custom" },
        ]} />
        {preset === "custom" ? (
          <span className="flex items-center gap-1.5">
            <DatePicker value={from} align="start" onChange={(v) => setRange(([, b]) => [v, v > b ? v : b])}>
              <button className="press flex h-8 items-center gap-2 rounded-lg border border-line bg-surface-2 px-3 text-[13px] hover:border-line-strong"><CalendarDays size={14} className="text-text-3" />{format(parseISO(from), "d MMM yyyy")}</button>
            </DatePicker>
            <span className="text-text-3">to</span>
            <DatePicker value={to} align="start" onChange={(v) => setRange(([a]) => [a > v ? v : a, v])}>
              <button className="press flex h-8 items-center gap-2 rounded-lg border border-line bg-surface-2 px-3 text-[13px] hover:border-line-strong"><CalendarDays size={14} className="text-text-3" />{format(parseISO(to), "d MMM yyyy")}</button>
            </DatePicker>
          </span>
        ) : <span className="text-[13px] text-text-2">{label}</span>}
        <Select size="sm" ariaLabel="Team" className="ml-auto w-40" value={team} onChange={setTeam}
          options={[{ value: "all", label: "All teams" }, ...(data?.teams ?? []).filter((t) => !t.archived).map((t) => ({ value: t.id, label: t.name, color: t.color }))]} />
      </div>
      {to > today && <p className="mt-2 text-[12px] text-text-3">Counts run up to today ({format(parseISO(today), "d MMM")}); later days aren&rsquo;t included yet.</p>}
    </>
  );
  const frame: ReportFrame = { from, to, team, today, header };
  return kind === "tasks" && canTasks ? <TaskReportView {...frame} /> : <AttendanceReport {...frame} />;
}

function AttendanceReport({ from, to, team, today, header }: ReportFrame) {
  const { me, workspace } = useApp();
  const { data } = useWorkspaceData(workspace.id);
  const tz = workspace.timezone;
  const [tab, setTab] = useState<Tab>("people");
  const [now] = useState(() => Date.now());
  const [person, setPerson] = useState<string | null>(null);
  const [sort, setSort] = useState<{ key: string; dir: 1 | -1 }>({ key: "name", dir: 1 });
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(25);
  const [exporting, setExporting] = useState<string | null>(null);

  // Shared cache: the same period opened again shows at once; any attendance change refreshes it.
  const settings = useAttSettings(workspace.id);
  const { data: report, error: reportError, reload } = useAttReport<ReportRow, AttCorrection>(workspace.id, from, to);
  const rows = report?.rows ?? null;
  const corr = useMemo(() => report?.corrections ?? [], [report]);
  useEffect(() => { setPage(1); }, [from, to, team, person, tab]);

  const people = useMemo(() => new Map((data?.people ?? []).map((p) => [p.id, p])), [data]);
  const teams = useMemo(() => new Map((data?.teams ?? []).map((t) => [t.id, t])), [data]);
  const inTeam = useCallback((id: string) => team === "all" || people.get(id)?.team_id === team, [people, team]);
  const name = useCallback((id: string) => people.get(id)?.display_name ?? "Someone", [people]);
  const teamName = useCallback((id: string) => teams.get(people.get(id)?.team_id ?? "")?.name ?? "", [people, teams]);

  const days: DayRec[] = useMemo(
    () => (rows ? buildDays(rows.filter((r) => inTeam(r.person_id)), settings, now, today) : []),
    [rows, settings, now, today, inTeam]);
  const corrShown = useMemo(() => corr.filter((c) => inTeam(c.person_id)), [corr, inTeam]);
  const personIds = useMemo(() => [...new Set(days.map((d) => d.person_id).concat(corrShown.map((c) => c.person_id)))], [days, corrShown]);
  const sums = useMemo(() => summarize(days, corrShown, personIds), [days, corrShown, personIds]);

  // Headline numbers for the period.
  const tot = useMemo(() => {
    const t = sums.reduce((a, p) => ({
      sched: a.sched + p.schedMin, worked: a.worked + p.workedMin, late: a.late + p.late, noShows: a.noShows + p.noShows,
      missed: a.missed + p.missedOut, onsite: a.onsite + p.onsite, remote: a.remote + p.remote,
      asked: a.asked + p.asked, approved: a.approved + p.approved, rejected: a.rejected + p.rejected,
    }), { sched: 0, worked: 0, late: 0, noShows: 0, missed: 0, onsite: 0, remote: 0, asked: 0, approved: 0, rejected: 0 });
    const measured = days.filter((d) => d.shift && d.day?.clock_in && !d.exempt).length;
    return { ...t, onTime: measured ? (measured - t.late) / measured : null, measured };
  }, [sums, days]);

  const sortedSums = useMemo(() => {
    const val = (p: PersonSum): string | number => {
      switch (sort.key) {
        case "name": return name(p.person_id).toLowerCase();
        case "team": return teamName(p.person_id).toLowerCase();
        case "hours": return p.workedMin;
        case "diff": return p.workedMin - p.schedMin;
        case "ontime": return p.onTimePct ?? -1;
        default: return (p as unknown as Record<string, number>)[sort.key] ?? 0;
      }
    };
    return [...sums].sort((a, b) => { const x = val(a), y = val(b); return (x < y ? -1 : x > y ? 1 : 0) * sort.dir; });
  }, [sums, sort, name, teamName]);

  const daysShown = useMemo(() => days.filter((d) => !person || d.person_id === person)
    .sort((a, b) => b.date.localeCompare(a.date) || name(a.person_id).localeCompare(name(b.person_id))), [days, person, name]);
  const corrList = useMemo(() => corrShown.filter((c) => !person || c.person_id === person), [corrShown, person]);

  const fileBase = `attendance_${workspace.name.replace(/\W+/g, "-").toLowerCase()}_${from}_to_${to}`;
  async function exportXlsx() {
    setExporting("xlsx");
    try {
      await downloadXlsx([
        summaryTable(sortedSums, name, teamName),
        dailyTable([...days].sort((a, b) => a.date.localeCompare(b.date) || name(a.person_id).localeCompare(name(b.person_id))), name, teamName, tz),
        correctionsTable(corrShown, name, tz),
      ], `${fileBase}.xlsx`);
    } catch (e) { toast.error("Couldn't build the Excel file", { description: String(e) }); }
    setExporting(null);
  }
  function exportCsv() {
    const t = tab === "people" ? summaryTable(sortedSums, name, teamName)
      : tab === "days" ? dailyTable(daysShown, name, teamName, tz) : correctionsTable(corrList, name, tz);
    download(new Blob([toCsv(t)], { type: "text/csv;charset=utf-8" }), `${fileBase}_${t.name.toLowerCase()}.csv`);
  }

  if (!can(me, "attendance.manage")) {
    return <div className="px-6 pt-10"><Empty title="Reports are for team leads">Ask a manager if you need access.</Empty></div>;
  }

  const sortH = (k: string, children: React.ReactNode, right?: boolean) => (
    <button key={k} onClick={() => setSort((s) => ({ key: k, dir: s.key === k ? (-s.dir as 1 | -1) : (k === "name" || k === "team" ? 1 : -1) }))}
      className={cn("flex items-center gap-0.5 hover:text-text", right && "justify-end text-right", sort.key === k && "text-text")}>
      {children}{sort.key === k && (sort.dir === 1 ? <ArrowUp size={11} /> : <ArrowDown size={11} />)}
    </button>
  );
  const pct = (v: number | null) => (v === null ? "–" : `${Math.round(v * 100)}%`);
  const loading = (rows === null && !reportError) || !data;
  const pc = "grid-cols-[1.5fr_1fr_0.8fr_1.1fr_0.8fr_0.8fr_0.9fr_0.9fr_0.8fr_0.8fr_0.9fr_0.7fr]";

  return (
    <div className="px-6 pb-12 pt-5">
      {header("Attendance from check-in and check-out times and the published schedule.", <>
        <Button size="sm" onClick={exportCsv} disabled={loading}><Download size={14} /> CSV</Button>
        <Button size="sm" variant="primary" onClick={exportXlsx} loading={exporting === "xlsx"} disabled={loading}><FileSpreadsheet size={14} /> Export to Excel</Button>
      </>)}

      {reportError && !rows && (
        <div className="mt-4 flex items-center justify-between gap-3 rounded-xl border border-bad/30 bg-bad/10 px-4 py-3 text-[13px]">
          <span>Couldn&rsquo;t load the report. {reportError}</span>
          <Button size="sm" onClick={reload}>Try again</Button>
        </div>
      )}
      {loading ? <Skeleton className="mt-4 h-24" /> : (
        <div className="mt-4 grid grid-cols-2 gap-3 lg:grid-cols-5">
          <Tile label="On time" value={pct(tot.onTime)} sub={tot.measured ? `${tot.late} late of ${tot.measured} days worked` : "No days worked yet"} />
          <Tile label="Hours worked" value={`${fmtMins(tot.worked)}`} sub={`of ${fmtMins(tot.sched)} scheduled (${tot.worked - tot.sched >= 0 ? "+" : "−"}${fmtMins(Math.abs(tot.worked - tot.sched))})`} />
          <Tile label="No-shows" value={String(tot.noShows)} sub={`${tot.missed} missed check-out${tot.missed === 1 ? "" : "s"}`} tone={tot.noShows || tot.missed ? "warn" : undefined} />
          <Tile label="Onsite / remote" value={`${tot.onsite} / ${tot.remote}`} sub="Days worked, from the schedule" />
          <Tile label="Corrections" value={String(tot.asked)} sub={`${tot.approved} approved · ${tot.rejected} rejected`} />
        </div>
      )}

      <div className="mt-5 flex flex-wrap items-center gap-2">
        <Segmented size="sm" value={tab} onChange={setTab} options={[
          { value: "people", label: "People" }, { value: "days", label: "Days" }, { value: "corrections", label: "Corrections" },
        ]} />
        {person && tab !== "people" && (
          <button onClick={() => setPerson(null)} className="press flex h-7 items-center gap-1.5 rounded-full border border-accent/60 bg-accent/10 px-2.5 text-[12px]">
            {name(person)} <X size={12} />
          </button>
        )}
      </div>

      <div className="mt-3 overflow-x-auto rounded-2xl border border-line bg-surface">
        {loading ? <div className="p-4"><Skeleton className="h-40" /></div> : tab === "people" ? (
          sortedSums.length === 0 ? <p className="p-10 text-center text-[13px] text-text-3">No one was scheduled or checked in during this period.</p> : <>
            <div className={cn("grid min-w-[1080px] border-b border-line px-4 py-2.5 text-[11px] font-medium text-text-3", pc)}>
              {sortH("name", "Person")}{sortH("team", "Team")}{sortH("workedDays", "Days")}{sortH("hours", <HeadHint inButton hint="Counted once a shift is over. A day with no check-out counts no hours until it's fixed.">Hours</HeadHint>)}
              {sortH("diff", <HeadHint inButton hint="Hours worked minus hours scheduled.">+/−</HeadHint>)}
              {sortH("ontime", <HeadHint inButton hint={`Days worked that started within ${settings.late_grace_min}m of the shift. People whose attendance is optional aren't measured.`}>On time</HeadHint>)}
              {sortH("late", <HeadHint inButton hint="Days that started late. People whose attendance is optional aren't measured.">Late</HeadHint>)}{sortH("early", "Left early")}
              {sortH("longBreaks", "Long breaks")}{sortH("noShows", "No-shows")}{sortH("onsite", "Onsite / remote")}{sortH("asked", <HeadHint inButton hint="Corrections asked · days changed after the fact.">Fixes</HeadHint>)}
            </div>
            {sortedSums.map((p) => {
              const diff = p.workedMin - p.schedMin;
              return (
                <button key={p.person_id} onClick={() => { setPerson(p.person_id); setTab("days"); }} title="See their days"
                  className={cn("grid w-full min-w-[1080px] items-center border-b border-line px-4 py-2 text-left text-[13px] last:border-b-0 hover:bg-surface-2", pc)}>
                  <span className="flex min-w-0 items-center gap-2">
                    <span className="grid size-6 shrink-0 place-items-center rounded-full text-[10px] font-semibold text-black/75" style={{ background: people.get(p.person_id)?.color ?? "#888" }}>{name(p.person_id)[0]}</span>
                    <span className="truncate font-medium">{name(p.person_id)}</span>
                  </span>
                  <span className="truncate text-text-2">{teamName(p.person_id) || "–"}</span>
                  <span className="tabular-nums">{p.workedDays}<span className="text-text-3"> / {p.schedDays}</span></span>
                  <span className="tabular-nums">{fmtMins(p.workedMin)}<span className="text-text-3"> / {fmtMins(p.schedMin)}</span></span>
                  <span className={cn("tabular-nums", diff < -30 ? "text-warn" : diff > 30 ? "text-ok" : "text-text-2")}>{diff >= 0 ? "+" : "−"}{fmtMins(Math.abs(diff))}</span>
                  <span className={cn("tabular-nums", p.onTimePct !== null && p.onTimePct < 0.8 && "text-warn")}>{pct(p.onTimePct)}</span>
                  <Num n={p.late} sub={p.late ? fmtMins(p.lateMin) : undefined} />
                  <Num n={p.early} sub={p.early ? fmtMins(p.earlyMin) : undefined} />
                  <Num n={p.longBreaks} />
                  <Num n={p.noShows + p.missedOut} sub={p.missedOut ? `${p.missedOut} no out` : undefined} bad />
                  <span className="tabular-nums text-text-2">{p.onsite} / {p.remote}</span>
                  <span className="tabular-nums text-text-2">{p.asked || p.fixedDays ? `${p.asked} · ${p.fixedDays}` : "–"}</span>
                </button>
              );
            })}
          </>
        ) : tab === "days" ? (
          daysShown.length === 0 ? <p className="p-10 text-center text-[13px] text-text-3">No days in this period.</p> : <>
            <div className="grid min-w-[1000px] grid-cols-[0.9fr_1.3fr_1.3fr_0.7fr_0.7fr_0.7fr_0.6fr_0.7fr_1.6fr] border-b border-line px-4 py-2.5 text-[11px] font-medium text-text-3">
              <span>Date</span><span>Person</span><span>Shift</span><span>Where</span><span>In</span><span>Out</span><span>Break</span><span>Worked</span><span>Flags</span>
            </div>
            {daysShown.slice((page - 1) * pageSize, page * pageSize).map((d) => (
              <div key={d.person_id + d.date} className="grid min-w-[1000px] grid-cols-[0.9fr_1.3fr_1.3fr_0.7fr_0.7fr_0.7fr_0.6fr_0.7fr_1.6fr] items-center border-b border-line px-4 py-2 text-[13px] last:border-b-0">
                <span className="font-medium">{format(parseISO(d.date), "EEE d MMM")}</span>
                <span className="truncate">{name(d.person_id)}</span>
                <span className="whitespace-nowrap text-text-2">{d.shift ? `${fmtClock(d.shift.start, tz)} – ${fmtClock(d.shift.end, tz)}` : <span className="text-text-3">No shift</span>}</span>
                <span className="text-[12px] text-text-2">{d.location === "remote" ? "Remote" : d.location === "onsite" ? "Onsite" : "–"}</span>
                <span className="tabular-nums">{fmtClock(d.day?.clock_in, tz)}</span>
                <span className="tabular-nums">{fmtClock(d.day?.clock_out, tz)}</span>
                <span className="tabular-nums text-text-2">{d.day?.clock_in ? fmtMins(d.breakMin) : "–"}</span>
                <span className="tabular-nums">{d.day?.clock_in && !d.missedOut ? <>{fmtMins(d.workedMin)}{d.inProgress && <span className="text-[11px] text-text-3"> so far</span>}</> : "–"}</span>
                <span className="flex flex-wrap gap-1">
                  {d.state === "absent" && <Chip bad>No-show</Chip>}
                  {d.flags.filter((f) => f !== "absent").map((f) => <Chip key={f} bad={f === "missed_out"}>{FLAG[f]}{f === "late" ? ` ${fmtMins(d.lateMin)}` : f === "early" ? ` ${fmtMins(d.earlyMin)}` : ""}</Chip>)}
                  {d.corrected && <Chip muted>Fixed later</Chip>}
                  {d.exempt && !d.flags.length && <Chip muted>Optional</Chip>}
                  {d.state !== "absent" && !d.flags.length && !d.corrected && !d.exempt && <span className="text-text-3">–</span>}
                </span>
              </div>
            ))}
            <Pagination className="border-t border-line px-4 py-2" page={page} pageSize={pageSize} total={daysShown.length} onPage={setPage} onPageSize={setPageSize} label="days" />
          </>
        ) : (
          corrList.length === 0 ? <p className="p-10 text-center text-[13px] text-text-3">No corrections in this period.</p> : <>
            <div className="grid min-w-[960px] grid-cols-[0.9fr_1.2fr_1.2fr_2fr_0.8fr_1.6fr] border-b border-line px-4 py-2.5 text-[11px] font-medium text-text-3">
              <span>Day</span><span>Person</span><span>Asked for</span><span>Reason</span><span>Status</span><span>Decided</span>
            </div>
            {corrList.slice((page - 1) * pageSize, page * pageSize).map((c) => {
              const self = c.status === "approved" && c.decided_by === c.person_id;
              return (
                <div key={c.id} className="grid min-w-[960px] grid-cols-[0.9fr_1.2fr_1.2fr_2fr_0.8fr_1.6fr] items-center border-b border-line px-4 py-2 text-[13px] last:border-b-0">
                  <span className="font-medium">{format(parseISO(c.date), "EEE d MMM")}</span>
                  <span className="truncate">{name(c.person_id)}</span>
                  <span className="tabular-nums text-text-2">{c.want_clock_in ? `${fmtClock(c.want_clock_in, tz)}${c.want_clock_out ? ` – ${fmtClock(c.want_clock_out, tz)}` : " (no check-out)"}` : "Clear the day"}</span>
                  <span className="truncate text-text-2" title={c.reason}>{c.reason || "–"}</span>
                  <span><Chip bad={c.status === "rejected"} muted={c.status !== "rejected"}>{self ? "Self-fixed" : c.status === "approved" ? "Approved" : c.status === "rejected" ? "Rejected" : "Waiting"}</Chip></span>
                  <span className="truncate text-[12px] text-text-3" title={c.decision_note ?? undefined}>
                    {c.decided_by && !self ? name(c.decided_by) : ""}{c.decided_at && !self ? ` · ${format(new Date(c.decided_at), "d MMM")}` : ""}{c.decision_note && !self ? ` · “${c.decision_note}”` : ""}
                  </span>
                </div>
              );
            })}
            <Pagination className="border-t border-line px-4 py-2" page={page} pageSize={pageSize} total={corrList.length} onPage={setPage} onPageSize={setPageSize} label="requests" />
          </>
        )}
      </div>
      <p className="mt-2 text-[11.5px] text-text-3">Point at an underlined column name to see how it&rsquo;s counted.</p>
    </div>
  );
}

const FLAG: Record<string, string> = { late: "Late", early: "Left early", missed_out: "No check-out", break_over: "Long break", unscheduled: "Not on schedule", absent: "No-show" };

export function Tile({ label, value, sub, tone }: { label: string; value: string; sub?: string; tone?: "warn" }) {
  return (
    <div className="rounded-2xl border border-line bg-surface px-4 py-3">
      <div className="text-[11.5px] text-text-3">{label}</div>
      <div className={cn("mt-0.5 text-[22px] font-semibold tabular-nums", tone === "warn" && "text-warn")}>{value}</div>
      {sub && <div className="text-[11.5px] text-text-3">{sub}</div>}
    </div>
  );
}
export function Num({ n, sub, bad }: { n: number; sub?: string; bad?: boolean }) {
  if (!n) return <span className="text-text-3">–</span>;
  return <span className="tabular-nums"><span className={bad ? "text-bad" : "text-warn"}>{n}</span>{sub && <span className="text-[11.5px] text-text-3"> · {sub}</span>}</span>;
}
export function Chip({ children, bad, muted }: { children: React.ReactNode; bad?: boolean; muted?: boolean }) {
  return <span className={cn("whitespace-nowrap rounded-md px-1.5 py-0.5 text-[11px] font-medium", bad ? "bg-bad/12 text-bad" : muted ? "bg-surface-3 text-text-2" : "bg-warn/12 text-warn")}>{children}</span>;
}
