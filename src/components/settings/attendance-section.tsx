"use client";
// Settings → Attendance: the tolerances that decide late, early, long break and missed check-out.
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { useApp } from "../app-context";
import { Button, Card, Field, Input, Switch } from "../ui";
import { supabase } from "@/lib/supabase/client";
import { invalidate } from "@/lib/cache";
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
    </div>
  );
}
