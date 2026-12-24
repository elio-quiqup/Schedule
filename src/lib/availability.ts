// "Only 2 left on chats and calls": asked just before a break, a meeting or a task that takes someone offline.
// The database decides (availability_check); this only shows the question. It never blocks: if the check
// is slow or fails, the person goes ahead as if there were no warning.
import { supabase } from "./supabase/client";
import { invalidate } from "./cache";

export type GoKind = "break" | "meeting" | "task";
export type Warning = { kind: GoKind; team: string; people: string[] };
type Ask = Warning & { answer: (go: boolean) => void };

let current: Ask | null = null;
const listeners = new Set<() => void>();
const show = (a: Ask | null) => { current = a; listeners.forEach((f) => f()); };
export const subscribeAsk = (f: () => void) => { listeners.add(f); return () => { listeners.delete(f); }; };
export const currentAsk = () => current;

const within = <T,>(p: PromiseLike<T>, ms: number): Promise<T | null> =>
  Promise.race([Promise.resolve(p).catch(() => null), new Promise<null>((r) => setTimeout(() => r(null), ms))]);

/** True when the person may go: nobody needed warning them, or they chose to go anyway. */
export async function okToGo(kind: GoKind, workspaceId: string, task?: { id: string; offline: boolean }): Promise<boolean> {
  if (kind === "task" && task?.offline === false) return true;
  type Reply = { data?: { warn?: boolean; limit?: number; team?: string; people?: string[] } | null; error?: unknown } | null;
  const ask = () => within(supabase().rpc("availability_check", { p_task: task?.id ?? null }), 4000) as Promise<Reply>;
  let r = await ask();
  // Their team has a limit: get the latest Maqsam and Freshchat statuses, then look again.
  if (r?.data?.limit != null) {
    await within(supabase().functions.invoke("integrations", { body: { action: "refresh", workspace_id: workspaceId } }), 3000);
    r = (await ask()) ?? r;
  }
  if (!r || r.error || !r.data?.warn) return true;
  const { team = "", people = [] } = r.data;
  current?.answer(false); // one question at a time: an older one counts as "Not now"
  let mine: Ask | null = null;
  const go = await new Promise<boolean>((answer) => { mine = { kind, team, people, answer }; show(mine); });
  if (current === mine) show(null);
  if (!go) invalidate("presence:");
  return go;
}

const names = (l: string[]) => (l.length < 2 ? l[0] ?? "" : `${l.slice(0, -1).join(", ")} and ${l[l.length - 1]}`);
export function warningText(w: Warning): { title: string; body: string } {
  const n = w.people.length;
  const what = w.kind === "break" ? "take your break" : w.kind === "meeting" ? "go into your meeting" : "start this task";
  return {
    title: n === 0 ? `Nobody else in ${w.team} is available` : `Only ${n} left in ${w.team}`,
    body: n === 0 ? `If you ${what} now, no one is left on chats and calls.`
      : `If you ${what} now, only ${names(w.people)} ${n === 1 ? "stays" : "stay"} available on chats and calls.`,
  };
}
