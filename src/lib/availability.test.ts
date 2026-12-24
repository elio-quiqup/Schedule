import { describe, expect, it, vi } from "vitest";
vi.mock("./supabase/client", () => ({ supabase: () => ({}) }));
import { warningText } from "./availability";

describe("warningText", () => {
  it("names who stays", () => {
    expect(warningText({ kind: "break", team: "CS", people: ["Ali", "Farah"] })).toEqual({
      title: "Only 2 left in CS", body: "If you take your break now, only Ali and Farah stay available on chats and calls.",
    });
    expect(warningText({ kind: "task", team: "CS", people: ["Ali"] }).body).toBe("If you start this task now, only Ali stays available on chats and calls.");
  });
  it("says when nobody is left", () => {
    const t = warningText({ kind: "meeting", team: "FF", people: [] });
    expect(t.title).toBe("Nobody else in FF is available");
    expect(t.body).toBe("If you go into your meeting now, no one is left on chats and calls.");
  });
});
