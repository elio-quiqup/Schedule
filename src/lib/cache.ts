"use client";
// A small shared cache for data read in the browser (no library).
//   - One entry per key. Every component using the same key shares one request and one result.
//   - Results stay while you move between pages; a "stale" entry is shown at once and
//     refreshed in the background (stale-while-revalidate).
//   - invalidate(prefix) marks entries stale and refetches the ones on screen. Call it after
//     any change. Keys carry everything the data depends on (workspace, person, date…), so a
//     different workspace or date is a different entry, never the old one.
//   - Attendance changes are also sent to the user's other tabs (BroadcastChannel), and
//     attendance and task data are refreshed when a tab becomes visible again.
import { useCallback, useEffect, useSyncExternalStore } from "react";

type Entry = {
  data?: unknown; error?: string; at: number; // when data was fetched (0 = never / invalidated)
  promise?: Promise<void>; fetcher?: () => Promise<unknown>;
  subs: Set<() => void>; gen: number;          // gen: ignores answers from older requests
  ver: number;                                  // bumped on every change, for React
};
const store = new Map<string, Entry>();
const entry = (key: string): Entry => {
  let e = store.get(key);
  if (!e) { e = { at: 0, subs: new Set(), gen: 0, ver: 0 }; store.set(key, e); }
  return e;
};
const notify = (e: Entry) => { e.ver++; e.subs.forEach((f) => f()); };

function run(key: string): Promise<void> {
  const e = entry(key);
  if (e.promise) return e.promise;
  if (!e.fetcher) return Promise.resolve();
  const gen = ++e.gen;
  e.ver++;
  e.promise = e.fetcher().then(
    (data) => { if (gen === e.gen) { e.data = data; e.error = undefined; e.at = Date.now(); } },
    (err: unknown) => { if (gen === e.gen) { e.error = err instanceof Error ? err.message : String(err); e.at = Date.now(); } },
  ).finally(() => { if (gen === e.gen) e.promise = undefined; notify(e); });
  return e.promise;
}

/** Mark every key starting with prefix stale; refetch those on screen now. */
export function invalidate(prefix: string, { broadcast = false }: { broadcast?: boolean } = {}) {
  for (const [key, e] of store) {
    if (!key.startsWith(prefix)) continue;
    e.at = 0;
    if (e.promise) { e.gen++; e.promise = undefined; } // a request already running may hold old data
    e.ver++;
    if (e.subs.size) run(key);
  }
  if (broadcast) channel()?.postMessage({ prefix });
}
/** Put a value in the cache yourself (e.g. a function that returned the new row). */
export function setCached<T>(key: string, update: T | ((old: T | undefined) => T)) {
  const e = entry(key);
  e.data = typeof update === "function" ? (update as (o: T | undefined) => T)(e.data as T | undefined) : update;
  e.at = Date.now(); notify(e);
}

/**
 * Read a key. fetcher runs when the key has no fresh data. Pass key null to wait.
 * staleMs: how long a result counts as fresh (default 30 s).
 */
export function useCached<T>(key: string | null, fetcher: () => Promise<T>, staleMs = 30_000) {
  if (key) entry(key).fetcher = fetcher; // the newest fetcher wins (it closes over current values)
  const subscribe = useCallback((cb: () => void) => {
    if (!key) return () => {};
    const e = entry(key);
    e.subs.add(cb);
    return () => { e.subs.delete(cb); };
  }, [key]);
  const getVer = useCallback(() => (key ? store.get(key)?.ver ?? 0 : 0), [key]);
  useSyncExternalStore(subscribe, getVer, () => 0);
  const cur = key ? store.get(key) : undefined;

  useEffect(() => {
    if (!key) return;
    const en = entry(key);
    if (!en.at || Date.now() - en.at > staleMs) run(key);
  }, [key, staleMs]);

  const reload = useCallback(() => (key ? invalidate(key) : undefined), [key]);
  return {
    data: cur?.data as T | undefined,
    error: cur?.error ?? null,
    loading: !!cur?.promise,
    reload,
  };
}

// ── Other tabs ──
let bc: BroadcastChannel | null | undefined;
function channel(): BroadcastChannel | null {
  if (bc !== undefined) return bc;
  bc = typeof window !== "undefined" && "BroadcastChannel" in window ? new BroadcastChannel("cadence-cache") : null;
  bc?.addEventListener("message", (ev: MessageEvent<{ prefix?: string }>) => { if (ev.data?.prefix) invalidate(ev.data.prefix); });
  return bc;
}
if (typeof window !== "undefined") {
  channel();
  // Back to this tab: attendance and tasks may have changed elsewhere (another device, a lead's fix).
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") { invalidate("att:"); invalidate("tasks:"); invalidate("notif:"); invalidate("changes:"); invalidate("ann:"); }
  });
}

/** After any attendance change: refresh every attendance view here and in the user's other tabs. */
export const attendanceChanged = () => invalidate("att:", { broadcast: true });
