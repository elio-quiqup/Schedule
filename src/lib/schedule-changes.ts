// What changed on a published week, worked out from the saved changes (table schedule_changes).
import type { Assignment, LeaveType, ShiftTemplate } from "./types";
import { fmtSeg } from "./time";

export type Work = Pick<Assignment, "kind" | "shift_template_id" | "segments" | "overtime_segments" | "leave_type_id" | "location" | "key_id" | "tag_ids" | "partial_leave">;
export type ChangeRow = {
  id: number; person_id: string; date: string; before: Work | null; after: Work | null;
  note_changed: boolean; actor_id: string | null; at: string;
};
export type NetChange = { person_id: string; date: string; before: Work | null; after: Work | null; note_changed: boolean; lastId: number };

// Key order differs between databases and code, so compare with sorted keys.
const stable = (v: unknown): string =>
  Array.isArray(v) ? `[${v.map(stable).join(",")}]`
  : v && typeof v === "object" ? `{${Object.entries(v).filter(([, x]) => x != null).sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, x]) => `${k}:${stable(x)}`).join(",")}}`
  : JSON.stringify(v ?? null);

/** Several changes to one day become one: what it was at first, what it is now. Changed back = not a change. */
export function netChanges(rows: ChangeRow[], afterId = 0, notBy?: string): NetChange[] {
  const m = new Map<string, NetChange>();
  for (const r of [...rows].sort((a, b) => a.id - b.id)) {
    if (r.id <= afterId || (notBy && r.actor_id === notBy)) continue;
    const k = `${r.person_id}|${r.date}`, had = m.get(k);
    m.set(k, had ? { ...had, after: r.after, note_changed: had.note_changed || r.note_changed, lastId: r.id }
      : { person_id: r.person_id, date: r.date, before: r.before, after: r.after, note_changed: r.note_changed, lastId: r.id });
  }
  return [...m.values()].filter((c) => c.note_changed || stable(c.before) !== stable(c.after));
}

type Maps = { templates: Map<string, ShiftTemplate>; leaveTypes: Map<string, LeaveType> };
export function workText(w: Work | null, { templates, leaveTypes }: Maps): string {
  if (!w) return "Nothing planned";
  if (w.kind === "off") return "Off";
  if (w.kind === "sick") return "Sick";
  if (w.kind !== "shift") return (w.leave_type_id && leaveTypes.get(w.leave_type_id)?.name || "Leave") + (w.kind === "pending_leave" ? " (pending)" : "");
  const segs = w.segments?.length ? w.segments : (w.shift_template_id && templates.get(w.shift_template_id)?.segments) || [];
  return (segs.map(fmtSeg).join(" · ") || "Shift") + (w.location === "remote" ? " (WFH)" : "")
    + (w.partial_leave ? ` + half day${w.partial_leave.status === "pending" ? " (pending)" : ""}` : "");
}

/** The old value for a marked cell; when the hours are the same, what else changed. */
export function wasText(c: NetChange, maps: Maps): string {
  const old = workText(c.before, maps);
  if (old !== workText(c.after, maps)) return `Was ${old}`;
  const what = [
    stable(c.before?.shift_template_id) !== stable(c.after?.shift_template_id) && "shift type",
    stable(c.before?.overtime_segments) !== stable(c.after?.overtime_segments) && "overtime",
    stable(c.before?.key_id) !== stable(c.after?.key_id) && "key",
    stable(c.before?.tag_ids) !== stable(c.after?.tag_ids) && "tags",
    c.note_changed && "note",
  ].filter(Boolean) as string[];
  const s = what.join(", ") || "details";
  return `${s[0].toUpperCase()}${s.slice(1)} changed`;
}
