import { describe, expect, it } from "vitest";
import { canGrant, type Me } from "./types";

const me = (...permissions: string[]) => ({ permissions }) as unknown as Me;

describe("canGrant", () => {
  it("nobody gives more than they have", () => {
    expect(canGrant(me("people.manage", "tasks.manage"), ["tasks.manage"])).toBe(true);
    expect(canGrant(me("people.manage"), ["tasks.manage"])).toBe(false);
    expect(canGrant(me("people.manage"), [])).toBe(true);
    expect(canGrant(null, ["tasks.manage"])).toBe(false);
  });
  it("managing the organization covers everything except full access", () => {
    expect(canGrant(me("org.manage"), ["settings.manage"])).toBe(true);
    expect(canGrant(me("org.manage"), ["*"])).toBe(false);
    expect(canGrant(me("*"), ["*"])).toBe(true);
  });
});
