"use client";
// Writing an announcement, or a request for overtime or a half day off. Shows who will get it before it is sent.
import { useEffect, useState } from "react";
import { format, parseISO } from "date-fns";
import { toast } from "sonner";
import { CalendarDays } from "lucide-react";
import { useApp } from "../app-context";
import { Button, Field, Input, Segmented, Sheet, Switch, Textarea } from "../ui";
import { DatePicker, Select, TimeInput } from "../pickers";
import { can } from "@/lib/types";
import { cn } from "@/lib/cn";
import { supabase } from "@/lib/supabase/client";
import { fmtSeg } from "@/lib/time";
import { hhmmIn, todayIn, zonedIso } from "@/lib/attendance";
import { annRpc, type AnnKind } from "@/lib/announcements";
import type { WorkspaceData } from "@/lib/use-workspace-data";

type When = { date: string; time: string };
const HALF_HOUR = 1_800_000;
/** What the hours start as. An announcement has none. */
const HOURS = { announcement: { start: "15:00", end: "16:00" }, overtime: { start: "15:00", end: "16:00" }, half_day: { start: "11:00", end: "15:00" } };

export function SendSheet({ data, onClose }: { data: WorkspaceData; onClose: () => void }) {
  const { me, workspace } = useApp();
  const tz = workspace.timezone;
  const at = (ms: number): When => { const iso = new Date(Math.ceil(ms / HALF_HOUR) * HALF_HOUR).toISOString(); return { date: todayIn(tz, new Date(iso)), time: hhmmIn(iso, tz) }; };
  const [kind, setKind] = useState<AnnKind>("announcement");
  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");
  const [teams, setTeams] = useState<string[]>(me.team_id ? [me.team_id] : []);
  const [shifts, setShifts] = useState<string[]>([]);
  const [day, setDay] = useState(() => todayIn(tz, new Date(Date.now() + 86_400_000)));
  const [hours, setHours] = useState(HOURS.overtime);
  const [needed, setNeeded] = useState("1");
  const leaveTypes = data.leaveTypes.filter((l) => !l.archived && l.kind !== "sick");
  const [leaveType, setLeaveType] = useState(leaveTypes[0]?.id ?? "");
  const [later, setLater] = useState<When | null>(null);
  const [until, setUntil] = useState<When | null>(null); // null = the usual end: four hours, or when the requested hours start
  const [usual] = useState(() => at(Date.now() + 4 * 3_600_000));
  const [sending, setSending] = useState(false);
  const [preview, setPreview] = useState<{ people: string[]; published: boolean } | null>(null);

  const request = kind !== "announcement";
  const end = until ?? (request ? { date: day, time: hours.start } : usual);

  // Who would get it, from the database, so it matches what sending does.
  const [teamKey, shiftKey] = [teams.join(), shifts.join()];
  useEffect(() => {
    let alive = true;
    const t = setTimeout(async () => {
      const { data: r } = await supabase().rpc("announcement_preview", {
        p_ws: workspace.id, p_kind: kind, p_teams: teamKey ? teamKey.split(",") : [], p_shifts: request && shiftKey ? shiftKey.split(",") : [],
        p_date: request ? day : null, p_start: request ? hours.start : null, p_end: request ? hours.end : null,
      });
      if (alive) setPreview(r as { people: string[]; published: boolean } | null);
    }, 250);
    return () => { alive = false; clearTimeout(t); };
  }, [workspace.id, kind, request, teamKey, shiftKey, day, hours.start, hours.end]);

  const names = (preview?.people ?? []).map((id) => data.people.find((p) => p.id === id)?.display_name ?? "?").sort();
  const missing = !request && !title.trim() ? "Write a title first" : request && !(Number(needed) >= 1) ? "Say how many people you need" : null;

  async function send() {
    if (missing) { toast.error(missing); return; }
    setSending(true);
    const { error } = await annRpc("announcement_send", {
      p_ws: workspace.id, p_kind: kind, p_title: request ? null : title, p_body: body, p_teams: teams, p_shifts: request ? shifts : [],
      p_date: request ? day : null, p_start: request ? hours.start : null, p_end: request ? hours.end : null,
      p_needed: request ? Number(needed) : null, p_leave_type: kind === "half_day" ? leaveType : null,
      p_starts_at: later ? zonedIso(later.date, later.time, tz) : null, p_ends_at: zonedIso(end.date, end.time, tz),
    });
    setSending(false);
    if (error) { toast.error(error); return; }
    toast.success(later ? "Scheduled" : `Sent to ${names.length} ${names.length === 1 ? "person" : "people"}`);
    onClose();
  }

  // Shifts the chosen teams use; every shift when a team has no list of its own.
  const picked = teams.length ? teams : data.teams.filter((t) => !t.archived).map((t) => t.id);
  const lists = picked.map((t) => data.teamShifts.filter((x) => x.team_id === t).map((x) => x.shift_template_id));
  const templates = data.templates.filter((t) => !t.archived && (lists.some((l) => l.length === 0) || lists.some((l) => l.includes(t.id)) || shifts.includes(t.id)));
  const toggle = (list: string[], id: string) => (list.includes(id) ? list.filter((x) => x !== id) : [...list, id]);

  return (
    <Sheet open onOpenChange={(v) => !v && onClose()} width={480} title="New announcement or request" subtitle="Shows at the top of their screen, with a notification. No email is sent."
      footer={<>
        <Button variant="primary" loading={sending} disabled={!!missing || names.length === 0} onClick={send}>{later ? "Schedule" : "Send"}</Button>
        <Button variant="ghost" onClick={onClose}>Cancel</Button>
      </>}>
      <div className="grid gap-5">
        {can(me, "schedule.publish") && (
          <div><Segmented size="sm" value={kind} onChange={(k) => { setKind(k); setUntil(null); setHours(HOURS[k]); }} options={[
            { value: "announcement", label: "Announcement" }, { value: "overtime", label: "Overtime" }, { value: "half_day", label: "Half day off" },
          ]} /></div>
        )}
        {request && <p className="-mt-2 text-[12px] text-text-2">{kind === "overtime"
          ? "Whoever accepts gets the overtime on their published schedule straight away."
          : "Whoever accepts shows as pending on the schedule until you confirm it's on Bayzat."}</p>}

        {!request && <Field label="Title"><Input value={title} maxLength={120} autoFocus onChange={(e) => setTitle(e.target.value)} placeholder="e.g. Maqsam is down, use the backup line" /></Field>}

        {request && (
          <div className="grid gap-3 rounded-xl bg-surface-2 p-3">
            <Labelled label="Day"><DayButton value={day} onChange={setDay} /></Labelled>
            <div className="grid grid-cols-2 gap-3">
              <Labelled label={kind === "overtime" ? "Overtime from" : "Off from"}><TimeInput ariaLabel="From" size="md" value={hours.start} onChange={(v) => setHours({ ...hours, start: v })} /></Labelled>
              <Labelled label="To"><TimeInput ariaLabel="To" size="md" value={hours.end} onChange={(v) => setHours({ ...hours, end: v })} /></Labelled>
              <Field label="How many people"><Input type="number" min={1} max={200} value={needed} onChange={(e) => setNeeded(e.target.value)} /></Field>
              {kind === "half_day" && <Labelled label="Leave type"><Select ariaLabel="Leave type" value={leaveType} onChange={setLeaveType} options={leaveTypes.map((l) => ({ value: l.id, label: l.name, color: l.color }))} /></Labelled>}
            </div>
          </div>
        )}

        <Labelled label="Teams"><Chips all="All teams" options={data.teams.filter((t) => !t.archived).map((t) => ({ id: t.id, label: t.name }))} value={teams} onAll={() => setTeams([])} onPick={(id) => setTeams(toggle(teams, id))} /></Labelled>
        {request && <Labelled label="Who can take it"><Chips all="Any shift" options={templates.map((t) => ({ id: t.id, label: /\d.*[ap]m/i.test(t.name) ? t.name : `${t.name} (${t.segments.map(fmtSeg).join(", ")})` }))} value={shifts} onAll={() => setShifts([])} onPick={(id) => setShifts(toggle(shifts, id))} /></Labelled>}

        <Field label={request ? "Message (optional)" : "Message"}><Textarea value={body} maxLength={1000} onChange={(e) => setBody(e.target.value)} placeholder={request ? "Anything they should know" : "Optional details"} /></Field>

        <div className="grid gap-3">
          <div className="flex items-center justify-between">
            <span className="text-[13px] font-medium">Start later</span>
            <Switch checked={!!later} onChange={(v) => setLater(v ? at(Date.now() + 3_600_000) : null)} label="Start later" />
          </div>
          {later && <Labelled label="Starts"><Moment value={later} onChange={setLater} /></Labelled>}
          <Labelled label="Stops showing"><Moment value={end} onChange={setUntil} /></Labelled>
          {request && !until && <p className="-mt-1.5 text-[11px] text-text-3">When the hours start, or as soon as every place is taken.</p>}
        </div>

        <div className="rounded-xl bg-surface-2 px-3 py-2.5 text-[12px]" aria-live="polite">
          {!preview ? <span className="text-text-3">Checking who gets it…</span>
            : !preview.published ? <span className="text-warn">The schedule for {format(parseISO(day), "EEE d MMM")} isn&apos;t published yet. Publish that week first.</span>
              : names.length === 0 ? <span className="text-warn">{request ? "Nobody fits: check the shifts and the hours." : "There is nobody in these teams."}</span>
                : <><span className="font-medium">Goes to {names.length} {names.length === 1 ? "person" : "people"}</span><span className="mt-0.5 block text-text-2">{names.join(", ")}</span></>}
        </div>
      </div>
    </Sheet>
  );
}

/** Like Field, for controls that aren't a single input (a <label> would pass clicks to the first button). */
function Labelled({ label, children }: { label: string; children: React.ReactNode }) {
  return <div role="group" aria-label={label} className="grid gap-1.5"><span className="text-[12px] font-medium text-text-2">{label}</span>{children}</div>;
}
function DayButton({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  return (
    <DatePicker value={value} onChange={onChange} align="start" min={todayIn(useApp().workspace.timezone)}>
      <button type="button" className="press flex h-10 items-center gap-2 rounded-xl border border-line bg-surface-2 px-3 text-[13px] hover:border-line-strong"><CalendarDays size={14} className="text-text-3" />{format(parseISO(value), "EEE d MMM yyyy")}</button>
    </DatePicker>
  );
}
function Moment({ value, onChange }: { value: When; onChange: (v: When) => void }) {
  return (
    <div className="grid grid-cols-2 gap-3">
      <DayButton value={value.date} onChange={(date) => onChange({ ...value, date })} />
      <TimeInput ariaLabel="Time" size="md" value={value.time} onChange={(time) => onChange({ ...value, time })} />
    </div>
  );
}
function Chips({ all, options, value, onAll, onPick }: { all: string; options: { id: string; label: string }[]; value: string[]; onAll: () => void; onPick: (id: string) => void }) {
  const chip = (on: boolean) => cn("press h-8 rounded-full px-3 text-[12px] font-medium", on ? "bg-text text-bg" : "bg-surface-2 text-text-2 hover:bg-surface-3 hover:text-text");
  return (
    <div className="flex flex-wrap gap-1.5">
      <button type="button" aria-pressed={value.length === 0} onClick={onAll} className={chip(value.length === 0)}>{all}</button>
      {options.map((o) => <button key={o.id} type="button" aria-pressed={value.includes(o.id)} onClick={() => onPick(o.id)} className={chip(value.includes(o.id))}>{o.label}</button>)}
    </div>
  );
}
