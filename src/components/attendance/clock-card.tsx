"use client";
// "Your time": the check-in card on Home and My attendance.
//   - a live clock and the session timer (time since check-in, breaks and meetings included)
//   - Check in/out, Start/End break and Start/End meeting, each showing its times
//   - today's activity, and "Request adjustment" to fix a time
// Times come from the server; the shift (and onsite/remote) from the published schedule.
import { useEffect, useState } from "react";
import { addDays, parseISO } from "date-fns";
import { toast } from "sonner";
import {
  LogIn, LogOut, Coffee, Users, Square, Home as HomeIcon, Building2, AlertTriangle, CalendarX, EyeOff, Eye,
  SlidersHorizontal, Clock3, Circle, Undo2, CalendarClock,
} from "lucide-react";
import { useApp } from "../app-context";
import { Button, Skeleton } from "../ui";
import { AdjustDialog } from "./adjust-dialog";
import { DayEditor } from "./day-editor";
import { BreakDialog } from "./break-booking";
import { supabase } from "@/lib/supabase/client";
import { attendanceChanged, useAttToday } from "@/lib/attendance-data";
import { okToGo } from "@/lib/availability";
import { breakTimes, nextBreak, useBreakBookings } from "@/lib/breaks";
import { iso } from "@/lib/time";
import { cn } from "@/lib/cn";
import { can } from "@/lib/types";
import {
  DEFAULT_ATT_SETTINGS, STATE_LABEL, STATE_TONE, evaluate, fmtClock, fmtMins, isMeeting, scheduledMinutes, todayIn,
  type AttBreak, type AttToday,
} from "@/lib/attendance";

type Action = "in" | "out" | "undo_out" | "break_start" | "break_end" | "meeting_start" | "meeting_end";
const DONE: Record<Action, string> = {
  in: "Checked in", out: "Checked out", undo_out: "Check-out undone: you're checked in again", break_start: "Break started", break_end: "Back from break",
  meeting_start: "Meeting started", meeting_end: "Meeting ended",
};

/** home: shown on Home, where people whose attendance is optional can hide it. */
export function ClockCard({ home = false }: { home?: boolean }) {
  const { me, workspace } = useApp();
  const exempt = can(me, "attendance.exempt");
  const selfEdit = can(me, "attendance.self_edit");
  const [hidden, setHidden] = useState<boolean | null>(exempt ? null : false);
  const [adjusting, setAdjusting] = useState(false);
  const [fullDay, setFullDay] = useState(false);
  // Shared, cached and live: the same day shows on Home and My attendance, and refreshes after
  // any change here, in another tab, or by a lead.
  const { data: st, error: loadError, reload } = useAttToday(me.id);
  const [busy, setBusy] = useState<Action | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const [skew, setSkew] = useState(0); // server time − device time, so timers use the server clock
  // Timers are computed from the server's start times, never counted up in the page, so they
  // are right after a refresh, a tab switch or a sleeping laptop.
  useEffect(() => {
    if (st?.now) setSkew(new Date(st.now).getTime() - Date.now()); // eslint-disable-line react-hooks/set-state-in-effect
  }, [st?.now]);
  useEffect(() => {
    if (!exempt) return;
    supabase().from("user_settings").select("hide_clock_card").eq("person_id", me.id).maybeSingle()
      .then(({ data }: { data: { hide_clock_card: boolean } | null }) => setHidden(!!data?.hide_clock_card));
  }, [exempt, me.id]);
  async function setHide(v: boolean) {
    setHidden(v);
    const { error } = await supabase().from("user_settings").upsert({ person_id: me.id, hide_clock_card: v, updated_at: new Date().toISOString() });
    if (error) { toast.error("Couldn't save", { description: error.message }); setHidden(!v); return; }
    toast.success(v ? "Hidden from Home" : "Shown on Home", { description: v ? "You can still check in from Team status → My attendance." : undefined });
  }
  useEffect(() => {
    const tick = () => setNow(Date.now());
    const id = setInterval(tick, 1000);
    document.addEventListener("visibilitychange", tick); // catch up at once when the tab is shown again
    return () => { clearInterval(id); document.removeEventListener("visibilitychange", tick); };
  }, []);

  async function act(action: Action) {
    setBusy(action);
    if ((action === "break_start" || action === "meeting_start") && !(await okToGo(action === "break_start" ? "break" : "meeting", me.workspace_id ?? workspace.id))) { setBusy(null); return; }
    const { error } = await supabase().rpc("att_clock", { p_action: action });
    setBusy(null);
    attendanceChanged(); // this card, My week, the team board, other tabs
    if (error) { toast.error(error.message); return; }
    toast.success(DONE[action]);
  }

  if (home && exempt && hidden !== false) return null;
  if (st === undefined && loadError) return (
    <div className="rounded-2xl border border-line bg-surface p-5 text-[13px] text-text-2">
      Couldn&apos;t load your attendance. <button className="text-accent hover:underline" onClick={reload}>Try again</button>
    </div>
  );
  // Shaped like the real card so nothing below it jumps when it loads.
  if (st === undefined) return (
    <section aria-busy className="overflow-hidden rounded-2xl border border-line bg-surface">
      <div className="border-b border-line px-5 py-4"><Skeleton className="h-11 w-64" /></div>
      <div className="grid gap-5 p-5 lg:grid-cols-[minmax(0,1.15fr)_minmax(0,1fr)]">
        <div className="grid content-start gap-3">
          <Skeleton className="h-12" /><Skeleton className="h-[132px]" />
          <div className="grid grid-cols-3 gap-2"><Skeleton className="h-[78px]" /><Skeleton className="h-[78px]" /><Skeleton className="h-[78px]" /></div>
        </div>
        <div className="grid content-start gap-2.5">
          {Array.from({ length: 4 }).map((_, i) => <Skeleton key={i} className="h-[58px]" />)}
          <Skeleton className="h-[70px]" />
        </div>
      </div>
      <div className="border-t border-line px-5 py-4"><Skeleton className="h-16" /></div>
    </section>
  );
  if (!st) return null;

  const tz = st.timezone || workspace.timezone;
  const s = st.settings ?? DEFAULT_ATT_SETTINGS(workspace.id);
  const nowMs = now + skew;
  const shift = st.day?.shift ?? st.shift;
  const breaks: AttBreak[] = st.breaks ?? [];
  const ev = evaluate(shift, st.day, breaks, s, nowMs, exempt);
  const sched = scheduledMinutes(shift);
  const open = breaks.find((b) => !b.ended_at) ?? null;
  const onBreak = !!open && !isMeeting(open);
  const inMeeting = !!open && isMeeting(open);
  const allowance = shift?.break_minutes ?? 0;
  const clockedIn = !!st.day?.clock_in && !st.day.clock_out;
  const canClockIn = !st.day?.clock_in && (!!shift || s.allow_unscheduled);
  const tooEarly = !st.day?.clock_in && !!shift && nowMs < new Date(shift.start).getTime() - s.clock_in_early_min * 60_000;
  const sessionMs = st.day?.clock_in ? (st.day.clock_out ? Date.parse(st.day.clock_out) : nowMs) - Date.parse(st.day.clock_in) : 0;
  const clock = new Intl.DateTimeFormat("en-US", { hour: "numeric", minute: "2-digit", second: "2-digit", hour12: true, timeZone: tz }).format(new Date(nowMs));
  const openMs = open ? Math.max(0, nowMs - Date.parse(open.started_at)) : 0;
  const breakLeft = Math.round(allowance - ev.breakUsed);
  const undoLeftMs = st.day?.clock_out ? Date.parse(st.day.clock_out) + (s.undo_checkout_min ?? 10) * 60_000 - nowMs : 0;
  const canUndoOut = undoLeftMs > 0;
  const breakOver = onBreak && allowance > 0 && ev.breakUsed > allowance + s.break_grace_min;
  // What the timer card says it is doing.
  const status = !st.day?.clock_in ? { label: "Not checked in", tone: "bg-surface-3 text-text-3", live: false }
    : st.day.clock_out ? { label: "Checked out", tone: "bg-surface-3 text-text-2", live: false }
    : onBreak ? { label: "On break", tone: STATE_TONE.on_break, live: true }
    : inMeeting ? { label: "In a meeting", tone: STATE_TONE.in_meeting, live: true }
    : { label: "Checked in", tone: STATE_TONE.working, live: true };
  const brks = breaks.filter((b) => !isMeeting(b));
  const meets = breaks.filter(isMeeting);
  const heading = !st.day?.clock_in ? (exempt ? "Checking in is optional" : "Not checked in")
    : st.day.clock_out ? "Checked out" : onBreak ? "On break" : inMeeting ? "In a meeting" : "Checked in";
  const sub = !st.day?.clock_in
    ? shift ? (tooEarly ? `Check-in opens at ${fmtClock(new Date(new Date(shift.start).getTime() - s.clock_in_early_min * 60_000).toISOString(), tz)}.` : `Your shift starts at ${fmtClock(shift.start, tz)}.`)
      : s.allow_unscheduled ? "No shift on the published schedule today. You can still check in." : "No shift on the published schedule today."
    : st.day.clock_out ? `From ${fmtClock(st.day.clock_in, tz)} to ${fmtClock(st.day.clock_out, tz)}.`
    : open ? `Since ${fmtClock(open.started_at, tz)} (${fmtMins((nowMs - Date.parse(open.started_at)) / 60_000)}).`
    : `Since ${fmtClock(st.day.clock_in, tz)}.`;

  return (
    <section className="overflow-hidden rounded-2xl border border-line bg-surface">
      {/* Header: title, shift, live clock */}
      <div className="flex flex-wrap items-start gap-3 border-b border-line px-5 py-4">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-[15px] font-semibold">Your time</h2>
            <span className={cn("rounded-md px-1.5 py-0.5 text-[11px] font-medium", STATE_TONE[ev.state])}>{STATE_LABEL[ev.state]}</span>
            {ev.flags.map((f) => (
              <span key={f.kind} className="flex items-center gap-1 rounded-md bg-warn/12 px-1.5 py-0.5 text-[11px] font-medium text-warn"><AlertTriangle size={11} />{f.text}</span>
            ))}
          </div>
          {shift ? (
            <p className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-[13px] text-text-2">
              <span>Shift {fmtClock(shift.start, tz)} – {fmtClock(shift.end, tz)}</span>
              <span className="flex items-center gap-1 rounded-md bg-surface-2 px-1.5 py-0.5 text-[11px]">
                {shift.location === "remote" ? <><HomeIcon size={11} /> Remote</> : <><Building2 size={11} /> Onsite</>}
              </span>
              {allowance > 0 && <span className="text-text-3">· {allowance}m break</span>}
            </p>
          ) : (
            <p className="mt-1 flex items-start gap-1.5 text-[13px] text-text-3"><CalendarX size={13} className="mt-[3px] shrink-0" /> No shift on the published schedule today</p>
          )}
        </div>
        <div className="text-right">
          <div className="text-[18px] font-semibold tabular-nums tracking-tight">{clock}</div>
          <div className="text-[11px] text-text-3">Local time · {tz}</div>
        </div>
      </div>

      <div className="grid gap-5 p-5 lg:grid-cols-[minmax(0,1.15fr)_minmax(0,1fr)]">
        {/* Left: status and session timer */}
        <div className="grid content-start gap-3">
          <div className="flex items-start gap-3">
            <span className={cn("mt-0.5 grid size-9 shrink-0 place-items-center rounded-full",
              clockedIn ? (onBreak ? "bg-accent/15 text-accent" : inMeeting ? "bg-info/15 text-info" : "bg-ok/15 text-ok") : "bg-surface-2 text-text-3")}>
              {onBreak ? <Coffee size={16} /> : inMeeting ? <Users size={16} /> : <Clock3 size={16} />}
            </span>
            <div className="min-w-0">
              <div className="text-[18px] font-semibold">{heading}</div>
              <div className="text-[13px] text-text-3">{sub}</div>
            </div>
          </div>

          {/* Side by side only when this column is wide enough; stacked otherwise. */}
          <div className="@container">
          <div className={cn("grid gap-2", open && "@[30rem]:grid-cols-2")}>
            <div className="rounded-xl border border-line bg-surface-2 px-4 py-3">
              <div className="flex items-center gap-2 whitespace-nowrap text-[12px] font-medium text-text-2">
                Today&apos;s session
                <span className={cn("ml-auto flex items-center gap-1 whitespace-nowrap rounded-md px-1.5 py-0.5 text-[11px] font-medium", status.tone)}>
                  <Circle size={7} className={cn(status.live && "fill-current")} /> {status.label}
                </span>
              </div>
              <div className={cn("mt-1 font-semibold leading-none tabular-nums tracking-tight", open ? "text-[32px]" : "text-[40px]")}>{hms(sessionMs)}</div>
              <div className="mt-2 text-[11px] text-text-3">From check-in to now, breaks and meetings included.</div>
            </div>
            {open && (
              <div className={cn("rounded-xl border px-4 py-3", onBreak ? "border-accent/40 bg-accent/[0.07]" : "border-info/40 bg-info/[0.07]")}
                role="timer" aria-label={onBreak ? "Break timer" : "Meeting timer"}>
                <div className={cn("flex items-center gap-1.5 text-[12px] font-medium", onBreak ? "text-accent" : "text-info")}>
                  {onBreak ? <Coffee size={13} /> : <Users size={13} />}
                  {onBreak ? "On break" : "In a meeting"}
                  <span className="ml-auto whitespace-nowrap font-normal text-text-3">since {fmtClock(open.started_at, tz)}</span>
                </div>
                <div className="mt-1 text-[32px] font-semibold leading-none tabular-nums tracking-tight">{hms(openMs)}</div>
                <div className={cn("mt-2 text-[11px]", breakOver ? "text-warn" : "text-text-3")}>
                  {onBreak
                    ? allowance ? (breakLeft >= 0 ? `${fmtMins(breakLeft)} of today's ${fmtMins(allowance)} break left` : `${fmtMins(-breakLeft)} over today's ${fmtMins(allowance)} break`) : "Not counted as work"
                    : "Counts as work"}
                </div>
              </div>
            )}
          </div>
          </div>

          <div className="grid grid-cols-3 gap-2">
            <Stat label="Worked" value={st.day?.clock_in ? fmtMins(ev.worked) : "–"} sub={sched ? `of ${fmtMins(sched)}` : undefined} />
            <Stat label="Break" value={fmtMins(ev.breakUsed)} sub={allowance ? `of ${fmtMins(allowance)}` : undefined}
              tone={allowance && ev.breakUsed > allowance + s.break_grace_min ? "warn" : undefined} />
            <Stat label="Meetings" value={fmtMins(ev.meetingUsed)} sub="counts as work" />
          </div>

          {exempt && !st.day?.clock_in && (
            <p className="text-[12px] text-text-3">
              Checking in is optional for your role.{" "}
              <button className="press inline-flex items-center gap-1 text-accent hover:underline" onClick={() => setHide(!hidden)}>
                {home || !hidden ? <><EyeOff size={12} /> Hide from Home</> : <><Eye size={12} /> Show on Home</>}
              </button>
            </p>
          )}
        </div>

        {/* Right: the actions, each with its times */}
        <div className="grid min-w-0 grid-cols-[minmax(0,1fr)] content-start gap-2.5">
          <ActionRow
            icon={<LogIn size={15} />} label="Check in"
            times={st.day?.clock_in ? fmtClock(st.day.clock_in, tz)
              : tooEarly && shift ? `You can check in from ${fmtClock(new Date(new Date(shift.start).getTime() - s.clock_in_early_min * 60_000).toISOString(), tz)}` : null}
            button={!st.day?.clock_in && (
              <Button variant="primary" loading={busy === "in"} disabled={!canClockIn || tooEarly} onClick={() => act("in")}
                title={tooEarly ? `You can check in from ${fmtMins(s.clock_in_early_min)} before your shift` : undefined}>
                <LogIn size={14} /> Check in
              </Button>
            )}
          />
          <ActionRow
            icon={<Coffee size={15} />} label="Break" tone="accent"
            times={[segTimes(brks, tz), clockedIn && inMeeting && "End the meeting first to start a break"].filter(Boolean).join(" · ") || null}
            button={clockedIn && (onBreak
              ? <Button variant="primary" loading={busy === "break_end"} onClick={() => act("break_end")}><Square size={12} /> End break</Button>
              : <Button loading={busy === "break_start"} disabled={inMeeting} title={inMeeting ? "End the meeting first" : undefined} onClick={() => act("break_start")}><Coffee size={14} /> Start break</Button>)}
          />
          {(!exempt || !!shift) && <LongBreakRow date={st.date} over={!shift || !!st.day?.clock_out || nowMs > Date.parse(shift.end)} tz={tz} now={nowMs} />}
          <ActionRow
            icon={<Users size={15} />} label="Meeting" tone="sky"
            times={[segTimes(meets, tz), clockedIn && onBreak && "End the break first to start a meeting"].filter(Boolean).join(" · ") || null}
            button={clockedIn && (inMeeting
              ? <Button variant="primary" loading={busy === "meeting_end"} onClick={() => act("meeting_end")}><Square size={12} /> End meeting</Button>
              : <Button loading={busy === "meeting_start"} disabled={onBreak} title={onBreak ? "End the break first" : undefined} onClick={() => act("meeting_start")}><Users size={14} /> Start meeting</Button>)}
          />
          <ActionRow
            icon={<LogOut size={15} />} label="Check out"
            times={st.day?.clock_out ? `${fmtClock(st.day.clock_out, tz)}${canUndoOut && !clockedIn ? ` · undo possible for ${Math.ceil(undoLeftMs / 60_000)} more min` : ""}` : clockedIn && open ? `End your ${onBreak ? "break" : "meeting"} first` : shift && clockedIn ? `Shift ends ${fmtClock(shift.end, tz)}` : null}
            button={clockedIn ? (
              <Button variant={open ? "secondary" : "primary"} loading={busy === "out"} disabled={!!open}
                title={open ? `End your ${onBreak ? "break" : "meeting"} first` : undefined} onClick={() => act("out")}><LogOut size={14} /> Check out</Button>
            ) : canUndoOut ? (
              <Button loading={busy === "undo_out"} onClick={() => act("undo_out")}><Undo2 size={14} /> Undo check-out</Button>
            ) : null}
          />
          <div className="mt-1 flex flex-wrap items-center gap-2 rounded-xl border border-dashed border-line px-3 py-2.5">
            <span className="min-w-0 flex-1 text-[12px] text-text-3">
              {selfEdit ? "A time is wrong or missing? Fix it; it's saved straight away." : "A time is wrong or missing? Send your lead the real time."}
            </span>
            <Button size="sm" onClick={() => setAdjusting(true)}><SlidersHorizontal size={13} /> {selfEdit ? "Adjust times" : "Request adjustment"}</Button>
          </div>
        </div>
      </div>

      {/* Today's activity */}
      <Activity st={st} breaks={breaks} tz={tz} />

      {adjusting && st.date && (
        <AdjustDialog open onOpenChange={setAdjusting} mode={selfEdit ? "self" : "request"} person={me}
          date={st.date} tz={tz} shift={shift} day={st.day} breaks={breaks} onSaved={attendanceChanged} onFullDay={() => setFullDay(true)} />
      )}
      {fullDay && st.date && (
        <DayEditor open onOpenChange={setFullDay} mode={selfEdit ? "self" : "request"} person={me}
          date={st.date} tz={tz} shift={shift} day={st.day} breaks={breaks} onSaved={attendanceChanged} />
      )}
    </section>
  );
}

/** The booked long break: today's, else tomorrow's. Optional, so it never asks for one. */
function LongBreakRow({ date, over, tz, now }: { date: string; over: boolean; tz: string; now: number }) {
  const { me, workspace } = useApp();
  const [open, setOpen] = useState(false);
  const today = todayIn(tz), tomorrow = iso(addDays(parseISO(today), 1));
  const { data } = useBreakBookings(me.workspace_id ?? workspace.id, date < today ? date : today, tomorrow);
  const next = nextBreak(data ?? [], me.id, now);
  const rest = (data ?? []).filter((b) => b.person_id === me.id && b.date === next?.date && Date.parse(b.starts_at) >= Date.parse(next.starts_at));
  return <>
    <ActionRow icon={<CalendarClock size={15} />} label="Long break" tone="accent"
      times={next ? `${next.date === tomorrow ? "Tomorrow" : "Booked"} ${rest.map((b) => breakTimes(b, tz)).join(" · ")}` : "Not booked"}
      button={<Button onClick={() => setOpen(true)}>{next ? "Change" : "Book"}</Button>} />
    {open && <BreakDialog person={me} date={next?.date ?? (over ? tomorrow : date)} first={date < today ? date : undefined} now={now} onClose={() => setOpen(false)} />}
  </>;
}

function hms(ms: number) {
  const sec = Math.max(0, Math.floor(ms / 1000));
  const p = (n: number) => String(n).padStart(2, "0");
  return `${p(Math.floor(sec / 3600))}:${p(Math.floor((sec % 3600) / 60))}:${p(sec % 60)}`;
}
function segTimes(list: AttBreak[], tz: string): string | null {
  if (!list.length) return null;
  return list.map((b) => `${fmtClock(b.started_at, tz)} – ${b.ended_at ? fmtClock(b.ended_at, tz) : "now"}`).join(" · ");
}

function ActionRow({ icon, label, times, button, tone }: {
  icon: React.ReactNode; label: string; times: string | null; button: React.ReactNode; tone?: "accent" | "sky";
}) {
  return (
    <div className="flex items-center gap-3 rounded-xl bg-surface-2 px-3 py-2.5">
      <span className={cn("grid size-8 shrink-0 place-items-center rounded-lg bg-surface-3",
        tone === "accent" ? "text-accent" : tone === "sky" ? "text-info" : "text-text-2")}>{icon}</span>
      <div className="min-w-0 flex-1">
        <div className="text-[13px] font-medium">{label}</div>
        <div className="truncate text-[12px] tabular-nums text-text-3" title={times ?? undefined}>{times ?? "Not yet"}</div>
      </div>
      {button || null}
    </div>
  );
}

function Activity({ st, breaks, tz }: { st: AttToday; breaks: AttBreak[]; tz: string }) {
  type Item = { at: string; label: string; detail?: string; tone: string };
  const items: Item[] = [];
  if (st.day?.clock_in) items.push({ at: st.day.clock_in, label: "Checked in", tone: "bg-ok" });
  for (const b of breaks) {
    const m = isMeeting(b);
    items.push({
      at: b.started_at, label: m ? "Meeting" : "Break", tone: m ? "bg-info" : "bg-accent",
      detail: `${fmtClock(b.started_at, tz)} – ${b.ended_at ? fmtClock(b.ended_at, tz) : "now"}${b.ended_at ? ` · ${fmtMins((Date.parse(b.ended_at) - Date.parse(b.started_at)) / 60_000)}` : ""}`,
    });
  }
  if (st.day?.clock_out) items.push({ at: st.day.clock_out, label: "Checked out", tone: "bg-text-3" });
  items.sort((a, b) => a.at.localeCompare(b.at));
  return (
    <div className="border-t border-line px-5 py-4">
      <div className="mb-2 flex items-center gap-2">
        <h3 className="text-[13px] font-semibold">Today&apos;s activity</h3>
        <span className="text-[12px] text-text-3">{items.length} event{items.length === 1 ? "" : "s"}</span>
      </div>
      {items.length === 0 ? (
        <p className="py-3 text-center text-[13px] text-text-3">Your check-ins, breaks and meetings will show here.</p>
      ) : (
        <ol className="grid gap-1.5">
          {items.map((it, i) => (
            <li key={i} className="flex items-center gap-3 text-[13px]">
              <span className="w-[68px] shrink-0 tabular-nums text-text-3">{fmtClock(it.at, tz)}</span>
              <span className={cn("size-2 shrink-0 rounded-full", it.tone)} />
              <span className="font-medium">{it.label}</span>
              {it.detail && <span className="tabular-nums text-text-2">{it.detail}</span>}
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}

function Stat({ label, value, sub, tone }: { label: string; value: string; sub?: string; tone?: "warn" }) {
  return (
    <div className="rounded-xl bg-surface-2 px-3 py-2.5">
      <div className="text-[11px] text-text-3">{label}</div>
      <div className={cn("mt-0.5 text-[15px] font-semibold tabular-nums", tone === "warn" && "text-warn")}>{value}</div>
      {sub && <div className="text-[11px] text-text-3">{sub}</div>}
    </div>
  );
}
