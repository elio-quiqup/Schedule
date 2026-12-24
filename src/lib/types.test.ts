import { describe, expect, it } from "vitest";
import { canEditPerson, canGrant, isOwner, isWorkspaceManager, PERMISSION_GROUPS, PERMISSIONS, type Me } from "./types";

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

describe("roles", () => {
  it("every permission is listed once, in a group the role screen shows", () => {
    expect(new Set(PERMISSIONS.map((p) => p.key)).size).toBe(PERMISSIONS.length);
    expect(PERMISSIONS.every((p) => PERMISSION_GROUPS.includes(p.group))).toBe(true);
    expect(PERMISSION_GROUPS.every((g) => PERMISSIONS.some((p) => p.group === g))).toBe(true);
  });
  it("tells owners, admins and workspace managers apart", () => {
    expect(isOwner({ permissions: ["*"] })).toBe(true);
    expect(isWorkspaceManager({ permissions: ["*"] })).toBe(false);
    expect(isWorkspaceManager({ permissions: ["org.manage", "people.manage"] })).toBe(false);
    expect(isWorkspaceManager({ permissions: ["people.manage"] })).toBe(true);
    expect(isWorkspaceManager(undefined)).toBe(false);
  });
});

describe("canEditPerson", () => {
  const at = (workspace_id: string | null, ...permissions: string[]) => ({ permissions, workspace_id }) as unknown as Me;
  it("a manager edits people in their own workspace only", () => {
    expect(canEditPerson(at("a", "people.manage"), { workspace_id: "a" })).toBe(true);
    expect(canEditPerson(at("a", "people.manage"), { workspace_id: "b" })).toBe(false);
    expect(canEditPerson(at(null, "people.manage"), { workspace_id: null })).toBe(false);
    expect(canEditPerson(at("a"), { workspace_id: "a" })).toBe(false);
  });
  it("whoever manages the organization edits everyone", () => {
    expect(canEditPerson(at("a", "people.manage", "org.manage"), { workspace_id: "b" })).toBe(true);
    expect(canEditPerson(at(null, "*"), { workspace_id: null })).toBe(true);
  });
});
