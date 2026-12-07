// Maqsam (calls). API: GET https://api.<base>/v1/agents, then /v1/agents/page/<n>, 100 per page.
// Auth: HTTP Basic with the Access Key ID and Access Secret (Account Settings → API Credentials).
// Docs list the state as "Available, Busy, Absent or any other user-defined state". The live API
// actually sends lower-case "available", "away" (with an awayReason) and "absent" as well, so the
// mapping is case-insensitive and shows the away reason. No webhooks: polled.
import { getJson, firstArray } from "./http.ts";
import { ConfigError, IntegrationError, lastFour, str, type Connector, type PlatformAgent, type Tone } from "./types.ts";

export type MaqsamConfig = { host: string };
export type MaqsamSecret = { key_id: string; secret: string };

const PAGE = 100;
const MAX_PAGES = 50;

/** "https://api.maqsam.com/v1/" → "maqsam.com". Only Maqsam hosts, so keys never go anywhere else. */
export function maqsamHost(input: string): string {
  let h = input.trim().toLowerCase().replace(/^[a-z]+:\/\//, "").replace(/[/?#].*$/, "").replace(/:\d+$/, "");
  if (h.startsWith("api.")) h = h.slice(4);
  if (!h) h = "maqsam.com";
  if (!/^([a-z0-9-]+\.)*maqsam\.com$/.test(h)) throw new ConfigError("Use the Maqsam address from Account Settings → API Credentials, for example maqsam.com.");
  return h;
}

export function maqsamStatus(state: unknown, awayReason?: unknown): { label: string; tone: Tone } {
  const raw = typeof state === "string" ? state.trim() : "";
  const s = raw.toLowerCase();
  const reason = typeof awayReason === "string" ? awayReason.trim() : "";
  if (s === "available") return { label: "Available", tone: "available" };
  if (s === "busy") return { label: "Busy", tone: "busy" };
  if (s === "away") return { label: reason && reason.toLowerCase() !== "away" ? `Away (${reason})` : "Away", tone: "away" };
  if (s === "absent") return { label: "Absent", tone: "offline" };
  if (!s) return { label: "Unknown", tone: "unknown" };
  return { label: raw[0].toUpperCase() + raw.slice(1), tone: "away" };   // a user-defined state
}

type Raw = { identifier?: unknown; id?: unknown; name?: unknown; email?: unknown; active?: unknown; state?: unknown; awayReason?: unknown };

export const maqsam: Connector<MaqsamConfig, MaqsamSecret> = {
  id: "maqsam",
  name: "Maqsam",
  parseConfig: (input) => ({ host: maqsamHost(str(input, "host")) }),
  parseSecret(input) {
    const key_id = str(input, "key_id"), secret = str(input, "secret");
    if (!key_id || !secret) throw new ConfigError("Enter both the Access Key ID and the Access Secret.");
    return { key_id, secret };
  },
  hint: (s) => lastFour(s.key_id),
  async listAgents(config, secret, ctx) {
    const auth = { Authorization: `Basic ${btoa(`${secret.key_id}:${secret.secret}`)}` };
    const out: PlatformAgent[] = [];
    const seen = new Set<string>();
    for (let page = 1; page <= MAX_PAGES; page++) {
      const url = `https://api.${config.host}/v1/agents${page > 1 ? `/page/${page}` : ""}`;
      let body: unknown;
      try {
        body = await getJson(url, auth, "Maqsam", ctx);
      } catch (e) {
        if (page > 1 && e instanceof IntegrationError && e.kind === "not_found") break;   // no more pages
        throw e;
      }
      const list = firstArray(body, ["message", "agents", "data", "result"]);
      if (!list) throw new IntegrationError("bad_response", "Maqsam's agent list wasn't in the expected format.");
      let fresh = 0;
      for (const a of list as Raw[]) {
        const id = String(a.identifier ?? a.id ?? "");
        if (!id || seen.has(id)) continue;
        seen.add(id); fresh++;
        if (a.active === false) continue;                 // deactivated accounts
        const { label, tone } = maqsamStatus(a.state, a.awayReason);
        out.push({
          external_id: id,
          name: typeof a.name === "string" ? a.name : null,
          email: typeof a.email === "string" && a.email ? a.email.toLowerCase() : null,
          label, tone, since: null,                         // Maqsam doesn't say since when
        });
      }
      if (list.length < PAGE || fresh === 0) break;      // last page (or paging not supported)
    }
    return out;
  },
};
