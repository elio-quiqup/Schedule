"use client";
// Attendance page.
//  - Team (leads with attendance.manage): everyone's status for a date, live. Click a row to edit the day.
//  - Requests (leads): correction requests to approve or reject.
//  - My attendance (everyone): your own week, shift vs clock times, with flags, and "Fix" to correct a day.
import { useCallback, useEffect, useMemo, useState } from "react";
import { addDays, format, parseISO } from "date-fns";
import { toast } from "sonner";
import {
  AlertTriangle, Building2, CalendarDays, ChevronLeft, ChevronRight, Home as HomeIcon, Users, Inbox, Pencil, Clock3,
} from "lucide-react";
import { useApp } from "../app-context";
import { Button, Card, Segmented, Skeleton } from "../ui";
import { DatePicker, Select } from "../pickers";
import { ClockCard } from "./clock-card";
import { DayEditor, type EditorMode } from "./day-editor";
import { Requests, usePendingCount } from "./requests";
import { supabase } from "@/lib/supabase/client";
import { useWorkspaceData } from "@/lib/use-workspace-data";
import { cn } from "@/lib/cn";
import { can, type Person } from "@/lib/types";
import { iso, weekDays, weekStartOf } from "@/lib/time";
import {
  DEFAULT_ATT_SETTINGS, FLAG_LABEL, STATE_LABEL, STATE_TONE, evaluate, fmtClock, fmtMins, scheduledMinutes, todayIn,
  type AttBreak, type AttCorrection, type AttDay, type AttSettings, type AttShift, type AttState, type FlagKind,
} from "@/lib/attendance";

type Row = { date?: string; person_id?: string; exempt?: boolean; shift: AttShift | null; day: AttDay | null; breaks: AttBreak[] };

function useAttSettings(workspaceId: string) {
  const [s, setS] = useState<AttSettings>(DEFAULT_ATT_SETTINGS(workspaceId));
  useEffect(() => {
    supabase().from("attendance_settings").select("*").eq("workspace_id", workspaceId).maybeSingle()
      .then(({ data }: { data: AttSettings | null }) => { if (data) setS(data); });
  }, [workspaceId]);
  return s;
}
function useNow(ms = 30_000) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => { const id = setInterval(() => setNow(Date.now()), ms); return () => clearInterval(id); }, [ms]);
  return now;
}

export function AttendancePage() {
  const { me, workspace } = useApp();
  const lead = can(me, "attendance.manage");
  const [tab, setTab] = useState<"today" | "requests" | "mine">(lead ? "today" : "mine");
  const pending = usePendingCount(workspace.id, lead);
  return (
    <div className="px-6 pb-12 pt-5">
      <div className="flex flex-wrap items-center gap-3">
        <h1 className="text-[24px] font-semibold tracking-tight">Attendance</h1>
        <span className="text-[13px] text-text-3">Clock times against the published schedule.</span>
        {lead && (
          <div className="ml-auto">
            <Segmented size="sm" value={tab} onChange={setTab} options={[
              { value: "today", label: <><Users size={13} /> Team</> },
              { value: "requests", label: <><Inbox size={13} /> Requests{pending > 0 && <span className="ml-0.5 rounded-full bg-accent px-1.5 text-[10.5px] font-semibold leading-4 text-white">{pending}</span>}</> },
              { value: "mine", label: <><CalendarDays size={13} /> My attendance</> },
            ]} />
          </div>
        )}
      </div>
      {tab === "today" && lead ? <TeamDay /> : tab === "requests" && lead ? <Requests /> : <MyWeek />}
    </div>
  );
}

// ── Team: one day, everyone ──
const STATE_ORDER: AttState[] = ["absent", "not_in", "on_break", "working", "upcoming", "done", "optional", "off"];

function TeamDay() {
  const { workspace } = useApp();
  const { data } = useWorkspaceData(workspace.id);
  const settings = useAttSettings(workspace.id);
  const now = useNow();
  const tz = workspace.timezone;
  const [date, setDate] = useState(() => todayIn(tz));
  const [team, setTeam] = useState("all");
  const [filter, setFilter] = useState<AttState | FlagKind | "all">("all");
  const [rows, setRows] = useState<Row[] | null>(null);
  const [editing, setEditing] = useState<Row | null>(null);

  const load = useCallback(async () => {
    const { data: res, error } = await supabase().rpc("att_board", { p_ws: workspace.id, p_date: date });
    if (error) { toast.error("Couldn't load attendance", { description: error.message }); return; }
    setRows((res ?? []) as Row[]);
  }, [workspace.id, date]);
  useEffect(() => { setRows(null); load(); }, [load]);
  useEffect(() => {
    const sb = supabase();
    const ch = sb.channel(`att-board-${workspace.id}`)
      .on("postgres_changes", { event: "*", schema: "public", table: "attendance_days", filter: `workspace_id=eq.${workspace.id}` }, () => load())
      .on("postgres_changes", { event: "*", schema: "public", table: "attendance_breaks" }, () => load())
      .subscribe();
    return () => { sb.removeChannel(ch); };
  }, [workspace.id, load]);

  const people = useMemo(() => new Map((data?.people ?? []).map((p) => [p.id, p])), [data]);
  const evaluated = useMemo(() => (rows ?? []).map((r) => ({
    r, p: people.get(r.person_id!), ...evaluate(r.shift, r.day, r.breaks, settings, now, !!r.exempt),
  })).filter((x) => x.p && (team === "all" || x.p.team_id === team)), [rows, people, settings, now, team]);

  const counts = useMemo(() => {
    const c = new Map<string, number>();
    for (const e of evaluated) {
      c.set(e.state, (c.get(e.state) ?? 0) + 1);
      for (const f of e.flags) if (f.kind !== "absent") c.set(f.kind, (c.get(f.kind) ?? 0) + 1);
    }
    return c;
  }, [evaluated]);

  const shown = evaluated
    .filter((e) => filter === "all" || e.state === filter || e.flags.some((f) => f.kind === filter))
    .filter((e) => filter !== "all" || e.state !== "off" || e.r.day) // hide people with no shift and no clock-in unless filtered
    .filter((e) => filter !== "all" || e.state !== "optional" || e.r.shift) // optional people show only when scheduled
    .sort((a, b) => STATE_ORDER.indexOf(a.state) - STATE_ORDER.indexOf(b.state)
      || (a.r.shift?.start ?? "").localeCompare(b.r.shift?.start ?? "")
      || a.p!.display_name.localeCompare(b.p!.display_name));
  const isToday = date === todayIn(tz);

  const chips: { key: AttState | FlagKind | "all"; label: string; tone: string }[] = [
    { key: "all", label: "Everyone on shift", tone: "" },
    { key: "working", label: STATE_LABEL.working, tone: "text-ok" },
    { key: "on_break", label: STATE_LABEL.on_break, tone: "text-accent" },
    { key: "not_in", label: STATE_LABEL.not_in, tone: "text-warn" },
    { key: "absent", label: STATE_LABEL.absent, tone: "text-bad" },
    { key: "late", label: FLAG_LABEL.late, tone: "text-warn" },
    { key: "early", label: FLAG_LABEL.early, tone: "text-warn" },
    { key: "break_over", label: FLAG_LABEL.break_over, tone: "text-warn" },
    { key: "missed_out", label: FLAG_LABEL.missed_out, tone: "text-bad" },
    { key: "unscheduled", label: FLAG_LABEL.unscheduled, tone: "text-text-2" },
    { key: "done", label: STATE_LABEL.done, tone: "text-text-2" },
  ];

  return (
    <>
      <div className="mt-5 flex flex-wrap items-center gap-2">
        <Button size="sm" variant="secondary" aria-label="Previous day" onClick={() => setDate(iso(addDays(parseISO(date), -1)))}><ChevronLeft size={15} /></Button>
        <DatePicker value={date} onChange={setDate} align="start">
          <button className="press flex h-8 items-center gap-2 rounded-lg border border-line bg-surface-2 px-3 text-[13px] font-medium hover:border-line-strong">
            <CalendarDays size={14} className="text-text-3" />{format(parseISO(date), "EEEE d MMM")}{isToday && <span className="text-text-3">· today</span>}
          </button>
        </DatePicker>
        <Button size="sm" variant="secondary" aria-label="Next day" onClick={() => setDate(iso(addDays(parseISO(date), 1)))}><ChevronRight size={15} /></Button>
        {!isToday && <Button size="sm" variant="ghost" onClick={() => setDate(todayIn(tz))}>Today</Button>}
        <Select size="sm" ariaLabel="Team" className="ml-2 w-40" value={team} onChange={setTeam}
          options={[{ value: "all", label: "All teams" }, ...(data?.teams ?? []).filter((t) => !t.archived).map((t) => ({ value: t.id, label: t.name, color: t.color }))]} />
      </div>

      <div className="mt-3 flex flex-wrap gap-1.5">
        {chips.filter((c) => c.key === "all" || counts.get(c.key)).map((c) => (
          <button
            key={c.key} onClick={() => setFilter(c.key)} aria-pressed={filter === c.key}
            className={cn("press flex h-7 items-center gap-1.5 rounded-full border px-2.5 text-[12px]",
              filter === c.key ? "border-accent/60 bg-accent/10" : "border-line bg-surface hover:border-line-strong")}
          >
            <span className={cn("font-medium", c.tone)}>{c.label}</span>
            {c.key !== "all" && <span className="tabular-nums text-text-3">{counts.get(c.key)}</span>}
          </button>
        ))}
      </div>

      <div className="mt-3 overflow-x-auto rounded-2xl border border-line bg-surface">
        <div className="grid min-w-[960px] grid-cols-[1.6fr_1.3fr_0.8fr_1fr_0.8fr_0.8fr_0.9fr_0.8fr_1.6fr] border-b border-line px-4 py-2.5 text-[11px] font-medium text-text-3">
          <span>Person</span><span>Shift</span><span>Where</span><span>Status</span><span>In</span><span>Out</span><span>Break</span><span>Worked</span><span>Flags</span>
        </div>
        {rows === null || !data ? (
          <div className="grid gap-2 p-4">{Array.from({ length: 6 }).map((_, i) => <Skeleton key={i} className="h-9" />)}</div>
        ) : shown.length === 0 ? (
          <p className="p-10 text-center text-[13px] text-text-3">{filter === "all" ? "No one is on the published schedule for this day." : "No one matches this filter."}</p>
        ) : shown.map(({ r, p, state, flags, worked, breakUsed }) => (
          <button key={p!.id} onClick={() => setEditing(r)} title="Edit this day"
            className="grid w-full min-w-[960px] grid-cols-[1.6fr_1.3fr_0.8fr_1fr_0.8fr_0.8fr_0.9fr_0.8fr_1.6fr] items-center border-b border-line px-4 py-2 text-left text-[13px] transition-colors last:border-b-0 hover:bg-surface-2">
            <PersonCell p={p!} />
            <span className="whitespace-nowrap text-text-2">{r.shift ? `${fmtClock(r.shift.start, tz)} – ${fmtClock(r.shift.end, tz)}` : <span className="text-text-3">No shift</span>}</span>
            <Where shift={r.shift} />
            <span><span className={cn("whitespace-nowrap rounded-md px-1.5 py-0.5 text-[11px] font-medium", STATE_TONE[state])}>{STATE_LABEL[state]}</span></span>
            <span className="tabular-nums">{fmtClock(r.day?.clock_in, tz)}</span>
            <span className="tabular-nums">{fmtClock(r.day?.clock_out, tz)}</span>
            <span className="tabular-nums text-text-2">{r.day?.clock_in ? `${fmtMins(breakUsed)}${r.shift?.break_minutes ? ` / ${fmtMins(r.shift.break_minutes)}` : ""}` : "–"}</span>
            <span className="tabular-nums">{r.day?.clock_in ? fmtMins(worked) : "–"}</span>
            <Flags flags={flags.filter((f) => f.kind !== "absent")} />
          </button>
        ))}
      </div>
      {editing && (
        <DayEditor open onOpenChange={(v) => !v && setEditing(null)} mode="lead"
          person={people.get(editing.person_id!) ?? { id: editing.person_id!, display_name: "Someone" }}
          date={date} tz={tz} shift={editing.shift} day={editing.day} breaks={editing.breaks} onSaved={load} />
      )}
      <p className="mt-2 text-[11.5px] text-text-3">
        Late after {settings.late_grace_min}m · early leave over {settings.early_leave_grace_min}m · break over by {settings.break_grace_min}m · missed clock-out {fmtMins(settings.missed_out_after_min)} after the shift. Click a row to fix or check a day. Change the rules in Settings → Attendance.
      </p>
    </>
  );
}

// ── Mine: one week, yourself ──
function MyWeek() {
  const { me, workspace } = useApp();
  const settings = useAttSettings(workspace.id);
  const now = useNow();
  const tz = workspace.timezone;
  const exempt = can(me, "attendance.exempt");
  const selfEdit = can(me, "attendance.self_edit");
  const [wk, setWk] = useState(() => iso(weekStartOf(parseISO(todayIn(tz)))));
  const days = useMemo(() => weekDays(wk), [wk]);
  const [rows, setRows] = useState<Row[] | null>(null);
  const [mine, setMine] = useState<AttCorrection[]>([]);
  const [editing, setEditing] = useState<Row | null>(null);

  const load = useCallback(async () => {
    const sb = supabase();
    const [{ data, error }, { data: corr }] = await Promise.all([
      sb.rpc("att_range", { p_person: me.id, p_from: days[0], p_to: days[6] }),
      sb.from("attendance_corrections").select("*").eq("person_id", me.id).neq("status", "cancelled").order("created_at", { ascending: false }).limit(15),
    ]);
    if (error) { toast.error("Couldn't load your attendance", { description: error.message }); return; }
    setRows((data ?? []) as Row[]);
    setMine((corr ?? []) as AttCorrection[]);
  }, [me.id, days]);
  useEffect(() => { setRows(null); load(); }, [load]);
  // A lead's decision shows up without a refresh.
  useEffect(() => {
    const sb = supabase();
    const ch = sb.channel(`att-my-corr-${me.id}`)
      .on("postgres_changes", { event: "*", schema: "public", table: "attendance_corrections", filter: `person_id=eq.${me.id}` }, () => load())
      .on("postgres_changes", { event: "*", schema: "public", table: "attendance_days", filter: `person_id=eq.${me.id}` }, () => load())
      .subscribe();
    return () => { sb.removeChannel(ch); };
  }, [me.id, load]);

  const ev = (rows ?? []).map((r) => ({ r, ...evaluate(r.shift, r.day, r.breaks, settings, now, exempt) }));
  const totalWorked = ev.reduce((n, e) => n + e.worked, 0);
  const totalSched = ev.reduce((n, e) => n + scheduledMinutes(e.r.shift), 0);
  const lates = ev.filter((e) => e.flags.some((f) => f.kind === "late")).length;
  const today = todayIn(tz);
  const oldest = iso(addDays(parseISO(today), -settings.correction_window_days));
  const canFix = (d: string) => d <= today && (selfEdit || d >= oldest);
  const pendingFor = (d: string) => mine.find((c) => c.date === d && c.status === "pending") ?? null;
  const mode: EditorMode = selfEdit ? "self" : "request";
  const cols = "grid-cols-[1fr_1.4fr_0.8fr_1fr_0.8fr_0.8fr_0.8fr_0.8fr_1.5fr_72px]";

  return (
    <div className="mt-5 grid grid-cols-[minmax(0,1fr)] gap-4">
      <ClockCard />
      <Card
        title={`Week of ${format(parseISO(days[0]), "d MMM")}`}
        description={rows ? `${fmtMins(totalWorked)} worked of ${fmtMins(totalSched)} scheduled${lates ? ` · late ${lates} time${lates > 1 ? "s" : ""}` : ""}` : undefined}
        actions={<>
          <Button size="sm" variant="secondary" aria-label="Previous week" onClick={() => setWk(iso(addDays(parseISO(wk), -7)))}><ChevronLeft size={14} /></Button>
          <Button size="sm" variant="secondary" aria-label="Next week" onClick={() => setWk(iso(addDays(parseISO(wk), 7)))}><ChevronRight size={14} /></Button>
        </>}
      >
        {rows === null ? <Skeleton className="h-48" /> : (
          <div className="overflow-x-auto">
            <div className={cn("grid min-w-[800px] border-b border-line pb-2 text-[11px] font-medium text-text-3", cols)}>
              <span>Day</span><span>Shift</span><span>Where</span><span>Status</span><span>In</span><span>Out</span><span>Break</span><span>Worked</span><span>Flags</span><span />
            </div>
            {ev.map(({ r, state, flags, worked, breakUsed }) => {
              const future = r.date! > today;
              const pend = pendingFor(r.date!);
              const fixable = canFix(r.date!) && !!(r.shift || r.day || selfEdit || settings.allow_unscheduled);
              return (
                <div key={r.date}
                  onClick={fixable ? () => setEditing(r) : undefined} title={fixable ? "Fix this day" : undefined}
                  className={cn("grid min-w-[800px] items-center border-b border-line py-2 text-[13px] last:border-b-0", cols,
                    r.date === today && "bg-accent/[0.04]", fixable && "cursor-pointer hover:bg-surface-2")}>
                  <span className={cn("font-medium", r.date === today && "text-accent")}>{format(parseISO(r.date!), "EEE d")}</span>
                  <span className="whitespace-nowrap text-text-2">{r.shift ? `${fmtClock(r.shift.start, tz)} – ${fmtClock(r.shift.end, tz)}` : <span className="text-text-3">–</span>}</span>
                  <Where shift={r.shift} />
                  <span className="flex flex-wrap gap-1">
                    {future && !r.day ? <span className="text-[12px] text-text-3">{r.shift ? "Upcoming" : ""}</span>
                      : <span className={cn("whitespace-nowrap rounded-md px-1.5 py-0.5 text-[11px] font-medium", STATE_TONE[state])}>{STATE_LABEL[state]}</span>}
                    {pend && <span className="flex items-center gap-1 whitespace-nowrap rounded-md bg-accent/12 px-1.5 py-0.5 text-[11px] font-medium text-accent"><Clock3 size={10} /> Fix pending</span>}
                  </span>
                  <span className="tabular-nums">{fmtClock(r.day?.clock_in, tz)}</span>
                  <span className="tabular-nums">{fmtClock(r.day?.clock_out, tz)}</span>
                  <span className="tabular-nums text-text-2">{r.day?.clock_in ? fmtMins(breakUsed) : "–"}</span>
                  <span className="tabular-nums">{r.day?.clock_in ? fmtMins(worked) : "–"}</span>
                  <Flags flags={flags.filter((f) => f.kind !== "absent")} />
                  <span className="text-right">
                    {fixable && (
                      <Button size="sm" variant="ghost" onClick={(e) => { e.stopPropagation(); setEditing(r); }}><Pencil size={12} /> {pend ? "View" : "Fix"}</Button>
                    )}
                  </span>
                </div>
              );
            })}
          </div>
        )}
        <p className="mt-3 text-[11.5px] text-text-3">
          {exempt ? "Clocking in is optional for your role. " : ""}
          {selfEdit ? "Forgot to clock in or out? Click the day; your change is saved straight away."
            : `Forgot to clock in or out? Click the day (last ${settings.correction_window_days} days) to fix it, and your lead approves it.`}
        </p>
      </Card>

      {mine.length > 0 && !selfEdit && (
        <Card title="Your requests" description="Times you asked to fix, newest first.">
          <div className="grid gap-1.5">
            {mine.map((c) => (
              <div key={c.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-xl bg-surface-2 px-3 py-2 text-[12.5px]">
                <span className="w-24 font-medium">{format(parseISO(c.date), "EEE d MMM")}</span>
                <span className="tabular-nums text-text-2">{fmtClock(c.want_clock_in, tz)} – {fmtClock(c.want_clock_out, tz)}</span>
                <span className="min-w-0 flex-1 truncate text-text-3">“{c.reason}”</span>
                <span className={cn("rounded-md px-1.5 py-0.5 text-[11px] font-medium",
                  c.status === "pending" ? "bg-accent/12 text-accent" : c.status === "approved" ? "bg-ok/15 text-ok" : "bg-bad/12 text-bad")}>
                  {c.status === "pending" ? "Waiting" : c.status === "approved" ? "Approved" : "Rejected"}
                </span>
                {c.decision_note && c.status !== "pending" && <span className="w-full pl-[108px] text-text-3">Lead: “{c.decision_note}”</span>}
              </div>
            ))}
          </div>
        </Card>
      )}

      {editing && (
        <DayEditor open onOpenChange={(v) => !v && setEditing(null)} mode={mode} person={me}
          date={editing.date!} tz={tz} shift={editing.shift} day={editing.day} breaks={editing.breaks}
          pending={pendingFor(editing.date!)} onSaved={load} />
      )}
    </div>
  );
}

function PersonCell({ p }: { p: Person }) {
  return (
    <span className="flex min-w-0 items-center gap-2">
      <span className="grid size-6 shrink-0 place-items-center rounded-full text-[10px] font-semibold text-black/75" style={{ background: p.color }}>{p.display_name[0]}</span>
      <span className="truncate font-medium">{p.display_name}</span>
    </span>
  );
}
function Where({ shift }: { shift: AttShift | null }) {
  if (!shift) return <span className="text-text-3">–</span>;
  return shift.location === "remote"
    ? <span className="flex items-center gap-1 text-[12px] text-text-2"><HomeIcon size={12} /> Remote</span>
    : <span className="flex items-center gap-1 text-[12px] text-text-2"><Building2 size={12} /> Onsite</span>;
}
function Flags({ flags }: { flags: { kind: string; text: string }[] }) {
  if (!flags.length) return <span className="text-text-3">–</span>;
  return (
    <span className="flex flex-wrap gap-1">
      {flags.map((f) => (
        <span key={f.kind} className={cn("flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] font-medium",
          f.kind === "missed_out" ? "bg-bad/12 text-bad" : f.kind === "unscheduled" ? "bg-surface-3 text-text-2" : "bg-warn/12 text-warn")}>
          <AlertTriangle size={10} />{f.text}
        </span>
      ))}
    </span>
  );
}
