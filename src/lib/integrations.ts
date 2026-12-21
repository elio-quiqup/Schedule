// Integrations in the browser: which platforms exist (settings fields), live statuses for Team
// status, and the calls to the "integrations" Edge Function. Credentials are typed into Settings
// and sent once to the Edge Function; they never come back to the browser.
// To add a platform: add a connector in supabase/functions/integrations/connectors and an entry here.
import { useEffect } from "react";
import { invalidate, useCached } from "./cache";
import { supabase } from "./supabase/client";

export type Tone = "available" | "busy" | "away" | "offline" | "unknown";
export type Health = "unknown" | "ok" | "auth_failed" | "rate_limited" | "error";

export type ProviderField = { key: string; label: string; placeholder?: string; hint?: string; secret?: boolean };
export type Provider = { id: string; name: string; category: string; what: string; fields: ProviderField[]; steps: string[] };

export const PROVIDERS: Provider[] = [
  {
    id: "maqsam",
    name: "Maqsam",
    category: "Calls",
    what: "Shows each agent's Maqsam state: Available, Away (with the reason), Busy or Absent.",
    steps: [
      "In Maqsam, open Account Settings → API Credentials.",
      "Copy the base URL, the Access Key ID and the Access Secret into the fields here.",
      "Don't see API Credentials? Ask support@maqsam.com to turn on API access.",
    ],
    fields: [
      { key: "host", label: "Maqsam address", placeholder: "maqsam.com", hint: "The base URL shown with your API credentials" },
      { key: "key_id", label: "Access Key ID", secret: true },
      { key: "secret", label: "Access Secret", secret: true },
    ],
  },
  {
    id: "freshchat",
    name: "Freshchat",
    category: "Chats",
    what: "Shows each agent's Freshchat status: Available, your custom statuses (such as Ongoing call), or Offline.",
    steps: [
      "In Freshchat, open Admin → Configure → API Tokens.",
      "Copy the API key, and the URL shown above it, into the fields here.",
      "Only admins can see API Tokens.",
    ],
    fields: [
      { key: "host", label: "Freshchat address", placeholder: "yourcompany.freshchat.com", hint: "The API URL, or just the account name" },
      { key: "api_key", label: "API key", secret: true },
    ],
  },
];
export const providerName = (id: string) => PROVIDERS.find((p) => p.id === id)?.name ?? id;

/** Colours per tone (Tailwind classes), matching the attendance chips. */
export const TONE_CLASS: Record<Tone, { chip: string; dot: string }> = {
  available: { chip: "bg-ok/12 text-ok", dot: "bg-ok" },
  busy: { chip: "bg-bad/12 text-bad", dot: "bg-bad" },
  away: { chip: "bg-warn/12 text-warn", dot: "bg-warn" },
  offline: { chip: "bg-surface-3 text-text-2", dot: "bg-text-3" },
  unknown: { chip: "bg-surface-3 text-text-3", dot: "bg-text-3" },
};

// ── Live statuses ──
export type PresenceSource = { provider: string; health: Health; last_sync_at: string | null; retry_after: string | null };
export type PresenceRow = { person_id: string; provider: string; label: string; tone: Tone; since: string | null; seen_at: string };
export type PresenceBoard = { sources: PresenceSource[]; rows: PresenceRow[] };

export type PersonStatus =
  | { provider: string; name: string; missing: false; label: string; tone: Tone; since: string | null; updatedAt: string | null; stale: boolean }
  | { provider: string; name: string; missing: true };

/** Statuses older than this are shown faded with "last known". */
export const STALE_MS = 3 * 60_000;

/**
 * One entry per ENABLED platform for a person: their status, or "not on <platform>".
 * Disabled platforms aren't in board.sources, so nothing from them appears.
 */
export function statusesFor(board: PresenceBoard | undefined, personId: string, now = Date.now()): PersonStatus[] {
  if (!board) return [];
  return board.sources.map((s) => {
    const row = board.rows.find((r) => r.person_id === personId && r.provider === s.provider);
    const name = providerName(s.provider);
    if (!row) return { provider: s.provider, name, missing: true as const };
    const updatedAt = s.last_sync_at ?? row.seen_at;
    const stale = s.health !== "ok" || !updatedAt || now - Date.parse(updatedAt) > STALE_MS;
    // Rows saved before Freshchat labels were shortened still read "Active on Intelli Assign".
    const label = s.provider === "freshchat" ? row.label.replace(/\s+(on|in)\s+intelli\s*-?\s*assign\s*$/i, "").trim() || row.label : row.label;
    return { provider: s.provider, name, missing: false as const, label, tone: row.tone, since: row.since, updatedAt, stale };
  });
}

/** A short notice for a platform that isn't refreshing, for everyone on Team status. */
export function sourceNotice(s: PresenceSource, now = Date.now()): string | null {
  const name = providerName(s.provider);
  if (s.health === "auth_failed") return `${name} isn't connected right now (the credentials were rejected). Showing the last known statuses.`;
  if (s.health === "rate_limited") return `${name} asked us to slow down. Statuses will update again shortly.`;
  if (s.health === "error") return `Couldn't reach ${name}. Showing the last known statuses; retrying automatically.`;
  if (!s.last_sync_at) return `Loading ${name} statuses…`;
  if (now - Date.parse(s.last_sync_at) > STALE_MS) return `${name} statuses haven't updated for a few minutes.`;
  return null;
}

/** "just now", "4m ago", "2h ago", "3d ago". */
export function ago(iso: string | null, now = Date.now()): string {
  if (!iso) return "never";
  const s = Math.max(0, Math.round((now - Date.parse(iso)) / 1000));
  if (s < 45) return "just now";
  const m = Math.round(s / 60);
  if (m < 60) return `${m}m ago`;
  const h = Math.round(m / 60);
  return h < 24 ? `${h}h ago` : `${Math.round(h / 24)}d ago`;
}

const fetchBoard = async (ws: string): Promise<PresenceBoard> => {
  const { data, error } = await supabase().rpc("presence_board", { p_ws: ws });
  if (error) throw new Error(error.message);
  return (data ?? { sources: [], rows: [] }) as PresenceBoard;
};

// One refresh loop per workspace, however many components show statuses.
const loops = new Map<string, { users: number; timer: ReturnType<typeof setInterval> }>();
async function refreshNow(ws: string) {
  if (typeof document !== "undefined" && document.visibilityState !== "visible") return;
  await supabase().functions.invoke("integrations", { body: { action: "refresh", workspace_id: ws } }).catch(() => undefined);
  invalidate(`presence:${ws}`);
}

/**
 * Live platform statuses for a workspace. While something on screen uses it, asks the server to
 * refresh every 30 s (the server calls each platform at most every ~25 s, whoever asks).
 */
export function usePresence(ws: string) {
  const res = useCached(`presence:${ws}`, () => fetchBoard(ws), 20_000);
  const any = (res.data?.sources.length ?? 0) > 0;
  useEffect(() => {
    if (!any) return;
    let l = loops.get(ws);
    if (!l) {
      l = { users: 0, timer: setInterval(() => refreshNow(ws), 30_000) };
      loops.set(ws, l);
      refreshNow(ws);
    }
    l.users++;
    return () => {
      const cur = loops.get(ws);
      if (cur && --cur.users <= 0) { clearInterval(cur.timer); loops.delete(ws); }
    };
  }, [ws, any]);
  return res;
}

// ── Settings ──
export type IntegrationRow = {
  id: string; provider: string; enabled: boolean; config: Record<string, string>; key_hint: string | null;
  health: Health; health_detail: string | null; last_sync_at: string | null; retry_after: string | null;
};
export type AgentMatch = {
  external_id: string; name: string | null; email: string | null; status_label: string; status_tone: Tone;
  person_id: string | null; how: "manual" | "email" | "ignored" | "none";
};

export type CallResult = { ok: boolean; error?: string; kind?: string; agents?: number };

/** Call the Edge Function and turn any failure into { ok: false, error }. */
export async function callIntegrations(body: Record<string, unknown>): Promise<CallResult> {
  const { data, error } = await supabase().functions.invoke("integrations", { body });
  if (!error) return data as CallResult;
  const ctx = (error as { context?: Response }).context;
  try {
    const j = ctx ? await ctx.json() : null;
    if (j?.error) return { ok: false, error: j.error, kind: j.kind };
  } catch { /* not JSON */ }
  return { ok: false, error: "Couldn't reach the server. Try again." };
}
