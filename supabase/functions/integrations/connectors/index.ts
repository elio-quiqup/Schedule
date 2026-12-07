// The platforms Cadence can connect to. To add one: write a Connector (see ./types.ts), list it
// here, and add its settings fields in src/lib/integrations.ts. Nothing else changes.
import { maqsam } from "./maqsam.ts";
import { freshchat } from "./freshchat.ts";
import { IntegrationError, type Connector } from "./types.ts";

// Each connector has its own config/secret shape; here they're handled generically.
// deno-lint-ignore no-explicit-any
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export const CONNECTORS: Record<string, Connector<any, any>> = { maqsam, freshchat };

export type Outcome = { health: "auth_failed" | "rate_limited" | "error"; detail: string; retryAfter: Date };

/**
 * What a failed refresh means and when to try again:
 *   bad or expired credentials, wrong account → wait 15 min (a lead fixes it in Settings; saving retries at once)
 *   rate limited → wait what the platform asked (1 min if it didn't say; at most 1 h)
 *   timeouts and other errors → 30 s, 1, 2, 4, 8 min… up to 10 min
 */
export function outcomeOf(err: unknown, failCount: number, now = Date.now()): Outcome {
  const e = err instanceof IntegrationError ? err : new IntegrationError("network", "Something went wrong while refreshing.");
  const at = (sec: number) => new Date(now + sec * 1000);
  switch (e.kind) {
    case "auth":
    case "forbidden":
      return { health: "auth_failed", detail: e.message, retryAfter: at(15 * 60) };
    case "not_found":
      return { health: "error", detail: e.message, retryAfter: at(15 * 60) };
    case "rate_limit":
      return { health: "rate_limited", detail: e.message, retryAfter: at(Math.min(3600, Math.max(10, e.retryAfterSec ?? 60))) };
    default:
      return { health: "error", detail: e.message, retryAfter: at(Math.min(600, 30 * 2 ** Math.max(0, failCount))) };
  }
}
