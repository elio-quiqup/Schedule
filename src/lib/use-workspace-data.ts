"use client";
import { useCallback, useEffect, useState } from "react";
import { supabase } from "./supabase/client";
import type {
  Category, CoverageRule, KeyHolding, LeaveType, OfficeKey, Person, Position, Role, ShiftTemplate, StaffingRule, Tag, Team,
} from "./types";

export type WorkspaceData = {
  teams: Team[];
  categories: Category[];
  templates: ShiftTemplate[];
  tags: Tag[];
  keys: OfficeKey[];
  holdings: KeyHolding[];
  leaveTypes: LeaveType[];
  people: Person[];
  roles: Role[];
  positions: Position[];
  staffing: StaffingRule[];
  coverage: CoverageRule[];
  teamShifts: { team_id: string; shift_template_id: string }[];
};

/** Loads every setting the workspace's pages need. Everything is data, nothing hardcoded. */
export function useWorkspaceData(workspaceId: string) {
  const [data, setData] = useState<WorkspaceData | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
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
    if (first?.error) { setError(first.error.message); return; }
    const teamIds = (teams.data ?? []).map((t: { id: string }) => t.id);
    const keyIds = (keys.data ?? []).map((k: { id: string }) => k.id);
    const [staffing, coverage, teamShifts, holdings] = await Promise.all([
      sb.from("staffing_rules").select("*").in("team_id", teamIds.length ? teamIds : ["00000000-0000-0000-0000-000000000000"]),
      sb.from("coverage_rules").select("*").in("team_id", teamIds.length ? teamIds : ["00000000-0000-0000-0000-000000000000"]),
      sb.from("team_shifts").select("*").in("team_id", teamIds.length ? teamIds : ["00000000-0000-0000-0000-000000000000"]),
      sb.from("key_holdings").select("*").is("until", null).in("key_id", keyIds.length ? keyIds : ["00000000-0000-0000-0000-000000000000"]),
    ]);
    setError(null);
    setData({
      teams: teams.data ?? [],
      categories: categories.data ?? [],
      templates: templates.data ?? [],
      tags: tags.data ?? [],
      keys: keys.data ?? [],
      holdings: holdings.data ?? [],
      leaveTypes: leaveTypes.data ?? [],
      people: (people.data ?? []).filter((p: Person) => p.workspace_id === workspaceId || p.workspace_id === null),
      roles: roles.data ?? [],
      positions: positions.data ?? [],
      staffing: staffing.data ?? [],
      coverage: coverage.data ?? [],
      teamShifts: teamShifts.data ?? [],
    });
  }, [workspaceId]);

  useEffect(() => { load(); }, [load]);
  return { data, error, reload: load, setData };
}
