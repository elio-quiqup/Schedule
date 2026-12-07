// The shape every platform connector follows. Add a platform = add one file that exports a
// Connector and list it in ./index.ts. Plain TypeScript + fetch only, so it runs in the Edge
// Function (Deno) and in the app's unit tests (Node) alike.

/** How a status is coloured on Team status. */
export type Tone = "available" | "busy" | "away" | "offline" | "unknown";

/** One agent on a platform, with their current status in our words. */
export type PlatformAgent = {
  external_id: string;
  name: string | null;
  email: string | null;
  label: string;          // shown as-is, e.g. "Available", "Away (Unavailable)", "Ongoing call"
  tone: Tone;
  since: string | null;   // when the status started, if the platform says; else we track it
};

export type Ctx = { fetch: typeof fetch; timeoutMs?: number };

export interface Connector<C = Record<string, string>, S = Record<string, string>> {
  id: string;
  name: string;
  /** Check and tidy the non-secret settings (host, subdomain). Throws ConfigError. */
  parseConfig(input: Record<string, unknown>): C;
  /** Check the credentials the user typed. Throws ConfigError. */
  parseSecret(input: Record<string, unknown>): S;
  /** A safe reminder of which key is saved, e.g. "••••a1b2". */
  hint(secret: S): string;
  /** Every active agent and their status. Throws IntegrationError. */
  listAgents(config: C, secret: S, ctx: Ctx): Promise<PlatformAgent[]>;
}

/** Bad input in Settings (never sent to the platform). */
export class ConfigError extends Error {}

export type ErrorKind = "auth" | "forbidden" | "not_found" | "rate_limit" | "timeout" | "network" | "server" | "bad_response";

/** Something went wrong talking to the platform. Messages never contain credentials. */
export class IntegrationError extends Error {
  constructor(public kind: ErrorKind, message: string, public retryAfterSec?: number, public status?: number) {
    super(message);
  }
}

export const lastFour = (s: string) => `••••${s.trim().slice(-4)}`;

export function str(input: Record<string, unknown>, key: string): string {
  const v = input[key];
  return typeof v === "string" ? v.trim() : "";
}
