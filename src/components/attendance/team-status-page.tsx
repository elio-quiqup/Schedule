"use client";
// Team status page (was "Attendance").
//  - Platform statuses (Maqsam, Freshchat…) from enabled integrations show for everyone.
//  - What each person is working on (Tasks) shows for everyone, today only.
//  - Team (everyone else): a read-only view of teammates with their task and platform statuses, no attendance details.
//  - Team (leads with attendance.manage): everyone's status for a date, live, as cards grouped by team
//    (or a list). "Adjust times" fixes one check-in, check-out, break or meeting.
//  - Requests (leads): correction requests to approve or reject.
//  - My attendance (everyone): your own week, shift vs clock times, with flags, and "Fix" to correct a day.
import { useEffect, useMemo, useState } from "react";
import { addDays, format, parseISO } from "date-fns";
import {
  AlertTriangle, Building2, CalendarDays, ChevronLeft, ChevronRight, Home as HomeIcon, Users, Inbox, Pencil, Clock3,
  Coffee, Video, LogIn, LogOut, Sun, Search, LayoutGrid, List, SlidersHorizontal,
} from "lucide-react";
import { useApp } from "../app-context";
import { Button, Card, Segmented, Skeleton } from "../ui";
import { DatePicker, Select } from "../pickers";
import { ClockCard } from "./clock-card";
import { DayEditor, type EditorMode } from "./day-editor";
import { AdjustDialog } from "./adjust-dialog";
import { Requests } from "./requests";
import { BreakDialog } from "./break-booking";
import { breakEnd, breakTimes, useBreakBookings, type BreakBooking } from "@/lib/breaks";
import { PlatformBar, PlatformChips, PlatformRows, TeamPlatforms, matchesPick, type PlatformPick } from "./platform-status";
import { WorkingOn } from "../tasks/working-on";
import { useTaskPresence, useTasksLive } from "@/lib/tasks-data";
import { currentTaskFor, type TaskPresence, type TaskPresenceRow } from "@/lib/tasks";
import { invalidate } from "@/lib/cache";
import { statusesFor, usePresence, type PersonStatus } from "@/lib/integrations";
import { useAttBoard, useAttRange, useAttSettings, usePendingCount, type AttRow } from "@/lib/attendance-data";
import { useWorkspaceData } from "@/lib/use-workspace-data";
import { cn } from "@/lib/cn";
import { can, type Person } from "@/lib/types";
import { iso, weekDays, weekStartOf } from "@/lib/time";
import {
  FLAG_LABEL, STATE_LABEL, STATE_TONE, evaluate, fmtClock, fmtMins, isMeeting, scheduledMinutes, todayIn,
  type AttCorrection, type AttShift, type AttState, type FlagKind,
} from "@/lib/attendance";

type Row = AttRow;

function useNow(ms = 30_000) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => { const id = setInterval(() => setNow(Date.now()), ms); return () => clearInterval(id); }, [ms]);
  return now;
}

export function TeamStatusPage() {
  const { me, workspace } = useApp();
  const lead = can(me, "attendance.manage");
  const [tab, setTab] = useState<"today" | "requests" | "mine">(lead ? "today" : "mine");
  const pending = usePendingCount(workspace.id, lead);
  // Agents always get a read-only team view: what teammates are working on, plus platform statuses when connected.
  const { data: presence } = usePresence(workspace.id);
  const platforms = (presence?.sources.length ?? 0) > 0;
  return (
    <div className="px-6 pb-12 pt-5">
      {/* Title and description share the left column, so the switch keeps its place on the right at any width. */}
      <div className="flex flex-wrap items-start gap-x-6 gap-y-3">
        <div className="min-w-0 flex-1 basis-80">
          <h1 className="text-[24px] font-semibold tracking-tight">Team status</h1>
          <p className="mt-0.5 text-[13px] text-text-3">
            {platforms ? "Who's in, on a break or available on your connected platforms, against the published schedule." : "Check-in and check-out times against the published schedule."}
          </p>
        </div>
        {!lead && (
          <div className="shrink-0">
            <Segmented size="sm" value={tab === "mine" ? "mine" : "today"} onChange={setTab} options={[
              { value: "today", label: <><Users size={13} /> Team</> },
              { value: "mine", label: <><CalendarDays size={13} /> My attendance</> },
            ]} />
          </div>
        )}
        {lead && (
          <div className="shrink-0">
            <Segmented size="sm" value={tab} onChange={setTab} options={[
              { value: "today", label: <><Users size={13} /> Team</> },
              { value: "requests", label: <><Inbox size={13} /> Requests{pending > 0 && <span className="ml-0.5 rounded-full bg-accent px-1.5 text-[11px] font-semibold leading-4 text-accent-ink">{pending}</span>}</> },
              { value: "mine", label: <><CalendarDays size={13} /> My attendance</> },
            ]} />
          </div>
        )}
      </div>
      {tab === "today" && lead ? <TeamDay /> : tab === "requests" && lead ? <Requests />
        : tab === "today" ? <EveryonePlatforms /> : <MyWeek />}
    </div>
  );
}

// ── Team: one day, everyone ──
const STATE_ORDER: AttState[] = ["absent", "not_in", "on_break", "in_meeting", "working", "upcoming", "done", "optional", "off"];
type Tile = "all" | "working" | "on_break" | "in_meeting" | "not_in" | "absent" | "done" | "leave" | "dayoff";
type Filter = Tile | FlagKind;
const PER_ROW: Record<string, string> = { "2": "xl:grid-cols-2", "3": "xl:grid-cols-3", "4": "xl:grid-cols-4" };

function TeamDay() {
  const { workspace } = useApp();
  const { data } = useWorkspaceData(workspace.id);
  const settings = useAttSettings(workspace.id);
  const now = useNow(15_000);
  const tz = workspace.timezone;
  const [date, setDate] = useState(() => todayIn(tz));
  const [team, setTeam] = useState("all");
  const [q, setQ] = useState("");
  const [filter, setFilter] = useState<Filter>("all");
  const [pick, setPick] = useState<PlatformPick>(null);
  const [view, setView] = useState<"cards" | "list">("cards");
  const [perRow, setPerRow] = useState("3");
  const [adjusting, setAdjusting] = useState<Row | null>(null);
  const [editing, setEditing] = useState<Row | null>(null);
  const [booking, setBooking] = useState<Person | null>(null);

  // Remember the layout per browser.
  useEffect(() => {
    const v = localStorage.getItem("att-board-view"), n = localStorage.getItem("att-board-per-row");
    if (v === "cards" || v === "list") setView(v);
    if (n && PER_ROW[n]) setPerRow(n);
  }, []);
  const pickView = (v: "cards" | "list") => { setView(v); localStorage.setItem("att-board-view", v); };
  const pickPerRow = (n: string) => { setPerRow(n); localStorage.setItem("att-board-per-row", n); };

  // Cached per workspace and date, live, refreshed after any attendance change.
  const { data: board, error: loadError } = useAttBoard(workspace.id, date);
  const { data: presence } = usePresence(workspace.id);
  const platforms = (presence?.sources.length ?? 0) > 0;
  // Platform statuses are live, so they only make sense on today's board.
  const statusOf = (pid: string): PersonStatus[] => (platforms && date === todayIn(tz) ? statusesFor(presence, pid, now) : []);
  // What each person is working on. Live too, so today only. If this feed fails or is empty, the board is unchanged.
  const taskFeed = useTodayTaskFeed(workspace.id, todayIn(tz));
  const tasksOn = date === todayIn(tz) && !!taskFeed && taskFeed.rows.length + taskFeed.counts.length > 0;
  const taskOf = (pid: string): TaskPresenceRow | null => (tasksOn ? currentTaskFor(taskFeed, pid) : null);
  const taskCountOf = (pid: string) => (tasksOn ? taskFeed.counts.find((c) => c.person_id === pid) ?? null : null);
  // Long breaks booked for this day. A lead can book or change one for today and tomorrow.
  const { data: booked } = useBreakBookings(workspace.id, date, date);
  const bookedOf = (pid: string) => (booked ?? []).filter((b) => b.person_id === pid);
  const canBook = date === todayIn(tz) || date === iso(addDays(parseISO(todayIn(tz)), 1));
  const rows: Row[] | null = board?.rows ?? null;
  const pending = board?.pending ?? [];

  const people = useMemo(() => new Map((data?.people ?? []).map((p) => [p.id, p])), [data]);
  const positions = useMemo(() => new Map((data?.positions ?? []).map((p) => [p.id, p.name])), [data]);
  const teams = useMemo(() => (data?.teams ?? []).filter((t) => !t.archived), [data]);

  const evaluated = useMemo(() => (rows ?? []).map((r) => {
    const e = evaluate(r.shift, r.day, r.breaks, settings, now, !!r.exempt);
    const leave = !r.day?.clock_in && !!r.cell && ["leave", "sick", "pending_leave"].includes(r.cell);
    const tile: Tile = leave ? "leave"
      : e.state === "working" || e.state === "on_break" || e.state === "in_meeting" || e.state === "done" || e.state === "absent" ? e.state
      : e.state === "upcoming" || e.state === "not_in" ? "not_in" : "dayoff";
    return { r, p: people.get(r.person_id!), tile, ...e };
  }).filter((x) => x.p && (team === "all" || x.p.team_id === team)), [rows, people, settings, now, team]);

  const counts = useMemo(() => {
    const c = new Map<string, number>();
    for (const e of evaluated) {
      c.set(e.tile, (c.get(e.tile) ?? 0) + 1);
      for (const f of e.flags) if (f.kind !== "absent") c.set(f.kind, (c.get(f.kind) ?? 0) + 1);
    }
    return c;
  }, [evaluated]);

  const needle = q.trim().toLowerCase();
  const shown = evaluated
    .filter((e) => filter === "all" || e.tile === filter || e.flags.some((f) => f.kind === filter))
    .filter((e) => !pick || date !== todayIn(tz) || matchesPick(statusOf(e.p!.id), pick))   // statuses are today only
    .filter((e) => !needle || e.p!.display_name.toLowerCase().includes(needle) || e.p!.full_name.toLowerCase().includes(needle))
    // Attendance state first, then whoever is available on a platform, so they're at the top without scrolling.
    .sort((a, b) => STATE_ORDER.indexOf(a.state) - STATE_ORDER.indexOf(b.state)
      || platformRank(statusOf(a.p!.id)) - platformRank(statusOf(b.p!.id))
      || (a.r.shift?.start ?? "~").localeCompare(b.r.shift?.start ?? "~")
      || a.p!.display_name.localeCompare(b.p!.display_name));
  // One section per team, in the teams' order; people without a team last.
  const groups = [...teams.map((t) => ({ id: t.id, name: t.name, color: t.color })), { id: "", name: "No team", color: "#8a8a8a" }]
    .map((g) => ({ ...g, items: shown.filter((e) => (e.p!.team_id ?? "") === g.id) }))
    .filter((g) => g.items.length > 0);
  const isToday = date === todayIn(tz);
  // Until the board has loaded, show placeholders rather than counts of zero.
  const loadingBoard = rows === null || !data;
  const pendingFor = (pid: string) => pending.find((c) => c.person_id === pid) ?? null;

  const tiles: { key: Tile; label: string; icon: React.ReactNode; tone?: string }[] = [
    { key: "all", label: "Everyone", icon: <Users size={13} /> },
    { key: "working", label: "Checked in", icon: <Clock3 size={13} />, tone: "text-ok" },
    { key: "on_break", label: "On break", icon: <Coffee size={13} />, tone: "text-accent" },
    { key: "in_meeting", label: "In a meeting", icon: <Video size={13} />, tone: "text-info" },
    { key: "not_in", label: "Not checked in", icon: <LogIn size={13} />, tone: "text-warn" },
    { key: "absent", label: "No-show", icon: <AlertTriangle size={13} />, tone: "text-bad" },
    { key: "done", label: "Checked out", icon: <LogOut size={13} /> },
    { key: "leave", label: "Leave", icon: <CalendarDays size={13} /> },
    { key: "dayoff", label: "Off", icon: <Sun size={13} /> },
  ];
  const showPlatforms = platforms && isToday;
  // List columns: Person, Shift, Where, Status, [Platforms], [Task], In, Out, Break, Meetings, Worked, Flags.
  // The width and the columns go together; the team header rows use the same width.
  const listMin = showPlatforms ? (tasksOn ? "min-w-[1500px]" : "min-w-[1280px]") : (tasksOn ? "min-w-[1260px]" : "min-w-[1040px]");
  const listCols = cn(listMin, showPlatforms
    ? (tasksOn
      ? "grid-cols-[1.5fr_1.2fr_0.8fr_1fr_1.9fr_1.9fr_0.7fr_0.7fr_0.8fr_0.7fr_0.7fr_1.4fr]"
      : "grid-cols-[1.5fr_1.2fr_0.8fr_1fr_1.9fr_0.7fr_0.7fr_0.8fr_0.7fr_0.7fr_1.4fr]")
    : (tasksOn
      ? "grid-cols-[1.6fr_1.3fr_0.8fr_1fr_1.9fr_0.8fr_0.8fr_0.9fr_0.8fr_0.8fr_1.6fr]"
      : "grid-cols-[1.6fr_1.3fr_0.8fr_1fr_0.8fr_0.8fr_0.9fr_0.8fr_0.8fr_1.6fr]"));
  const flagChips: { key: FlagKind; tone: string }[] = [
    { key: "late", tone: "text-warn" }, { key: "early", tone: "text-warn" }, { key: "break_over", tone: "text-warn" },
    { key: "missed_out", tone: "text-bad" }, { key: "unscheduled", tone: "text-text-2" },
  ];

  return (
    <>
      <div className="mt-5 flex flex-wrap items-center gap-2">
        <div className="relative">
          <Search size={14} className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-text-3" />
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Find a teammate…" aria-label="Find a teammate"
            className="h-8 w-52 rounded-lg border border-line bg-surface-2 pl-8 pr-2 text-[13px] outline-none placeholder:text-text-3 focus:border-accent/60" />
        </div>
        <Select size="sm" ariaLabel="Team" className="w-40" value={team} onChange={setTeam}
          options={[{ value: "all", label: "All teams" }, ...teams.map((t) => ({ value: t.id, label: t.name, color: t.color }))]} />
        <div className="ml-auto flex flex-wrap items-center gap-2">
          {isToday && <span className="flex items-center gap-1.5 text-[12px] text-text-2"><span className="size-1.5 animate-pulse rounded-full bg-ok" /> Live</span>}
          <Button size="sm" variant="secondary" aria-label="Previous day" onClick={() => setDate(iso(addDays(parseISO(date), -1)))}><ChevronLeft size={15} /></Button>
          <DatePicker value={date} onChange={setDate} align="end">
            <button className="press flex h-8 items-center gap-2 rounded-lg border border-line bg-surface-2 px-3 text-[13px] font-medium hover:border-line-strong">
              <CalendarDays size={14} className="text-text-3" />{format(parseISO(date), "EEE d MMM")}{isToday && <span className="text-text-3">· today</span>}
            </button>
          </DatePicker>
          <Button size="sm" variant="secondary" aria-label="Next day" onClick={() => setDate(iso(addDays(parseISO(date), 1)))}><ChevronRight size={15} /></Button>
          {!isToday && <Button size="sm" variant="ghost" onClick={() => setDate(todayIn(tz))}>Today</Button>}
          {view === "cards" && (
            <span className="hidden items-center gap-1.5 text-[12px] text-text-3 xl:flex">Per row
              <Select size="sm" ariaLabel="Cards per row" className="w-16" value={perRow} onChange={pickPerRow}
                options={["2", "3", "4"].map((n) => ({ value: n, label: n }))} />
            </span>
          )}
          <Segmented size="sm" value={view} onChange={pickView} options={[
            { value: "cards", label: <><LayoutGrid size={13} /> Cards</> },
            { value: "list", label: <><List size={13} /> List</> },
          ]} />
        </div>
      </div>

      <div className="mt-3 grid grid-cols-[repeat(auto-fill,minmax(120px,1fr))] gap-2">
        {tiles.map((t) => (
          <button key={t.key} onClick={() => setFilter(t.key)} aria-pressed={filter === t.key}
            className={cn("press rounded-xl border px-2.5 py-2.5 text-left transition-colors",
              filter === t.key ? "border-accent/60 bg-accent/10" : "border-line bg-surface hover:border-line-strong")}>
            {loadingBoard
              ? <Skeleton className="h-[27.5px] w-8" />
              : <div className="text-[24px] font-semibold leading-tight tabular-nums">{t.key === "all" ? evaluated.length : counts.get(t.key) ?? 0}</div>}
            <div className={cn("mt-0.5 flex items-center gap-1 whitespace-nowrap text-[12px] text-text-2", t.tone)}>{t.icon}{t.label}</div>
          </button>
        ))}
      </div>
      {flagChips.some((c) => counts.get(c.key)) && (
        <div className="mt-2 flex flex-wrap items-center gap-1.5">
          <span className="text-[12px] text-text-3">Needs a look:</span>
          {flagChips.filter((c) => counts.get(c.key)).map((c) => (
            <button key={c.key} onClick={() => setFilter(filter === c.key ? "all" : c.key)} aria-pressed={filter === c.key}
              className={cn("press flex h-7 items-center gap-1.5 rounded-full border px-2.5 text-[12px]",
                filter === c.key ? "border-accent/60 bg-accent/10" : "border-line bg-surface hover:border-line-strong")}>
              <span className={cn("font-medium", c.tone)}>{FLAG_LABEL[c.key]}</span>
              <span className="tabular-nums text-text-3">{counts.get(c.key)}</span>
            </button>
          ))}
        </div>
      )}
      {isToday && <PlatformBar board={presence} personIds={evaluated.map((e) => e.p!.id)} now={now} pick={pick} onPick={setPick} />}
      <div className="mt-3 flex items-center text-[12px] text-text-3">
        <span>{loadingBoard ? "Loading people…" : `${shown.length} of ${evaluated.length} people`}</span>
        <span className="ml-auto">Times in {tz}</span>
      </div>

      {loadError && rows === null ? (
        <p className="mt-3 rounded-2xl border border-line p-6 text-center text-[13px] text-bad">Couldn&apos;t load attendance: {loadError}</p>
      ) : rows === null || !data ? (
        <div className="mt-3 grid gap-3 md:grid-cols-2 xl:grid-cols-3">{Array.from({ length: 6 }).map((_, i) => <Skeleton key={i} className="h-56 rounded-2xl" />)}</div>
      ) : shown.length === 0 ? (
        <p className="mt-3 rounded-2xl border border-dashed border-line p-10 text-center text-[13px] text-text-3">No one matches.</p>
      ) : view === "cards" ? (
        <div className="mt-2 grid gap-5">
          {groups.map((g) => (
            <section key={g.id || "none"}>
              <div className="mb-2 flex items-center gap-2 border-b border-line pb-1.5">
                <span className="size-2 rounded-full" style={{ background: g.color }} />
                <h2 className="text-[13px] font-semibold">{g.name}</h2>
                <span className="text-[12px] text-text-3">{g.items.length}</span>
              </div>
              <div className={cn("grid gap-3 md:grid-cols-2", PER_ROW[perRow])}>
                {g.items.map((e) => (
                  <PersonCard key={e.p!.id} e={e} tz={tz} nowMs={now} position={e.p!.position_id ? positions.get(e.p!.position_id) : undefined}
                    pending={pendingFor(e.p!.id)} onAdjust={() => setAdjusting(e.r)} statuses={statusOf(e.p!.id)}
                    task={taskOf(e.p!.id)} taskCount={taskCountOf(e.p!.id)}
                    booked={bookedOf(e.p!.id)} onBook={canBook && e.r.shift?.break_minutes ? () => setBooking(e.p!) : undefined} />
                ))}
              </div>
            </section>
          ))}
        </div>
      ) : (
        <div className="mt-2 overflow-x-auto rounded-2xl border border-line bg-surface">
          <div className={cn("grid border-b border-line px-4 py-2.5 text-[11px] font-medium text-text-3", listCols)}>
            <span>Person</span><span>Shift</span><span>Where</span><span>Status</span>{showPlatforms && <span>Platforms</span>}{tasksOn && <span>Task</span>}<span>In</span><span>Out</span><span>Break</span><span>Meetings</span><span>Worked</span><span>Flags</span>
          </div>
          {groups.map((g) => (
            <div key={g.id || "none"}>
              <div className={cn("flex items-center gap-2 border-b border-line bg-surface-2/60 px-4 py-1.5 text-[12px] font-semibold", listMin)}>
                <span className="size-2 rounded-full" style={{ background: g.color }} />{g.name}<span className="font-normal text-text-3">{g.items.length}</span>
              </div>
              {g.items.map(({ r, p, state, flags, worked, breakUsed, meetingUsed }) => (
                <button key={p!.id} onClick={() => setAdjusting(r)} title="Adjust times"
                  className={cn("grid w-full items-center border-b border-line px-4 py-2 text-left text-[13px] transition-colors last:border-b-0 hover:bg-surface-2", listCols)}>
                  <PersonCell p={p!} />
                  <span className="whitespace-nowrap text-text-2">{r.shift ? `${fmtClock(r.shift.start, tz)} – ${fmtClock(r.shift.end, tz)}` : <span className="text-text-3">{cellText(r.cell)}</span>}</span>
                  <Where shift={r.shift} />
                  <span><span className={cn("whitespace-nowrap rounded-md px-1.5 py-0.5 text-[11px] font-medium", STATE_TONE[state])}>{STATE_LABEL[state]}</span></span>
                  {showPlatforms && <PlatformChips statuses={statusOf(p!.id)} now={now} />}
                  {tasksOn && <span className="min-w-0 pr-3"><WorkingOn row={taskOf(p!.id)} count={taskCountOf(p!.id)} now={now} compact /></span>}
                  <span className="tabular-nums">{fmtClock(r.day?.clock_in, tz)}</span>
                  <span className="tabular-nums">{fmtClock(r.day?.clock_out, tz)}</span>
                  <span className="tabular-nums text-text-2">{r.day?.clock_in ? `${fmtMins(breakUsed)}${r.shift?.break_minutes ? ` / ${fmtMins(r.shift.break_minutes)}` : ""}` : "–"}
                    {bookedOf(p!.id).map((b) => <span key={b.id} title={`Booked ${breakTimes(b, tz)}`} className="block truncate text-[11px] text-text-3">Booked {fmtClock(b.starts_at, tz)}</span>)}</span>
                  <span className="tabular-nums text-text-2">{r.day?.clock_in ? fmtMins(meetingUsed) : "–"}</span>
                  <span className="tabular-nums">{r.day?.clock_in ? fmtMins(worked) : "–"}</span>
                  <Flags flags={flags.filter((f) => f.kind !== "absent")} />
                </button>
              ))}
            </div>
          ))}
        </div>
      )}

      {adjusting && (
        <AdjustDialog open onOpenChange={(v) => !v && setAdjusting(null)} mode="lead"
          person={people.get(adjusting.person_id!) ?? { id: adjusting.person_id!, display_name: "Someone" }}
          date={date} tz={tz} shift={adjusting.shift} day={adjusting.day} breaks={adjusting.breaks}
          onFullDay={() => setEditing(adjusting)} />
      )}
      {booking && <BreakDialog person={booking} date={date} now={now} onClose={() => setBooking(null)} />}
      {editing && (
        <DayEditor open onOpenChange={(v) => !v && setEditing(null)} mode="lead"
          person={people.get(editing.person_id!) ?? { id: editing.person_id!, display_name: "Someone" }}
          date={date} tz={tz} shift={editing.shift} day={editing.day} breaks={editing.breaks} />
      )}
      <p className="mt-3 text-[12px] text-text-3">
        Late after {settings.late_grace_min}m · early leave over {settings.early_leave_grace_min}m · break over by {settings.break_grace_min}m · missed check-out {fmtMins(settings.missed_out_after_min)} after the shift. Meetings count as work. Change the rules in Settings → Attendance rules.
      </p>
    </>
  );
}

const PLATFORM_ORDER = ["available", "busy", "away", "offline", "unknown"];
/** Best status across platforms: available 0 … unknown 4; nothing matched 9. */
function platformRank(statuses: PersonStatus[]) {
  return Math.min(9, ...statuses.map((s) => (s.missing ? 9 : PLATFORM_ORDER.indexOf(s.tone))));
}

function cellText(cell: string | null | undefined) {
  return cell === "off" ? "Day off" : cell === "leave" ? "Leave" : cell === "sick" ? "Sick leave" : cell === "pending_leave" ? "Leave (pending)" : "No shift";
}

type CardData = {
  r: Row; p?: Person; state: AttState; tile: Tile; flags: { kind: string; text: string }[];
  worked: number; breakUsed: number; meetingUsed: number;
};
function PersonCard({ e, tz, nowMs, position, pending, onAdjust, statuses, task, taskCount, booked, onBook }: {
  e: CardData; tz: string; nowMs: number; position?: string; pending: AttCorrection | null; onAdjust: () => void; statuses: PersonStatus[];
  task: TaskPresenceRow | null; taskCount: { done: number; total: number } | null;
  booked: BreakBooking[]; onBook?: () => void;
}) {
  const { r, p, state, tile, flags, worked, breakUsed, meetingUsed } = e;
  const status = tile === "leave" ? { text: cellText(r.cell), tone: "bg-accent/12 text-accent" }
    : tile === "dayoff" && r.cell === "off" && !r.day?.clock_in ? { text: "Day off", tone: STATE_TONE.off }
    : { text: STATE_LABEL[state], tone: STATE_TONE[state] };
  const day = r.day;
  const session = day?.clock_in ? ((day.clock_out ? Date.parse(day.clock_out) : nowMs) - Date.parse(day.clock_in)) / 60_000 : 0;
  const allowance = r.shift?.break_minutes ?? 0;
  const segs = r.breaks;
  const initials = p!.display_name.split(/\s+/).map((w) => w[0]).slice(0, 2).join("").toUpperCase();
  return (
    <article className="flex flex-col rounded-2xl border border-line bg-surface p-4">
      <div className="flex items-start gap-3">
        <span className="grid size-9 shrink-0 place-items-center rounded-full text-[12px] font-semibold text-black/75" style={{ background: p!.color }}>{initials}</span>
        <div className="min-w-0 flex-1">
          <div className="truncate text-[15px] font-semibold">{p!.display_name}</div>
          <div className="truncate text-[12px] text-text-3">{position ?? "No position"}</div>
        </div>
        <span className={cn("shrink-0 whitespace-nowrap rounded-md px-1.5 py-0.5 text-[11px] font-medium", status.tone)}>{status.text}</span>
      </div>
      {statuses.length > 0 && <PlatformRows statuses={statuses} now={nowMs} className="mt-3" />}
      <WorkingOn row={task} count={taskCount} now={nowMs} className={statuses.length > 0 ? "mt-2" : "mt-2.5"} />

      <div className="mt-3 flex flex-wrap items-center gap-x-2 gap-y-1 text-[12px] text-text-2">
        <CalendarDays size={12} className="text-text-3" />
        {r.shift ? <>{fmtClock(r.shift.start, tz)} – {fmtClock(r.shift.end, tz)} <Where shift={r.shift} /></> : <span className="text-text-3">{cellText(r.cell)}</span>}
      </div>
      {(booked.length > 0 || onBook) && (
        <div className="mt-1.5 flex min-h-6 items-center gap-2 text-[12px] text-text-2">
          <Coffee size={12} className="shrink-0 text-text-3" />
          <span className={cn("min-w-0 truncate tabular-nums", !booked.length && "text-text-3")}>
            {booked.length ? `Break booked ${booked.map((b) => breakTimes(b, tz)).join(", ")}` : "No break booked"}
          </span>
          {onBook && <button type="button" onClick={onBook} aria-label={`${booked.length ? "Change" : "Book"} ${p!.display_name}'s break`}
            className="press ml-auto shrink-0 font-medium text-accent hover:underline">{booked.length ? "Change" : "Book"}</button>}
        </div>
      )}

      <div className="mt-3 grid grid-cols-2 gap-x-3 gap-y-2">
        <Mini label="Session" value={day?.clock_in ? fmtMins(session) : "0m"} />
        <Mini label="Worked" value={day?.clock_in ? fmtMins(worked) : "–"} />
        <Mini label="Break" value={fmtMins(breakUsed)} sub={allowance ? `of ${fmtMins(allowance)}` : undefined} />
        <Mini label="Meetings" value={fmtMins(meetingUsed)} />
      </div>

      <div className="mt-3 flex flex-wrap gap-1">
        {!day?.clock_in ? <span className="text-[12px] text-text-3">No attendance for this date</span> : <>
          <Chip tone="ok">In {fmtClock(day.clock_in, tz)}</Chip>
          {segs.map((b) => (
            <Chip key={b.id} tone={isMeeting(b) ? "sky" : "accent"}>
              {isMeeting(b) ? "Meeting" : "Break"} {fmtClock(b.started_at, tz)}–{b.ended_at ? fmtClock(b.ended_at, tz) : "now"}
            </Chip>
          ))}
          {day.clock_out && <Chip>Out {fmtClock(day.clock_out, tz)}</Chip>}
        </>}
      </div>
      {flags.filter((f) => f.kind !== "absent").length > 0 && <div className="mt-2"><Flags flags={flags.filter((f) => f.kind !== "absent")} /></div>}

      <div className="mt-auto flex items-center gap-2 border-t border-line pt-3 text-[12px]">
        <span className={cn("min-w-0 flex-1 truncate", pending ? "text-accent" : "text-text-3")}>
          {pending ? <span className="flex items-center gap-1"><Inbox size={12} /> Correction request waiting</span> : "No correction requests"}
        </span>
        <Button size="sm" variant="ghost" onClick={onAdjust}><SlidersHorizontal size={13} /> Adjust times</Button>
      </div>
    </article>
  );
}
function Mini({ label, value, sub }: { label: string; value: string; sub?: string }) {
  return (
    <div>
      <div className="text-[11px] text-text-3">{label}</div>
      <div className="text-[15px] font-semibold tabular-nums">{value}{sub && <span className="ml-1 text-[11px] font-normal text-text-3">{sub}</span>}</div>
    </div>
  );
}
function Chip({ children, tone }: { children: React.ReactNode; tone?: "ok" | "accent" | "sky" }) {
  return (
    <span className={cn("whitespace-nowrap rounded-md px-1.5 py-0.5 text-[11px] tabular-nums",
      tone === "ok" ? "bg-ok/12 text-ok" : tone === "accent" ? "bg-accent/12 text-accent" : tone === "sky" ? "bg-info/12 text-info" : "bg-surface-2 text-text-2")}>
      {children}
    </span>
  );
}

/** Today's task feed, live. The feed is cached without a date, so after the workspace's midnight it would still
 *  hold yesterday: then it is not shown, and it is fetched again (which also creates the new day's repeating tasks). */
function useTodayTaskFeed(ws: string, today: string): TaskPresence | undefined {
  const { data } = useTaskPresence(ws);
  useTasksLive(ws);
  const stale = !!data?.date && data.date !== today;
  useEffect(() => { if (stale) invalidate(`tasks:presence:${ws}`); }, [stale, ws, today]);
  return data && !stale ? data : undefined;
}

// ── Team for everyone: what teammates are working on, plus platform statuses when connected ──
function EveryonePlatforms() {
  const { workspace } = useApp();
  const { data } = useWorkspaceData(workspace.id);
  const { data: presence } = usePresence(workspace.id);
  const now = useNow(15_000);
  const taskFeed = useTodayTaskFeed(workspace.id, todayIn(workspace.timezone));
  const people = useMemo(() => (data?.people ?? []).filter((p) => p.active && p.workspace_id === workspace.id), [data, workspace.id]);
  const today = todayIn(workspace.timezone);
  const { data: booked } = useBreakBookings(workspace.id, today, today);
  const breaks = new Map<string, string>();
  for (const b of booked ?? []) if (breakEnd(b) > now) breaks.set(b.person_id, [breaks.get(b.person_id), breakTimes(b, workspace.timezone)].filter(Boolean).join(", "));
  const positions = useMemo(() => new Map((data?.positions ?? []).map((p) => [p.id, p.name])), [data]);
  // Only the people list is needed to draw the page; statuses and tasks fill in when (and if) they arrive.
  return <TeamPlatforms breaks={breaks} board={presence} tasks={taskFeed} people={people} teams={data?.teams ?? []} positions={positions} now={now} loading={!data} />;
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
  const [editing, setEditing] = useState<Row | null>(null);

  const { data: range, error: loadError } = useAttRange(me.id, days[0], days[6]);
  const rows: Row[] | null = range?.rows ?? null;
  const mine = range?.corrections ?? [];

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
        {loadError && rows === null ? <p className="text-[13px] text-bad">Couldn&apos;t load your attendance: {loadError}</p> : rows === null ? <Skeleton className="h-48" /> : (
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
        <p className="mt-3 text-[12px] text-text-3">
          {exempt ? "Checking in is optional for your role. " : ""}
          {selfEdit ? "Forgot to check in or out? Click the day; your change is saved straight away."
            : `Forgot to check in or out? Click the day (last ${settings.correction_window_days} days) to fix it, and your lead approves it.`}
        </p>
      </Card>

      {mine.length > 0 && !selfEdit && (
        <Card title="Your requests" description="Times you asked to fix, newest first.">
          <div className="grid gap-1.5">
            {mine.map((c) => (
              <div key={c.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-xl bg-surface-2 px-3 py-2 text-[13px]">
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
          pending={pendingFor(editing.date!)} />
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
