"use client";
import { useCallback } from "react";
import { supabase } from "./supabase/client";
import { setCached, useCached } from "./cache";
import type {
  Category, CoverageRule, KeyHolding, LeaveType, OfficeKey, Person, Position, Role, ShiftTemplate, StaffingRule, Tag, Team,
} from "./types";
import type { FixedOffSettings, TeamRule } from "./fixed-off";

export type WorkspaceData = {
  teams: Team[];
  categories: Category[];
  templates: ShiftTemplate[];
  tags: Tag[];
  keys: OfficeKey[];
  holdings: KeyHolding[];
  leaveTypes: LeaveType[];
  /** Everyone on rosters. */
  people: Person[];
  /** Including people kept off rosters: only for the People page. */
  allPeople: Person[];
  roles: Role[];
  positions: Position[];
  staffing: StaffingRule[];
  coverage: CoverageRule[];
  teamShifts: { team_id: string; shift_template_id: string }[];
  /** Per-team cap and allowed day-off weekdays (only teams that have a rule). */
  teamRules: TeamRule[];
  /** Fixed day off rules for the workspace, or null if not set up. */
  fixedOff: FixedOffSettings | null;
  /** Smart assign's own order and switches (readRules), or null for the built-in ones. Only planners can read them. */
  smartRules?: unknown;
};

/** Cache key for a workspace's setup. invalidate(wsKey(id)) after changing teams, people, shifts… */
export const wsKey = (workspaceId: string) => `ws:${workspaceId}`;

/** Loads every setting the workspace's pages need. Everything is data, nothing hardcoded.
 *  Shared between pages through the cache: one request, kept while you move around. */
export function useWorkspaceData(workspaceId: string) {
  const { data, error, reload } = useCached<WorkspaceData>(wsKey(workspaceId), () => loadWorkspace(workspaceId), 60_000);
  const setData = useCallback((v: WorkspaceData | ((old: WorkspaceData | undefined) => WorkspaceData)) => setCached(wsKey(workspaceId), v), [workspaceId]);
  return { data: data ?? null, error, reload, setData };
}

async function loadWorkspace(workspaceId: string): Promise<WorkspaceData> {
  {
    const sb = supabase();
    const [teams, categories, templates, tags, keys, leaveTypes, people, roles, positions] = await Promise.all([
      sb.from("teams").select("*").eq("workspace_id", workspaceId).order("sort"),
      sb.from("shift_categories").select("*").eq("workspace_id", workspaceId).order("sort"),
      sb.from("shift_templates").select("*").eq("workspace_id", workspaceId).order("sort"),
      sb.from("tags").select("*").eq("workspace_id", workspaceId).order("sort"),
      sb.from("office_keys").select("*").eq("workspace_id", workspaceId).order("sort"),
      sb.from("leave_types").select("*").order("sort"),
      sb.from("people").select("*").order("sort"),
      sb.from("roles").select("*").order("level", { ascending: false }),
      sb.from("positions").select("*").order("sort"),
    ]);
    const first = [teams, categories, templates, tags, keys, leaveTypes, people, roles, positions].find((r) => r.error);
    if (first?.error) throw new Error(first.error.message);
    const teamIds = (teams.data ?? []).map((t: { id: string }) => t.id);
    const keyIds = (keys.data ?? []).map((k: { id: string }) => k.id);
    const [staffing, coverage, teamShifts, holdings, teamRules, fixedOff, smartRules] = await Promise.all([
      sb.from("staffing_rules").select("*").in("team_id", teamIds.length ? teamIds : ["00000000-0000-0000-0000-000000000000"]),
      sb.from("coverage_rules").select("*").in("team_id", teamIds.length ? teamIds : ["00000000-0000-0000-0000-000000000000"]),
      sb.from("team_shifts").select("*").in("team_id", teamIds.length ? teamIds : ["00000000-0000-0000-0000-000000000000"]),
      sb.from("key_holdings").select("*").is("until", null).in("key_id", keyIds.length ? keyIds : ["00000000-0000-0000-0000-000000000000"]),
      sb.from("team_rules").select("*").in("team_id", teamIds.length ? teamIds : ["00000000-0000-0000-0000-000000000000"]),
      sb.from("fixed_off_settings").select("*").eq("workspace_id", workspaceId).maybeSingle(),
      sb.from("smart_rules").select("rules").eq("workspace_id", workspaceId).maybeSingle(),
    ]);
    // Never fall back to the built-in rules just because the request failed.
    if (smartRules.error) throw new Error(smartRules.error.message);
    return {
      teams: teams.data ?? [],
      categories: categories.data ?? [],
      templates: templates.data ?? [],
      tags: tags.data ?? [],
      keys: keys.data ?? [],
      holdings: holdings.data ?? [],
      leaveTypes: leaveTypes.data ?? [],
      allPeople: (people.data ?? []).filter((p: Person) => p.workspace_id === workspaceId || p.workspace_id === null),
      people: (people.data ?? []).filter((p: Person) => (p.workspace_id === workspaceId || p.workspace_id === null) && !p.off_rosters),
      roles: roles.data ?? [],
      positions: positions.data ?? [],
      staffing: staffing.data ?? [],
      coverage: coverage.data ?? [],
      teamShifts: teamShifts.data ?? [],
      teamRules: teamRules.data ?? [],
      fixedOff: fixedOff.data ?? null,
      smartRules: smartRules.data?.rules ?? null,
    };
  }
}
