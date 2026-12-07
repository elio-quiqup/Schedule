// What Team status shows per person, from the presence board the database returns.
import { describe, expect, it } from "vitest";
import { ago, sourceNotice, statusesFor, type PresenceBoard } from "./integrations";

const now = Date.parse("2026-12-07T10:00:00Z");
const iso = (minAgo: number) => new Date(now - minAgo * 60_000).toISOString();

const both: PresenceBoard = {
  sources: [
    { provider: "freshchat", health: "ok", last_sync_at: iso(0.2), retry_after: null },
    { provider: "maqsam", health: "ok", last_sync_at: iso(0.5), retry_after: null },
  ],
  rows: [
    { person_id: "farah", provider: "maqsam", label: "Away (Unavailable)", tone: "away", since: iso(12), seen_at: iso(0.5) },
    { person_id: "farah", provider: "freshchat", label: "Available", tone: "available", since: iso(40), seen_at: iso(0.2) },
    { person_id: "charbel", provider: "maqsam", label: "Busy", tone: "busy", since: iso(3), seen_at: iso(0.5) },
  ],
};

describe("statusesFor", () => {
  it("gives one status per enabled platform, with its source and time", () => {
    const s = statusesFor(both, "farah", now);
    expect(s.map((x) => [x.name, x.missing ? "missing" : x.label])).toEqual([["Freshchat", "Available"], ["Maqsam", "Away (Unavailable)"]]);
    expect(s.every((x) => !x.missing && !x.stale)).toBe(true);
  });
  it("says when someone isn't on a platform", () => {
    const s = statusesFor(both, "charbel", now);
    expect(s).toEqual([
      { provider: "freshchat", name: "Freshchat", missing: true },
      expect.objectContaining({ provider: "maqsam", label: "Busy", tone: "busy", missing: false }),
    ]);
  });
  it("shows nothing from a disabled integration (it isn't in sources)", () => {
    const onlyMaqsam: PresenceBoard = { sources: both.sources.filter((s) => s.provider === "maqsam"), rows: both.rows.filter((r) => r.provider === "maqsam") };
    expect(statusesFor(onlyMaqsam, "farah", now).map((x) => x.provider)).toEqual(["maqsam"]);
    expect(statusesFor({ sources: [], rows: [] }, "farah", now)).toEqual([]);
    expect(statusesFor(undefined, "farah", now)).toEqual([]);
  });
  it("marks statuses stale when the platform is failing or hasn't updated for 3 minutes", () => {
    const failing: PresenceBoard = { ...both, sources: [{ provider: "maqsam", health: "auth_failed", last_sync_at: iso(1), retry_after: null }] };
    expect(statusesFor(failing, "charbel", now)[0]).toMatchObject({ stale: true, label: "Busy" });
    const old: PresenceBoard = { ...both, sources: [{ provider: "maqsam", health: "ok", last_sync_at: iso(5), retry_after: null }] };
    expect(statusesFor(old, "charbel", now)[0]).toMatchObject({ stale: true });
  });
});

describe("sourceNotice", () => {
  it("explains failures without blocking the page", () => {
    expect(sourceNotice({ provider: "maqsam", health: "ok", last_sync_at: iso(0.5), retry_after: null }, now)).toBeNull();
    expect(sourceNotice({ provider: "maqsam", health: "auth_failed", last_sync_at: iso(1), retry_after: null }, now)).toMatch(/rejected/);
    expect(sourceNotice({ provider: "freshchat", health: "rate_limited", last_sync_at: iso(1), retry_after: null }, now)).toMatch(/slow down/);
    expect(sourceNotice({ provider: "freshchat", health: "error", last_sync_at: iso(1), retry_after: null }, now)).toMatch(/Couldn't reach Freshchat/);
    expect(sourceNotice({ provider: "maqsam", health: "ok", last_sync_at: iso(10), retry_after: null }, now)).toMatch(/haven't updated/);
  });
});

describe("ago", () => {
  it("reads naturally", () => {
    expect(ago(iso(0.2), now)).toBe("just now");
    expect(ago(iso(4), now)).toBe("4m ago");
    expect(ago(iso(130), now)).toBe("2h ago");
    expect(ago(null, now)).toBe("never");
  });
});
