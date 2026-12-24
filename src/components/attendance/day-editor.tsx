"use client";
// Fix one day's times: check-in, check-out and breaks, plus the day's history.
//   mode "request": an agent asks a lead (reason required)
//   mode "self":    someone whose role can fix their own day saves straight away
//   mode "lead":    a lead edits anyone's day directly
// Times are typed in the workspace's time zone. A time earlier than the check-in
// is taken as the next day (overnight shifts).
import { useEffect, useMemo, useState } from "react";
import { format, parseISO } from "date-fns";
import { toast } from "sonner";
import { Plus, Trash2, History, CalendarClock, Coffee, Users } from "lucide-react";
import { Button, Field, Sheet, Textarea } from "../ui";
import { TimeInput } from "../pickers";
import { supabase } from "@/lib/supabase/client";
import { attendanceChanged } from "@/lib/attendance-data";
import { leftText } from "@/lib/tasks";
import { cn } from "@/lib/cn";
import {
  fmtClock, fmtMins, hhmmIn, isMeeting, segList, zonedIso,
  type AttBreak, type AttCorrection, type AttDay, type AttShift, type SegKind, type WantSeg,
} from "@/lib/attendance";

export type EditorMode = "request" | "self" | "lead";
type B = { s: string; e: string; k: SegKind };

export function DayEditor({
  open, onOpenChange, mode, person, date, tz, shift, day, breaks, pending, onSaved,
}: {
  open: boolean; onOpenChange: (v: boolean) => void; mode: EditorMode;
  person: { id: string; display_name: string }; date: string; tz: string;
  shift: AttShift | null; day: AttDay | null; breaks: AttBreak[];
  pending?: AttCorrection | null; onSaved?: () => void;
}) {
  const [inT, setIn] = useState("");
  const [outT, setOut] = useState("");
  const [brks, setBrks] = useState<B[]>([]);
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [openedAt] = useState(() => Date.now()); // "now" for the worked-so-far figure

  // Start from the pending request if there is one, otherwise from what was recorded.
  useEffect(() => {
    if (!open) return;
    if (pending) {
      setIn(hhmmIn(pending.want_clock_in, tz)); setOut(hhmmIn(pending.want_clock_out, tz));
      setBrks(pending.want_breaks.map((b) => ({ s: hhmmIn(b.start, tz), e: hhmmIn(b.end, tz), k: b.kind ?? "break" })));
      setReason(pending.reason);
    } else {
      setIn(hhmmIn(day?.clock_in, tz)); setOut(hhmmIn(day?.clock_out, tz));
      setBrks(breaks.map((b) => ({ s: hhmmIn(b.started_at, tz), e: hhmmIn(b.ended_at, tz), k: b.kind ?? "break" })));
      setReason("");
    }
  }, [open, pending, day, breaks, tz]);

  // Wall-clock → instants. Anything earlier than the check-in falls on the next day.
  const at = (t: string) => (t ? zonedIso(date, t, tz, inT && t < inT ? 1 : 0) : null);
  const nextDay = (t: string) => !!t && !!inT && t < inT;
  const wanted = useMemo(() => ({
    p_in: inT ? zonedIso(date, inT, tz) : null,
    p_out: inT ? at(outT) : null,
    p_breaks: inT ? brks.filter((b) => b.s).map((b) => ({ start: at(b.s)!, end: at(b.e), kind: b.k }))
      .sort((a, b) => a.start.localeCompare(b.start)) : [],
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }), [inT, outT, brks, date, tz]);

  const segMin = (meeting: boolean) => wanted.p_breaks.filter((b) => isMeeting(b) === meeting)
    .reduce((n, b) => n + (b.end && b.start ? (Date.parse(b.end) - Date.parse(b.start)) / 60_000 : 0), 0);
  const breakMin = segMin(false), meetMin = segMin(true);
  // Still working (no check-out): count up to now.
  const workedMin = wanted.p_in ? ((wanted.p_out ? Date.parse(wanted.p_out) : openedAt) - Date.parse(wanted.p_in)) / 60_000 - breakMin : null;

  async function save() {
    setBusy("save");
    const sb = supabase();
    const res = mode === "lead"
      ? await sb.rpc("att_edit_day", { p_person: person.id, p_date: date, ...wanted, p_note: reason })
      : await sb.rpc("att_request_correction", { p_date: date, ...wanted, p_reason: reason });
    setBusy(null);
    if (res.error) { toast.error(res.error.message); return; }
    attendanceChanged();
    const applied = mode === "lead" || (res.data as { applied?: boolean } | null)?.applied;
    toast.success(applied ? "Times saved" : "Sent to your lead", { description: applied ? undefined : "You'll see the answer on this page." });
    onOpenChange(false); onSaved?.();
  }
  async function cancelRequest() {
    if (!pending) return;
    setBusy("cancel");
    const { error } = await supabase().rpc("att_cancel_correction", { p_id: pending.id });
    setBusy(null);
    if (error) { toast.error(error.message); return; }
    attendanceChanged();
    toast.success("Request cancelled");
    onOpenChange(false); onSaved?.();
  }

  const title = mode === "lead" ? `${person.display_name} · ${format(parseISO(date), "EEE d MMM")}` : `Fix ${format(parseISO(date), "EEEE d MMM")}`;
  const subtitle = shift
    ? `Shift ${fmtClock(shift.start, tz)} – ${fmtClock(shift.end, tz)}${shift.break_minutes ? ` · ${shift.break_minutes}m break` : ""}`
    : "No shift on the published schedule";

  return (
    <Sheet open={open} onOpenChange={onOpenChange} title={title} subtitle={subtitle} width={460}
      footer={<>
        {pending && mode !== "lead" && <Button variant="ghost" loading={busy === "cancel"} onClick={cancelRequest}>Cancel request</Button>}
        <div className="ml-auto flex gap-2">
          <Button onClick={() => onOpenChange(false)}>Close</Button>
          <Button variant="primary" loading={busy === "save"} onClick={save}>
            {mode === "request" ? (pending ? "Update request" : "Send to lead") : "Save times"}
          </Button>
        </div>
      </>}
    >
      <div className="grid gap-4">
        {mode === "request" && (
          <p className="rounded-xl bg-surface-2 px-3 py-2.5 text-[13px] text-text-2">
            {pending ? "You already asked for this day. Changing it replaces your request." : "Put the times as they really were. Your lead approves the change."}
          </p>
        )}
        {mode === "self" && (
          <p className="rounded-xl bg-surface-2 px-3 py-2.5 text-[13px] text-text-2">Your role can fix your own times. The change is saved straight away and kept in the history.</p>
        )}

        <div className="grid grid-cols-2 gap-3">
          <Field label="Check in">
            <TimeInput size="md" allowEmpty value={inT} onChange={setIn} ariaLabel="Check-in time" />
          </Field>
          <Field label="Check out" hint={nextDay(outT) ? "Next day" : !outT && inT ? "Leave empty if still working" : undefined}>
            <TimeInput size="md" allowEmpty value={outT} disabled={!inT} onChange={setOut} ariaLabel="Check-out time" />
          </Field>
        </div>
        {shift && !inT && (
          <button className="press -mt-2 flex w-fit items-center gap-1.5 text-[12px] text-accent hover:underline"
            onClick={() => { setIn(hhmmIn(shift.start, tz)); setOut(hhmmIn(shift.end, tz)); }}>
            <CalendarClock size={13} /> Use the shift times
          </button>
        )}

        <div>
          <div className="mb-1.5 flex items-center justify-between">
            <span className="text-[12px] font-medium text-text-2">Breaks and meetings</span>
            <span className="flex gap-1">
              <Button size="sm" variant="ghost" disabled={!inT} onClick={() => setBrks([...brks, { s: "", e: "", k: "break" }])}><Plus size={13} /> Break</Button>
              <Button size="sm" variant="ghost" disabled={!inT} onClick={() => setBrks([...brks, { s: "", e: "", k: "meeting" }])}><Plus size={13} /> Meeting</Button>
            </span>
          </div>
          {brks.length === 0 ? (
            <p className="rounded-xl border border-dashed border-line px-3 py-2.5 text-[12px] text-text-3">No breaks or meetings.</p>
          ) : (
            <div className="grid gap-2">
              {brks.map((b, i) => (
                <div key={i} className="grid grid-cols-[92px_1fr_auto_1fr_auto] items-center gap-2">
                  <button type="button" title="Switch between break and meeting"
                    onClick={() => setBrks(brks.map((x, j) => j === i ? { ...x, k: x.k === "meeting" ? "break" : "meeting" } : x))}
                    className={cn("press flex h-8 items-center gap-1.5 rounded-lg px-2 text-[12px] font-medium",
                      b.k === "meeting" ? "bg-info/15 text-info" : "bg-accent/12 text-accent")}>
                    {b.k === "meeting" ? <><Users size={12} /> Meeting</> : <><Coffee size={12} /> Break</>}
                  </button>
                  <TimeInput size="md" value={b.s} ariaLabel={`${b.k === "meeting" ? "Meeting" : "Break"} ${i + 1} start`} onChange={(v) => setBrks(brks.map((x, j) => j === i ? { ...x, s: v } : x))} />
                  <span className="text-text-3">–</span>
                  <TimeInput size="md" allowEmpty value={b.e} ariaLabel={`${b.k === "meeting" ? "Meeting" : "Break"} ${i + 1} end`} onChange={(v) => setBrks(brks.map((x, j) => j === i ? { ...x, e: v } : x))} />
                  <Button size="sm" variant="ghost" aria-label={`Remove break ${i + 1}`} onClick={() => setBrks(brks.filter((_, j) => j !== i))}><Trash2 size={14} /></Button>
                </div>
              ))}
            </div>
          )}
        </div>

        <div className="grid grid-cols-3 gap-2 text-[12px]">
          <div className="rounded-xl bg-surface-2 px-3 py-2"><div className="text-text-3">{wanted.p_in && !wanted.p_out ? "Worked so far" : "Worked"}</div><div className="text-[15px] font-semibold tabular-nums">{workedMin === null ? "–" : fmtMins(Math.max(0, workedMin))}</div></div>
          <div className="rounded-xl bg-surface-2 px-3 py-2"><div className="text-text-3">Break</div><div className="text-[15px] font-semibold tabular-nums">{fmtMins(breakMin)}</div></div>
          <div className="rounded-xl bg-surface-2 px-3 py-2"><div className="text-text-3">Meetings</div><div className="text-[15px] font-semibold tabular-nums">{fmtMins(meetMin)}</div></div>
        </div>

        <Field label={mode === "lead" ? "Note (optional)" : mode === "request" ? "Reason" : "Reason (optional)"}>
          <Textarea value={reason} onChange={(e) => setReason(e.target.value)} rows={2}
            placeholder={mode === "lead" ? "Why you changed it" : "e.g. Forgot to check out, phone died"} />
        </Field>

        {mode === "lead" && day?.clock_in && (
          <button className="press w-fit text-[12px] text-bad hover:underline" onClick={() => { setIn(""); setOut(""); setBrks([]); }}>
            Clear this day (no check-in)
          </button>
        )}

        {day?.id && <DayHistory dayId={day.id} tz={tz} />}
      </div>
    </Sheet>
  );
}

// ── History of a day: every clock action, request and change, with before → after. ──
type Ev = { id: string; action: string; at: string; actor_id: string | null; person_id: string; detail: Record<string, unknown> | null };
type Snap = { clock_in: string | null; clock_out: string | null; breaks: WantSeg[] };

export function DayHistory({ dayId, tz }: { dayId: string; tz: string }) {
  const [evs, setEvs] = useState<Ev[] | null>(null);
  const [names, setNames] = useState<Map<string, string>>(new Map());
  useEffect(() => {
    const sb = supabase();
    sb.from("attendance_events").select("*").eq("day_id", dayId).order("at").then(async ({ data }: { data: Ev[] | null }) => {
      const list = data ?? [];
      const ids = [...new Set(list.map((e) => e.actor_id).filter(Boolean))] as string[];
      if (ids.length) {
        const { data: ppl } = await sb.from("people").select("id, display_name").in("id", ids);
        setNames(new Map((ppl ?? []).map((p: { id: string; display_name: string }) => [p.id, p.display_name])));
      }
      setEvs(list);
    });
  }, [dayId]);
  if (!evs || evs.length === 0) return null;

  const t = (s: string | null | undefined) => fmtClock(s, tz);
  const who = (e: Ev) => (e.actor_id && e.actor_id !== e.person_id ? names.get(e.actor_id) ?? "A lead" : null);
  const diff = (d: Record<string, unknown> | null) => {
    const b = d?.before as Snap | undefined, a = d?.after as Snap | undefined;
    if (!b || !a) return null;
    const out: string[] = [];
    if (b.clock_in !== a.clock_in) out.push(`In ${t(b.clock_in)} → ${t(a.clock_in)}`);
    if (b.clock_out !== a.clock_out) out.push(`Out ${t(b.clock_out)} → ${t(a.clock_out)}`);
    const bs = (x: Snap) => segList(x.breaks, t);
    if (bs(b) !== bs(a)) out.push(`Breaks/meetings ${bs(b)} → ${bs(a)}`);
    return out.join(" · ") || "No change";
  };
  // Set when few teammates were left at that moment (Settings → Attendance rules).
  const left = (e: Ev) => (typeof e.detail?.left === "number" ? ` with ${leftText(e.detail.left)}` : "");
  const label = (e: Ev) => {
    const by = who(e);
    switch (e.action) {
      case "clock_in": return "Checked in";
      case "clock_out": return "Checked out";
      case "clock_out_undone": return "Undid check-out";
      case "break_start": return `Started a break${left(e)}`;
      case "break_end": return (e.detail as { auto?: boolean } | null)?.auto ? "Break ended at check-out" : "Ended the break";
      case "meeting_start": return `Started a meeting${left(e)}`;
      case "meeting_end": return (e.detail as { auto?: boolean } | null)?.auto ? "Meeting ended at check-out" : "Ended the meeting";
      case "correction_requested": return "Asked for a correction";
      case "correction_approved": return `Correction approved${by ? ` by ${by}` : ""}`;
      case "correction_rejected": return `Correction rejected${by ? ` by ${by}` : ""}`;
      case "self_edit": return "Fixed their own times";
      case "edit": return `Edited${by ? ` by ${by}` : ""}`;
      default: return e.action;
    }
  };

  return (
    <div>
      <div className="mb-2 flex items-center gap-1.5 text-[12px] font-medium text-text-2"><History size={13} /> History</div>
      <ol className="grid gap-2 border-l border-line pl-3">
        {evs.map((e) => {
          const d = e.detail ?? {};
          const note = (d.note as string | undefined) || (d.reason as string | undefined);
          const change = diff(e.detail);
          return (
            <li key={e.id} className="text-[12px]">
              <div className="flex gap-2">
                <span className="w-16 shrink-0 tabular-nums text-text-3">{t(e.at)}</span>
                <span className={cn("font-medium", e.action === "correction_rejected" && "text-bad")}>{label(e)}</span>
                <span className="ml-auto shrink-0 text-text-3">{format(new Date(e.at), "d MMM")}</span>
              </div>
              {change && <div className="ml-[72px] text-text-2">{change}</div>}
              {note && <div className="ml-[72px] text-text-3">“{note}”</div>}
            </li>
          );
        })}
      </ol>
    </div>
  );
}
