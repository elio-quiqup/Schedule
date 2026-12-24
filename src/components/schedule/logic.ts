import type { Assignment, KeyHolding, LeaveType, OfficeKey, PartialLeave, Person, Segment, ShiftTemplate, StaffingRule, CoverageRule } from "@/lib/types";
import { segMinutes, weekdayIndex, fmtSeg } from "@/lib/time";
import type { WorkspaceData } from "@/lib/use-workspace-data";

export const cellKey = (personId: string, date: string) => `${personId}|${date}`;
export const splitKey = (k: string) => { const [p, d] = k.split("|"); return { personId: p, date: d }; };

export function segmentsOf(a: Assignment, templates: Map<string, ShiftTemplate>): Segment[] {
  if (a.kind !== "shift") return [];
  if (a.segments && a.segments.length) return a.segments;
  const t = a.shift_template_id ? templates.get(a.shift_template_id) : undefined;
  return t?.segments ?? [];
}

export function workedMinutes(a: Assignment, templates: Map<string, ShiftTemplate>) {
  if (a.kind !== "shift") return 0;
  const segs = segmentsOf(a, templates);
  const t = a.shift_template_id ? templates.get(a.shift_template_id) : undefined;
  const gross = segs.reduce((s, x) => s + segMinutes(x), 0);
  const brk = segs.length > 1 ? 0 : t?.break_minutes ?? 0; // split shifts carry their break in the gap
  return Math.max(0, gross - brk);
}
export const overtimeMinutes = (a: Assignment) =>
  (a.overtime_segments ?? []).reduce((s, x) => s + segMinutes(x), 0);

export function describe(a: Assignment, templates: Map<string, ShiftTemplate>) {
  const segs = segmentsOf(a, templates);
  return segs.map(fmtSeg).join(" · ");
}

export const blankAssignment = (workspaceId: string, personId: string, date: string): Assignment => ({
  workspace_id: workspaceId, person_id: personId, date, kind: "off",
  shift_template_id: null, segments: null, overtime_segments: null, leave_type_id: null,
  location: "onsite", key_id: null, tag_ids: [],
});

/** The same day without its half day of leave (and with its full hours back). For copying a day somewhere else. */
export function withoutHalfDay(a: Assignment): Assignment {
  if (!a.partial_leave) return a;
  return { ...a, partial_leave: null, segments: a.partial_leave.status === "approved" ? a.partial_leave.segments ?? null : a.segments };
}
export const halfDayText = (p: PartialLeave, leaveTypes: Map<string, LeaveType>) =>
  `Half day off ${fmtSeg(p)} · ${(p.leave_type_id && leaveTypes.get(p.leave_type_id)?.name) || "Leave"}${p.status === "pending" ? " · waiting for approval" : ""}`;

/** Strips the row down to what we write. */
export const toRow = (a: Assignment) => ({
  workspace_id: a.workspace_id, person_id: a.person_id, date: a.date, kind: a.kind,
  shift_template_id: a.kind === "shift" ? a.shift_template_id : null,
  segments: a.kind === "shift" ? a.segments : null,
  overtime_segments: a.kind === "shift" ? a.overtime_segments : null,
  leave_type_id: a.kind === "leave" || a.kind === "pending_leave" || a.kind === "sick" ? a.leave_type_id : null,
  location: a.location, key_id: a.kind === "shift" ? a.key_id : null, tag_ids: a.tag_ids,
  partial_leave: a.kind === "shift" ? a.partial_leave ?? null : null,
});

export type DayFlag = { level: "bad" | "warn"; text: string };

/** Key coverage: every key-requiring shift in use that day needs at least one person carrying a matching key. */
export function keyFlags(
  date: string, cells: Map<string, Assignment>, people: Person[], templates: Map<string, ShiftTemplate>, keys: OfficeKey[],
): DayFlag[] {
  const out: DayFlag[] = [];
  const byTpl = new Map<string, Assignment[]>();
  for (const p of people) {
    const a = cells.get(cellKey(p.id, date));
    if (a?.kind === "shift" && a.shift_template_id) {
      const list = byTpl.get(a.shift_template_id) ?? [];
      list.push(a);
      byTpl.set(a.shift_template_id, list);
    }
  }
  for (const [tplId, list] of byTpl) {
    const t = templates.get(tplId);
    if (!t?.requires_key) continue;
    const ok = list.some((a) => a.key_id && (t.required_key_ids.length === 0 || t.required_key_ids.includes(a.key_id)));
    if (!ok) {
      const names = t.required_key_ids.map((id) => keys.find((k) => k.id === id)?.name).filter(Boolean).join(" or ");
      out.push({ level: "bad", text: `${t.code ?? t.name} has no ${names || "key"} holder` });
    }
  }
  return out;
}

export function heldBy(holdings: KeyHolding[], keyId: string, personId: string) {
  return holdings.some((h) => h.key_id === keyId && h.person_id === personId && !h.until);
}

/** Staffing: actual vs min per shift for the day, for the given people (one team or all). */
export function staffingFor(
  date: string, cells: Map<string, Assignment>, people: Person[], data: WorkspaceData, teamIds: string[],
) {
  const wd = weekdayIndex(date);
  const rules: StaffingRule[] = [];
  for (const teamId of teamIds) {
    for (const tplId of new Set(data.staffing.filter((r) => r.team_id === teamId).map((r) => r.shift_template_id))) {
      const specific = data.staffing.find((r) => r.team_id === teamId && r.shift_template_id === tplId && r.weekday === wd);
      const every = data.staffing.find((r) => r.team_id === teamId && r.shift_template_id === tplId && r.weekday === null);
      const rule = specific ?? every;
      if (rule && (rule.min_people != null || rule.max_people != null)) rules.push(rule);
    }
  }
  let onShift = 0, off = 0;
  const counts = new Map<string, number>();
  for (const p of people) {
    const a = cells.get(cellKey(p.id, date));
    if (a?.kind === "shift") {
      onShift++;
      if (a.shift_template_id) counts.set(`${p.team_id}|${a.shift_template_id}`, (counts.get(`${p.team_id}|${a.shift_template_id}`) ?? 0) + 1);
    } else if (a) off++;
  }
  const lines = rules.map((r) => {
    const have = counts.get(`${r.team_id}|${r.shift_template_id}`) ?? 0;
    const t = data.templates.find((x) => x.id === r.shift_template_id);
    const team = data.teams.find((x) => x.id === r.team_id);
    const under = r.min_people != null && have < r.min_people;
    const over = r.max_people != null && have > r.max_people;
    return { label: `${teamIds.length > 1 ? team?.name + " · " : ""}${t?.code ?? t?.name ?? "Shift"}`, have, min: r.min_people, max: r.max_people, under, over };
  });
  // People missing across the shifts that are under their minimum. Extra people on one shift don't make up for another.
  const short = rules.reduce((s, r) => s + Math.max(0, (r.min_people ?? 0) - (counts.get(`${r.team_id}|${r.shift_template_id}`) ?? 0)), 0);
  const maxOff = teamIds
    .map((t) => data.coverage.find((c: CoverageRule) => c.team_id === t && c.weekday === wd)?.max_off)
    .filter((x): x is number => x != null);
  const offLimit = maxOff.length ? maxOff.reduce((a, b) => a + b, 0) : null;
  return { onShift, off, short, lines, offLimit, underCount: lines.filter((l) => l.under).length };
}

export function alpha(hex: string, a: number) {
  const h = hex.replace("#", "");
  const n = parseInt(h.length === 3 ? h.split("").map((c) => c + c).join("") : h, 16);
  return `rgb(${(n >> 16) & 255} ${(n >> 8) & 255} ${n & 255} / ${a})`;
}
