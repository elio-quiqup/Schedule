"use client";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { format, parseISO } from "date-fns";
import { useApp } from "../app-context";
import { Button, Card, Field, Input, Switch } from "../ui";
import { supabase } from "@/lib/supabase/client";
import { invalidate } from "@/lib/cache";
import { useWorkspaceData, wsKey } from "@/lib/use-workspace-data";
import { DEFAULT_FIXED_OFF, currentFixedOffMonth, fixedOffWindow, type FixedOffSettings, type TeamRule } from "@/lib/fixed-off";
import { WEEKDAY_NAMES, WEEKDAY_SHORT, WEEK_ORDER } from "@/lib/preferences";
import { cn } from "@/lib/cn";

/** Settings → Preferences: the fixed day off rules, and per-team cap + day-off choices. */
export function FixedOffSettingsCard() {
  const { workspace } = useApp();
  const { data } = useWorkspaceData(workspace.id);
  const [s, setS] = useState<FixedOffSettings | null>(null);
  const [rules, setRules] = useState<Record<string, TeamRule>>({});
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!data) return;
    setS(data.fixedOff ?? DEFAULT_FIXED_OFF(workspace.id));
    setRules(Object.fromEntries(data.teams.map((t) => [t.id, data.teamRules.find((r) => r.team_id === t.id) ?? { team_id: t.id, fixed_off_cap: null, dayoff_weekdays: null }])));
  }, [data, workspace.id]);
  if (!s || !data) return null;

  const set = (p: Partial<FixedOffSettings>) => setS({ ...s, ...p });
  const num = (k: keyof FixedOffSettings, label: string, hint: string, min = 0) => (
    <Field label={label} hint={hint}>
      <Input type="number" min={min} value={s[k] as number} onChange={(e) => set({ [k]: Math.max(min, Number(e.target.value)) } as Partial<FixedOffSettings>)} />
    </Field>
  );
  const setRule = (team: string, p: Partial<TeamRule>) => setRules((r) => ({ ...r, [team]: { ...r[team], ...p } }));
  const example = currentFixedOffMonth(s);
  const win = fixedOffWindow(example, s);

  async function save() {
    setSaving(true);
    const sb = supabase();
    const a = await sb.from("fixed_off_settings").upsert(s!);
    const b = await sb.from("team_rules").upsert(Object.values(rules).map((r) => ({
      team_id: r.team_id,
      fixed_off_cap: r.fixed_off_cap,
      dayoff_weekdays: r.dayoff_weekdays?.length ? r.dayoff_weekdays : null,
    })));
    setSaving(false);
    const err = a.error ?? b.error;
    if (err) { toast.error("Couldn't save", { description: err.message }); return; }
    invalidate(wsKey(workspace.id));
    toast.success("Fixed day off rules saved");
  }

  return (
    <>
      <Card title="Fixed day off" description="One extra day off a month on a set weekday. Agents choose which week in Schedule → Fixed day off.">
        <div className="grid grid-cols-[minmax(0,1fr)] gap-5">
          <label className="flex items-center justify-between gap-4 rounded-xl bg-surface-2 px-4 py-3">
            <span>
              <span className="block text-[13px] font-medium">Fixed day off</span>
              <span className="block text-[11px] text-text-3">Turn off to hide the tab for agents and stop new picks.</span>
            </span>
            <Switch checked={s.enabled} onChange={(v) => set({ enabled: v })} label="Fixed day off" />
          </label>
          <Field label="Weekday" hint="The day of the week every fixed day off falls on">
            <div className="flex flex-wrap gap-1">
              {WEEK_ORDER.map((d) => (
                <button key={d} onClick={() => set({ weekday: d })} className={cn("press h-8 rounded-full px-3 text-[12px]", s.weekday === d ? "bg-text text-bg" : "bg-surface-2 text-text-2 hover:bg-surface-3")}>{WEEKDAY_SHORT[d]}</button>
              ))}
            </div>
          </Field>
          <div className="grid gap-4 md:grid-cols-3">
            {num("days_per_month", "Days per month", "Extra days off each person gets a month")}
            {num("default_cap", "People per day (default)", "For teams without their own number below")}
            {num("no_repeat_months", "No repeat for", "Months someone can't take the same week of the month again. 0 turns it off.")}
          </div>
          <div className="grid gap-4 md:grid-cols-2">
            {num("opens_days_before", "Opens", "Days before the month starts")}
            {num("closes_days_before", "Closes", "Days before the month starts (end of that day)")}
          </div>
          <p className="rounded-xl bg-surface-2 px-4 py-3 text-[12px] text-text-2">
            For {format(parseISO(example), "MMMM yyyy")}: opens {format(win.opens, "EEE d MMM")}, last day to pick {format(win.lastDay, "EEE d MMM")}. After that, team leads place anyone left.
          </p>
        </div>
      </Card>

      <Card title="Team rules" description="Per team: how many people can take the same fixed day off, and which days they can choose as their regular day off.">
        <div className="grid gap-3">
          {data.teams.filter((t) => !t.archived).map((t) => {
            const r = rules[t.id];
            const days = r?.dayoff_weekdays ?? [];
            return (
              <div key={t.id} className="grid items-center gap-3 rounded-xl border border-line px-4 py-3 md:grid-cols-[140px_170px_1fr]">
                <div className="flex items-center gap-2 text-[13px] font-medium"><span className="size-2 rounded-full" style={{ background: t.color }} />{t.name}</div>
                <Field label="People per fixed day">
                  <Input
                    type="number" min={0} placeholder={`Default (${s.default_cap})`}
                    value={r?.fixed_off_cap ?? ""}
                    onChange={(e) => setRule(t.id, { fixed_off_cap: e.target.value === "" ? null : Math.max(0, Number(e.target.value)) })}
                  />
                </Field>
                <Field label={days.length ? "Regular day off: only these days" : "Regular day off: any day"}>
                  <div className="flex flex-wrap gap-1">
                    {WEEK_ORDER.map((d) => {
                      const on = days.includes(d);
                      return (
                        <button
                          key={d}
                          aria-pressed={on}
                          title={WEEKDAY_NAMES[d]}
                          onClick={() => setRule(t.id, { dayoff_weekdays: on ? days.filter((x) => x !== d) : [...days, d].sort() })}
                          className={cn("press h-8 rounded-full px-3 text-[12px]", on ? "bg-text text-bg" : "bg-surface-2 text-text-2 hover:bg-surface-3")}
                        >
                          {WEEKDAY_SHORT[d]}
                        </button>
                      );
                    })}
                  </div>
                </Field>
              </div>
            );
          })}
          <p className="text-[11px] text-text-3">No days selected means the team can pick any day. Changing this doesn&apos;t touch preferences already submitted.</p>
        </div>
      </Card>
      <div><Button variant="primary" loading={saving} onClick={save}>Save fixed day off rules</Button></div>
    </>
  );
}
