"use client";
// Task data, read through the shared cache. Every key starts with "tasks:" so one call,
// tasksChanged(), refreshes all of it after a change (here and in other tabs).
// Live updates from the database (another person, a break that pauses a task) do the same.
import { useEffect } from "react";
import { supabase } from "./supabase/client";
import { invalidate, useCached } from "./cache";
import type { Task, TaskEvent, TaskPerson, TaskPresence, TaskSkill, TaskTemplate } from "./tasks";

/** After any task change: refresh every task view here and in the user's other tabs. */
export const tasksChanged = () => invalidate("tasks:", { broadcast: true });

export type TaskSession = { person_id: string | null; started_at: string; ended_at: string | null };
export type TaskDetail = { task: Task; events: TaskEvent[]; sessions: TaskSession[] };

async function must<T>(p: PromiseLike<{ data: unknown; error: { message: string } | null }>): Promise<T> {
  const { data, error } = await p;
  if (error) throw new Error(error.message);
  return data as T;
}
const list = <T,>(v: unknown): T[] => (Array.isArray(v) ? (v as T[]) : []);

/** Create that day's repeating tasks if nobody has yet. Never fails the read that follows.
 *  Answers how many were created, or null when the call itself failed. */
async function ensureDay(ws: string, date: string): Promise<number | null> {
  try {
    const { data, error } = await supabase().rpc("task_ensure_day", { p_ws: ws, p_date: date });
    return error ? null : Number(data) || 0;
  } catch { return null; }
}

/** Every task of a workspace on a date (removed ones left out). */
export function useTasks(ws: string, date: string) {
  return useCached<Task[]>(`tasks:list:${ws}:${date}`, async () => {
    await ensureDay(ws, date);
    return list<Task>(await must(supabase().rpc("task_list", { p_ws: ws, p_from: date, p_to: date })));
  });
}

/** Unfinished tasks from the 30 days before a date, newest day first. */
export function useTaskBacklog(ws: string, before: string) {
  return useCached<Task[]>(`tasks:backlog:${ws}:${before}`,
    async () => list<Task>(await must(supabase().rpc("task_backlog", { p_ws: ws, p_before: before }))));
}

/** A workspace's task templates, archived ones included. */
export function useTaskTemplates(ws: string) {
  return useCached<TaskTemplate[]>(`tasks:templates:${ws}`,
    async () => list<TaskTemplate>(await must(supabase().from("task_templates").select("*").eq("workspace_id", ws).order("sort").order("title"))));
}

/** A workspace's skills, archived ones included. */
export function useTaskSkills(ws: string) {
  return useCached<TaskSkill[]>(`tasks:skills:${ws}`,
    async () => list<TaskSkill>(await must(supabase().from("task_skills").select("*").eq("workspace_id", ws).order("sort").order("name"))));
}

/** Each active person on a date: on shift or not, unfinished tasks, skills. */
export function useTaskPeople(ws: string, date: string) {
  return useCached<TaskPerson[]>(`tasks:people:${ws}:${date}`,
    async () => list<TaskPerson>(await must(supabase().rpc("task_people", { p_ws: ws, p_date: date }))));
}

/** One task with its history and work sessions. null data = not found or not visible. */
export function useTaskDetail(id: string | null) {
  return useCached<TaskDetail | null>(id ? `tasks:detail:${id}` : null, async () => {
    const d = await must<Partial<TaskDetail> | null>(supabase().rpc("task_detail", { p_id: id }));
    if (!d?.task) return null;
    return { task: d.task, events: list<TaskEvent>(d.events), sessions: list<TaskSession>(d.sessions) };
  });
}

// Team status asks for a day's repeating tasks once per page load. A day counts as asked only
// when the call succeeded; a failed call is tried again on the next read. While a call is running,
// every read waits for that same call, so a read restarted by a refresh cannot miss the new tasks.
const ensured = new Set<string>();
const ensuring = new Map<string, Promise<number | null>>();
function ensureOnce(ws: string, date: string): Promise<number | null> {
  const key = `${ws}:${date}`;
  let p = ensuring.get(key);
  if (!p) {
    p = ensureDay(ws, date).then((n) => {
      ensuring.delete(key);
      if (n !== null) ensured.add(key);
      return n;
    });
    ensuring.set(key, p);
  }
  return p;
}
const presenceOf = (v: Partial<TaskPresence> | null): TaskPresence =>
  ({ date: v?.date ?? "", rows: list(v?.rows), counts: list(v?.counts) });

/** What everyone is working on today (Team status). */
export function useTaskPresence(ws: string) {
  return useCached<TaskPresence>(`tasks:presence:${ws}`, async () => {
    const read = async () => presenceOf(await must<Partial<TaskPresence> | null>(supabase().rpc("task_presence", { p_ws: ws })));
    const first = await read();
    // The database says which day "today" is in the workspace's time zone.
    if (!first.date || ensured.has(`${ws}:${first.date}`)) return first;
    return (await ensureOnce(ws, first.date)) ? read() : first;
  });
}

// ── Live updates: one database subscription however many views are open ──
// Separate from the attendance subscription. A break or check-out pauses a task in the
// database, which changes the tasks table, so attendance tables are not needed here.
let live: { users: number; ws: string; stop: () => void } | null = null;
function startLive(ws: string) {
  const sb = supabase();
  // Coalesce bursts (an assign creates many tasks and events at once).
  let t: ReturnType<typeof setTimeout> | undefined;
  const refresh = () => { clearTimeout(t); t = setTimeout(() => invalidate("tasks:"), 250); };
  const on = { event: "*", schema: "public", filter: `workspace_id=eq.${ws}` } as const;
  const ch = sb.channel(`tasks-live-${ws}-${Date.now()}`)
    .on("postgres_changes", { ...on, table: "tasks" }, refresh)
    .on("postgres_changes", { ...on, table: "task_assistants" }, refresh)
    .on("postgres_changes", { ...on, table: "task_events" }, refresh)
    .on("postgres_changes", { ...on, table: "task_templates" }, refresh)
    .on("postgres_changes", { ...on, table: "task_skills" }, refresh)
    // No workspace filter here: removing a skill from a person is a delete, and a delete carries only the
    // row's key (person, skill), so a filtered subscription would never hear it. Row security limits the rest.
    .on("postgres_changes", { event: "*", schema: "public", table: "person_skills" }, refresh)
    .subscribe();
  return () => { clearTimeout(t); sb.removeChannel(ch); };
}
/** Keep task data live while a view is mounted. */
export function useTasksLive(ws: string): void {
  useEffect(() => {
    if (!ws) return;
    if (!live) live = { users: 0, ws, stop: startLive(ws) };
    else if (live.ws !== ws) { live.stop(); live.ws = ws; live.stop = startLive(ws); }
    live.users++;
    return () => {
      if (!live) return;
      live.users--;
      if (live.users <= 0) { live.stop(); live = null; }
    };
  }, [ws]);
}

/** Call a task function. On success every task view refreshes; on failure the error is the
 *  database's own sentence, ready to show. */
export async function taskRpc<T = unknown>(fn: string, args: Record<string, unknown>): Promise<{ ok: true; data: T } | { ok: false; error: string }> {
  try {
    const { data, error } = await supabase().rpc(fn, args);
    if (error) return { ok: false, error: error.message };
    tasksChanged();
    return { ok: true, data: data as T };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}

/** Task report for a period (Reports → Tasks; task managers only). Refreshes with every task change. */
export function useTaskReport<R>(ws: string, from: string, to: string, enabled: boolean) {
  return useCached<R>(enabled ? `tasks:report:${ws}:${from}:${to}` : null,
    async () => must<R>(supabase().rpc("task_report", { p_ws: ws, p_from: from, p_to: to })));
}
