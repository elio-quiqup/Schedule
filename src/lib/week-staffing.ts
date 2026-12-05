// Per-week staffing and coverage overrides.
// Team defaults live in staffing_rules / coverage_rules. A week can override any
// single cell without touching the defaults; everything else falls back.
import type { WorkspaceData } from "./use-workspace-data";
import type { StaffingRule, CoverageRule } from "./types";

export type WeekStaffing = {
  id?: string; workspace_id: string; week_start: string; team_id: string; shift_template_id: string;
  weekday: number; min_people: number | null; max_people: number | null;
};
export type WeekCoverage = {
  workspace_id: string; week_start: string; team_id: string; weekday: number; max_off: number | null;
};
export type WeekOverrides = { staffing: WeekStaffing[]; coverage: WeekCoverage[] };
export const NO_OVERRIDES: WeekOverrides = { staffing: [], coverage: [] };

export type MinMax = { min: number | null; max: number | null };

/** Team default for one shift on one weekday (weekday rule beats "every day"). */
export function defaultStaffing(data: WorkspaceData, team: string, tpl: string, wd: number): MinMax {
  const r = data.staffing.find((x) => x.team_id === team && x.shift_template_id === tpl && x.weekday === wd)
    ?? data.staffing.find((x) => x.team_id === team && x.shift_template_id === tpl && x.weekday === null);
  return { min: r?.min_people ?? null, max: r?.max_people ?? null };
}
export function defaultCoverage(data: WorkspaceData, team: string, wd: number): number | null {
  return data.coverage.find((c) => c.team_id === team && c.weekday === wd)?.max_off ?? null;
}

/**
 * Workspace data with this week's overrides folded in. Override rows become
 * weekday-specific rules, so every consumer (the staffing row on the board,
 * Smart assign) picks them up without knowing about weeks.
 */
export function applyWeekOverrides(data: WorkspaceData, o: WeekOverrides): WorkspaceData {
  if (!o.staffing.length && !o.coverage.length) return data;
  const sKey = (team: string, tpl: string, wd: number | null) => `${team}|${tpl}|${wd}`;
  const overridden = new Set(o.staffing.map((r) => sKey(r.team_id, r.shift_template_id, r.weekday)));
  const staffing: StaffingRule[] = [
    ...data.staffing.filter((r) => r.weekday === null || !overridden.has(sKey(r.team_id, r.shift_template_id, r.weekday))),
    ...o.staffing.map((r) => ({
      id: `week-${r.team_id}-${r.shift_template_id}-${r.weekday}`, team_id: r.team_id, shift_template_id: r.shift_template_id,
      weekday: r.weekday, min_people: r.min_people, max_people: r.max_people,
    })),
  ];
  const cKey = (team: string, wd: number) => `${team}|${wd}`;
  const covOver = new Set(o.coverage.map((c) => cKey(c.team_id, c.weekday)));
  const coverage: CoverageRule[] = [
    ...data.coverage.filter((c) => !covOver.has(cKey(c.team_id, c.weekday))),
    ...o.coverage.map((c) => ({ team_id: c.team_id, weekday: c.weekday, max_off: c.max_off })),
  ];
  return { ...data, staffing, coverage };
}
