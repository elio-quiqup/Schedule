"use client";
import { useEffect, useRef, useState } from "react";
import * as CM from "@radix-ui/react-context-menu";
import { toast } from "sonner";
import { Archive, ArchiveRestore, Plus, Pencil, KeyRound, Trash2, Lock, Check, Info } from "lucide-react";
import { KeyIcon } from "../key-icon";
import { useApp } from "../app-context";
import { Button, Card, ColorPicker, Field, Input, Segmented, Sheet, Switch } from "../ui";
import { supabase } from "@/lib/supabase/client";
import type { WorkspaceData } from "@/lib/use-workspace-data";
import { PERMISSIONS, type Segment, type ShiftTemplate } from "@/lib/types";
import { fmtSeg, hours, segMinutes } from "@/lib/time";
import { alpha } from "../schedule/logic";
import { cn } from "@/lib/cn";
import { Select, TimeInput } from "../pickers";
import { DEFAULT_SETTINGS, type PrefSettings } from "@/lib/preferences";
import { defaultCoverage, defaultStaffing } from "@/lib/week-staffing";
import { weekLoad } from "@/lib/week-load";
import { LoadRows, LoadWarnings } from "../staffing-load";
import { HourRows } from "../hour-rows";
import { FixedOffSettingsCard } from "./fixed-off-settings";

type P = { data: WorkspaceData; reload: () => void };

async function update(table: string, id: string, patch: Record<string, unknown>, quiet = true) {
  const { error } = await supabase().from(table).update(patch).eq("id", id);
  if (error) { toast.error("Couldn't save", { description: error.message }); return false; }
  if (!quiet) toast.success("Saved");
  return true;
}
async function insert(table: string, row: Record<string, unknown>) {
  const { data, error } = await supabase().from(table).insert(row).select().single();
  if (error) { toast.error("Couldn't add", { description: error.message }); return null; }
  return data;
}

/** Text input that saves when you leave it, with a quiet tick on success. */
function InlineText({ value, onSave, placeholder, className }: { value: string; onSave: (v: string) => Promise<boolean>; placeholder?: string; className?: string }) {
  const [v, setV] = useState(value);
  const [ok, setOk] = useState(false);
  useEffect(() => setV(value), [value]);
  return (
    <span className={cn("relative block", className)}>
      <input
        value={v}
        placeholder={placeholder}
        onChange={(e) => setV(e.target.value)}
        onKeyDown={(e) => { if (e.key === "Enter") (e.target as HTMLInputElement).blur(); if (e.key === "Escape") { setV(value); (e.target as HTMLInputElement).blur(); } }}
        onBlur={async () => {
          if (v === value) return;
          if (await onSave(v)) { setOk(true); setTimeout(() => setOk(false), 1100); } else setV(value);
        }}
        className="h-9 w-full rounded-lg border border-transparent bg-transparent px-2 text-[13px] outline-none transition-colors placeholder:text-text-3 hover:border-line focus:border-accent/60 focus:bg-surface-2"
      />
      {ok && <Check size={13} className="anim-pop absolute right-2 top-2.5 text-ok" data-state="open" />}
    </span>
  );
}

function RowMenu({ children, archived, onArchive, onEdit, label }: { children: React.ReactNode; archived?: boolean; onArchive?: () => void; onEdit?: () => void; label: string }) {
  return (
    <CM.Root>
      <CM.Trigger asChild>{children}</CM.Trigger>
      <CM.Portal>
        <CM.Content className="menu-panel anim-pop">
          <div className="menu-label">{label}</div>
          {onEdit && <CM.Item className="menu-item" onSelect={onEdit}><Pencil size={14} /> Edit</CM.Item>}
          {onArchive && (
            <CM.Item className={cn("menu-item", !archived && "text-bad")} onSelect={onArchive}>
              {archived ? <><ArchiveRestore size={14} /> Restore</> : <><Archive size={14} /> Archive</>}
            </CM.Item>
          )}
        </CM.Content>
      </CM.Portal>
    </CM.Root>
  );
}

/** Name + colour (+ description) list used by teams, tags, keys, categories. */
function SimpleList({
  table, rows, reload, scope, withDescription, addLabel, empty,
}: {
  table: string; rows: { id: string; name: string; color: string; description?: string | null; archived: boolean; sort: number }[];
  reload: () => void; scope: Record<string, unknown>; withDescription?: boolean; addLabel: string; empty: string;
}) {
  const [showArchived, setShowArchived] = useState(false);
  const shown = rows.filter((r) => showArchived || !r.archived);
  return (
    <div>
      <div className="divide-y divide-line rounded-xl border border-line">
        {shown.length === 0 && <p className="px-4 py-6 text-center text-[13px] text-text-3">{empty}</p>}
        {shown.map((r) => (
          <RowMenu key={r.id} label={r.name} archived={r.archived} onArchive={async () => { if (await update(table, r.id, { archived: !r.archived })) { toast.success(r.archived ? `${r.name} restored` : `${r.name} archived`, { description: r.archived ? undefined : "Past schedules keep it." }); reload(); } }}>
            <div className={cn("group flex items-center gap-2 px-3 py-1.5", r.archived && "opacity-50")}>
              <ColorPicker value={r.color} onChange={async (c) => { if (await update(table, r.id, { color: c })) reload(); }} />
              <InlineText value={r.name} onSave={async (v) => { const ok = v.trim() ? await update(table, r.id, { name: v.trim() }) : false; if (ok) reload(); return ok; }} className="w-56" />
              {withDescription && (
                <InlineText value={r.description ?? ""} placeholder="Add a description" onSave={async (v) => { const ok = await update(table, r.id, { description: v.trim() || null }); if (ok) reload(); return ok; }} className="flex-1 text-text-2" />
              )}
              <button
                aria-label={r.archived ? "Restore" : "Archive"}
                onClick={async () => { if (await update(table, r.id, { archived: !r.archived })) { toast.success(r.archived ? "Restored" : "Archived"); reload(); } }}
                className="press ml-auto grid size-8 place-items-center rounded-lg text-text-3 opacity-0 hover:bg-surface-2 hover:text-text group-hover:opacity-100"
              >
                {r.archived ? <ArchiveRestore size={14} /> : <Archive size={14} />}
              </button>
            </div>
          </RowMenu>
        ))}
      </div>
      <div className="mt-3 flex items-center gap-3">
        <Button size="sm" onClick={async () => { const r = await insert(table, { ...scope, name: "New", sort: rows.length }); if (r) { toast.success("Added. Rename it inline."); reload(); } }}>
          <Plus size={14} /> {addLabel}
        </Button>
        {rows.some((r) => r.archived) && (
          <label className="flex items-center gap-2 text-[12px] text-text-3">Show archived <Switch checked={showArchived} onChange={setShowArchived} /></label>
        )}
      </div>
    </div>
  );
}

// ───────────────── Organization ─────────────────
export function OrganizationSection({ data, reload }: P) {
  const { me, workspaces } = useApp();
  const [org, setOrg] = useState<{ id: string; name: string; allowed_email_domains: string[]; is_test: boolean; sign_in_open: boolean } | null>(null);
  useEffect(() => { supabase().from("organizations").select("*").single().then(({ data: o }: { data: typeof org }) => setOrg(o)); }, []);
  return (
    <div className="grid grid-cols-[minmax(0,1fr)] gap-5">
      <Card title="Organization" description="The company. Workspaces, roles and leave types belong to it.">
        {org && (
          <div className="grid gap-4 lg:grid-cols-2">
            <Field label="Name"><InlineText value={org.name} onSave={(v) => update("organizations", org.id, { name: v.trim() }, false)} /></Field>
            <Field label="Who can sign in" hint="Email domains, separated by commas. Google sign-in from any other domain is refused.">
              <InlineText value={org.allowed_email_domains.join(", ")} onSave={(v) => update("organizations", org.id, { allowed_email_domains: v.split(",").map((x) => x.trim().toLowerCase()).filter(Boolean) }, false)} />
            </Field>
            <label className="flex items-start justify-between gap-4">
              <span>
                <span className="block text-[13px] font-medium">Let new people sign in</span>
                <span className="mt-0.5 block text-[12px] text-text-3">Off: only people who have already signed in can get in, even if someone&apos;s email is on their profile.</span>
              </span>
              <Switch label="Let new people sign in" checked={org.sign_in_open} onChange={async (v) => {
                // Show what was really saved: a blocked change updates nothing and gives no error of its own.
                const { data: saved, error } = await supabase().from("organizations").update({ sign_in_open: v }).eq("id", org.id).select("sign_in_open").maybeSingle();
                if (error || !saved) { toast.error("Couldn't save", { description: error?.message ?? "You can't change this setting." }); return; }
                setOrg({ ...org, sign_in_open: saved.sign_in_open });
              }} />
            </label>
            {org.is_test && <p className="rounded-lg bg-warn/10 px-3 py-2 text-[12px] text-warn">This is a test organization. The real one is set up separately.</p>}
          </div>
        )}
      </Card>
      <Card title="Workspaces" description="A site or office. Each keeps its own timezone, shifts, keys and rules.">
        <div className="divide-y divide-line rounded-xl border border-line">
          {workspaces.map((w) => (
            <div key={w.id} className="flex items-center gap-2 px-3 py-1.5">
              <InlineText value={w.name} onSave={(v) => update("workspaces", w.id, { name: v.trim() })} className="w-56" />
              <InlineText value={w.timezone} onSave={(v) => update("workspaces", w.id, { timezone: v.trim() })} className="w-56 text-text-2" />
              <span className="ml-auto text-[11px] text-text-3">{data.people.filter((p) => p.workspace_id === w.id).length} people</span>
            </div>
          ))}
        </div>
        <Button size="sm" className="mt-3" onClick={async () => { const r = await insert("workspaces", { org_id: me.org_id, name: "New workspace", timezone: "Asia/Dubai", sort: workspaces.length }); if (r) { toast.success("Workspace added", { description: "Reload the page to switch to it." }); reload(); } }}>
          <Plus size={14} /> Add workspace
        </Button>
      </Card>
    </div>
  );
}

// ───────────────── Teams ─────────────────
export function TeamsSection({ data, reload }: P) {
  const { workspace } = useApp();
  return (
    <Card title="Teams" description="Groups inside this workspace. Each team has its own shifts, staffing and coverage.">
      <SimpleList table="teams" rows={data.teams} reload={reload} scope={{ workspace_id: workspace.id }} addLabel="Add team" empty="No teams yet." />
    </Card>
  );
}

// ───────────────── Roles & positions ─────────────────
export function RolesSection({ data, reload }: P) {
  const { me } = useApp();
  return (
    <div className="grid grid-cols-[minmax(0,1fr)] gap-5">
      <Card title="Roles" description="What someone is allowed to do. Tick the permissions for each role.">
        <div className="grid gap-3">
          {data.roles.map((r) => (
            <div key={r.id} className="rounded-xl border border-line p-3">
              <div className="flex items-center gap-2">
                <InlineText value={r.name} onSave={async (v) => { const ok = await update("roles", r.id, { name: v.trim() }); if (ok) reload(); return ok; }} className="w-56 font-medium" />
                <span className="text-[11px] text-text-3">{data.people.filter((p) => p.role_id === r.id).length} people</span>
                {r.is_system && <span className="ml-auto flex items-center gap-1 text-[11px] text-text-3"><Lock size={11} /> Full access, can&apos;t be changed</span>}
              </div>
              {!r.is_system && (
                <div className="mt-2 grid grid-cols-2 gap-1.5 lg:grid-cols-3">
                  {PERMISSIONS.map((p) => {
                    const on = r.permissions.includes(p.key);
                    return (
                      <button
                        key={p.key}
                        onClick={async () => { if (await update("roles", r.id, { permissions: on ? r.permissions.filter((x) => x !== p.key) : [...r.permissions, p.key] })) reload(); }}
                        className={cn("press flex items-start gap-2 rounded-lg px-2.5 py-2 text-left", on ? "bg-accent/10" : "bg-surface-2 hover:bg-surface-3")}
                      >
                        <span className={cn("mt-0.5 grid size-4 shrink-0 place-items-center rounded border", on ? "border-accent bg-accent text-accent-ink" : "border-line-strong")}>{on && <Check size={11} />}</span>
                        <span>
                          <span className="block text-[12px] font-medium">{p.label}</span>
                          <span className="block text-[11px] text-text-3">{p.hint}</span>
                        </span>
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          ))}
        </div>
        <Button size="sm" className="mt-3" onClick={async () => { if (await insert("roles", { org_id: me.org_id, name: "New role", level: 20, permissions: [] })) reload(); }}>
          <Plus size={14} /> Add role
        </Button>
      </Card>
      <Card title="Positions" description="Job titles. They describe someone, they don't change what they can do.">
        <div className="divide-y divide-line rounded-xl border border-line">
          {data.positions.map((p) => (
            <div key={p.id} className="flex items-center gap-2 px-3 py-1.5">
              <InlineText value={p.name} onSave={async (v) => { const ok = await update("positions", p.id, { name: v.trim() }); if (ok) reload(); return ok; }} className="w-72" />
              <span className="ml-auto text-[11px] text-text-3">{data.people.filter((x) => x.position_id === p.id).length} people</span>
            </div>
          ))}
        </div>
        <Button size="sm" className="mt-3" onClick={async () => { if (await insert("positions", { org_id: me.org_id, name: "New position", sort: data.positions.length })) reload(); }}>
          <Plus size={14} /> Add position
        </Button>
      </Card>
    </div>
  );
}

// ───────────────── Shifts ─────────────────
export function ShiftsSection({ data, reload }: P) {
  const { workspace } = useApp();
  const [edit, setEdit] = useState<Partial<ShiftTemplate> | null>(null);
  const [saving, setSaving] = useState(false);
  const cats = data.categories.filter((c) => !c.archived);

  async function saveTemplate() {
    if (!edit) return;
    const segs = (edit.segments ?? []).filter((s) => s.start && s.end);
    if (!edit.name?.trim()) { toast.error("Give the shift a name"); return; }
    if (!segs.length) { toast.error("Add at least one start and end time"); return; }
    setSaving(true);
    const row = {
      workspace_id: workspace.id, category_id: edit.category_id ?? null, name: edit.name.trim(), code: edit.code?.trim() || null,
      segments: segs, break_minutes: edit.break_minutes ?? 60, break_from: edit.break_from || null, break_until: edit.break_until || null, color: edit.color ?? "#8a8a8a",
      requires_key: !!edit.requires_key, required_key_ids: edit.requires_key ? edit.required_key_ids ?? [] : [],
      sort: edit.sort ?? data.templates.length, archived: !!edit.archived,
    };
    const ok = edit.id ? await update("shift_templates", edit.id, row) : !!(await insert("shift_templates", row));
    setSaving(false);
    if (ok) { toast.success(edit.id ? "Shift saved" : "Shift added"); setEdit(null); reload(); }
  }

  const autoName = (segs: Segment[]) => segs.map(fmtSeg).join(" + ");

  return (
    <div className="grid grid-cols-[minmax(0,1fr)] gap-5">
      <Card title="Shift categories" description="Groups for your shifts, like Standard or CB. Each has a colour.">
        <SimpleList table="shift_categories" rows={data.categories} reload={reload} scope={{ workspace_id: workspace.id }} addLabel="Add category" empty="No categories yet." />
      </Card>

      <Card
        title="Shifts"
        description="The shifts you schedule. Use two parts for a split shift. Mark the shifts that need someone with a key."
        actions={<Button size="sm" variant="primary" onClick={() => setEdit({ segments: [{ start: "09:00", end: "18:00" }], break_minutes: 60, color: "#6f9fd8", category_id: cats[0]?.id })}><Plus size={14} /> Add shift</Button>}
      >
        <div className="grid gap-4">
          {[...cats, { id: null as string | null, name: "No category", color: "#8a8a8a" }].map((c) => {
            const items = data.templates.filter((t) => t.category_id === c.id);
            if (!items.length) return null;
            return (
              <div key={c.id ?? "none"}>
                <div className="mb-1.5 flex items-center gap-1.5 text-[12px] font-medium text-text-2"><span className="size-2 rounded-full" style={{ background: c.color }} />{c.name}</div>
                <div className="divide-y divide-line rounded-xl border border-line">
                  {items.map((t) => (
                    <RowMenu key={t.id} label={t.name} archived={t.archived} onEdit={() => setEdit({ ...t })} onArchive={async () => { if (await update("shift_templates", t.id, { archived: !t.archived })) { toast.success(t.archived ? "Restored" : "Archived"); reload(); } }}>
                      <button onClick={() => setEdit({ ...t })} className={cn("flex w-full items-center gap-3 px-3 py-2.5 text-left hover:bg-surface-2/50", t.archived && "opacity-45")}>
                        <span className="grid h-8 min-w-8 place-items-center rounded-lg px-2 text-[11px] font-semibold" style={{ background: alpha(t.color, 0.22), color: t.color }}>{t.code ?? <span className="size-2.5 rounded-full" style={{ background: t.color }} />}</span>
                        <span className="min-w-0 flex-1">
                          <span className="block text-[13px] font-medium">{t.name}</span>
                          <span className="block text-[11px] text-text-3">
                            {t.segments.map(fmtSeg).join(" + ")} · {t.break_minutes} min break · {hours(t.segments.reduce((s, x) => s + segMinutes(x), 0) - t.break_minutes)} paid
                            {t.segments.length > 1 && " · split"}
                          </span>
                        </span>
                        {t.requires_key && (
                          <span className="flex items-center gap-1 rounded-full bg-surface-2 px-2 py-1 text-[11px] text-text-2">
                            <KeyRound size={11} />
                            {t.required_key_ids.length ? t.required_key_ids.map((id) => data.keys.find((k) => k.id === id)?.name).join(" / ") : "Any key"}
                          </span>
                        )}
                        {t.archived && <span className="text-[11px] text-text-3">Archived</span>}
                      </button>
                    </RowMenu>
                  ))}
                </div>
              </div>
            );
          })}
        </div>
      </Card>

      <Card title="Team shifts" description="The shifts each team works and can ask for. Pick none to allow every shift.">
        <div className="grid gap-3">
          {data.teams.filter((t) => !t.archived).map((team) => (
            <div key={team.id}>
              <div className="mb-1.5 text-[12px] font-medium">{team.name}</div>
              <div className="flex flex-wrap gap-1.5">
                {data.templates.filter((t) => !t.archived).map((t) => {
                  const on = data.teamShifts.some((x) => x.team_id === team.id && x.shift_template_id === t.id);
                  return (
                    <button
                      key={t.id}
                      onClick={async () => {
                        const sb = supabase();
                        const { error } = on
                          ? await sb.from("team_shifts").delete().eq("team_id", team.id).eq("shift_template_id", t.id)
                          : await sb.from("team_shifts").insert({ team_id: team.id, shift_template_id: t.id });
                        if (error) toast.error("Couldn't save", { description: error.message }); else reload();
                      }}
                      className="press flex h-8 items-center gap-1.5 rounded-full px-3 text-[12px]"
                      style={on ? { background: alpha(t.color, 0.22), boxShadow: `inset 0 0 0 1px ${t.color}` } : { background: "var(--surface-2)", color: "var(--text-3)" }}
                    >
                      {on && <Check size={12} />}{t.code ?? t.name}
                    </button>
                  );
                })}
              </div>
            </div>
          ))}
        </div>
      </Card>

      <Sheet
        open={!!edit}
        onOpenChange={(o) => !o && setEdit(null)}
        title={edit?.id ? "Edit shift" : "New shift"}
        footer={<><Button variant="primary" loading={saving} onClick={saveTemplate}>Save shift</Button><Button variant="ghost" onClick={() => setEdit(null)}>Cancel</Button></>}
      >
        {edit && (
          <div className="grid gap-4">
            <div className="flex items-end gap-3">
              <Field label="Name" className="flex-1">
                <Input value={edit.name ?? ""} onChange={(e) => setEdit({ ...edit, name: e.target.value })} placeholder={autoName(edit.segments ?? [])} autoFocus />
              </Field>
              <ColorPicker value={edit.color ?? "#8a8a8a"} onChange={(c) => setEdit({ ...edit, color: c })} />
            </div>
            <div className="grid grid-cols-2 gap-3">
              <Field label="Short code" hint="Shows on the grid, e.g. CB1"><Input value={edit.code ?? ""} onChange={(e) => setEdit({ ...edit, code: e.target.value })} maxLength={6} /></Field>
              <Field label="Category">
                <Select value={edit.category_id ?? ""} onChange={(v) => setEdit({ ...edit, category_id: v || null })} options={[{ value: "", label: "No category" }, ...cats.map((c) => ({ value: c.id, label: c.name, color: c.color }))]} />
              </Field>
            </div>
            <div className="grid gap-2 rounded-xl bg-surface-2 p-3">
              {(edit.segments ?? []).map((s, i) => (
                <div key={i} className="flex items-end gap-2">
                  <Field label={i === 0 ? "Start" : `Part ${i + 1} start`} className="flex-1">
                    <TimeInput value={s.start} onChange={(v) => { const n = [...edit.segments!]; n[i] = { ...s, start: v }; setEdit({ ...edit, segments: n }); }} />
                  </Field>
                  <Field label="End" className="flex-1">
                    <TimeInput value={s.end} onChange={(v) => { const n = [...edit.segments!]; n[i] = { ...s, end: v }; setEdit({ ...edit, segments: n }); }} />
                  </Field>
                  {(edit.segments?.length ?? 0) > 1 && (
                    <button aria-label="Remove part" onClick={() => setEdit({ ...edit, segments: edit.segments!.filter((_, j) => j !== i) })} className="press grid size-9 place-items-center rounded-lg text-text-3 hover:text-bad"><Trash2 size={14} /></button>
                  )}
                </div>
              ))}
              <button onClick={() => setEdit({ ...edit, segments: [...(edit.segments ?? []), { start: "17:00", end: "21:00" }] })} className="press flex w-fit items-center gap-1 text-[12px] font-medium text-accent">
                <Plus size={13} /> Add a part (split shift)
              </button>
            </div>
            <Field label="Break (minutes)" hint="Taken off paid hours. Split shifts ignore it: the gap is the break.">
              <Input type="number" min={0} value={edit.break_minutes ?? 60} onChange={(e) => setEdit({ ...edit, break_minutes: Number(e.target.value) })} />
            </Field>
            <div className="grid gap-1.5">
              <div className="grid grid-cols-2 gap-3">
                <Field label="Long breaks from">
                  <TimeInput size="md" allowEmpty placeholder="2 h after the start" ariaLabel="Long breaks from" value={edit.break_from?.slice(0, 5) ?? ""} onChange={(v) => setEdit({ ...edit, break_from: v || null })} />
                </Field>
                <Field label="Back by">
                  <TimeInput size="md" allowEmpty placeholder="2 h before the end" ariaLabel="Back by" value={edit.break_until?.slice(0, 5) ?? ""} onChange={(v) => setEdit({ ...edit, break_until: v || null })} />
                </Field>
              </div>
              <p className="text-[11px] text-text-3">When a 30 or 60 minute break can be booked on this shift. Leave empty for 2 hours after it starts until 2 hours before it ends.</p>
            </div>
            <div className="rounded-xl border border-line p-3">
              <div className="flex items-center justify-between">
                <div>
                  <div className="text-[13px] font-medium">Needs a key holder</div>
                  <div className="text-[11px] text-text-3">The schedule flags any day this shift runs without someone carrying the key.</div>
                </div>
                <Switch checked={!!edit.requires_key} onChange={(v) => setEdit({ ...edit, requires_key: v })} label="Needs a key holder" />
              </div>
              {edit.requires_key && (
                <div className="anim-rise mt-3 flex flex-wrap gap-1.5">
                  <span className="w-full text-[11px] text-text-3">Which key? Pick none to accept any key.</span>
                  {data.keys.filter((k) => !k.archived).map((k) => {
                    const on = edit.required_key_ids?.includes(k.id);
                    return (
                      <button
                        key={k.id}
                        onClick={() => setEdit({ ...edit, required_key_ids: on ? edit.required_key_ids!.filter((x) => x !== k.id) : [...(edit.required_key_ids ?? []), k.id] })}
                        className="press flex h-8 items-center gap-1.5 rounded-full px-3 text-[12px]"
                        style={{ background: alpha(k.color, on ? 0.28 : 0.1), boxShadow: on ? `inset 0 0 0 1.5px ${k.color}` : undefined }}
                      >
                        <KeyIcon size={12} color={k.color} />{k.name}{on && <Check size={12} />}
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          </div>
        )}
      </Sheet>
    </div>
  );
}

// ───────────────── Tags & Keys ─────────────────
export function TagsSection({ data, reload }: P) {
  const { workspace } = useApp();
  return (
    <Card title="Tags" description="Extra labels for a shift, like Training or KSA. They show as small dots on the cell.">
      <SimpleList table="tags" rows={data.tags} reload={reload} scope={{ workspace_id: workspace.id }} withDescription addLabel="Add tag" empty="No tags yet." />
    </Card>
  );
}
export function KeysSection({ data, reload }: P) {
  const { workspace } = useApp();
  return (
    <Card title="Keys" description="Office keys. People claim the ones they hold on the Keys page, and every change is logged. To flag shifts that need a key, edit the shift in Shifts and categories.">
      <SimpleList table="office_keys" rows={data.keys} reload={reload} scope={{ workspace_id: workspace.id, color: "#e0a458" }} withDescription addLabel="Add key" empty="No keys yet." />
    </Card>
  );
}

// ───────────────── Leave types ─────────────────
export function LeaveSection({ data, reload }: P) {
  const { me } = useApp();
  return (
    <Card title="Leave types" description="Used for leave, sick leave and pending leave on the schedule.">
      <div className="divide-y divide-line rounded-xl border border-line">
        {data.leaveTypes.map((l) => (
          <RowMenu key={l.id} label={l.name} archived={l.archived} onArchive={async () => { if (await update("leave_types", l.id, { archived: !l.archived })) reload(); }}>
            <div className={cn("flex flex-wrap items-center gap-2 px-3 py-2", l.archived && "opacity-50")}>
              <ColorPicker value={l.color} onChange={async (c) => { if (await update("leave_types", l.id, { color: c })) reload(); }} />
              <InlineText value={l.name} onSave={async (v) => { const ok = await update("leave_types", l.id, { name: v.trim() }); if (ok) reload(); return ok; }} className="w-44" />
              <InlineText value={l.code} onSave={async (v) => { const ok = await update("leave_types", l.id, { code: v.trim() }); if (ok) reload(); return ok; }} className="w-16 text-text-2" />
              <Select size="sm" ariaLabel="Kind" value={l.kind} onChange={async (v) => { if (await update("leave_types", l.id, { kind: v })) reload(); }} options={[{ value: "leave", label: "Leave" }, { value: "sick", label: "Sick" }, { value: "other", label: "Other" }]} className="w-24" />
              <label className="flex items-center gap-1.5 text-[12px] text-text-2">Paid <Switch checked={l.paid} onChange={async (v) => { if (await update("leave_types", l.id, { paid: v })) reload(); }} /></label>
              <label className="flex items-center gap-1.5 text-[12px] text-text-2">Needs approval <Switch checked={l.requires_approval} onChange={async (v) => { if (await update("leave_types", l.id, { requires_approval: v })) reload(); }} /></label>
              <label className="ml-auto flex items-center gap-1.5 text-[12px] text-text-2">
                Days / year
                <InlineText value={l.yearly_allowance?.toString() ?? ""} placeholder="—" onSave={async (v) => { const ok = await update("leave_types", l.id, { yearly_allowance: v ? Number(v) : null }); if (ok) reload(); return ok; }} className="w-16" />
              </label>
            </div>
          </RowMenu>
        ))}
      </div>
      <Button size="sm" className="mt-3" onClick={async () => { if (await insert("leave_types", { org_id: me.org_id, name: "New leave type", code: "NL", sort: data.leaveTypes.length })) reload(); }}>
        <Plus size={14} /> Add leave type
      </Button>
    </Card>
  );
}

// ───────────────── Staffing & coverage ─────────────────
const COLS: { wd: number | null; label: string }[] = [
  { wd: null, label: "Every day" }, { wd: 1, label: "Mon" }, { wd: 2, label: "Tue" }, { wd: 3, label: "Wed" },
  { wd: 4, label: "Thu" }, { wd: 5, label: "Fri" }, { wd: 6, label: "Sat" }, { wd: 0, label: "Sun" },
];

function NumCell({ value, placeholder, onSave }: { value: number | null | undefined; placeholder: string; onSave: (v: number | null) => Promise<boolean> }) {
  const [v, setV] = useState(value?.toString() ?? "");
  const [state, setState] = useState<"idle" | "ok" | "bad">("idle");
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => setV(value?.toString() ?? ""), [value]);
  return (
    <input
      ref={ref}
      inputMode="numeric"
      value={v}
      placeholder={placeholder}
      onChange={(e) => setV(e.target.value.replace(/[^0-9]/g, ""))}
      onKeyDown={(e) => e.key === "Enter" && ref.current?.blur()}
      onBlur={async () => {
        if (v === (value?.toString() ?? "")) return;
        const ok = await onSave(v === "" ? null : Number(v));
        setState(ok ? "ok" : "bad");
        setTimeout(() => setState("idle"), 900);
      }}
      className={cn(
        "h-8 w-full rounded-lg border bg-surface-2 text-center text-[13px] outline-none transition-colors placeholder:text-text-3 focus:border-accent/60",
        state === "ok" ? "border-ok/60" : state === "bad" ? "anim-shake border-bad/60" : "border-line",
      )}
    />
  );
}

export function StaffingSection({ data, reload }: P) {
  const teams = data.teams.filter((t) => !t.archived);
  const [team, setTeam] = useState(teams[0]?.id ?? "");
  const allowed = data.teamShifts.filter((x) => x.team_id === team).map((x) => x.shift_template_id);
  const tpls = data.templates.filter((t) => !t.archived && (allowed.length === 0 || allowed.includes(t.id)));

  const { workspace } = useApp();
  const [workDays, setWorkDays] = useState(DEFAULT_SETTINGS(workspace.id).working_days_per_week);
  useEffect(() => {
    supabase().from("preference_settings").select("working_days_per_week").eq("workspace_id", workspace.id).maybeSingle()
      .then(({ data: s }: { data: { working_days_per_week: number } | null }) => { if (s) setWorkDays(s.working_days_per_week); });
  }, [workspace.id]);
  const headcount = data.people.filter((p) => p.active && p.workspace_id === workspace.id && p.team_id === team).length;
  const weekdays = COLS.slice(1).map((c) => c.wd!);
  const load = weekLoad({
    headcount,
    needed: weekdays.map((wd) => tpls.reduce((s, t) => s + (defaultStaffing(data, team, t.id, wd).min ?? 0), 0)),
    maxOff: weekdays.map((wd) => defaultCoverage(data, team, wd)),
    daysOff: headcount * Math.max(0, 7 - workDays),
  });

  async function saveRule(tplId: string, wd: number | null, field: "min_people" | "max_people", val: number | null) {
    const existing = data.staffing.find((r) => r.team_id === team && r.shift_template_id === tplId && r.weekday === wd);
    const next = { min_people: existing?.min_people ?? null, max_people: existing?.max_people ?? null, [field]: val };
    const sb = supabase();
    const res = next.min_people == null && next.max_people == null
      ? existing ? await sb.from("staffing_rules").delete().eq("id", existing.id) : { error: null }
      : existing ? await sb.from("staffing_rules").update(next).eq("id", existing.id)
      : await sb.from("staffing_rules").insert({ team_id: team, shift_template_id: tplId, weekday: wd, ...next });
    if (res.error) { toast.error("Couldn't save", { description: res.error.message }); return false; }
    reload();
    return true;
  }
  async function saveCoverage(teamId: string, wd: number, val: number | null) {
    const { error } = await supabase().from("coverage_rules").upsert({ team_id: teamId, weekday: wd, max_off: val }, { onConflict: "team_id,weekday" });
    if (error) { toast.error("Couldn't save", { description: error.message }); return false; }
    reload();
    return true;
  }

  return (
    <div className="grid grid-cols-[minmax(0,1fr)] gap-5">
      <Card title="Staffing" description='How many people each shift needs. Min is the fewest; Max is the most. "Every day" is the default and a weekday overrides it. Leave blank for none.'>
        <Segmented size="sm" value={team} onChange={setTeam} options={teams.map((t) => ({ value: t.id, label: t.name }))} />
        <LoadWarnings load={load} />
        <div className="mt-4 overflow-x-auto">
          <table className="w-full min-w-[820px] border-separate border-spacing-1.5 text-[12px]">
            <thead>
              <tr className="text-text-3">
                <th className="w-40 text-left font-medium">Shift</th>
                {COLS.map((c) => <th key={c.label} className="font-medium">{c.label}</th>)}
              </tr>
            </thead>
            <tbody>
              <LoadRows load={load} lead={1} />
              {tpls.map((t) => (
                <tr key={t.id}>
                  <td>
                    <span className="inline-block rounded-md px-1.5 py-1 text-[11px] font-medium" style={{ background: alpha(t.color, 0.2), color: t.color }}>{t.code ?? t.name}</span>
                  </td>
                  {COLS.map((c) => {
                    const r = data.staffing.find((x) => x.team_id === team && x.shift_template_id === t.id && x.weekday === c.wd);
                    return (
                      <td key={c.label} className="align-top">
                        <div className="grid gap-1">
                          <NumCell value={r?.min_people} placeholder="Min" onSave={(v) => saveRule(t.id, c.wd, "min_people", v)} />
                          <NumCell value={r?.max_people} placeholder="Max" onSave={(v) => saveRule(t.id, c.wd, "max_people", v)} />
                        </div>
                      </td>
                    );
                  })}
                </tr>
              ))}
              <HourRows
                team={team} lead={1}
                limit={data.teamRules.find((r) => r.team_id === team)?.warn_left}
                days={weekdays.map((wd) => ({ weekday: wd, shifts: tpls.map((t) => ({ template: t, people: defaultStaffing(data, team, t.id, wd).min ?? 0 })) }))}
              />
            </tbody>
          </table>
        </div>
      </Card>
      <Card title="Coverage" description="The most people in each team who can be off on each weekday. Blank means no limit.">
        <table className="w-full border-separate border-spacing-1.5 text-[12px]">
          <thead><tr className="text-text-3"><th className="w-40 text-left font-medium">Max off</th>{COLS.slice(1).map((c) => <th key={c.label} className="font-medium">{c.label}</th>)}</tr></thead>
          <tbody>
            {teams.map((t) => (
              <tr key={t.id}>
                <td className="font-medium">{t.name}</td>
                {COLS.slice(1).map((c) => (
                  <td key={c.label}>
                    <NumCell value={data.coverage.find((x) => x.team_id === t.id && x.weekday === c.wd)?.max_off} placeholder="—" onSave={(v) => saveCoverage(t.id, c.wd!, v)} />
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </Card>
    </div>
  );
}

// ───────────────── Preferences & scoring ─────────────────
const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

export function PreferencesSection() {
  const { workspace } = useApp();
  const [s, setS] = useState<PrefSettings | null>(null);
  const [saving, setSaving] = useState(false);
  useEffect(() => {
    supabase().from("preference_settings").select("*").eq("workspace_id", workspace.id).maybeSingle()
      .then(({ data }: { data: unknown }) => setS((data as PrefSettings) ?? DEFAULT_SETTINGS(workspace.id)));
  }, [workspace.id]);
  if (!s) return null;
  const set = (p: Partial<PrefSettings>) => setS({ ...s, ...p });
  const num = (k: keyof PrefSettings, label: string, hint: string, step = 1) => (
    <Field label={label} hint={hint}>
      <Input type="number" step={step} min={0} value={s[k] as number} onChange={(e) => set({ [k]: Number(e.target.value) } as Partial<PrefSettings>)} />
    </Field>
  );
  async function save() {
    setSaving(true);
    const { error } = await supabase().from("preference_settings").upsert(s);
    setSaving(false);
    if (error) toast.error("Couldn't save", { description: error.message });
    else toast.success("Preference rules saved");
  }
  // worked example: got 2nd-choice shift (missed 1st) + got 1st-choice day off
  const exShift = s.p1_miss_points * (s.shift_weight / 100);
  const exDay = -s.granted_relief_points * ((100 - s.shift_weight) / 100);
  const mode = (v: PrefSettings["shift_choice_mode"], on: (x: PrefSettings["shift_choice_mode"]) => void) => (
    <Segmented size="sm" value={v} onChange={on} options={[{ value: "optional", label: "Optional" }, { value: "p1", label: "1st required" }, { value: "p1p2", label: "1st and 2nd required" }]} />
  );

  return (
    <div className="grid grid-cols-[minmax(0,1fr)] gap-5">
      <Card title="When agents can submit" description="Agents pick a 1st and 2nd choice for their shift and day off each week, on the Preferences page.">
        <div className="grid grid-cols-[minmax(0,1fr)] gap-5">
          <div className="grid grid-cols-2 gap-4">
            {num("opens_days_before", "Opens", "Days before the week starts")}
            <Field label="Last day to submit" hint={`Closes at the end of ${WEEKDAYS[s.closes_weekday]} before each week`}>
              <div className="flex flex-wrap gap-1">
                {[1, 2, 3, 4, 5, 6, 0].map((d) => (
                  <button key={d} onClick={() => set({ closes_weekday: d })} className={cn("press h-8 rounded-full px-3 text-[12px]", s.closes_weekday === d ? "bg-text text-bg" : "bg-surface-2 text-text-2 hover:bg-surface-3")}>{WEEKDAYS[d]}</button>
                ))}
              </div>
            </Field>
          </div>
          <div className="grid gap-4 md:grid-cols-2">
            <Field label="Shift choices">{mode(s.shift_choice_mode, (v) => set({ shift_choice_mode: v }))}</Field>
            <Field label="Day-off choices">{mode(s.dayoff_choice_mode, (v) => set({ dayoff_choice_mode: v }))}</Field>
          </div>
          <div className="grid grid-cols-2 gap-4">
            {num("working_days_per_week", "Working days per week", "Smart assign gives the rest as days off")}
            {num("remote_days_allowed", "Remote days allowed", "Per week; 0 turns remote requests off")}
          </div>
          <label className="flex items-center justify-between gap-4 rounded-xl bg-surface-2 px-4 py-3">
            <span>
              <span className="block text-[13px] font-medium">Warn about too many remote days</span>
              <span className="block text-[11px] text-text-3">The schedule flags anyone with more than {s.remote_days_allowed} remote {s.remote_days_allowed === 1 ? "day" : "days"} in a week. It only warns; nothing is blocked.</span>
            </span>
            <Switch checked={s.remote_warning} onChange={(v) => set({ remote_warning: v })} label="Warn about too many remote days" />
          </label>
        </div>
      </Card>

      <Card title="Owed points" description="Each agent builds up owed points when they don't get what they asked for. Whoever is owed the most is served first next time.">
        <div className="grid grid-cols-[minmax(0,1fr)] gap-5">
          <Field label="How much each part counts">
            <input type="range" min={0} max={100} step={5} value={s.shift_weight} onChange={(e) => set({ shift_weight: Number(e.target.value) })} className="w-full max-w-md accent-[var(--accent)]" />
            <span className="text-[12px] text-text-2">Getting the shift they asked for: <b className="text-text">{s.shift_weight}%</b> · Getting the day off: <b className="text-text">{100 - s.shift_weight}%</b></span>
          </Field>
          <div className="grid grid-cols-3 gap-4">
            {num("p1_miss_points", "Missed 1st choice", "Added when they get their 2nd", 0.5)}
            {num("p2_miss_points", "Missed both", "Added on top when they get neither", 0.5)}
            {num("granted_relief_points", "Got 1st choice", "Points taken off", 0.5)}
          </div>
          <div className="grid grid-cols-2 gap-4">
            {num("lookback_weeks", "Look back", "Weeks counted when ranking who's served first (default 4)")}
            {num("min_working_days", "Minimum working days", "Weeks with fewer working days don't count")}
          </div>
          <div className="flex gap-3 rounded-xl bg-surface-2 p-4 text-[12px] leading-relaxed text-text-2">
            <Info size={15} className="mt-0.5 shrink-0 text-accent" />
            <div>
              <b className="text-text">Example.</b> An agent gets their 2nd-choice shift and their 1st-choice day off. Shift: {s.p1_miss_points} × {s.shift_weight}% = <b className="text-text">+{exShift.toFixed(2)}</b>. Day off: −{s.granted_relief_points} × {100 - s.shift_weight}% = <b className="text-text">{exDay.toFixed(2)}</b>. That week adds <b className="text-text">{(exShift + exDay) > 0 ? "+" : ""}{(exShift + exDay).toFixed(2)}</b> to their owed points. Getting neither choice adds {s.p1_miss_points} + {s.p2_miss_points} for that part. Owed points are saved when a week is published; approved swaps don&apos;t change them.
            </div>
          </div>
        </div>
      </Card>
      <div><Button variant="primary" loading={saving} onClick={save}>Save rules</Button></div>
      <FixedOffSettingsCard />
    </div>
  );
}
