"use client";
// Settings → Users: who has access, in which team and with which role. Everyone sees the directory in People;
// this page is for those who manage people.
import { useEffect, useMemo, useState } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { toast } from "sonner";
import { Plus, Search, UserCheck, UserX } from "lucide-react";
import { useApp } from "../app-context";
import { Button, Card, ColorPicker, Empty, Field, Input, Sheet, SWATCHES } from "../ui";
import { Select } from "../pickers";
import { DEFAULT_PAGE_SIZE, PAGE_SIZES, Pagination } from "../pagination";
import { supabase } from "@/lib/supabase/client";
import { useCached } from "@/lib/cache";
import { peopleChanged } from "@/lib/org-people";
import { can, canEditPerson, canGrant, isOwner, type Person, type Team } from "@/lib/types";
import { cn } from "@/lib/cn";
import { notChanged, type P } from "./common";

type Draft = Partial<Person> & { full_name: string; display_name: string };
const COLS = "grid-cols-[minmax(0,2fr)_minmax(0,1.1fr)_minmax(0,1.2fr)_minmax(0,1fr)_minmax(0,1.8fr)_96px]";

export function UsersSection({ data, reload }: P) {
  const { me, workspace, workspaces } = useApp();
  const params = useSearchParams();
  const router = useRouter();
  const path = usePathname();
  const [edit, setEdit] = useState<Draft | null>(null);
  const [saving, setSaving] = useState(false);
  const [q, setQ] = useState("");
  const [team, setTeam] = useState("all");
  const [role, setRole] = useState("all");
  const [show, setShow] = useState("active");
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(DEFAULT_PAGE_SIZE);

  // Opened from the schedule or search: show that person once, then drop it from the address so saving doesn't reopen it.
  const wanted = params.get("edit");
  useEffect(() => {
    if (!wanted) return;
    const p = data.allPeople.find((x) => x.id === wanted);
    if (p && canEditPerson(me, p)) setEdit({ ...p });
    router.replace(`${path}?tab=users`, { scroll: false });
  }, [wanted, data, me, router, path]);

  const roleOf = (id: string | null | undefined) => data.roles.find((r) => r.id === id);
  const name = (arr: { id: string; name: string }[], id: string | null | undefined) => arr.find((x) => x.id === id)?.name;

  const list = useMemo(() => {
    const term = q.trim().toLowerCase();
    return data.allPeople.filter((p) =>
      (show === "inactive" ? !p.active : p.active)
      && (show !== "in" || !!p.auth_user_id) && (show !== "out" || !p.auth_user_id)
      && (team === "all" || (p.team_id ?? "none") === team) && (role === "all" || (p.role_id ?? "none") === role)
      && (!term || [p.full_name, p.display_name, p.email].some((x) => x?.toLowerCase().includes(term))));
  }, [data, q, team, role, show]);
  const pages = Math.max(1, Math.ceil(list.length / pageSize));
  const at = Math.min(page, pages);
  const shown = list.slice((at - 1) * pageSize, at * pageSize);
  const filter = (set: (v: string) => void) => (v: string) => { set(v); setPage(1); };

  // The database refuses these too; here they just aren't offered.
  const manageHere = canEditPerson(me, { workspace_id: workspace.id });
  const editing = edit?.id ? data.allPeople.find((p) => p.id === edit.id) : undefined;
  const owner = !!editing && isOwner(roleOf(editing.role_id));
  const above = !!editing && !canGrant(me, roleOf(editing.role_id)?.permissions);
  const self = !!editing && editing.id === me.id;
  const lockedRole = owner ? "The owner. Transfer the ownership in Settings → Organization." : self ? "Someone else has to change your role." : above ? "They have more access than you. Ask an owner or admin." : null;

  // Teams belong to a workspace, so moving someone needs the other one's teams.
  const ws = edit?.workspace_id ?? workspace.id;
  const otherTeams = useCached<Team[]>(edit && ws !== workspace.id ? `ws-teams:${ws}` : null, async () => {
    const { data: t, error } = await supabase().from("teams").select("*").eq("workspace_id", ws).order("sort");
    if (error) throw new Error(error.message);
    return (t ?? []) as Team[];
  });
  const teams = (ws === workspace.id ? data.teams : otherTeams.data ?? []).filter((t) => !t.archived || t.id === edit?.team_id);

  // A colour nobody has yet, so two people do not look the same on the schedule.
  const freeColor = SWATCHES.find((c) => !data.allPeople.some((p) => p.active && p.color === c)) ?? SWATCHES[0];

  const done = () => { setEdit(null); reload(); peopleChanged(); };

  async function save() {
    if (!edit) return;
    if (!edit.full_name.trim()) { toast.error("Add a name first"); return; }
    setSaving(true);
    const row = {
      org_id: me.org_id, workspace_id: ws,
      team_id: edit.team_id ?? null, position_id: edit.position_id ?? null,
      role_id: edit.role_id ?? data.roles.find((r) => r.name === "Agent")?.id ?? null,
      email: edit.email?.trim().toLowerCase() || null,
      full_name: edit.full_name.trim(),
      display_name: edit.display_name.trim() || edit.full_name.trim().split(" ")[0],
      color: edit.color ?? "#8b93ff",
      active: edit.active ?? true,
      sort: edit.sort ?? data.allPeople.length + 1,
    };
    const refused = notChanged(edit.id ? await supabase().from("people").update(row).eq("id", edit.id).select("id") : await supabase().from("people").insert(row).select("id"));
    setSaving(false);
    if (refused) { toast.error("Couldn't save", { description: refused }); return; }
    toast.success(edit.id ? "Saved" : `${row.display_name} added`);
    done();
  }

  async function setActive(p: Person, active: boolean) {
    setSaving(true);
    const refused = notChanged(await supabase().from("people").update({ active }).eq("id", p.id).select("id"));
    setSaving(false);
    if (refused) { toast.error("Couldn't update", { description: refused }); return; }
    toast.success(active ? `${p.display_name} is active again` : `${p.display_name} deactivated`, { description: active ? undefined : "They can't get in and are hidden from the schedule. History stays." });
    done();
  }

  return (
    <Card
      title="Users"
      description={`Everyone in ${workspace.name}, their role and whether they've signed in. A role decides what someone can do; a position is only their job title.`}
      actions={manageHere && <Button size="sm" variant="primary" onClick={() => setEdit({ full_name: "", display_name: "", team_id: data.teams.find((t) => !t.archived)?.id, color: freeColor })}><Plus size={14} /> Add person</Button>}
    >
      {!manageHere && <p className="mb-4 rounded-xl bg-surface-2 px-3 py-2 text-[12px] text-text-2">You manage people in your own workspace only, so this list is read-only.</p>}
      <div className="flex flex-wrap items-center gap-2">
        <div className="relative min-w-52 flex-1">
          <Search size={14} className="absolute left-3 top-3 text-text-3" />
          <Input aria-label="Search users" value={q} onChange={(e) => filter(setQ)(e.target.value)} placeholder="Name or email" className="pl-8" />
        </div>
        <Select ariaLabel="Team" className="w-40" value={team} onChange={filter(setTeam)} options={[{ value: "all", label: "All teams" }, ...data.teams.map((t) => ({ value: t.id, label: t.name, color: t.color })), { value: "none", label: "No team" }]} />
        <Select ariaLabel="Role" className="w-40" value={role} onChange={filter(setRole)} options={[{ value: "all", label: "All roles" }, ...data.roles.map((r) => ({ value: r.id, label: r.name })), { value: "none", label: "No role" }]} />
        <Select ariaLabel="Status" className="w-44" value={show} onChange={filter(setShow)} options={[{ value: "active", label: "Active" }, { value: "in", label: "Signed in" }, { value: "out", label: "Not signed in yet" }, { value: "inactive", label: "Deactivated" }]} />
      </div>
      <p className="mt-3 text-[12px] tabular-nums text-text-3">{list.length} {list.length === 1 ? "person" : "people"}</p>

      {list.length === 0 ? <div className="mt-2"><Empty title="Nobody matches">Change the filters to see more people.</Empty></div> : (
        <div className="mt-2 overflow-x-auto rounded-xl border border-line">
          <div className="min-w-[860px]">
            <div className={cn("grid gap-3 border-b border-line px-4 py-2.5 text-[11px] font-medium text-text-3", COLS)}>
              <span>Name</span><span>Team</span><span>Position</span><span>Role</span><span>Sign-in email</span><span>Sign-in</span>
            </div>
            {shown.map((p) => {
              const t = data.teams.find((x) => x.id === p.team_id), r = roleOf(p.role_id);
              return (
                <button
                  key={p.id}
                  disabled={!canEditPerson(me, p)}
                  onClick={() => setEdit({ ...p })}
                  className={cn("grid w-full items-center gap-3 border-b border-line px-4 py-2.5 text-left text-[13px] last:border-b-0 enabled:hover:bg-surface-2/50", COLS, !p.active && "opacity-50")}
                >
                  <span className="flex min-w-0 items-center gap-2.5">
                    <span aria-hidden className="grid size-7 shrink-0 place-items-center rounded-full text-[11px] font-semibold text-black/75" style={{ background: p.color }}>{p.display_name[0]}</span>
                    <span className="min-w-0">
                      <span className="block truncate font-medium">{p.full_name}{p.id === me.id && <span className="font-normal text-text-3"> (you)</span>}</span>
                      {p.display_name !== p.full_name && <span className="block truncate text-[11px] text-text-3">Shows as {p.display_name}</span>}
                      {p.off_rosters && <span className="block truncate text-[11px] text-text-3">Not on schedules or reports</span>}
                    </span>
                  </span>
                  <span className="flex min-w-0 items-center gap-1.5 text-text-2">{t && <span className="size-2 shrink-0 rounded-full" style={{ background: t.color }} />}<span className="truncate">{t?.name ?? "–"}</span></span>
                  <span className="truncate text-text-2">{name(data.positions, p.position_id) ?? "–"}</span>
                  <span className={cn("truncate", isOwner(r) ? "font-medium text-text" : "text-text-2")}>{r?.name ?? "–"}</span>
                  <span className={cn("truncate", p.email ? "text-text-2" : "text-text-3")}>{p.email ?? "Not set"}</span>
                  <span className={p.auth_user_id ? "text-ok" : "text-text-3"}>{p.auth_user_id ? "Signed in" : "Not yet"}</span>
                </button>
              );
            })}
          </div>
        </div>
      )}
      {list.length > PAGE_SIZES[0] && (
        <Pagination className="border-t-0" page={at} pageSize={pageSize} total={list.length} label="people" onPage={setPage} onPageSize={(n) => { setPageSize(n); setPage(1); }} />
      )}

      <Sheet
        open={!!edit}
        onOpenChange={(o) => !o && setEdit(null)}
        title={edit?.id ? `Edit ${editing?.full_name ?? "person"}` : "Add person"}
        subtitle={edit?.id ? undefined : "They get no email or invitation. Their email only decides which Google account opens this profile."}
        footer={<>
          <Button variant="primary" loading={saving} onClick={save}>Save</Button>
          <Button variant="ghost" onClick={() => setEdit(null)}>Cancel</Button>
          {editing && !self && !owner && !above && (
            <Button className="ml-auto" variant={editing.active ? "danger" : "secondary"} disabled={saving} onClick={() => setActive(editing, !editing.active)}>
              {editing.active ? <><UserX size={14} /> Deactivate</> : <><UserCheck size={14} /> Reactivate</>}
            </Button>
          )}
        </>}
      >
        {edit && (
          <div className="grid gap-4">
            <div className="flex items-end gap-3">
              <Field label="Full name" className="flex-1"><Input value={edit.full_name} onChange={(e) => setEdit({ ...edit, full_name: e.target.value })} autoFocus /></Field>
              <ColorPicker value={edit.color ?? "#8b93ff"} onChange={(c) => setEdit({ ...edit, color: c })} />
            </div>
            <Field label="Shows on the schedule as" hint="Short name for the grid. Leave empty to use the first name.">
              <Input value={edit.display_name} onChange={(e) => setEdit({ ...edit, display_name: e.target.value })} />
            </Field>
            <Field label="Google sign-in email" hint={editing?.auth_user_id ? "They have signed in before." : "When this person signs in with Google using this email, they're linked automatically."}>
              <Input type="email" disabled={above} value={edit.email ?? ""} onChange={(e) => setEdit({ ...edit, email: e.target.value })} placeholder="name@quiqup.com" />
            </Field>
            {workspaces.length > 1 && (
              <Field label="Workspace" hint={can(me, "org.manage") ? undefined : "Only an owner or admin can move someone to another workspace."}>
                <Select ariaLabel="Workspace" disabled={!can(me, "org.manage")} value={ws} onChange={(v) => setEdit({ ...edit, workspace_id: v, team_id: null })} options={workspaces.map((w) => ({ value: w.id, label: w.name }))} />
              </Field>
            )}
            <div className="grid grid-cols-2 gap-3">
              <Field label="Team"><Select ariaLabel="Team" value={edit.team_id ?? ""} onChange={(v) => setEdit({ ...edit, team_id: v || null })} options={[{ value: "", label: "No team" }, ...teams.map((t) => ({ value: t.id, label: t.name, color: t.color }))]} /></Field>
              <Field label="Position"><Select ariaLabel="Position" value={edit.position_id ?? ""} onChange={(v) => setEdit({ ...edit, position_id: v || null })} options={[{ value: "", label: "None" }, ...data.positions.map((x) => ({ value: x.id, label: x.name }))]} /></Field>
            </div>
            <Field label="Role" hint={lockedRole ?? "What they can do in the app. Change what a role allows in Roles and positions."}>
              <Select
                ariaLabel="Role" disabled={!!lockedRole} placeholder="Agent" value={edit.role_id ?? (edit.id ? "" : data.roles.find((r) => r.name === "Agent")?.id ?? "")}
                onChange={(v) => setEdit({ ...edit, role_id: v || null })}
                options={data.roles.filter((r) => r.id === editing?.role_id || (!isOwner(r) && canGrant(me, r.permissions))).map((r) => ({ value: r.id, label: r.name }))}
              />
            </Field>
          </div>
        )}
      </Sheet>
    </Card>
  );
}
