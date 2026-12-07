"use client";
// Attendance data, read through the shared cache. Every key starts with "att:" so one call,
// attendanceChanged(), refreshes all of it after a change (here and in other tabs).
// Live updates from the database (another person, a lead's fix) do the same.
import { useEffect } from "react";
import { supabase } from "./supabase/client";
import { invalidate, useCached } from "./cache";
import {
  DEFAULT_ATT_SETTINGS,
  type AttBreak, type AttCorrection, type AttDay, type AttSettings, type AttShift, type AttToday,
} from "./attendance";

export { attendanceChanged } from "./cache";

export type AttRow = {
  date?: string; person_id?: string; exempt?: boolean; cell?: string | null;
  shift: AttShift | null; day: AttDay | null; breaks: AttBreak[];
};

async function must<T>(p: PromiseLike<{ data: unknown; error: { message: string } | null }>): Promise<T> {
  const { data, error } = await p;
  if (error) throw new Error(error.message);
  return data as T;
}

/** The workspace's attendance rules (Settings → Attendance). */
export function useAttSettings(workspaceId: string): AttSettings {
  const { data } = useCached<AttSettings | null>(`att:settings:${workspaceId}`,
    () => must(supabase().from("attendance_settings").select("*").eq("workspace_id", workspaceId).maybeSingle()), 5 * 60_000);
  return data ?? DEFAULT_ATT_SETTINGS(workspaceId);
}

/** The signed-in person's day: shift, clock times, breaks and meetings. */
export function useAttToday(personId: string) {
  useAttendanceLive();
  return useCached<AttToday | null>(`att:today:${personId}`, () => must(supabase().rpc("att_today")), 60_000);
}

/** Everyone in a workspace on a date, plus requests waiting for that date (leads). */
export function useAttBoard(workspaceId: string, date: string) {
  useAttendanceLive(workspaceId);
  return useCached<{ rows: AttRow[]; pending: AttCorrection[] }>(`att:board:${workspaceId}:${date}`, async () => {
    const sb = supabase();
    const [rows, pending] = await Promise.all([
      must<AttRow[]>(sb.rpc("att_board", { p_ws: workspaceId, p_date: date })),
      must<AttCorrection[]>(sb.from("attendance_corrections").select("*").eq("workspace_id", workspaceId).eq("date", date).eq("status", "pending")),
    ]);
    return { rows: rows ?? [], pending: pending ?? [] };
  });
}

/** One person's days in a range, plus their recent requests. */
export function useAttRange(personId: string, from: string, to: string) {
  useAttendanceLive();
  return useCached<{ rows: AttRow[]; corrections: AttCorrection[] }>(`att:range:${personId}:${from}:${to}`, async () => {
    const sb = supabase();
    const [rows, corrections] = await Promise.all([
      must<AttRow[]>(sb.rpc("att_range", { p_person: personId, p_from: from, p_to: to })),
      must<AttCorrection[]>(sb.from("attendance_corrections").select("*").eq("person_id", personId).neq("status", "cancelled")
        .order("created_at", { ascending: false }).limit(15)),
    ]);
    return { rows: rows ?? [], corrections: corrections ?? [] };
  });
}

/** Attendance report for a period (Reports): days plus requests. Rows are typed by the caller. */
export function useAttReport<R, C>(workspaceId: string, from: string, to: string) {
  useAttendanceLive(workspaceId);
  return useCached<{ rows: R[]; corrections: C[] }>(`att:report:${workspaceId}:${from}:${to}`, async () => {
    const sb = supabase();
    const [rows, corrections] = await Promise.all([
      must<R[]>(sb.rpc("att_report", { p_ws: workspaceId, p_from: from, p_to: to })),
      must<C[]>(sb.from("attendance_corrections").select("*").eq("workspace_id", workspaceId)
        .gte("date", from).lte("date", to).neq("status", "cancelled").order("date").order("created_at")),
    ]);
    return { rows: rows ?? [], corrections: corrections ?? [] };
  });
}

/** Requests for the lead queue (waiting, or decided in the last 60 days). */
export function useAttCorrections<T>(workspaceId: string, pending: boolean) {
  useAttendanceLive(workspaceId);
  return useCached<T[]>(`att:corr:${workspaceId}:${pending}`,
    () => must(supabase().rpc("att_corrections", { p_ws: workspaceId, p_pending: pending })));
}

/** How many requests are waiting (for the tab badge). */
export function usePendingCount(workspaceId: string, enabled: boolean) {
  useAttendanceLive(enabled ? workspaceId : undefined);
  const { data } = useCached<number>(enabled ? `att:pending:${workspaceId}` : null, async () => {
    const { count, error } = await supabase().from("attendance_corrections").select("id", { count: "exact", head: true })
      .eq("workspace_id", workspaceId).eq("status", "pending");
    if (error) throw new Error(error.message);
    return count ?? 0;
  });
  return data ?? 0;
}

// ── Live updates: one database subscription however many views are open ──
let live: { users: number; ws?: string; stop: () => void } | null = null;
function startLive(ws?: string) {
  const sb = supabase();
  // Coalesce bursts (a save touches days, breaks and events at once).
  let t: ReturnType<typeof setTimeout> | undefined;
  const refresh = () => { clearTimeout(t); t = setTimeout(() => invalidate("att:"), 250); };
  const ch = sb.channel(`att-live-${ws ?? "me"}-${Date.now()}`)
    .on("postgres_changes", { event: "*", schema: "public", table: "attendance_days", ...(ws ? { filter: `workspace_id=eq.${ws}` } : {}) }, refresh)
    .on("postgres_changes", { event: "*", schema: "public", table: "attendance_breaks" }, refresh)
    .on("postgres_changes", { event: "*", schema: "public", table: "attendance_corrections", ...(ws ? { filter: `workspace_id=eq.${ws}` } : {}) }, refresh)
    .subscribe();
  return () => { clearTimeout(t); sb.removeChannel(ch); };
}
/** Keep attendance data live while a view is mounted. Row rules decide what each person receives. */
export function useAttendanceLive(workspaceId?: string) {
  useEffect(() => {
    if (!live) live = { users: 0, ws: workspaceId, stop: startLive(workspaceId) };
    else if (workspaceId && live.ws !== workspaceId) { live.stop(); live.ws = workspaceId; live.stop = startLive(workspaceId); }
    live.users++;
    return () => {
      if (!live) return;
      live.users--;
      if (live.users <= 0) { live.stop(); live = null; }
    };
  }, [workspaceId]);
}
