"use client";
// Settings → Attendance: the tolerances that decide late, early, long break and missed check-out.
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { useApp } from "../app-context";
import { Button, Card, Field, Input, Switch } from "../ui";
import { supabase } from "@/lib/supabase/client";
import { invalidate } from "@/lib/cache";
import { useWorkspaceData, wsKey } from "@/lib/use-workspace-data";
import { DEFAULT_ATT_SETTINGS, fmtMins, type AttSettings } from "@/lib/attendance";

export function AttendanceSection() {
  const { workspace } = useApp();
  const [s, setS] = useState<AttSettings | null>(null);
  const [saving, setSaving] = useState(false);
  useEffect(() => {
    supabase().from("attendance_settings").select("*").eq("workspace_id", workspace.id).maybeSingle()
      .then(({ data }: { data: AttSettings | null }) => setS(data ?? DEFAULT_ATT_SETTINGS(workspace.id)));
  }, [workspace.id]);
  if (!s) return null;

  const set = (p: Partial<AttSettings>) => setS({ ...s, ...p });
  const num = (k: keyof AttSettings, label: string, hint: string) => (
    <Field label={label} hint={hint}>
      <Input type="number" min={0} value={s[k] as number} onChange={(e) => set({ [k]: Math.max(0, Number(e.target.value) || 0) } as Partial<AttSettings>)} />
    </Field>
  );
  async function save() {
    setSaving(true);
    const { error } = await supabase().from("attendance_settings").upsert(s);
    setSaving(false);
    if (error) toast.error("Couldn't save", { description: error.message });
    else { invalidate("att:settings:", { broadcast: true }); toast.success("Attendance rules saved"); }
  }

  return (
    <div className="grid grid-cols-[minmax(0,1fr)] gap-5">
      <Card title="Checking in" description="Agents check in and out on Home. Each check-in is matched to their shift on the published schedule, which also says whether they're onsite or remote.">
        <div className="grid grid-cols-[minmax(0,1fr)] gap-5">
          <div className="grid grid-cols-2 gap-4">
            {num("clock_in_early_min", "Earliest check-in", `Minutes before the shift starts. Now: ${fmtMins(s.clock_in_early_min)} before`)}
            {num("late_grace_min", "Late after", `Minutes after the start that still count as on time. Now: ${s.late_grace_min}m`)}
          </div>
          <label className="flex items-center justify-between gap-4 rounded-xl bg-surface-2 px-4 py-3">
            <span>
              <span className="block text-[13px] font-medium">Allow checking in without a shift</span>
              <span className="block text-[12px] text-text-3">If on, the day is flagged &ldquo;Not on schedule&rdquo; for a lead to review. If off, the Check in button is disabled.</span>
            </span>
            <Switch checked={s.allow_unscheduled} onChange={(v) => set({ allow_unscheduled: v })} label="Allow checking in without a shift" />
          </label>
        </div>
      </Card>
      <Card title="Breaks and leaving" description="Break allowance comes from each shift (Settings → Shifts).">
        <div className="grid grid-cols-3 gap-4">
          {num("break_grace_min", "Long break after", "Minutes over the shift's break allowance")}
          {num("early_leave_grace_min", "Left early after", "Minutes before the shift ends")}
          {num("missed_out_after_min", "Missed check-out after", `Minutes after the shift ends. Now: ${fmtMins(s.missed_out_after_min)}`)}
        </div>
      </Card>
      <Card title="Corrections" description="When someone forgets to check in or out, they open the day in Team status → My attendance and send the right times; a lead approves it.">
        <div className="grid gap-4">
          <div className="grid grid-cols-3 gap-4">
            {num("correction_window_days", "Can fix the last", `Days back an agent can ask for. Now: ${s.correction_window_days} days`)}
            {num("undo_checkout_min", "Undo check-out for", "Minutes after checking out. 0 turns it off")}
          </div>
          <p className="rounded-xl bg-surface-2 px-4 py-3 text-[12px] text-text-3">
            Two role permissions change this per role, in Settings → Roles and positions: <span className="text-text-2">Attendance optional</span> (doesn&rsquo;t have to check in, never flagged)
            and <span className="text-text-2">Fix own attendance</span> (changes their own times without approval). Leads and managers start with both.
          </p>
        </div>
      </Card>
      <div><Button variant="primary" loading={saving} onClick={save}>Save attendance rules</Button></div>
      <LeftWarningCard />
      <BreakLimitCard />
    </div>
  );
}

/** Per team: warn before a break, a meeting or a task when few teammates would be left. */
function LeftWarningCard() {
  const { workspace } = useApp();
  const { data } = useWorkspaceData(workspace.id);
  const [edits, setEdits] = useState<Record<string, number | null>>({});
  const [saving, setSaving] = useState(false);
  if (!data) return null;
  const teams = data.teams.filter((t) => !t.archived);
  const saved = (id: string) => data.teamRules.find((r) => r.team_id === id)?.warn_left ?? null;
  const value = (id: string) => (id in edits ? edits[id] : saved(id));
  const dirty = teams.filter((t) => value(t.id) !== saved(t.id));

  async function save() {
    setSaving(true);
    // Only this column: the team's fixed day off rules stay as they are.
    const { error } = await supabase().from("team_rules").upsert(dirty.map((t) => ({ team_id: t.id, warn_left: value(t.id) })));
    setSaving(false);
    if (error) { toast.error("Couldn't save", { description: error.message }); return; }
    invalidate(wsKey(workspace.id), { broadcast: true });
    toast.success("Warnings saved");
  }

  return (
    <Card title="Before a break or a task" description="Warns an agent who is about to go off chats and calls when few teammates would be left. They can wait, or go anyway; going anyway shows in the history.">
      <div className="grid grid-cols-[minmax(0,1fr)] gap-3">
        {teams.map((t) => {
          const v = value(t.id);
          return (
            <div key={t.id} className="flex min-h-[58px] flex-wrap items-center gap-x-4 gap-y-2 rounded-xl border border-line px-4 py-2">
              <span className="flex w-32 items-center gap-2 text-[13px] font-medium"><span className="size-2 rounded-full" style={{ background: t.color }} />{t.name}</span>
              {v === null ? <span className="flex-1 text-[12px] text-text-3">No warning</span> : (
                <span className="flex flex-1 flex-wrap items-center gap-2 text-[13px] text-text-2">
                  Warn when
                  <span className="w-16">
                    <Input type="number" min={0} max={50} value={v} aria-label={`Teammates left in ${t.name}`}
                      onChange={(e) => setEdits({ ...edits, [t.id]: Math.min(50, Math.max(0, Math.floor(Number(e.target.value)) || 0)) })} />
                  </span>
                  {v === 0 ? "would be left (nobody)" : "or fewer would be left"}
                </span>
              )}
              <Switch checked={v !== null} onChange={(on) => setEdits({ ...edits, [t.id]: on ? saved(t.id) ?? 2 : null })} label={`Warn in ${t.name}`} />
            </div>
          );
        })}
        <p className="text-[12px] text-text-3">
          Left means checked in, not on a break, in a meeting or on a task that takes them offline. If Maqsam or Freshchat shows someone away or offline everywhere, they don&rsquo;t count either.
        </p>
        <div><Button variant="primary" loading={saving} disabled={dirty.length === 0} onClick={save}>Save warnings</Button></div>
      </div>
    </Card>
  );
}

/** Per team: how many people can be on a booked break at the same time. */
function BreakLimitCard() {
  const { workspace } = useApp();
  const { data } = useWorkspaceData(workspace.id);
  const [edits, setEdits] = useState<Record<string, number>>({});
  const [saving, setSaving] = useState(false);
  if (!data) return null;
  const teams = data.teams.filter((t) => !t.archived);
  const saved = (id: string) => data.teamRules.find((r) => r.team_id === id)?.max_breaks ?? 2;
  const value = (id: string) => edits[id] ?? saved(id);
  const dirty = teams.filter((t) => value(t.id) !== saved(t.id));

  async function save() {
    setSaving(true);
    // Only this column: the team's other rules stay as they are.
    const { error } = await supabase().from("team_rules").upsert(dirty.map((t) => ({ team_id: t.id, max_breaks: value(t.id) })));
    setSaving(false);
    if (error) { toast.error("Couldn't save", { description: error.message }); return; }
    invalidate(wsKey(workspace.id), { broadcast: true });
    invalidate("breaks:", { broadcast: true });
    toast.success("Break limits saved");
  }

  return (
    <Card title="Booked breaks" description="People can book their 30 or 60 minute break for today or tomorrow, so the team sees when they're away. Short breaks need no booking.">
      <div className="grid grid-cols-[minmax(0,1fr)] gap-3">
        {teams.map((t) => (
          <div key={t.id} className="flex min-h-[58px] flex-wrap items-center gap-x-4 gap-y-2 rounded-xl border border-line px-4 py-2 text-[13px] text-text-2">
            <span className="flex w-32 items-center gap-2 font-medium text-text"><span className="size-2 rounded-full" style={{ background: t.color }} />{t.name}</span>
            At most
            <span className="w-16">
              <Input type="number" min={1} max={50} value={value(t.id)} aria-label={`People in ${t.name} on a booked break at once`}
                onChange={(e) => setEdits({ ...edits, [t.id]: Math.min(50, Math.max(1, Math.floor(Number(e.target.value)) || 1)) })} />
            </span>
            {value(t.id) === 1 ? "person" : "people"} on a booked break at once
          </div>
        ))}
        <p className="text-[12px] text-text-3">After that the time shows as full. A lead can still add someone. The times each shift allows are in Settings → Shifts and categories.</p>
        <div><Button variant="primary" loading={saving} disabled={dirty.length === 0} onClick={save}>Save limits</Button></div>
      </div>
    </Card>
  );
}
