// Edge Function "integrations": the only place that reads platform credentials.
//   POST { action: "save", workspace_id, provider, config, secret? }  settings.manage
//        Tests the credentials against the platform first; stores them in Vault only if that works.
//        Leave secret out to keep the saved one (e.g. to change only the address).
//   POST { action: "test", workspace_id, provider }                    settings.manage
//        Tests the saved credentials now and refreshes the statuses.
//   POST { action: "refresh", workspace_id }                           anyone in the org
//        Refreshes enabled integrations that are due (at most every 25 s per workspace,
//        never during a back-off). Team status calls this every 30 s while open.
// Credentials are never returned, logged or put in error messages.
import { createClient } from "npm:@supabase/supabase-js@2";
import { CONNECTORS, outcomeOf } from "./connectors/index.ts";
import { ConfigError, IntegrationError } from "./connectors/types.ts";

const MIN_INTERVAL_S = 25;
const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, "Content-Type": "application/json" } });

function serviceKey(): string {
  const legacy = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (legacy) return legacy;
  try { return JSON.parse(Deno.env.get("SUPABASE_SECRET_KEYS") ?? "{}").default ?? ""; } catch { return ""; }
}
const admin = createClient(Deno.env.get("SUPABASE_URL")!, serviceKey(), { auth: { persistSession: false, autoRefreshToken: false } });

type Body = { action?: string; workspace_id?: string; provider?: string; config?: Record<string, unknown>; secret?: Record<string, unknown> };
const UUID = /^[0-9a-f-]{36}$/i;

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return json({ error: "Use POST" }, 405);

  // Who's asking: a signed-in Cadence user.
  const token = (req.headers.get("Authorization") ?? "").replace(/^Bearer\s+/i, "");
  const { data: auth } = token ? await admin.auth.getUser(token) : { data: { user: null } };
  if (!auth?.user) return json({ error: "Sign in again." }, 401);

  let body: Body;
  try { body = await req.json(); } catch { return json({ error: "Bad request" }, 400); }
  const ws = body.workspace_id ?? "";
  if (!UUID.test(ws)) return json({ error: "Bad request" }, 400);
  const { data: actor } = await admin.rpc("integration_actor", { p_uid: auth.user.id, p_ws: ws }).maybeSingle<{ person_id: string; member: boolean; manage: boolean }>();
  if (!actor?.member) return json({ error: "Not allowed" }, 403);

  try {
    if (body.action === "refresh") return json(await refresh(ws));
    if (!actor.manage) return json({ error: "Only people who manage settings can change integrations." }, 403);
    const connector = CONNECTORS[body.provider ?? ""];
    if (!connector) return json({ error: "Unknown platform" }, 400);
    if (body.action === "save") return json(await save(ws, connector, body, actor.person_id));
    if (body.action === "test") return json(await test(ws, connector));
    return json({ error: "Unknown action" }, 400);
  } catch (e) {
    if (e instanceof ConfigError) return json({ ok: false, error: e.message }, 400);
    console.error("integrations:", body.action, body.provider, e instanceof Error ? e.name : "error");
    return json({ ok: false, error: "Something went wrong. Try again." }, 500);
  }
});

// deno-lint-ignore no-explicit-any
type AnyConnector = (typeof CONNECTORS)[string];

async function save(ws: string, c: AnyConnector, body: Body, personId: string) {
  const config = c.parseConfig(body.config ?? {});
  const typed = body.secret && Object.values(body.secret).some((v) => typeof v === "string" && v.trim());
  let secret: Record<string, string>;
  if (typed) secret = c.parseSecret(body.secret!);
  else {
    const { data: cur } = await admin.rpc("integration_secret", { p_ws: ws, p_provider: c.id }).maybeSingle<{ secret: string | null }>();
    if (!cur?.secret) throw new ConfigError("Enter the credentials.");
    secret = JSON.parse(cur.secret);
  }
  // Test before saving: nothing is stored if the platform says no.
  let agents;
  try {
    agents = await c.listAgents(config, secret, { fetch });
  } catch (e) {
    if (e instanceof IntegrationError) return { ok: false, kind: e.kind, error: e.message };
    throw e;
  }
  const { data: id, error } = await admin.rpc("integration_store", {
    p_ws: ws, p_provider: c.id, p_config: config, p_secret: typed ? JSON.stringify(secret) : null,
    p_hint: typed ? c.hint(secret) : null, p_actor: personId,
  });
  if (error) throw new Error("store failed");
  await report(id as string, true, agents);
  return { ok: true, agents: agents.length };
}

async function test(ws: string, c: AnyConnector) {
  const { data: cur } = await admin.rpc("integration_secret", { p_ws: ws, p_provider: c.id }).maybeSingle<{ id: string; config: Record<string, string>; secret: string | null }>();
  if (!cur?.secret) return { ok: false, error: "Not connected yet." };
  try {
    const agents = await c.listAgents(cur.config, JSON.parse(cur.secret), { fetch });
    await report(cur.id, true, agents);
    return { ok: true, agents: agents.length };
  } catch (e) {
    const { data: row } = await admin.from("integrations").select("fail_count").eq("id", cur.id).maybeSingle();
    await fail(cur.id, e, row?.fail_count ?? 0);
    if (e instanceof IntegrationError) return { ok: false, kind: e.kind, error: e.message };
    throw e;
  }
}

async function refresh(ws: string) {
  const { data: due } = await admin.rpc("integration_claim", { p_ws: ws, p_min_seconds: MIN_INTERVAL_S });
  const rows = (due ?? []) as { id: string; provider: string; config: Record<string, string>; secret: string; fail_count: number }[];
  await Promise.all(rows.map(async (r) => {
    const c = CONNECTORS[r.provider];
    if (!c) return;
    try {
      await report(r.id, true, await c.listAgents(r.config, JSON.parse(r.secret), { fetch }));
    } catch (e) {
      console.error("integrations: refresh failed", r.provider, e instanceof IntegrationError ? e.kind : "error");
      await fail(r.id, e, r.fail_count);
    }
  }));
  return { refreshed: rows.map((r) => r.provider) };
}

async function report(id: string, ok: boolean, agents: unknown[]) {
  await admin.rpc("integration_report", { p_id: id, p_ok: ok, p_health: "ok", p_detail: null, p_retry_after: null, p_agents: agents });
}
async function fail(id: string, e: unknown, failCount: number) {
  const o = outcomeOf(e, failCount);
  await admin.rpc("integration_report", {
    p_id: id, p_ok: false, p_health: o.health, p_detail: o.detail, p_retry_after: o.retryAfter.toISOString(), p_agents: null,
  });
}
