"use client";
// Settings → Roles and positions. A role is a set of permissions; a custom role starts from scratch or as a copy.
import { useState } from "react";
import { toast } from "sonner";
import { ChevronRight, Copy, Lock, Plus, Trash2 } from "lucide-react";
import { useApp } from "../app-context";
import { Button, Card, Field, Input, Sheet, Switch } from "../ui";
import { Select } from "../pickers";
import { supabase } from "@/lib/supabase/client";
import { useOrgPeople } from "@/lib/org-people";
import { canGrant, isOwner, PERMISSION_GROUPS, PERMISSIONS, type Role } from "@/lib/types";
import { InlineText, insert, notChanged, update, type P } from "./common";

type Draft = { id?: string; name: string; permissions: string[]; level: number; from?: string };
const count = (n: number) => `${n} ${n === 1 ? "person" : "people"}`;
/** Someone deactivated keeps their role, so it isn't unused; say so instead of a count that looks too high. */
const label = (u: { active: number; total: number } | null) => !u ? "" : count(u.active) + (u.total > u.active ? ` · ${u.total - u.active} deactivated` : "");

/** "Schedule 5 of 7 · Attendance 1 of 3": what a role covers, at a glance. */
export function roleSummary(permissions: string[]) {
  const parts = PERMISSION_GROUPS.map((g) => {
    const all = PERMISSIONS.filter((p) => p.group === g), on = all.filter((p) => permissions.includes(p.key)).length;
    return on === 0 ? null : on === all.length ? g : `${g} ${on} of ${all.length}`;
  }).filter(Boolean);
  return parts.length ? parts.join(" · ") : "Only their own schedule, tasks and attendance";
}

export function RolesSection({ data, reload }: P) {
  const { me } = useApp();
  const { data: people } = useOrgPeople();
  const [edit, setEdit] = useState<Draft | null>(null);
  const [saving, setSaving] = useState(false);
  // Until everyone is loaded nothing counts as unused, so nothing can be deleted.
  const using = (key: "role_id" | "position_id", id: string) => {
    if (!people) return null;
    const all = people.filter((p) => p[key] === id);
    return { total: all.length, active: all.filter((p) => p.active).length };
  };

  const original = edit?.id ? data.roles.find((r) => r.id === edit.id) : undefined;
  const changed = !!edit && (!original || original.name !== edit.name.trim() || [...original.permissions].sort().join() !== [...edit.permissions].sort().join());
  const inUse = original ? using("role_id", original.id) : null;

  async function save() {
    if (!edit) return;
    const name = edit.name.trim();
    if (!name) { toast.error("Give the role a name"); return; }
    if (data.roles.some((r) => r.id !== edit.id && r.name.toLowerCase() === name.toLowerCase())) { toast.error("There's already a role with that name"); return; }
    setSaving(true);
    const ok = edit.id
      ? await update("roles", edit.id, { name, permissions: edit.permissions })
      : !!(await insert("roles", { org_id: me.org_id, name, level: edit.level, permissions: edit.permissions }));
    setSaving(false);
    if (!ok) return;
    toast.success(edit.id ? "Role saved" : `${name} added`, { description: edit.id ? undefined : "Give it to someone in Users." });
    setEdit(null); reload();
  }

  async function remove(table: "roles" | "positions", id: string, name: string) {
    setSaving(true);
    const refused = notChanged(await supabase().from(table).delete().eq("id", id).select("id"));
    setSaving(false);
    if (refused) { toast.error("Couldn't delete", { description: refused }); return; }
    toast.success(`${name} deleted`);
    setEdit(null); reload();
  }

  const copyOf = (r: Role): Draft => ({ name: `${r.name} (copy)`, permissions: [...r.permissions], level: Math.max(0, r.level - 1), from: r.id });

  return (
    <div className="grid grid-cols-[minmax(0,1fr)] gap-5">
      <Card
        title="Roles" description="What someone is allowed to do. If one person needs something different, make a custom role for it."
        actions={<Button size="sm" variant="primary" onClick={() => setEdit({ name: "", permissions: [], level: 20, from: "" })}><Plus size={14} /> New role</Button>}
      >
        <ul className="divide-y divide-line rounded-xl border border-line">
          {data.roles.map((r) => {
            const n = using("role_id", r.id), owner = isOwner(r);
            const body = (
              <>
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-[13px] font-medium">{r.name}</span>
                  <span className="block truncate text-[12px] text-text-3">{owner ? "Full access. One person only, handed over in Organization" : roleSummary(r.permissions)}</span>
                </span>
                <span className="shrink-0 text-[12px] tabular-nums text-text-3">{label(n)}</span>
                {owner ? <Lock size={14} aria-label="Can't be changed" className="shrink-0 text-text-3" /> : <ChevronRight size={14} className="shrink-0 text-text-3" />}
              </>
            );
            return (
              <li key={r.id}>
                {owner
                  ? <div className="flex items-center gap-3 px-4 py-3">{body}</div>
                  : <button className="flex w-full items-center gap-3 px-4 py-3 text-left hover:bg-surface-2/50" onClick={() => setEdit({ id: r.id, name: r.name, permissions: [...r.permissions], level: r.level })}>{body}</button>}
              </li>
            );
          })}
        </ul>
      </Card>

      <Card
        title="Positions" description="Job titles. They describe someone, they don't change what they can do."
        actions={<Button size="sm" onClick={async () => { if (await insert("positions", { org_id: me.org_id, name: "New position", sort: data.positions.length })) { toast.success("Added. Rename it in the list."); reload(); } }}><Plus size={14} /> Add position</Button>}
      >
        <div className="divide-y divide-line rounded-xl border border-line">
          {data.positions.length === 0 && <p className="px-4 py-6 text-center text-[13px] text-text-3">No positions yet.</p>}
          {data.positions.map((p) => {
            const n = using("position_id", p.id);
            return (
              <div key={p.id} className="flex items-center gap-2 px-2 py-1.5">
                <InlineText value={p.name} onSave={async (v) => { const ok = v.trim() ? await update("positions", p.id, { name: v.trim() }) : false; if (ok) reload(); return ok; }} className="min-w-0 flex-1" />
                <span className="text-[12px] tabular-nums text-text-3">{label(n)}</span>
                <span className="grid size-8 place-items-center">
                  {n?.total === 0 && <button aria-label={`Delete ${p.name}`} disabled={saving} onClick={() => remove("positions", p.id, p.name)} className="press hit grid size-8 place-items-center rounded-lg text-text-3 hover:bg-surface-2 hover:text-bad"><Trash2 size={14} /></button>}
                </span>
              </div>
            );
          })}
        </div>
      </Card>

      <Sheet
        width={480}
        open={!!edit} onOpenChange={(o) => !o && setEdit(null)}
        title={edit?.id ? original?.name ?? "Role" : "New role"}
        subtitle={!edit?.id ? undefined : inUse?.total ? `Changes apply to ${label(inUse)} as soon as you save.` : inUse ? "Nobody has this role." : undefined}
        footer={<>
          <Button variant="primary" loading={saving} disabled={!changed} onClick={save}>{edit?.id ? "Save role" : "Add role"}</Button>
          <Button variant="ghost" onClick={() => setEdit(null)}>Cancel</Button>
          {original && (
            <span className="ml-auto flex gap-2">
              <Button onClick={() => setEdit(copyOf(original))}><Copy size={14} /> Copy</Button>
              {inUse?.total === 0 && <Button variant="danger" disabled={saving} onClick={() => remove("roles", original.id, original.name)}><Trash2 size={14} /> Delete</Button>}
            </span>
          )}
        </>}
      >
        {edit && (
          <div className="grid gap-5">
            <Field label="Name"><Input value={edit.name} autoFocus={!edit.id} placeholder="e.g. Shift lead" onChange={(e) => setEdit({ ...edit, name: e.target.value })} /></Field>
            {!edit.id && (
              <Field label="Start from" hint="Takes that role's permissions as they are now. You can change them below.">
                <Select
                  ariaLabel="Start from" value={edit.from ?? ""}
                  onChange={(v) => { const r = data.roles.find((x) => x.id === v); setEdit({ ...edit, from: v, permissions: r ? [...r.permissions] : [], level: r ? Math.max(0, r.level - 1) : 20 }); }}
                  options={[{ value: "", label: "Nothing switched on" }, ...data.roles.filter((r) => !isOwner(r)).map((r) => ({ value: r.id, label: r.name }))]}
                />
              </Field>
            )}
            {PERMISSION_GROUPS.map((g) => (
              <fieldset key={g}>
                <legend className="mb-1.5 text-[12px] font-medium text-text-2">{g}</legend>
                <div className="divide-y divide-line rounded-xl border border-line">
                  {PERMISSIONS.filter((p) => p.group === g).map((p) => {
                    const on = edit.permissions.includes(p.key);
                    return (
                      <label key={p.key} className="flex items-center justify-between gap-4 px-3 py-2.5">
                        <span>
                          <span className="block text-[13px] font-medium">{p.label}</span>
                          <span className="mt-0.5 block text-[12px] text-text-3">{p.hint}</span>
                        </span>
                        <Switch label={p.label} checked={on} onChange={(v) => {
                          if (!canGrant(me, [p.key])) { toast.error("You can't give more access than you have."); return; }
                          setEdit({ ...edit, permissions: v ? [...edit.permissions, p.key] : edit.permissions.filter((x) => x !== p.key) });
                        }} />
                      </label>
                    );
                  })}
                </div>
              </fieldset>
            ))}
          </div>
        )}
      </Sheet>
    </div>
  );
}
