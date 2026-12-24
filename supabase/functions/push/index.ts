// Edge Function "push": sends desktop alerts (Web Push).
// Only the database calls it (pg_net, right after a notification is saved), with a secret kept in Vault.
//   POST {}                    send everything waiting
//   POST { action: "init" }    once: make the signing keys and store them in Vault (never replaces them)
// Keys, browser addresses and message text are never logged or returned.
import { createClient } from "npm:@supabase/supabase-js@2.120.0";
import webpush from "npm:web-push@3.6.7";

// Supabase runtime: keeps working after the reply.
declare const EdgeRuntime: { waitUntil(p: Promise<unknown>): void };

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

function serviceKey(): string {
  const legacy = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (legacy) return legacy;
  try { return JSON.parse(Deno.env.get("SUPABASE_SECRET_KEYS") ?? "{}").default ?? ""; } catch { return ""; }
}
const admin = createClient(Deno.env.get("SUPABASE_URL")!, serviceKey(), { auth: { persistSession: false, autoRefreshToken: false } });

// The database already refuses other addresses; checked again here, right before calling out.
const ALLOWED = [/^fcm\.googleapis\.com$/, /(^|\.)push\.services\.mozilla\.com$/, /(^|\.)notify\.windows\.com$/, /(^|\.)push\.apple\.com$/];
const allowed = (endpoint: string) => {
  try { const u = new URL(endpoint); return u.protocol === "https:" && !u.port && !u.username && ALLOWED.some((r) => r.test(u.hostname)); } catch { return false; }
};

type Item = { id: string; title: string; body: string | null; href: string | null; endpoint: string; p256dh: string; auth: string; fresh: boolean };
type Claim = { keys: { public: string; private: string } | null; items: Item[] };

Deno.serve(async (req) => {
  if (req.method !== "POST") return json({ error: "Use POST" }, 405);
  const secret = req.headers.get("x-push-secret") ?? "";
  if (!/^[0-9a-f]{64}$/.test(secret)) return json({ error: "Not allowed" }, 401);
  const { data: ok } = await admin.rpc("push_check", { p_secret: secret });
  if (ok !== true) return json({ error: "Not allowed" }, 401);

  const body = await req.json().catch(() => ({})) as { action?: string };
  if (body.action === "init") {
    const k = webpush.generateVAPIDKeys();
    const { data: stored, error } = await admin.rpc("push_store_keys", { p_public: k.publicKey, p_private: k.privateKey });
    if (error) { console.error("push: storing keys failed", error.code); return json({ error: "Failed" }, 500); }
    return json({ created: stored });
  }

  // Answer at once and send afterwards: the database only waits a few seconds for a reply.
  EdgeRuntime.waitUntil(sendAll().catch((e) => console.error("push: stopped", e instanceof Error ? e.name : "error")));
  return json({ accepted: true }, 202);
});

// Google answers "gone" for the first several seconds of a new browser address, so those are tried again.
const RETRY_AFTER = [5_000, 10_000, 15_000, 25_000];
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function sendAll() {
  const retries: Promise<void>[] = [];
  await sendRounds(retries);
  await Promise.all(retries);
}

async function sendRounds(retries: Promise<void>[]) {
  for (let round = 0; round < 25; round++) {
    const { data, error } = await admin.rpc("push_claim");
    if (error) { console.error("push: claim failed", error.code); return; }
    const { keys, items } = data as Claim;
    if (!keys || !items.length) return;
    const gone: string[] = [];
    let sent = 0, failed = 0;
    // Returns false when the address was refused as gone.
    const send = async (it: Item): Promise<boolean> => {
      if (!allowed(it.endpoint)) return false;
      try {
        const r = webpush.generateRequestDetails(
          { endpoint: it.endpoint, keys: { p256dh: it.p256dh, auth: it.auth } },
          JSON.stringify({ id: it.id, title: it.title, body: it.body ?? "", href: it.href ?? "/home" }),
          { TTL: 12 * 3600, urgency: "high", vapidDetails: { subject: "https://quiqshift-quiqup.vercel.app", publicKey: keys.public, privateKey: keys.private } },
        );
        const res = await fetch(r.endpoint, { method: "POST", headers: r.headers as Record<string, string>, body: r.body as BodyInit, redirect: "error", signal: AbortSignal.timeout(10_000) });
        await res.body?.cancel();
        if (res.ok) sent++;
        else if (res.status === 404 || res.status === 410) return false; // alerts turned off there, or a brand-new address
        else { failed++; console.error("push: service answered", res.status); }
      } catch (e) { failed++; console.error("push: send failed", e instanceof Error ? e.name : "error"); }
      return true;
    };
    const again = async (it: Item) => {
      for (const [i, ms] of RETRY_AFTER.entries()) {
        await sleep(ms);
        if (await send(it)) { console.log(`push: new browser answered on retry ${i + 1}`); return; }
      }
      console.log("push: new browser never answered");
    };
    const first = async (it: Item) => {
      if (await send(it)) return;
      if (it.fresh) retries.push(again(it)); else gone.push(it.endpoint);
    };
    for (let i = 0; i < items.length; i += 20) await Promise.all(items.slice(i, i + 20).map(first));
    if (gone.length) await admin.rpc("push_forget", { p_endpoints: gone });
    console.log(`push: sent ${sent}, failed ${failed}, removed ${gone.length}`);
  }
}
