"use client";
// Booking a long break: one 60 minutes or two 30s, today or tomorrow, from the check-in card.
// Leads open the same window for someone else from Team status.
// It is a plan the team can see. People still press Start break when they go.
import { useState } from "react";
import { addDays, format, parseISO } from "date-fns";
import { toast } from "sonner";
import { AlertTriangle, Coffee } from "lucide-react";
import { useApp } from "../app-context";
import { Button, Modal, Segmented, Skeleton } from "../ui";
import { cn } from "@/lib/cn";
import { fmtClock, todayIn } from "@/lib/attendance";
import { iso } from "@/lib/time";
import { useTasks } from "@/lib/tasks-data";
import { useWorkspaceData } from "@/lib/use-workspace-data";
import {
  breakClashes, breakRpc, breakTimes, minutesLeft, startOptions, useBreakDay, type BreakBooking, type BreakLength,
} from "@/lib/breaks";

const dayName = (d: string, today: string) =>
  d === today ? "Today" : d === iso(addDays(parseISO(today), 1)) ? "Tomorrow" : format(parseISO(d), "EEE d MMM");

/** date: the day it opens on. first: the earliest day on offer (yesterday while a night shift is still running). */
export function BreakDialog({ person, date, first, now, onClose }: {
  person: { id: string; display_name: string }; date: string; first?: string; now: number; onClose: () => void;
}) {
  const { me, workspace } = useApp();
  const tz = workspace.timezone, self = person.id === me.id, today = todayIn(tz);
  const [day, setDay] = useState(date);
  const [length, setLength] = useState<BreakLength | null>(null);
  const [pick, setPick] = useState<string | null>(null);
  const [moving, setMoving] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const { data, error, reload } = useBreakDay(person.id, day);
  const { data: tasks } = useTasks(workspace.id, day);
  const { data: ws } = useWorkspaceData(workspace.id);

  const left = data ? minutesLeft(data, moving ?? undefined) : 0;
  const size: BreakLength = left < 60 ? 30 : length ?? 60;
  const options = data ? startOptions(data, size, now, moving ?? undefined) : [];
  const chosen = options.find((o) => o.at === pick);
  // Someone else may take the last place while this is open.
  const canBook = !!chosen && (chosen.state === "free" || (chosen.state === "full" && !self));
  const clashes = pick ? breakClashes(tasks ?? [], person.id, pick, size) : [];
  const nameOf = (id: string) => ws?.people.find((p) => p.id === id)?.display_name ?? "Someone";
  const days = [...new Set([first ?? today, today, iso(addDays(parseISO(today), 1))])].sort();

  const goTo = (d: string) => { setDay(d); setPick(null); setMoving(null); setLength(null); };
  async function book() {
    if (!canBook || busy) return;
    setBusy("book");
    const failed = await breakRpc("break_book", { p_date: day, p_start: pick, p_minutes: size, p_person: person.id, p_replace: moving });
    setBusy(null);
    if (failed) { toast.error("Couldn't book the break", { description: failed }); return; }
    toast.success(`${moving ? "Moved" : "Booked"}: ${dayName(day, today)}, ${breakTimes({ starts_at: pick!, minutes: size }, tz)}`);
    onClose();
  }
  async function remove(b: BreakBooking) {
    if (busy) return;
    setBusy(b.id);
    const failed = await breakRpc("break_cancel", { p_id: b.id });
    setBusy(null);
    if (failed) toast.error("Couldn't remove the break", { description: failed });
    if (moving === b.id) setMoving(null);
  }

  return (
    <Modal open onOpenChange={(v) => { if (!v) onClose(); }} title={self ? "Book your break" : `Book a break for ${person.display_name}`}
      description={self ? "Your team sees when you'll be away. Press Start break when you go." : "They get a notification in the app."}
      footer={<>
        <Button variant="ghost" onClick={onClose}>Close</Button>
        <Button variant="primary" loading={busy === "book"} disabled={!canBook} onClick={book}>
          {chosen && pick ? `${moving ? "Move to" : "Book"} ${breakTimes({ starts_at: pick, minutes: size }, tz)}` : "Pick a time"}
        </Button>
      </>}>
      <div className="grid gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <Segmented size="sm" value={day} onChange={goTo} options={days.map((d) => ({ value: d, label: dayName(d, today) }))} />
          {left >= 60 && (
            <Segmented size="sm" value={String(size)} onChange={(v) => { setLength(Number(v) as BreakLength); setPick(null); }}
              options={[{ value: "60", label: "60 min" }, { value: "30", label: "30 min" }]} />
          )}
        </div>

        {error && !data ? (
          <p className="text-[13px] text-bad">Couldn&apos;t load the times. {error} <button className="underline" onClick={reload}>Try again</button></p>
        ) : !data ? (
          <div className="grid grid-cols-3 gap-1.5" aria-busy>{Array.from({ length: 9 }).map((_, i) => <Skeleton key={i} className="h-[52px] rounded-xl" />)}</div>
        ) : !data.shift_start ? (
          <p className="rounded-xl border border-dashed border-line px-4 py-6 text-center text-[13px] text-text-3">No shift on the published schedule {day === today ? "today" : "that day"}.</p>
        ) : <>
          {data.mine.length > 0 && (
            <ul className="divide-y divide-line rounded-xl border border-line">
              {data.mine.map((b) => {
                const over = Date.parse(b.starts_at) <= now;
                return (
                  <li key={b.id} className="flex items-center gap-2 px-3 py-2 text-[13px]">
                    <Coffee size={14} className="shrink-0 text-text-3" />
                    <span className="min-w-0 flex-1 tabular-nums">Booked {breakTimes(b, tz)}</span>
                    {!over && <>
                      <Button size="sm" variant="ghost" onClick={() => { setMoving(moving === b.id ? null : b.id); setLength(b.minutes); setPick(null); }}>{moving === b.id ? "Keep it" : "Move"}</Button>
                      <Button size="sm" variant="ghost" loading={busy === b.id} onClick={() => remove(b)}>Remove</Button>
                    </>}
                  </li>
                );
              })}
            </ul>
          )}
          {left < 30 ? (
            <p className="text-[13px] text-text-3">
              {data.allowance ? `All ${data.allowance} minutes of break are booked. Move or remove one to change it.` : "This shift has no break."}
            </p>
          ) : options.length === 0 ? (
            <p className="text-[13px] text-text-3">This shift has no time for a {size} minute break.</p>
          ) : (
            <div>
              <p className="mb-2 text-[12px] text-text-3">
                {moving ? "Pick the new start time." : "Pick a start time."} This shift allows {fmtClock(data.from, tz)} to {fmtClock(data.until, tz)}, at most {data.max} away at once.
              </p>
              <div role="group" aria-label="Start time" className="grid max-h-72 grid-cols-3 gap-1.5 overflow-y-auto">
                {options.map((o) => {
                  const off = o.state === "past" || o.state === "mine" || (o.state === "full" && self);
                  const note = o.state === "past" ? "Passed" : o.state === "mine" ? "Your break"
                    : `${o.state === "full" ? "Full: " : ""}${o.people.length ? o.people.map(nameOf).join(", ") : "Nobody away"}`;
                  return (
                    <button key={o.at} type="button" disabled={off} aria-pressed={pick === o.at} onClick={() => setPick(o.at)} title={note}
                      className={cn("press min-w-0 rounded-xl border px-2.5 py-2 text-left disabled:cursor-not-allowed disabled:opacity-50",
                        pick === o.at ? "border-accent bg-accent/10" : "border-line bg-surface-2 enabled:hover:border-line-strong")}>
                      <span className="block text-[13px] font-medium tabular-nums">{fmtClock(o.at, tz)}</span>
                      <span className={cn("block truncate text-[11px]", o.state === "full" ? "text-warn" : "text-text-3")}>{note}</span>
                    </button>
                  );
                })}
              </div>
            </div>
          )}
          {clashes.length > 0 && (
            <p role="status" className="flex items-start gap-2 rounded-xl bg-warn/10 px-3 py-2 text-[13px] text-warn">
              <AlertTriangle size={14} className="mt-0.5 shrink-0" />
              <span>{self ? "You have" : `${person.display_name} has`} {clashes.map((t) => `${t.title} at ${fmtClock(t.start_at, tz)}`).join(" and ")}. {self ? "You can still book it." : "You can still book this time."}</span>
            </p>
          )}
        </>}
      </div>
    </Modal>
  );
}
