"use client";
// Staffing & coverage for one week. Starts from the team defaults (Settings → Staffing);
// any number changed here applies to this week only. Smart assign and the staffing
// row on the board use the week's numbers.
import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { format, parseISO } from "date-fns";
import { toast } from "sonner";
import { RotateCcw, Settings2 } from "lucide-react";
import { Button, Sheet } from "../ui";
import { Select } from "../pickers";
import { useApp } from "../app-context";
import { supabase } from "@/lib/supabase/client";
import { cn } from "@/lib/cn";
import { can, type Assignment, type ShiftTemplate } from "@/lib/types";
import type { WorkspaceData } from "@/lib/use-workspace-data";
import { allowedTemplates } from "@/lib/preferences";
import { defaultCoverage, defaultStaffing, type MinMax, type WeekOverrides } from "@/lib/week-staffing";
import { weekLoad } from "@/lib/week-load";
import { offChatTasks, type HourShift } from "@/lib/hour-coverage";
import { cellShift, minFreeOn, mixShifts, peopleNeeded, teamHours, templateShift } from "@/lib/cover-hours";
import { useTaskTemplates } from "@/lib/tasks-data";
import { LoadRows, LoadWarnings } from "../staffing-load";
import { HourRows } from "../hour-rows";
import { breakMinute, useBreakBookings } from "@/lib/breaks";
import { alpha, cellKey } from "./logic";

const WD_OF_INDEX = (i: number) => (i + 1) % 7; // board columns are Mon..Sun; weekday 0 = Sunday
const sKey = (team: string, tpl: string, wd: number) => `${team}|${tpl}|${wd}`;
const cKey = (team: string, wd: number) => `${team}|${wd}`;
const num = (s: string): number | null => (s.trim() === "" ? null : Math.max(0, Math.floor(Number(s))));

export function StaffingDialog({
  open, onOpenChange, weekStart, days, data, overrides, initialTeam, onSaved, cells, fixedOff, daysOffPerPerson,
}: {
  open: boolean; onOpenChange: (v: boolean) => void; weekStart: string; days: string[];
  data: WorkspaceData; overrides: WeekOverrides; initialTeam: string; onSaved: () => void;
  cells: Map<string, Assignment>; fixedOff: Set<string>; daysOffPerPerson: number;
}) {
  const { me, workspace } = useApp();
  const teams = data.teams.filter((t) => !t.archived);
  const [team, setTeam] = useState(initialTeam !== "all" && teams.some((t) => t.id === initialTeam) ? initialTeam : teams[0]?.id ?? "");
  // Drafts for every team, so switching teams keeps unsaved edits.
  const [staff, setStaff] = useState<Map<string, MinMax>>(new Map());
  const [cov, setCov] = useState<Map<string, number | null>>(new Map());
  const [saving, setSaving] = useState(false);

  // Week values in effect when the dialog opened: override if any, else default.
  const saved = useMemo(() => {
    const s = new Map<string, MinMax>();
    for (const o of overrides.staffing) s.set(sKey(o.team_id, o.shift_template_id, o.weekday), { min: o.min_people, max: o.max_people });
    const c = new Map<string, number | null>();
    for (const o of overrides.coverage) c.set(cKey(o.team_id, o.weekday), o.max_off);
    return { s, c };
  }, [overrides]);

  useEffect(() => {
    if (!open) return;
    setStaff(new Map()); setCov(new Map());
    if (initialTeam !== "all" && teams.some((t) => t.id === initialTeam)) setTeam(initialTeam);
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps

  const tpls = allowedTemplates({ team_id: team }, data);
  const { data: bookings } = useBreakBookings(workspace.id, days[0], days[6]);
  /** Breaks booked by this team's people on one shift and day, one list per person. */
  const bookedOn = (t: ShiftTemplate, d: string) => {
    const by = new Map<string, { start: number; minutes: number }[]>();
    for (const b of bookings ?? []) {
      if (b.date !== d || cells.get(cellKey(b.person_id, d))?.shift_template_id !== t.id || !crew.some((p) => p.id === b.person_id)) continue;
      by.set(b.person_id, [...(by.get(b.person_id) ?? []), { start: breakMinute(b, workspace.timezone, t.segments[0].start), minutes: b.minutes }]);
    }
    return [...by.values()];
  };
  const getS = (tpl: string, wd: number): MinMax => staff.get(sKey(team, tpl, wd)) ?? saved.s.get(sKey(team, tpl, wd)) ?? defaultStaffing(data, team, tpl, wd);
  const getC = (wd: number): number | null => {
    const k = cKey(team, wd);
    return cov.has(k) ? cov.get(k)! : saved.c.has(k) ? saved.c.get(k)! : defaultCoverage(data, team, wd);
  };
  // The numbers added up, with the edits on screen, against who is there this week.
  const crew = data.people.filter((p) => p.active && p.workspace_id === workspace.id && p.team_id === team);
  const isAway = (pid: string, d: string) => { const k = cells.get(cellKey(pid, d))?.kind; return !!k && k !== "shift" && k !== "off"; };
  // A team that keeps people free every hour: what a day needs follows from its hours, and the hours show the real schedule.
  const { data: tasks } = useTaskTemplates(workspace.id);
  const minFree = data.teamRules.find((r) => r.team_id === team)?.min_free ?? null;
  const byId = new Map(data.templates.map((t) => [t.id, t]));
  const onDay = (d: string): HourShift[] => crew.flatMap((p) => {
    const s = cellShift(cells.get(cellKey(p.id, d)), byId);
    if (!s) return [];
    const mine = (bookings ?? []).filter((b) => b.date === d && b.person_id === p.id);
    return [{ ...s, booked: [mine.map((b) => ({ start: breakMinute(b, workspace.timezone, s.segments[0].start), minutes: b.minutes }))] }];
  });
  const load = weekLoad({
    headcount: crew.length,
    needed: days.map((d, i) => minFree == null || !open
      ? tpls.reduce((s, t) => s + (getS(t.id, WD_OF_INDEX(i)).min ?? 0), 0)
      : peopleNeeded({ shifts: mixShifts(tpls, (id) => getS(id, WD_OF_INDEX(i))), tasks: offChatTasks(tasks ?? [], team, WD_OF_INDEX(i), d).timed, hours: teamHours(tpls), minFree: minFreeOn(data.teamRules, team, WD_OF_INDEX(i))! }, crew.length)),
    away: days.map((d) => crew.filter((p) => isAway(p.id, d)).length),
    maxOff: days.map((_, i) => getC(WD_OF_INDEX(i))),
    daysOff: crew.reduce((s, p) => s + Math.min(
      daysOffPerPerson + (days.some((d) => fixedOff.has(cellKey(p.id, d))) ? 1 : 0),
      days.filter((d) => !isAway(p.id, d)).length,
    ), 0),
  });
  const sameMM = (a: MinMax, b: MinMax) => a.min === b.min && a.max === b.max;

  const setS = (tpl: string, wd: number, patch: Partial<MinMax>) =>
    setStaff((m) => new Map(m).set(sKey(team, tpl, wd), { ...getS(tpl, wd), ...patch }));
  const setC = (wd: number, v: number | null) => setCov((m) => new Map(m).set(cKey(team, wd), v));

  // What the week will look like after saving, across all teams.
  const allS = new Map(saved.s); staff.forEach((v, k) => allS.set(k, v));
  const allC = new Map(saved.c); cov.forEach((v, k) => allC.set(k, v));
  const isCustomS = (k: string, v: MinMax) => { const [t, tpl, wd] = k.split("|"); return !sameMM(v, defaultStaffing(data, t, tpl, +wd)); };
  const isCustomC = (k: string, v: number | null) => { const [t, wd] = k.split("|"); return v !== defaultCoverage(data, t, +wd); };
  const customCount = [...allS].filter(([k, v]) => isCustomS(k, v)).length + [...allC].filter(([k, v]) => isCustomC(k, v)).length;
  const teamCustom = (t: string) => [...allS].some(([k, v]) => k.startsWith(t + "|") && isCustomS(k, v)) || [...allC].some(([k, v]) => k.startsWith(t + "|") && isCustomC(k, v));
  const dirty = staff.size > 0 || cov.size > 0;
  const minOverMax = [...staff.values()].some((v) => v.min != null && v.max != null && v.min > v.max);

  async function save() {
    if (minOverMax) { toast.error("A minimum is higher than its maximum"); return; }
    setSaving(true);
    const sb = supabase();
    const now = new Date().toISOString();
    const upS: object[] = [], delS: { team: string; tpl: string; wd: number }[] = [];
    staff.forEach((v, k) => {
      const [t, tpl, wd] = k.split("|");
      // Back to the default = no override needed; otherwise store the week's value.
      if (isCustomS(k, v)) upS.push({ workspace_id: workspace.id, week_start: weekStart, team_id: t, shift_template_id: tpl, weekday: +wd, min_people: v.min, max_people: v.max, updated_by: me.id, updated_at: now });
      else if (saved.s.has(k)) delS.push({ team: t, tpl, wd: +wd });
    });
    const upC: object[] = [], delC: { team: string; wd: number }[] = [];
    cov.forEach((v, k) => {
      const [t, wd] = k.split("|");
      if (isCustomC(k, v)) upC.push({ workspace_id: workspace.id, week_start: weekStart, team_id: t, weekday: +wd, max_off: v, updated_by: me.id, updated_at: now });
      else if (saved.c.has(k)) delC.push({ team: t, wd: +wd });
    });
    const results = await Promise.all([
      upS.length ? sb.from("week_staffing").upsert(upS, { onConflict: "week_start,team_id,shift_template_id,weekday" }) : null,
      upC.length ? sb.from("week_coverage").upsert(upC, { onConflict: "week_start,team_id,weekday" }) : null,
      ...delS.map((d) => sb.from("week_staffing").delete().eq("week_start", weekStart).eq("team_id", d.team).eq("shift_template_id", d.tpl).eq("weekday", d.wd)),
      ...delC.map((d) => sb.from("week_coverage").delete().eq("week_start", weekStart).eq("team_id", d.team).eq("weekday", d.wd)),
    ]);
    setSaving(false);
    const err = results.find((r) => r?.error)?.error;
    if (err) { toast.error("Couldn't save this week's staffing", { description: err.message }); return; }
    toast.success(customCount ? "This week's staffing saved" : "This week uses the team defaults", {
      description: customCount ? "Team defaults are unchanged. Smart assign will use these numbers." : undefined,
    });
    onSaved();
    onOpenChange(false);
  }

  async function resetWeek(scope: "team" | "week") {
    setSaving(true);
    const sb = supabase();
    let a = sb.from("week_staffing").delete().eq("workspace_id", workspace.id).eq("week_start", weekStart);
    let b = sb.from("week_coverage").delete().eq("workspace_id", workspace.id).eq("week_start", weekStart);
    if (scope === "team") { a = a.eq("team_id", team); b = b.eq("team_id", team); }
    const [ra, rb] = await Promise.all([a, b]);
    setSaving(false);
    if (ra.error || rb.error) { toast.error("Couldn't reset", { description: (ra.error ?? rb.error)?.message }); return; }
    setStaff((m) => new Map([...m].filter(([k]) => scope === "team" ? !k.startsWith(team + "|") : false)));
    setCov((m) => new Map([...m].filter(([k]) => scope === "team" ? !k.startsWith(team + "|") : false)));
    toast.success(scope === "team" ? `${teams.find((t) => t.id === team)?.name} is back to its defaults for this week` : "This week is back to the team defaults");
    onSaved();
  }

  const cellCls = (custom: boolean) => cn(
    "h-7 w-full min-w-0 rounded-md border bg-surface-2 text-center text-[12px] tabular-nums outline-none placeholder:text-text-3 focus:border-accent/60",
    custom ? "border-accent/50 bg-accent/10 text-accent" : "border-line",
  );
  const resetCellBtn = (onClick: () => void, title: string) => (
    <button type="button" onClick={onClick} title={title} aria-label={title} className="press absolute -right-1 -top-1 grid size-4 place-items-center rounded-full bg-accent text-accent-ink opacity-0 transition-opacity group-hover:opacity-100">
      <RotateCcw size={9} />
    </button>
  );

  return (
    <Sheet
      open={open}
      onOpenChange={onOpenChange}
      width={880}
      title={`Staffing and coverage · ${format(parseISO(days[0]), "d MMM")} – ${format(parseISO(days[6]), "d MMM")}`}
      subtitle="Starts from the team defaults. Changes here apply to this week only. Smart assign and the staffing row use them."
      footer={<>
        {customCount > 0 ? (
          <span className="flex items-center gap-1.5 text-[12px] text-accent"><span className="size-1.5 rounded-full bg-accent" /> {customCount} custom value{customCount === 1 ? "" : "s"} this week</span>
        ) : (
          <span className="text-[12px] text-text-3">Using team defaults</span>
        )}
        <div className="ml-auto flex items-center gap-2">
          <Button variant="ghost" onClick={() => onOpenChange(false)}>Cancel</Button>
          <Button variant="primary" loading={saving} disabled={!dirty} onClick={save}>Save for this week</Button>
        </div>
      </>}
    >
      <div className="flex flex-wrap items-center gap-2">
        <Select
          size="sm" ariaLabel="Team" className="w-44" value={team} onChange={setTeam}
          options={teams.map((t) => ({ value: t.id, label: teamCustom(t.id) ? `${t.name} · custom` : t.name, color: t.color }))}
        />
        {teamCustom(team) && (
          <span className="rounded-md bg-accent/12 px-1.5 py-0.5 text-[11px] font-medium text-accent">Custom this week</span>
        )}
        <div className="ml-auto flex items-center gap-1.5">
          {saved.s.size + saved.c.size > 0 && <>
            <Button size="sm" variant="ghost" disabled={saving} onClick={() => resetWeek("team")}><RotateCcw size={13} /> Reset team</Button>
            <Button size="sm" variant="secondary" disabled={saving} onClick={() => resetWeek("week")}><RotateCcw size={13} /> Reset week to defaults</Button>
          </>}
          {can(me, "settings.manage") && (
            <Link href="/settings?tab=staffing"><Button size="sm" variant="ghost"><Settings2 size={13} /> Edit defaults</Button></Link>
          )}
        </div>
      </div>

      <LoadWarnings load={load} />

      <div className="mt-4 overflow-x-auto">
        <table className="w-full min-w-[760px] border-separate border-spacing-1 text-[12px]">
          <thead>
            <tr className="text-text-3">
              <th className="w-36 text-left font-medium">Shift <span className="font-normal">· min / max</span></th>
              {days.map((d) => <th key={d} className="font-medium">{format(parseISO(d), "EEE d")}</th>)}
            </tr>
          </thead>
          <tbody>
            <LoadRows load={load} />
            {tpls.map((t) => (
              <tr key={t.id}>
                <td>
                  <span className="inline-block rounded-md px-1.5 py-1 text-[11px] font-medium" style={{ background: alpha(t.color, 0.2), color: t.color }}>{t.code ?? t.name}</span>
                </td>
                {days.map((d, i) => {
                  const wd = WD_OF_INDEX(i);
                  const v = getS(t.id, wd), def = defaultStaffing(data, team, t.id, wd);
                  const custom = !sameMM(v, def);
                  const bad = v.min != null && v.max != null && v.min > v.max;
                  return (
                    <td key={d} className="align-top">
                      <div className="group relative grid grid-cols-2 gap-1" title={`Default: ${def.min ?? "–"} / ${def.max ?? "–"}`}>
                        <input inputMode="numeric" aria-label={`${t.code ?? t.name} ${format(parseISO(d), "EEE")} min`} placeholder="–" value={v.min ?? ""} onChange={(e) => setS(t.id, wd, { min: num(e.target.value.replace(/\D/g, "")) })} className={cn(cellCls(custom), bad && "border-bad/60 text-bad")} />
                        <input inputMode="numeric" aria-label={`${t.code ?? t.name} ${format(parseISO(d), "EEE")} max`} placeholder="–" value={v.max ?? ""} onChange={(e) => setS(t.id, wd, { max: num(e.target.value.replace(/\D/g, "")) })} className={cn(cellCls(custom), bad && "border-bad/60 text-bad")} />
                        {custom && resetCellBtn(() => setS(t.id, wd, def), `Back to default (${def.min ?? "–"} / ${def.max ?? "–"})`)}
                      </div>
                    </td>
                  );
                })}
              </tr>
            ))}
            <tr><td colSpan={8} className="pt-3 text-[11px] font-medium text-text-3">Coverage</td></tr>
            <tr>
              <td className="text-text-2">Max off</td>
              {days.map((d, i) => {
                const wd = WD_OF_INDEX(i);
                const v = getC(wd), def = defaultCoverage(data, team, wd);
                const custom = v !== def;
                return (
                  <td key={d}>
                    <div className="group relative" title={`Default: ${def ?? "no limit"}`}>
                      <input inputMode="numeric" aria-label={`Max off ${format(parseISO(d), "EEE")}`} placeholder="–" value={v ?? ""} onChange={(e) => setC(wd, num(e.target.value.replace(/\D/g, "")))} className={cellCls(custom)} />
                      {custom && resetCellBtn(() => setC(wd, def), `Back to default (${def ?? "no limit"})`)}
                    </div>
                  </td>
                );
              })}
            </tr>
            <HourRows
              team={team}
              limit={data.teamRules.find((r) => r.team_id === team)?.warn_left}
              minFree={minFree} weekendFree={minFreeOn(data.teamRules, team, 6)}
              days={days.map((d, i) => ({ weekday: WD_OF_INDEX(i), date: d, shifts: minFree != null ? onDay(d)
                : tpls.map((t) => ({ ...templateShift(t, getS(t.id, WD_OF_INDEX(i)).min ?? 0), booked: bookedOn(t, d) })) }))}
            />
          </tbody>
        </table>
      </div>
      <p className="mt-3 text-[12px] text-text-3">
        Highlighted numbers differ from the team default for this week. Hover a highlighted cell to put it back. Blank means no limit.
      </p>
    </Sheet>
  );
}
