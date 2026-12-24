// Why Smart assign filled a cell, as saved in the database (smart_reasons). Planners only.
import type { Assignment } from "./types";
import type { SmartRule, Why } from "./preferences";
import { supabase } from "./supabase/client";

export type SavedWhy = Why & { kind: string; shift_template_id: string | null };
type Row = { person_id: string; date: string; kind: string; shift_template_id: string | null; rule: string; lines: string[]; over_limit: boolean };

/** A reason holds only while the cell still has what Smart assign put there. */
export const stillHolds = (why: SavedWhy, a: Assignment | undefined) =>
  !!a && a.kind === why.kind && (a.shift_template_id ?? null) === why.shift_template_id && !a.segments?.length && !a.partial_leave;

/** A week's reasons, keyed like the schedule's cells. Empty when they can't be read: the schedule works without them. */
export async function loadReasons(ws: string, from: string, to: string): Promise<Map<string, SavedWhy>> {
  const { data } = await supabase().from("smart_reasons").select("person_id, date, kind, shift_template_id, rule, lines, over_limit")
    .eq("workspace_id", ws).gte("date", from).lte("date", to);
  return new Map(((data ?? []) as Row[]).map((r) => [`${r.person_id}|${r.date}`,
    { rule: r.rule as SmartRule, lines: r.lines, over: r.over_limit, kind: r.kind, shift_template_id: r.shift_template_id }]));
}

export async function saveReasons(ws: string, changes: { after: Assignment; why: Why }[]): Promise<string | null> {
  const created_at = new Date().toISOString();
  const { error } = await supabase().from("smart_reasons").upsert(changes.map(({ after: a, why }) => ({
    workspace_id: ws, person_id: a.person_id, date: a.date, kind: a.kind, shift_template_id: a.shift_template_id ?? null,
    rule: why.rule, lines: why.lines, over_limit: why.over, created_at,
  })), { onConflict: "person_id,date" });
  return error?.message ?? null;
}
