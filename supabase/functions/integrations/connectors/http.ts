// GET a JSON page from a platform with a timeout, turning every failure into an IntegrationError.
import { IntegrationError } from "./types.ts";

export async function getJson(
  url: string, headers: Record<string, string>, platform: string,
  { fetch: doFetch, timeoutMs = 8000 }: { fetch: typeof fetch; timeoutMs?: number },
): Promise<unknown> {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), timeoutMs);
  let res: Response;
  try {
    res = await doFetch(url, { headers: { Accept: "application/json", ...headers }, signal: ctl.signal });
  } catch (e) {
    const aborted = (e as { name?: string })?.name === "AbortError" || ctl.signal.aborted;
    throw aborted
      ? new IntegrationError("timeout", `${platform} didn't answer within ${Math.round(timeoutMs / 1000)} seconds.`)
      : new IntegrationError("network", `Couldn't reach ${platform}. Check the address.`);
  } finally {
    clearTimeout(timer);
  }
  if (res.status === 401) throw new IntegrationError("auth", `${platform} rejected the credentials. They may be wrong or expired.`, undefined, 401);
  if (res.status === 403) throw new IntegrationError("forbidden", `${platform} says these credentials can't read agents.`, undefined, 403);
  if (res.status === 404) throw new IntegrationError("not_found", `${platform} didn't recognise that account address.`, undefined, 404);
  if (res.status === 429) {
    throw new IntegrationError("rate_limit", `${platform} asked us to slow down.`, retryAfterSeconds(res.headers.get("retry-after")), 429);
  }
  if (res.status >= 500) throw new IntegrationError("server", `${platform} had a problem (error ${res.status}).`, undefined, res.status);
  if (!res.ok) throw new IntegrationError("bad_response", `${platform} answered with error ${res.status}.`, undefined, res.status);
  try {
    return await res.json();
  } catch {
    throw new IntegrationError("bad_response", `${platform} sent something that isn't JSON.`);
  }
}

/** Retry-After is either seconds or an HTTP date. */
export function retryAfterSeconds(v: string | null, now = Date.now()): number | undefined {
  if (!v) return undefined;
  const n = Number(v);
  if (Number.isFinite(n) && n >= 0) return Math.ceil(n);
  const t = Date.parse(v);
  return Number.isFinite(t) ? Math.max(0, Math.ceil((t - now) / 1000)) : undefined;
}

/** The first array in a response: the body itself, or a wrapper such as {agents: [...]} or {message: [...]}. */
export function firstArray(body: unknown, keys: string[]): unknown[] | null {
  if (Array.isArray(body)) return body;
  if (body && typeof body === "object") {
    for (const k of keys) {
      const v = (body as Record<string, unknown>)[k];
      if (Array.isArray(v)) return v;
    }
  }
  return null;
}
