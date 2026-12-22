// Where to send someone after sign-in: only a page on this site, otherwise the schedule.
// Checked three times: the raw text must be a plain path (no "//", backslashes, tabs or newlines, which the URL
// parser would drop or turn into "//other-site"), and the parsed result must still be on this site, and so must the path we hand back.
const FALLBACK = "/schedule";

export function safeNext(raw: string | null | undefined, origin: string): string {
  if (!raw || !raw.startsWith("/") || raw.startsWith("//")) return FALLBACK;
  if (/[\\\u0000-\u001f\u007f]/.test(raw)) return FALLBACK;
  let dest: URL;
  try {
    dest = new URL(raw, origin);
  } catch {
    return FALLBACK;
  }
  if (dest.origin !== new URL(origin).origin) return FALLBACK;
  // Check what is actually returned too: "/.//x" or "/..//x" parse on this site but collapse to "//x",
  // which a browser reads as another site.
  const out = dest.pathname + dest.search + dest.hash;
  if (!out.startsWith("/") || out.startsWith("//") || out.includes("\\")) return FALLBACK;
  if (new URL(out, origin).origin !== new URL(origin).origin) return FALLBACK;
  return out;
}
