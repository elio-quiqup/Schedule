"use client";
import { useEffect, useMemo, useState } from "react";
import { useSearchParams } from "next/navigation";
import * as CM from "@radix-ui/react-context-menu";
import { toast } from "sonner";
import { Plus, Pencil, UserX, UserCheck, Search, Link2 } from "lucide-react";
import { useApp } from "./app-context";
import { Button, ColorPicker, Field, Input, Sheet, Skeleton, SWATCHES, Switch } from "./ui";
import { supabase } from "@/lib/supabase/client";
import { useWorkspaceData } from "@/lib/use-workspace-data";
import { can, canGrant, type Person } from "@/lib/types";
import { cn } from "@/lib/cn";
import { DEFAULT_PAGE_SIZE, PAGE_SIZES, Pagination } from "./pagination";
import { Select as ThemedSelect } from "./pickers";

type Draft = Partial<Person> & { full_name: string; display_name: string };

export function PeoplePage() {
  const { me, workspace } = useApp();
  const manage = can(me, "people.manage");
  const { data, reload } = useWorkspaceData(workspace.id);
  const params = useSearchParams();
  const [edit, setEdit] = useState<Draft | null>(null);
  const [saving, setSaving] = useState(false);
  const [q, setQ] = useState("");
  const [showInactive, setShowInactive] = useState(false);

  useEffect(() => {
    const id = params.get("edit");
    if (id && data) { const p = data.allPeople.find((x) => x.id === id); if (p) setEdit({ ...p }); }
  }, [params, data]);

  const list = useMemo(
    () => (data?.allPeople ?? []).filter((p) => (showInactive || p.active) && (!q || p.full_name.toLowerCase().includes(q.toLowerCase()))),
    [data, q, showInactive],
  );
  // People are already loaded for the whole workspace (the schedule needs them),
  // so this list pages in memory after filtering.
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(DEFAULT_PAGE_SIZE);
  const pages = Math.max(1, Math.ceil(list.length / pageSize));
  const shown = list.slice((Math.min(page, pages) - 1) * pageSize, Math.min(page, pages) * pageSize);
  if (!data) return <div className="p-6"><Skeleton className="h-8 w-40" /><Skeleton className="mt-6 h-64" /></div>;

  const name = (arr: { id: string; name: string }[], id: string | null | undefined) => arr.find((x) => x.id === id)?.name ?? "—";

  // A colour nobody has yet, so two people do not look the same on the schedule.
  const freeColor = SWATCHES.find((c) => !data.allPeople.some((p) => p.active && p.color === c)) ?? SWATCHES[0];

  // The database refuses these too; here they just aren't offered.
  const roleOf = (id: string | null | undefined) => data.roles.find((r) => r.id === id);
  const above = (p: Person) => !canGrant(me, roleOf(p.role_id)?.permissions);
  const editing = edit?.id ? data.allPeople.find((p) => p.id === edit.id) : undefined;
  const editingAbove = !!editing && above(editing);
  const noRole = editing?.id === me.id ? "Someone else has to change your role." : editingAbove ? "They have more access than you. Ask an owner or admin." : null;

  async function save() {
    if (!edit) return;
    if (!edit.full_name.trim()) { toast.error("Add a name first"); return; }
    setSaving(true);
    const row = {
      org_id: me.org_id,
      workspace_id: edit.workspace_id ?? workspace.id,
      team_id: edit.team_id ?? null,
      position_id: edit.position_id ?? null,
      role_id: edit.role_id ?? data!.roles.find((r) => r.name === "Agent")?.id ?? null,
      email: edit.email?.trim().toLowerCase() || null,
      full_name: edit.full_name.trim(),
      display_name: edit.display_name.trim() || edit.full_name.trim().split(" ")[0],
      color: edit.color ?? "#8b93ff",
      active: edit.active ?? true,
      sort: edit.sort ?? (data!.allPeople.length + 1),
    };
    const res = edit.id ? await supabase().from("people").update(row).eq("id", edit.id) : await supabase().from("people").insert(row);
    setSaving(false);
    if (res.error) { toast.error("Couldn't save", { description: res.error.message }); return; }
    toast.success(edit.id ? "Saved" : `${row.display_name} added`);
    setEdit(null);
    reload();
  }

  async function setActive(p: Person, active: boolean) {
    const { error } = await supabase().from("people").update({ active }).eq("id", p.id);
    if (error) toast.error("Couldn't update", { description: error.message });
    else { toast.success(active ? `${p.display_name} is active again` : `${p.display_name} deactivated`, { description: active ? undefined : "They're hidden from the schedule. History stays." }); reload(); }
  }

  return (
    <div className="px-6 pb-12 pt-5">
      <div className="flex flex-wrap items-center gap-3">
        <h1 className="text-[24px] font-semibold tracking-tight">People</h1>
        <span className="text-[13px] text-text-3">{list.length} people</span>
        <div className="ml-auto flex items-center gap-2">
          <label className="flex items-center gap-2 text-[12px] text-text-2">Show inactive <Switch checked={showInactive} onChange={(v) => { setShowInactive(v); setPage(1); }} label="Show inactive" /></label>
          <div className="relative">
            <Search size={14} className="absolute left-3 top-3 text-text-3" />
            <Input value={q} onChange={(e) => { setQ(e.target.value); setPage(1); }} placeholder="Search" className="h-9 w-48 pl-8" />
          </div>
          {manage && <Button size="sm" variant="primary" onClick={() => setEdit({ full_name: "", display_name: "", team_id: data.teams[0]?.id, color: freeColor })}><Plus size={14} /> Add person</Button>}
        </div>
      </div>

      <div className="mt-5 overflow-hidden rounded-2xl border border-line bg-surface">
        <div className="grid grid-cols-[2fr_1fr_1.2fr_1fr_1.6fr] border-b border-line px-4 py-2.5 text-[11px] font-medium text-text-3">
          <span>Name</span><span>Team</span><span>Position</span><span>Role</span><span>Sign-in email</span>
        </div>
        {shown.map((p, i) => (
          <CM.Root key={p.id}>
            <CM.Trigger asChild disabled={!manage}>
              <button
                onClick={() => manage && setEdit({ ...p })}
                className={cn("grid w-full grid-cols-[2fr_1fr_1.2fr_1fr_1.6fr] items-center border-b border-line px-4 py-2.5 text-left text-[13px] last:border-b-0 hover:bg-surface-2/50", !p.active && "opacity-50")}
                style={{ animationDelay: `${Math.min(i, 12) * 18}ms` }}
              >
                <span className="flex items-center gap-2.5">
                  <span className="grid size-7 place-items-center rounded-full text-[11px] font-semibold text-black/75" style={{ background: p.color }}>{p.display_name[0]}</span>
                  <span>
                    <span className="block font-medium">{p.full_name}</span>
                    {p.display_name !== p.full_name && <span className="block text-[11px] text-text-3">Shows as {p.display_name}</span>}
                    {p.off_rosters && <span className="block text-[11px] text-text-3">Not on schedules or reports</span>}
                  </span>
                </span>
                <span className="text-text-2">{name(data.teams, p.team_id)}</span>
                <span className="text-text-2">{name(data.positions, p.position_id)}</span>
                <span className="text-text-2">{name(data.roles, p.role_id)}</span>
                <span className="flex items-center gap-1.5 truncate text-text-2">
                  {p.email ?? <span className="text-text-3">Not set</span>}
                  {p.auth_user_id && <span title="Linked to a sign-in"><Link2 size={12} className="text-ok" /></span>}
                </span>
              </button>
            </CM.Trigger>
            <CM.Portal>
              <CM.Content className="menu-panel anim-pop">
                <div className="menu-label">{p.full_name}</div>
                <CM.Item className="menu-item" onSelect={() => setEdit({ ...p })}><Pencil size={14} /> Edit</CM.Item>
                {p.id !== me.id && !above(p) && (p.active
                  ? <CM.Item className="menu-item text-bad" onSelect={() => setActive(p, false)}><UserX size={14} /> Deactivate</CM.Item>
                  : <CM.Item className="menu-item" onSelect={() => setActive(p, true)}><UserCheck size={14} /> Reactivate</CM.Item>)}
              </CM.Content>
            </CM.Portal>
          </CM.Root>
        ))}
      </div>
      {list.length > PAGE_SIZES[0] && (
        <Pagination
          className="border-t-0"
          page={Math.min(page, pages)} pageSize={pageSize} total={list.length} label="people"
          onPage={setPage} onPageSize={(n) => { setPageSize(n); setPage(1); }}
        />
      )}

      <Sheet
        open={!!edit}
        onOpenChange={(o) => !o && setEdit(null)}
        title={edit?.id ? `Edit ${edit.full_name}` : "Add person"}
        footer={<><Button variant="primary" loading={saving} onClick={save}>Save</Button><Button variant="ghost" onClick={() => setEdit(null)}>Cancel</Button></>}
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
            <Field label="Google sign-in email" hint="When this person signs in with Google using this email, they're linked automatically.">
              <Input type="email" disabled={editingAbove} value={edit.email ?? ""} onChange={(e) => setEdit({ ...edit, email: e.target.value })} placeholder="name@quiqup.com" />
            </Field>
            <div className="grid grid-cols-2 gap-3">
              <Field label="Workspace">
                <Select value={edit.workspace_id ?? workspace.id} onChange={(v) => setEdit({ ...edit, workspace_id: v })} options={[workspace]} />
              </Field>
              <Field label="Team"><Select value={edit.team_id ?? ""} onChange={(v) => setEdit({ ...edit, team_id: v || null })} options={data.teams} empty="No team" /></Field>
              <Field label="Position"><Select value={edit.position_id ?? ""} onChange={(v) => setEdit({ ...edit, position_id: v || null })} options={data.positions} empty="None" /></Field>
              <Field label="Role" hint={noRole ?? "What they can do in the app"}>
                <Select value={edit.role_id ?? ""} onChange={(v) => setEdit({ ...edit, role_id: v || null })} options={data.roles.filter((r) => r.id === editing?.role_id || canGrant(me, r.permissions))} empty="None" disabled={!!noRole} />
              </Field>
            </div>
          </div>
        )}
      </Sheet>
    </div>
  );
}

function Select({ value, onChange, options, empty, disabled }: { disabled?: boolean; value: string; onChange: (v: string) => void; options: { id: string; name: string; color?: string }[]; empty?: string }) {
  return (
    <ThemedSelect disabled={disabled} value={value} onChange={onChange} options={[...(empty ? [{ value: "", label: empty }] : []), ...options.map((o) => ({ value: o.id, label: o.name, color: o.color }))]} />
  );
}
