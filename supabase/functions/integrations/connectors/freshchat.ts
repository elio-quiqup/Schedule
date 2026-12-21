// Freshchat (chat). API: GET https://<account>.freshchat.com/v2/agents?page=<n>&items_per_page=100.
// Auth: Bearer API key (Admin → Configure → API Tokens). Each agent has availability_status
// (AVAILABLE | UNAVAILABLE), agent_status { id, name } (e.g. "Available", "Ongoing call",
// "After call work" or a custom status) and login_status. No webhooks for agent status: polled.
// Rate limits are per account per hour, so we poll at most every ~30 s per workspace.
import { getJson, firstArray } from "./http.ts";
import { ConfigError, IntegrationError, lastFour, str, type Connector, type PlatformAgent, type Tone } from "./types.ts";

export type FreshchatConfig = { host: string };
export type FreshchatSecret = { api_key: string };

const PAGE = 100;
const MAX_PAGES = 50;

/** "quiqup", "quiqup.freshchat.com" or "https://quiqup.freshchat.com/v2" → "quiqup.freshchat.com". */
export function freshchatHost(input: string): string {
  let h = input.trim().toLowerCase().replace(/^[a-z]+:\/\//, "").replace(/[/?#].*$/, "").replace(/:\d+$/, "");
  if (h && !h.includes(".")) h = `${h}.freshchat.com`;
  if (!/^([a-z0-9-]+\.)+freshchat\.com$/.test(h)) {
    throw new ConfigError("Use your Freshchat address, for example yourcompany.freshchat.com (Admin → API Tokens shows it).");
  }
  return h;
}

type Raw = {
  id?: unknown; email?: unknown; first_name?: unknown; last_name?: unknown;
  availability_status?: unknown; login_status?: unknown; is_deactivated?: unknown;
  agent_status?: { id?: unknown; name?: unknown } | null;
};

/** Freshchat's IntelliAssign statuses read "Active on Intelli Assign": keep the first words. */
export function shortFreshchatLabel(name: string): string {
  return name.replace(/\s+(on|in)\s+intelli\s*-?\s*assign\s*$/i, "").trim() || name;
}

export function freshchatStatus(a: Raw): { label: string; tone: Tone } {
  if (a.login_status === false) return { label: "Offline", tone: "offline" };
  const avail = String(a.availability_status ?? "").toUpperCase();
  const name = typeof a.agent_status?.name === "string" ? shortFreshchatLabel(a.agent_status.name.trim()) : "";
  if (name) {
    const tone: Tone = avail === "AVAILABLE" ? "available" : /call/i.test(name) ? "busy" : /offline|logged ?out/i.test(name) ? "offline" : "away";
    return { label: name, tone };
  }
  if (avail === "AVAILABLE") return { label: "Available", tone: "available" };
  if (avail === "UNAVAILABLE") return { label: "Unavailable", tone: "away" };
  return { label: "Unknown", tone: "unknown" };
}

export const freshchat: Connector<FreshchatConfig, FreshchatSecret> = {
  id: "freshchat",
  name: "Freshchat",
  parseConfig: (input) => ({ host: freshchatHost(str(input, "host")) }),
  parseSecret(input) {
    const api_key = str(input, "api_key");
    if (!api_key) throw new ConfigError("Enter the Freshchat API key.");
    return { api_key };
  },
  hint: (s) => lastFour(s.api_key),
  async listAgents(config, secret, ctx) {
    const auth = { Authorization: `Bearer ${secret.api_key}` };
    const out: PlatformAgent[] = [];
    const seen = new Set<string>();
    for (let page = 1; page <= MAX_PAGES; page++) {
      const body = await getJson(`https://${config.host}/v2/agents?page=${page}&items_per_page=${PAGE}`, auth, "Freshchat", ctx);
      const list = firstArray(body, ["agents", "data"]);
      if (!list) throw new IntegrationError("bad_response", "Freshchat's agent list wasn't in the expected format.");
      let fresh = 0;
      for (const a of list as Raw[]) {
        const id = String(a.id ?? "");
        if (!id || seen.has(id)) continue;
        seen.add(id); fresh++;
        if (a.is_deactivated === true) continue;
        const name = [a.first_name, a.last_name].filter((x) => typeof x === "string" && x.trim()).join(" ").trim();
        out.push({
          external_id: id,
          name: name || null,
          email: typeof a.email === "string" && a.email ? a.email.toLowerCase() : null,
          ...freshchatStatus(a), since: null,
        });
      }
      const pages = Number((body as { pagination?: { total_pages?: unknown } })?.pagination?.total_pages);
      if (fresh === 0 || (Number.isFinite(pages) ? page >= pages : list.length < PAGE)) break;
    }
    return out;
  },
};
