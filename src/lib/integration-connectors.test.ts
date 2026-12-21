// Connector tests with mocked platform answers (no network). The Maqsam fixture mirrors the shape
// the live API returns today (lower-case states, awayReason), which differs from its docs.
import { describe, expect, it, vi } from "vitest";
import { maqsam, maqsamHost, maqsamStatus } from "../../supabase/functions/integrations/connectors/maqsam.ts";
import { freshchat, freshchatHost, freshchatStatus } from "../../supabase/functions/integrations/connectors/freshchat.ts";
import { CONNECTORS, outcomeOf } from "../../supabase/functions/integrations/connectors/index.ts";
import { retryAfterSeconds } from "../../supabase/functions/integrations/connectors/http.ts";
import { ConfigError, IntegrationError } from "../../supabase/functions/integrations/connectors/types.ts";

type Reply = { status?: number; body?: unknown; headers?: Record<string, string> } | Error;
/** A fake fetch answering by URL; records what was asked. */
function fakeFetch(routes: Record<string, Reply>) {
  const calls: { url: string; headers: Record<string, string> }[] = [];
  const fn = vi.fn(async (url: string, init?: RequestInit) => {
    calls.push({ url, headers: (init?.headers ?? {}) as Record<string, string> });
    const r = routes[url];
    if (!r) return new Response("not found", { status: 404 });
    if (r instanceof Error) throw r;
    return new Response(typeof r.body === "string" ? r.body : JSON.stringify(r.body ?? {}), { status: r.status ?? 200, headers: r.headers });
  });
  return { fetch: fn as unknown as typeof fetch, calls };
}

const mqAgent = (id: string, state: string, extra: Record<string, unknown> = {}) => ({
  identifier: id, email: `${id}@Example.com`, name: `Agent ${id}`, active: true, groups: [], state, awayReason: null, ...extra,
});

describe("Maqsam status mapping", () => {
  it("maps the states the API returns, case-insensitively", () => {
    expect(maqsamStatus("available")).toEqual({ label: "Available", tone: "available" });
    expect(maqsamStatus("Available")).toEqual({ label: "Available", tone: "available" });
    expect(maqsamStatus("busy")).toEqual({ label: "Busy", tone: "busy" });
    expect(maqsamStatus("absent")).toEqual({ label: "Absent", tone: "offline" });
  });
  it("shows the away reason", () => {
    expect(maqsamStatus("away", "Unavailable")).toEqual({ label: "Away (Unavailable)", tone: "away" });
    expect(maqsamStatus("away", "Away")).toEqual({ label: "Away", tone: "away" });
    expect(maqsamStatus("away", null)).toEqual({ label: "Away", tone: "away" });
  });
  it("keeps user-defined states and flags missing ones", () => {
    expect(maqsamStatus("training")).toEqual({ label: "Training", tone: "away" });
    expect(maqsamStatus(undefined)).toEqual({ label: "Unknown", tone: "unknown" });
  });
});

describe("Maqsam connector", () => {
  const cfg = { host: "maqsam.com" }, sec = { key_id: "KEYID", secret: "S3CRET" };

  it("only accepts Maqsam addresses", () => {
    expect(maqsamHost("https://api.maqsam.com/v1/agents")).toBe("maqsam.com");
    expect(maqsamHost("")).toBe("maqsam.com");
    expect(maqsamHost("ksa.maqsam.com")).toBe("ksa.maqsam.com");
    expect(() => maqsamHost("evil.example.com")).toThrow(ConfigError);
    expect(() => maqsamHost("maqsam.com.evil.io")).toThrow(ConfigError);
  });
  it("requires both credentials and hints only the last 4 characters", () => {
    expect(() => maqsam.parseSecret({ key_id: "x" })).toThrow(ConfigError);
    expect(maqsam.hint(sec)).toBe("••••EYID");
  });
  it("lists active agents with Basic auth, mapped statuses and lower-case emails", async () => {
    const { fetch, calls } = fakeFetch({ "https://api.maqsam.com/v1/agents": { body: { result: "success", message: [
      mqAgent("a1", "available"), mqAgent("a2", "away", { awayReason: "Unavailable" }), mqAgent("a3", "absent"),
      mqAgent("a4", "available", { active: false }),
    ] } } });
    const agents = await maqsam.listAgents(cfg, sec, { fetch });
    expect(agents.map((a) => [a.external_id, a.label, a.tone, a.email])).toEqual([
      ["a1", "Available", "available", "a1@example.com"],
      ["a2", "Away (Unavailable)", "away", "a2@example.com"],
      ["a3", "Absent", "offline", "a3@example.com"],
    ]);
    expect(calls[0].headers.Authorization).toBe(`Basic ${btoa("KEYID:S3CRET")}`);
  });
  it("accepts a bare array too, and follows pages until a short one", async () => {
    const page1 = Array.from({ length: 100 }, (_, i) => mqAgent(`p1-${i}`, "absent"));
    const { fetch, calls } = fakeFetch({
      "https://api.maqsam.com/v1/agents": { body: page1 },
      "https://api.maqsam.com/v1/agents/page/2": { body: [mqAgent("p2-0", "busy")] },
    });
    const agents = await maqsam.listAgents(cfg, sec, { fetch });
    expect(agents).toHaveLength(101);
    expect(calls).toHaveLength(2);
  });
  it("stops when a next page is missing or repeats the first", async () => {
    const page1 = Array.from({ length: 100 }, (_, i) => mqAgent(`x${i}`, "absent"));
    const missing = fakeFetch({ "https://api.maqsam.com/v1/agents": { body: page1 } });
    expect(await maqsam.listAgents(cfg, sec, { fetch: missing.fetch })).toHaveLength(100);
    const same = fakeFetch({ "https://api.maqsam.com/v1/agents": { body: page1 }, "https://api.maqsam.com/v1/agents/page/2": { body: page1 } });
    expect(await maqsam.listAgents(cfg, sec, { fetch: same.fetch })).toHaveLength(100);
  });
  it("turns platform failures into clear errors without leaking the secret", async () => {
    const unauthorized = fakeFetch({ "https://api.maqsam.com/v1/agents": { status: 401, body: { message: "Unauthorized" } } });
    const err = await maqsam.listAgents(cfg, sec, { fetch: unauthorized.fetch }).catch((e) => e);
    expect(err).toBeInstanceOf(IntegrationError);
    expect(err.kind).toBe("auth");
    expect(String(err.message)).not.toContain("S3CRET");
    const down = fakeFetch({ "https://api.maqsam.com/v1/agents": { status: 500, body: {} } });
    expect((await maqsam.listAgents(cfg, sec, { fetch: down.fetch }).catch((e) => e)).kind).toBe("server");
    const odd = fakeFetch({ "https://api.maqsam.com/v1/agents": { body: { result: "success" } } });
    expect((await maqsam.listAgents(cfg, sec, { fetch: odd.fetch }).catch((e) => e)).kind).toBe("bad_response");
    const offline = fakeFetch({ "https://api.maqsam.com/v1/agents": new TypeError("fetch failed") });
    expect((await maqsam.listAgents(cfg, sec, { fetch: offline.fetch }).catch((e) => e)).kind).toBe("network");
  });
  it("times out", async () => {
    const hang = (async (_url: string, init?: RequestInit) => new Promise((_, reject) => {
      init?.signal?.addEventListener("abort", () => reject(Object.assign(new Error("aborted"), { name: "AbortError" })));
    })) as unknown as typeof fetch;
    const err = await maqsam.listAgents(cfg, sec, { fetch: hang, timeoutMs: 20 }).catch((e) => e);
    expect(err.kind).toBe("timeout");
  });
});

describe("Freshchat status mapping", () => {
  it("uses the named status, coloured by availability", () => {
    expect(freshchatStatus({ availability_status: "AVAILABLE", login_status: true, agent_status: { id: "1", name: "Available" } }))
      .toEqual({ label: "Available", tone: "available" });
    expect(freshchatStatus({ availability_status: "UNAVAILABLE", login_status: true, agent_status: { name: "Ongoing call" } }))
      .toEqual({ label: "Ongoing call", tone: "busy" });
    expect(freshchatStatus({ availability_status: "UNAVAILABLE", login_status: true, agent_status: { name: "After call work" } }))
      .toEqual({ label: "After call work", tone: "busy" });
    expect(freshchatStatus({ availability_status: "UNAVAILABLE", login_status: true, agent_status: { name: "Lunch" } }))
      .toEqual({ label: "Lunch", tone: "away" });
  });
  it("shortens IntelliAssign statuses", () => {
    expect(freshchatStatus({ availability_status: "AVAILABLE", login_status: true, agent_status: { name: "Active on Intelli Assign" } }))
      .toEqual({ label: "Active", tone: "available" });
    expect(freshchatStatus({ availability_status: "UNAVAILABLE", login_status: true, agent_status: { name: "Inactive on IntelliAssign" } }))
      .toEqual({ label: "Inactive", tone: "away" });
  });
  it("falls back to availability, and logged-out agents are offline", () => {
    expect(freshchatStatus({ availability_status: "AVAILABLE" })).toEqual({ label: "Available", tone: "available" });
    expect(freshchatStatus({ availability_status: "UNAVAILABLE" })).toEqual({ label: "Unavailable", tone: "away" });
    expect(freshchatStatus({ availability_status: "AVAILABLE", login_status: false })).toEqual({ label: "Offline", tone: "offline" });
    expect(freshchatStatus({})).toEqual({ label: "Unknown", tone: "unknown" });
  });
});

describe("Freshchat connector", () => {
  const cfg = { host: "acme.freshchat.com" }, sec = { api_key: "fc-key-1234" };
  const url = (p: number) => `https://acme.freshchat.com/v2/agents?page=${p}&items_per_page=100`;
  const fcAgent = (id: string, extra: Record<string, unknown> = {}) => ({
    id, email: `${id}@example.com`, first_name: "Agent", last_name: id, availability_status: "AVAILABLE", login_status: true,
    agent_status: { id: "s1", name: "Available" }, is_deactivated: false, ...extra,
  });

  it("only accepts Freshchat addresses", () => {
    expect(freshchatHost("acme")).toBe("acme.freshchat.com");
    expect(freshchatHost("https://acme.freshchat.com/v2/")).toBe("acme.freshchat.com");
    expect(freshchatHost("api.eu.freshchat.com")).toBe("api.eu.freshchat.com");
    expect(() => freshchatHost("acme.example.com")).toThrow(ConfigError);
    expect(() => freshchat.parseSecret({ api_key: " " })).toThrow(ConfigError);
  });
  it("lists active agents over all pages with a Bearer key", async () => {
    const { fetch, calls } = fakeFetch({
      [url(1)]: { body: { agents: [fcAgent("1"), fcAgent("2", { is_deactivated: true })], pagination: { total_pages: 2, current_page: 1 } } },
      [url(2)]: { body: { agents: [fcAgent("3", { availability_status: "UNAVAILABLE", agent_status: { name: "Ongoing call" } })], pagination: { total_pages: 2, current_page: 2 } } },
    });
    const agents = await freshchat.listAgents(cfg, sec, { fetch });
    expect(agents.map((a) => [a.external_id, a.name, a.label, a.tone])).toEqual([
      ["1", "Agent 1", "Available", "available"],
      ["3", "Agent 3", "Ongoing call", "busy"],
    ]);
    expect(calls[0].headers.Authorization).toBe("Bearer fc-key-1234");
  });
  it("reports rate limits with the wait the platform asked for", async () => {
    const { fetch } = fakeFetch({ [url(1)]: { status: 429, body: {}, headers: { "Retry-After": "120" } } });
    const err = await freshchat.listAgents(cfg, sec, { fetch }).catch((e) => e);
    expect(err.kind).toBe("rate_limit");
    expect(err.retryAfterSec).toBe(120);
  });
  it("reports expired keys and wrong accounts", async () => {
    const expired = fakeFetch({ [url(1)]: { status: 401, body: { message: "token expired" } } });
    expect((await freshchat.listAgents(cfg, sec, { fetch: expired.fetch }).catch((e) => e)).kind).toBe("auth");
    const forbidden = fakeFetch({ [url(1)]: { status: 403, body: {} } });
    expect((await freshchat.listAgents(cfg, sec, { fetch: forbidden.fetch }).catch((e) => e)).kind).toBe("forbidden");
    const wrong = fakeFetch({});
    expect((await freshchat.listAgents(cfg, sec, { fetch: wrong.fetch }).catch((e) => e)).kind).toBe("not_found");
  });
});

describe("refresh outcomes and back-off", () => {
  const now = Date.parse("2026-12-07T10:00:00Z");
  const wait = (o: { retryAfter: Date }) => (o.retryAfter.getTime() - now) / 1000;
  it("waits 15 minutes on bad credentials", () => {
    const o = outcomeOf(new IntegrationError("auth", "rejected"), 0, now);
    expect(o.health).toBe("auth_failed");
    expect(wait(o)).toBe(900);
  });
  it("honours Retry-After, within 10 s – 1 h, 60 s by default", () => {
    expect(wait(outcomeOf(new IntegrationError("rate_limit", "slow", 120), 0, now))).toBe(120);
    expect(wait(outcomeOf(new IntegrationError("rate_limit", "slow"), 0, now))).toBe(60);
    expect(wait(outcomeOf(new IntegrationError("rate_limit", "slow", 99999), 0, now))).toBe(3600);
    expect(outcomeOf(new IntegrationError("rate_limit", "slow"), 0, now).health).toBe("rate_limited");
  });
  it("backs off exponentially on timeouts and errors, up to 10 minutes", () => {
    expect([0, 1, 2, 3, 4, 5, 9].map((n) => wait(outcomeOf(new IntegrationError("timeout", "t"), n, now)))).toEqual([30, 60, 120, 240, 480, 600, 600]);
    expect(outcomeOf(new Error("boom"), 0, now).health).toBe("error");
  });
  it("parses Retry-After dates", () => {
    expect(retryAfterSeconds("Mon, 07 Dec 2026 10:01:00 GMT", now)).toBe(60);
    expect(retryAfterSeconds("abc", now)).toBeUndefined();
  });
  it("every listed connector has an id matching its key", () => {
    for (const [k, c] of Object.entries(CONNECTORS)) expect(c.id).toBe(k);
  });
});
