/** request: the accepted overtime request that put it there. */
export type Segment = { start: string; end: string; request?: string };
export type Kind = "shift" | "off" | "leave" | "sick" | "pending_leave";

export type Person = {
  id: string; org_id: string; workspace_id: string | null; team_id: string | null; position_id: string | null;
  role_id: string | null; auth_user_id: string | null; email: string | null; full_name: string; display_name: string;
  color: string; sort: number; active: boolean;
  /** Left out of schedules, team status, reports and pickers (e.g. the Test Lead). Still signs in. */
  off_rosters?: boolean;
};
export type Role = { id: string; org_id: string; name: string; level: number; permissions: string[]; is_system: boolean };
export type Position = { id: string; org_id: string; name: string; sort: number };
export type Workspace = { id: string; org_id: string; name: string; timezone: string; week_starts_on: number; sort: number };
export type Team = { id: string; workspace_id: string; name: string; color: string; sort: number; archived: boolean };
export type Category = { id: string; workspace_id: string; name: string; color: string; sort: number; archived: boolean };
export type ShiftTemplate = {
  id: string; workspace_id: string; category_id: string | null; name: string; code: string | null;
  segments: Segment[]; break_minutes: number; color: string; requires_key: boolean; required_key_ids: string[];
  sort: number; archived: boolean;
  /** When a long break can be booked. null = from 2 hours after the start to 2 hours before the end. */
  break_from?: string | null; break_until?: string | null;
};
export type Tag = { id: string; workspace_id: string; name: string; description: string | null; color: string; sort: number; archived: boolean };
export type OfficeKey = { id: string; workspace_id: string; name: string; description: string | null; color: string; sort: number; archived: boolean };
export type KeyHolding = { id: string; key_id: string; person_id: string; since: string; until: string | null };
export type KeyLog = { id: string; key_id: string; person_id: string | null; actor_id: string | null; action: string; from_person_id?: string | null; shift_date: string | null; note: string | null; at: string };
export type LeaveType = { id: string; org_id: string; name: string; code: string; kind: "leave" | "sick" | "other"; color: string; paid: boolean; requires_approval: boolean; yearly_allowance: number | null; sort: number; archived: boolean };
/** Half a day of leave taken out of a shift, from an accepted request. Pending: the shift's hours are still the full ones.
 *  Approved: `segments` on the day are what is left; `segments` here is what the day had before. */
export type PartialLeave = { start: string; end: string; leave_type_id: string | null; status: "pending" | "approved"; segments?: Segment[] | null; request?: string };
export type Assignment = {
  id?: string; workspace_id: string; person_id: string; date: string; kind: Kind;
  shift_template_id: string | null; segments: Segment[] | null; overtime_segments: Segment[] | null;
  leave_type_id: string | null; location: "onsite" | "remote"; key_id: string | null; tag_ids: string[];
  partial_leave?: PartialLeave | null;
};
export type Note = { id?: string; workspace_id: string; person_id: string; date: string; visibility: "private" | "public"; body: string };
export type Week = { id: string; workspace_id: string; week_start: string; status: "draft" | "published"; version: number; has_unpublished_changes: boolean; published_at: string | null };
export type StaffingRule = { id: string; team_id: string; shift_template_id: string; weekday: number | null; min_people: number | null; max_people: number | null };
export type CoverageRule = { team_id: string; weekday: number; max_off: number | null };

export type Me = Person & { permissions: string[]; role_name: string | null; org_name: string; org_is_test: boolean };

export const can = (me: Me | null, perm: string) => !!me && (me.permissions.includes("*") || me.permissions.includes(perm));

/** May they hand out these permissions? Same rule as can_grant() in the database, which decides: nobody gives more than
 *  they have, and managing the organization covers everything except the Owner's full access. */
export const canGrant = (me: Me | null, perms: string[] = []) => perms.every((p) => can(me, p) || (p !== "*" && can(me, "org.manage")));

/** Any of these opens Settings; each page inside asks for its own. */
export const SETTINGS_PERMS = ["org.manage", "settings.manage", "people.manage"];

/** The one role with full access. It is only handed over (transfer_ownership), never picked from a list. */
export const isOwner = (r: Pick<Role, "permissions"> | null | undefined) => !!r?.permissions.includes("*");

/** Looks after a workspace: manages its people, without managing the whole organization. */
export const isWorkspaceManager = (r: Pick<Role, "permissions"> | null | undefined) =>
  !!r && !isOwner(r) && r.permissions.includes("people.manage") && !r.permissions.includes("org.manage");

/** May they change this person's profile? The database decides; here it only hides what it would refuse. */
export const canEditPerson = (me: Me | null, p: Pick<Person, "workspace_id">) =>
  can(me, "people.manage") && (can(me, "org.manage") || (!!me?.workspace_id && p.workspace_id === me.workspace_id));

export type PermissionGroup = "Schedule" | "Attendance" | "Tasks and announcements" | "Administration";
export const PERMISSION_GROUPS: PermissionGroup[] = ["Schedule", "Attendance", "Tasks and announcements", "Administration"];
export const PERMISSIONS: { key: string; group: PermissionGroup; label: string; hint: string }[] = [
  { key: "schedule.edit", group: "Schedule", label: "Edit schedule", hint: "Change draft cells" },
  { key: "schedule.publish", group: "Schedule", label: "Publish schedule", hint: "Make a week visible to agents" },
  { key: "schedule.counts", group: "Schedule", label: "See shift counts", hint: "Shift counts table and per-team “on shift” totals" },
  { key: "swaps.approve", group: "Schedule", label: "Approve swaps", hint: "Approve or reject shift swaps agents agreed between them" },
  { key: "leave.approve", group: "Schedule", label: "Approve leave", hint: "Approve or reject requests" },
  { key: "notes.private", group: "Schedule", label: "Private notes", hint: "Read and write planner-only notes" },
  { key: "keys.manage", group: "Schedule", label: "Manage keys", hint: "Assign keys to anyone" },
  { key: "attendance.manage", group: "Attendance", label: "Manage attendance", hint: "See the team, edit days, approve corrections" },
  { key: "attendance.self_edit", group: "Attendance", label: "Fix own attendance", hint: "Changes their own times without approval" },
  { key: "attendance.exempt", group: "Attendance", label: "Attendance optional", hint: "Doesn't have to check in; never flagged late or no-show" },
  { key: "tasks.manage", group: "Tasks and announcements", label: "Manage tasks", hint: "Templates, assigning, reassigning" },
  { key: "announcements.send", group: "Tasks and announcements", label: "Send announcements", hint: "Announcements to teams; with “Publish schedule”, also overtime and half-day requests" },
  { key: "people.manage", group: "Administration", label: "Manage people", hint: "Add people, change team, role or position, in their own workspace" },
  { key: "settings.manage", group: "Administration", label: "Manage settings", hint: "Shifts, tags, keys, staffing, preference rules" },
  { key: "org.manage", group: "Administration", label: "Manage organization", hint: "Workspaces, positions, roles, and people in every workspace" },
];
