"use client";
// The clock card: one clear action at a time. Times come from the server; the
// shift (and onsite/remote) comes from the published schedule.
import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import { LogIn, LogOut, Coffee, Play, Home as HomeIcon, Building2, AlertTriangle, CalendarX, Pencil, EyeOff, Eye } from "lucide-react";
import { useApp } from "../app-context";
import { Button, Skeleton } from "../ui";
import { DayEditor } from "./day-editor";
import { supabase } from "@/lib/supabase/client";
import { cn } from "@/lib/cn";
import { can } from "@/lib/types";
import {
  DEFAULT_ATT_SETTINGS, STATE_LABEL, STATE_TONE, evaluate, fmtClock, fmtMins, scheduledMinutes,
  type AttBreak, type AttToday,
} from "@/lib/attendance";

/** home: shown on Home, where people whose attendance is optional can hide it. */
export function ClockCard({ home = false }: { home?: boolean }) {
  const { me, workspace } = useApp();
  const exempt = can(me, "attendance.exempt");
  const [hidden, setHidden] = useState<boolean | null>(exempt ? null : false);
  const [fixing, setFixing] = useState(false);
  const [st, setSt] = useState<AttToday | null>(null);
  const [breaks, setBreaks] = useState<AttBreak[]>([]);
  const [busy, setBusy] = useState<string | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const [skew, setSkew] = useState(0); // server time − device time, so timers use the server clock

  const load = useCallback(async () => {
    const sb = supabase();
    const { data, error } = await sb.rpc("att_today");
    if (error) { toast.error("Couldn't load your attendance", { description: error.message }); return; }
    const today = data as AttToday | null;
    setSt(today);
    if (today?.now) setSkew(new Date(today.now).getTime() - Date.now());
    if (today?.day?.id) {
      const { data: b } = await sb.from("attendance_breaks").select("*").eq("day_id", today.day.id).order("started_at");
      setBreaks((b ?? []) as AttBreak[]);
    } else setBreaks([]);
  }, []);
  useEffect(() => { load(); }, [load]);
  useEffect(() => {
    if (!exempt) return;
    supabase().from("user_settings").select("hide_clock_card").eq("person_id", me.id).maybeSingle()
      .then(({ data }: { data: { hide_clock_card: boolean } | null }) => setHidden(!!data?.hide_clock_card));
  }, [exempt, me.id]);
  async function setHide(v: boolean) {
    setHidden(v);
    const { error } = await supabase().from("user_settings").upsert({ person_id: me.id, hide_clock_card: v, updated_at: new Date().toISOString() });
    if (error) { toast.error("Couldn't save", { description: error.message }); setHidden(!v); return; }
    toast.success(v ? "Hidden from Home" : "Shown on Home", { description: v ? "You can still clock in from Attendance → My attendance." : undefined });
  }
  useEffect(() => { const id = setInterval(() => setNow(Date.now()), 15_000); return () => clearInterval(id); }, []);
  // Changes made elsewhere (another tab, a lead's correction) refresh the card.
  useEffect(() => {
    const sb = supabase();
    const ch = sb.channel(`att-me-${me.id}`)
      .on("postgres_changes", { event: "*", schema: "public", table: "attendance_days", filter: `person_id=eq.${me.id}` }, () => load())
      .subscribe();
    return () => { sb.removeChannel(ch); };
  }, [me.id, load]);

  async function act(action: "in" | "out" | "break_start" | "break_end") {
    setBusy(action);
    const { error } = await supabase().rpc("att_clock", { p_action: action });
    setBusy(null);
    if (error) { toast.error(error.message); load(); return; }
    toast.success({ in: "Clocked in", out: "Clocked out", break_start: "Break started", break_end: "Back from break" }[action]);
    load();
  }

  if (home && exempt && hidden !== false) return null;
  if (!st) return <div className="rounded-2xl border border-line bg-surface p-5"><Skeleton className="h-20" /></div>;

  const tz = st.timezone || workspace.timezone;
  const s = st.settings ?? DEFAULT_ATT_SETTINGS(workspace.id);
  const nowMs = now + skew;
  const shift = st.day?.shift ?? st.shift;
  const ev = evaluate(shift, st.day, breaks, s, nowMs, exempt);
  const sched = scheduledMinutes(shift);
  const openBreak = breaks.find((b) => !b.ended_at);
  const allowance = shift?.break_minutes ?? 0;
  const canClockIn = !st.day?.clock_in && (!!shift || s.allow_unscheduled);
  const tooEarly = !st.day?.clock_in && !!shift && nowMs < new Date(shift.start).getTime() - s.clock_in_early_min * 60_000;

  return (
    <section className="anim-rise rounded-2xl border border-line bg-surface p-5">
      <div className="flex flex-wrap items-start gap-4">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-[15px] font-semibold">Attendance</h2>
            <span className={cn("rounded-md px-1.5 py-0.5 text-[11px] font-medium", STATE_TONE[ev.state])}>{STATE_LABEL[ev.state]}</span>
            {ev.flags.map((f) => (
              <span key={f.kind} className="flex items-center gap-1 rounded-md bg-warn/12 px-1.5 py-0.5 text-[11px] font-medium text-warn"><AlertTriangle size={11} />{f.text}</span>
            ))}
          </div>
          {shift ? (
            <p className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-[13px] text-text-2">
              <span>Your shift {fmtClock(shift.start, tz)} – {fmtClock(shift.end, tz)}</span>
              <span className="flex items-center gap-1 rounded-md bg-surface-2 px-1.5 py-0.5 text-[11.5px]">
                {shift.location === "remote" ? <><HomeIcon size={11} /> Remote</> : <><Building2 size={11} /> Onsite</>}
              </span>
              {allowance > 0 && <span className="text-text-3">· {allowance}m break</span>}
            </p>
          ) : (
            <p className="mt-1.5 flex items-center gap-1.5 text-[13px] text-text-3"><CalendarX size={14} /> No shift on the published schedule today.</p>
          )}
          {exempt && !st.day?.clock_in && (
            <p className="mt-1 text-[12px] text-text-3">
              Clocking in is optional for your role.{" "}
              <button className="press inline-flex items-center gap-1 text-accent hover:underline" onClick={() => setHide(!hidden)}>
                {home || !hidden ? <><EyeOff size={12} /> Hide from Home</> : <><Eye size={12} /> Show on Home</>}
              </button>
            </p>
          )}
        </div>

        <div className="flex items-center gap-2">
          {st.day?.clock_out && (
            <Button variant="ghost" onClick={() => setFixing(true)}><Pencil size={14} /> Fix times</Button>
          )}
          {!st.day?.clock_in && (
            <Button
              variant="primary" loading={busy === "in"} disabled={!canClockIn || tooEarly}
              title={tooEarly ? `You can clock in from ${fmtMins(s.clock_in_early_min)} before your shift` : undefined}
              onClick={() => act("in")}
            >
              <LogIn size={15} /> Clock in
            </Button>
          )}
          {st.day?.clock_in && !st.day.clock_out && (
            <>
              {openBreak
                ? <Button variant="primary" loading={busy === "break_end"} onClick={() => act("break_end")}><Play size={15} /> End break</Button>
                : <Button loading={busy === "break_start"} onClick={() => act("break_start")}><Coffee size={15} /> Start break</Button>}
              <Button variant={openBreak ? "secondary" : "primary"} loading={busy === "out"} onClick={() => act("out")}><LogOut size={15} /> Clock out</Button>
            </>
          )}
        </div>
      </div>

      {st.day?.clock_in && (
        <div className="mt-4 grid grid-cols-2 gap-2 sm:grid-cols-4">
          <Stat label="Clocked in" value={fmtClock(st.day.clock_in, tz)} />
          <Stat label="Clocked out" value={fmtClock(st.day.clock_out, tz)} sub={shift ? `Shift ends ${fmtClock(shift.end, tz)}` : undefined} />
          <Stat label="Worked" value={fmtMins(ev.worked)} sub={sched ? `of ${fmtMins(sched)} scheduled` : undefined} />
          <Stat
            label={openBreak ? "On break since" : "Break used"}
            value={openBreak ? fmtClock(openBreak.started_at, tz) : fmtMins(ev.breakUsed)}
            sub={allowance ? `${fmtMins(ev.breakUsed)} of ${fmtMins(allowance)}` : undefined}
            tone={allowance && ev.breakUsed > allowance + s.break_grace_min ? "warn" : undefined}
          />
        </div>
      )}
      {fixing && st.date && (
        <DayEditor open onOpenChange={setFixing} mode={can(me, "attendance.self_edit") ? "self" : "request"} person={me}
          date={st.date} tz={tz} shift={shift} day={st.day} breaks={breaks} onSaved={load} />
      )}
      {tooEarly && shift && (
        <p className="mt-3 text-[12px] text-text-3">Clock-in opens at {fmtClock(new Date(new Date(shift.start).getTime() - s.clock_in_early_min * 60_000).toISOString(), tz)}.</p>
      )}
    </section>
  );
}

function Stat({ label, value, sub, tone }: { label: string; value: string; sub?: string; tone?: "warn" }) {
  return (
    <div className="rounded-xl bg-surface-2 px-3 py-2.5">
      <div className="text-[11px] text-text-3">{label}</div>
      <div className={cn("mt-0.5 text-[17px] font-semibold tabular-nums", tone === "warn" && "text-warn")}>{value}</div>
      {sub && <div className="text-[11px] text-text-3">{sub}</div>}
    </div>
  );
}
