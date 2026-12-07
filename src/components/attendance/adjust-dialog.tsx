"use client";
// Adjust one event of a day, in three steps:
//   1. the category: check-in, check-out, break or meeting
//   2. the event: which break or meeting (or a missing one to add)
//   3. the right time(s) and a reason
// The rest of the day stays as it is. Same modes as the day editor:
//   "lead" saves straight away (att_edit_day), "self" too, "request" goes to a lead.
import { useMemo, useState } from "react";
import { format, parseISO } from "date-fns";
import { toast } from "sonner";
import { LogIn, LogOut, Coffee, Users, Plus, Check, ChevronLeft, X } from "lucide-react";
import * as Dialog from "@radix-ui/react-dialog";
import { Button, Field, Textarea } from "../ui";
import { TimeInput } from "../pickers";
import { supabase } from "@/lib/supabase/client";
import { attendanceChanged } from "@/lib/attendance-data";
import { cn } from "@/lib/cn";
import {
  fmtClock, fmtMins, hhmmIn, zonedIso,
  type AttBreak, type AttCorrection, type AttDay, type AttShift, type SegKind, type WantSeg,
} from "@/lib/attendance";
import type { EditorMode } from "./day-editor";

type Cat = "in" | "out" | SegKind;
const CATS: { key: Cat; label: string; icon: React.ReactNode }[] = [
  { key: "in", label: "Check-in", icon: <LogIn size={16} /> },
  { key: "out", label: "Check-out", icon: <LogOut size={16} /> },
  { key: "break", label: "Break", icon: <Coffee size={16} /> },
  { key: "meeting", label: "Meeting", icon: <Users size={16} /> },
];

export function AdjustDialog({
  open, onOpenChange, mode, person, date, tz, shift, day, breaks, pending, onSaved, onFullDay,
}: {
  open: boolean; onOpenChange: (v: boolean) => void; mode: EditorMode;
  person: { id: string; display_name: string }; date: string; tz: string;
  shift: AttShift | null; day: AttDay | null; breaks: AttBreak[];
  pending?: AttCorrection | null; onSaved?: () => void;
  /** Open the full day editor instead (for several changes at once). */
  onFullDay?: () => void;
}) {
  // What we start from: a waiting request (it gets replaced) or the day as recorded.
  const base = useMemo(() => pending
    ? { in: pending.want_clock_in, out: pending.want_clock_out, segs: pending.want_breaks.map((b) => ({ ...b, kind: b.kind ?? "break" })) }
    : { in: day?.clock_in ?? null, out: day?.clock_out ?? null,
        segs: breaks.map<WantSeg>((b) => ({ start: b.started_at, end: b.ended_at, kind: b.kind ?? "break" })) },
  [pending, day, breaks]);

  const [cat, setCat] = useState<Cat | null>(null);
  const [target, setTarget] = useState<number | "new" | null>(null); // index in base.segs
  const [s, setS] = useState("");
  const [e, setE] = useState("");
  const [remove, setRemove] = useState(false);
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);

  const t = (x: string | null | undefined) => fmtClock(x, tz);
  const segsOf = (k: SegKind) => base.segs.map((b, i) => ({ b, i })).filter((x) => (x.b.kind ?? "break") === k);

  function pickCat(c: Cat) {
    setCat(c); setRemove(false);
    if (c === "in") { setTarget(0); setS(hhmmIn(base.in, tz) || (shift ? hhmmIn(shift.start, tz) : "")); }
    else if (c === "out") { setTarget(0); setS(hhmmIn(base.out, tz) || (shift ? hhmmIn(shift.end, tz) : "")); }
    else {
      const list = segsOf(c);
      if (list.length === 0) pickSeg("new"); else setTarget(null);
    }
  }
  function pickSeg(i: number | "new") {
    setTarget(i); setRemove(false);
    if (i === "new") { setS(""); setE(""); }
    else { setS(hhmmIn(base.segs[i].start, tz)); setE(hhmmIn(base.segs[i].end, tz)); }
  }

  // Build the whole day with this one change. Times before the check-in fall on the next day.
  const inHH = cat === "in" ? s : hhmmIn(base.in, tz);
  const at = (hh: string) => (hh ? zonedIso(date, hh, tz, inHH && hh < inHH ? 1 : 0) : null);
  function wanted() {
    let pin = base.in, pout = base.out;
    let segs: WantSeg[] = base.segs.map((b) => ({ ...b }));
    if (cat === "in") pin = remove ? null : at(s);
    if (cat === "out") pout = remove ? null : at(s);
    if (cat === "break" || cat === "meeting") {
      if (target === "new") segs.push({ start: at(s)!, end: at(e), kind: cat });
      else if (typeof target === "number") {
        if (remove) segs = segs.filter((_, i) => i !== target);
        else segs[target] = { start: at(s)!, end: at(e), kind: cat };
      }
    }
    if (!pin) return { p_in: null, p_out: null, p_breaks: [] as WantSeg[] };
    segs.sort((a, b) => a.start.localeCompare(b.start));
    return { p_in: pin, p_out: pout, p_breaks: segs };
  }

  const isSeg = cat === "break" || cat === "meeting";
  // A reason is always needed; a break or meeting needs an end once the day is over.
  const ready = !!cat && target !== null && (remove || (!!s && (!isSeg || !!e || !base.out)))
    && reason.trim().length >= 3;
  const noClockIn = !base.in && cat !== "in";

  async function save() {
    setBusy(true);
    const w = wanted();
    const sb = supabase();
    const res = mode === "lead"
      ? await sb.rpc("att_edit_day", { p_person: person.id, p_date: date, ...w, p_note: reason })
      : await sb.rpc("att_request_correction", { p_date: date, ...w, p_reason: reason });
    setBusy(false);
    if (res.error) { toast.error(res.error.message); return; }
    attendanceChanged();
    const applied = mode === "lead" || (res.data as { applied?: boolean } | null)?.applied;
    toast.success(applied ? "Time adjusted" : "Sent to your lead", { description: applied ? undefined : "You'll see the answer on Attendance." });
    onOpenChange(false); onSaved?.();
  }

  const dur = (b: WantSeg) => (b.end ? fmtMins((Date.parse(b.end) - Date.parse(b.start)) / 60_000) : "still going");
  const kindWord = cat === "meeting" ? "meeting" : "break";

  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="anim-overlay fixed inset-0 z-40 bg-black/45 backdrop-blur-[2px]" />
        <Dialog.Content className="anim-pop fixed left-1/2 top-1/2 z-50 flex max-h-[calc(100vh-32px)] w-[480px] max-w-[calc(100vw-32px)] -translate-x-1/2 -translate-y-1/2 flex-col rounded-2xl border border-line bg-surface shadow-2xl outline-none">
          <div className="flex items-start gap-3 px-5 pb-2 pt-4">
            <div className="min-w-0 flex-1">
              <Dialog.Title className="text-[16px] font-semibold">
                {mode === "lead" ? `Adjust ${person.display_name}'s times` : mode === "request" ? "Request an adjustment" : "Adjust your times"}
              </Dialog.Title>
              <Dialog.Description className="mt-0.5 text-[12px] text-text-3">
                {format(parseISO(date), "EEEE d MMM")}
                {shift ? ` · shift ${t(shift.start)} – ${t(shift.end)}` : " · no shift on the schedule"}
              </Dialog.Description>
            </div>
            <Dialog.Close aria-label="Close" className="press grid size-8 place-items-center rounded-lg text-text-3 hover:bg-surface-2 hover:text-text"><X size={16} /></Dialog.Close>
          </div>

          <div className="grid min-h-0 gap-4 overflow-y-auto px-5 pb-4 pt-2">
            {pending && mode === "request" && (
              <p className="rounded-xl bg-accent/10 px-3 py-2 text-[12px] text-accent">You have a request waiting for this day. This change is added to it and replaces it.</p>
            )}

            {/* 1. Category */}
            <div>
              <Step n={1} label="What needs adjusting?" />
              <div className="grid grid-cols-4 gap-2">
                {CATS.map((c) => {
                  const count = c.key === "break" || c.key === "meeting" ? segsOf(c.key).length : null;
                  const cur = c.key === "in" ? t(base.in) : c.key === "out" ? t(base.out) : `${count} today`;
                  return (
                    <button key={c.key} onClick={() => pickCat(c.key)} aria-pressed={cat === c.key}
                      className={cn("press grid justify-items-start gap-1 rounded-xl border px-3 py-2.5 text-left",
                        cat === c.key ? "border-accent/60 bg-accent/10" : "border-line bg-surface-2 hover:border-line-strong")}>
                      <span className={cn(cat === c.key ? "text-accent" : "text-text-3")}>{c.icon}</span>
                      <span className="text-[12.5px] font-medium">{c.label}</span>
                      <span className="text-[11px] tabular-nums text-text-3">{cur}</span>
                    </button>
                  );
                })}
              </div>
            </div>

            {noClockIn && (
              <p className="rounded-xl bg-warn/10 px-3 py-2 text-[12px] text-warn">There&apos;s no check-in for this day yet. Adjust the check-in first.</p>
            )}

            {/* 2. Which event */}
            {isSeg && !noClockIn && (
              <div>
                <Step n={2} label={`Which ${kindWord}?`} />
                <div className="grid gap-1.5">
                  {segsOf(cat).map(({ b, i }, n) => (
                    <button key={i} onClick={() => pickSeg(i)} aria-pressed={target === i}
                      className={cn("press flex items-center gap-3 rounded-xl border px-3 py-2 text-left text-[13px]",
                        target === i ? "border-accent/60 bg-accent/10" : "border-line bg-surface-2 hover:border-line-strong")}>
                      <span className="font-medium">{cat === "meeting" ? "Meeting" : "Break"} {n + 1}</span>
                      <span className="tabular-nums text-text-2">{t(b.start)} – {b.end ? t(b.end) : "now"}</span>
                      <span className="ml-auto text-[11.5px] text-text-3">{dur(b)}</span>
                      {target === i && <Check size={14} className="text-accent" />}
                    </button>
                  ))}
                  <button onClick={() => pickSeg("new")} aria-pressed={target === "new"}
                    className={cn("press flex items-center gap-2 rounded-xl border border-dashed px-3 py-2 text-left text-[13px]",
                      target === "new" ? "border-accent/60 bg-accent/10 text-accent" : "border-line-strong text-text-2 hover:text-text")}>
                    <Plus size={14} /> Add a missing {kindWord}
                  </button>
                </div>
              </div>
            )}

            {/* 3. Times and reason */}
            {cat && target !== null && !noClockIn && (
              <div className="grid gap-3">
                <Step n={isSeg ? 3 : 2} label={remove ? "Remove it" : "The right time"} />
                {!remove && (isSeg ? (
                  <div className="grid grid-cols-2 gap-3">
                    <Field label="Start"><TimeInput size="md" value={s} onChange={setS} ariaLabel={`${kindWord} start`} /></Field>
                    <Field label="End" hint={!e && !base.out ? "Leave empty if it's still going" : undefined}>
                      <TimeInput size="md" allowEmpty value={e} onChange={setE} ariaLabel={`${kindWord} end`} />
                    </Field>
                  </div>
                ) : (
                  <Field label={cat === "in" ? "Check-in time" : "Check-out time"}
                    hint={(cat === "in" ? base.in : base.out) ? `Recorded: ${t(cat === "in" ? base.in : base.out)}` : "Not recorded"}>
                    <TimeInput size="md" value={s} onChange={setS} ariaLabel={cat === "in" ? "Check-in time" : "Check-out time"} />
                  </Field>
                ))}
                {((isSeg && typeof target === "number") || (cat === "out" && base.out) || (cat === "in" && base.in && mode === "lead")) && (
                  <label className="flex w-fit items-center gap-2 text-[12.5px] text-text-2">
                    <input type="checkbox" checked={remove} onChange={(ev) => setRemove(ev.target.checked)} className="accent-[var(--bad)]" />
                    {cat === "in" ? "Clear the whole day (no check-in)" : cat === "out" ? "Remove the check-out (still working)" : `Remove this ${kindWord}`}
                  </label>
                )}
                <Field label="Reason">
                  <Textarea value={reason} onChange={(ev) => setReason(ev.target.value)} rows={2}
                    placeholder={mode === "lead" ? "e.g. Forgot to end the break; confirmed on Slack" : "e.g. Forgot to check out, my laptop died"} />
                </Field>
                {mode === "request" && <p className="-mt-1 text-[11.5px] text-text-3">Your lead approves the change.</p>}
              </div>
            )}
          </div>

          <div className="flex items-center gap-2 border-t border-line px-5 py-3">
            {onFullDay && (
              <Button variant="ghost" size="sm" onClick={() => { onOpenChange(false); onFullDay(); }}>
                <ChevronLeft size={13} /> Whole day & history
              </Button>
            )}
            <div className="ml-auto flex gap-2">
              <Button onClick={() => onOpenChange(false)}>Cancel</Button>
              <Button variant="primary" disabled={!ready || noClockIn} loading={busy} onClick={save}>
                {mode === "request" ? "Send to lead" : "Save"}
              </Button>
            </div>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

function Step({ n, label }: { n: number; label: string }) {
  return (
    <div className="mb-2 flex items-center gap-2 text-[12px] font-medium text-text-2">
      <span className="grid size-5 place-items-center rounded-full bg-surface-3 text-[10.5px] tabular-nums">{n}</span>{label}
    </div>
  );
}
