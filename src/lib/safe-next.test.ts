import { describe, expect, it } from "vitest";
import { safeNext } from "./safe-next";

const O = "https://quiqshift-quiqup.vercel.app";

describe("safeNext", () => {
  it("keeps pages on this site", () => {
    expect(safeNext("/schedule", O)).toBe("/schedule");
    expect(safeNext("/team-status?view=list", O)).toBe("/team-status?view=list");
    expect(safeNext("/tasks#today", O)).toBe("/tasks#today");
  });
  it("falls back to the schedule when there is nothing", () => {
    expect(safeNext(null, O)).toBe("/schedule");
    expect(safeNext("", O)).toBe("/schedule");
  });
  it("refuses other sites, however they are written", () => {
    for (const raw of [
      "https://evil.example",
      "evil.example",
      "//evil.example",
      "/\\evil.example",
      "/\t/evil.example",
      "/\n/evil.example",
      "/\r/evil.example",
      "\t//evil.example",
      " //evil.example",
      "/%09/evil.example",
      "javascript:alert(1)",
      "/.//evil.example",
      "/%2e//evil.example",
      "/%2E//evil.example",
      "/..//evil.example",
      "/../..//evil.example",
      "/a/..//evil.example",
      "/a/%2e%2e//evil.example",
      "/./%2e//evil.example",
    ]) {
      const out = safeNext(raw, O);
      expect(new URL(out, O).origin, raw).toBe(O);
    }
  });
  it("sends crafted links to the schedule rather than a near miss", () => {
    expect(safeNext("/\t/evil.example", O)).toBe("/schedule");
    expect(safeNext("/\\evil.example", O)).toBe("/schedule");
    expect(safeNext("/.//evil.example", O)).toBe("/schedule");
    expect(safeNext("/..//evil.example", O)).toBe("/schedule");
  });
});
