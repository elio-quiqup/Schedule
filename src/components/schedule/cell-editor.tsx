"use client";
import { useEffect, useState } from "react";
import { format, parseISO } from "date-fns";
import { Building2, Home, Lock, Globe, Plus, Trash2, Check, AlertTriangle } from "lucide-react";
import { KeyIcon } from "../key-icon";
import { Button, Field, Segmented, Sheet, Switch, Textarea } from "@/components/ui";
import type { Assignment, Kind, Person, Segment } from "@/lib/types";
import type { WorkspaceData } from "@/lib/use-workspace-data";
import { alpha, blankAssignment, halfDayText, heldBy, withoutHalfDay } from "./logic";
import { fmtSeg, hours, segMinutes } from "@/lib/time";
import { cn } from "@/lib/cn";
import { TimeInput } from "@/components/pickers";
import { stillHolds, type SavedWhy } from "@/lib/smart-reasons";
import { WhyLines } from "./why";

type Draft = Assignment;
export type EditorSave = { assignment: Assignment | null; privateNote: string; publicNote: string };

export function CellEditor({
  open, onOpenChange, person, date, current, notes, data, canPrivate, onSave, workspaceId, count, why,
}: {
  open: boolean;
  onOpenChange: (v: boolean) => void;
  person: Person | undefined;
  date: string;
  current: Assignment | undefined;
  notes: { private: string; public: string };
  data: WorkspaceData;
  canPrivate: boolean;
  onSave: (s: EditorSave) => Promise<boolean>;
  workspaceId: string;
  count: number; // number of selected cells this applies to
  why?: SavedWhy; // Smart assign's reason, if it filled this day
}) {
  const [d, setD] = useState<Draft | null>(null);
  const [mode, setMode] = useState<"template" | "custom">("template");
  const [priv, setPriv] = useState("");
  const [pub, setPub] = useState("");
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!open || !person) return;
    const base = current ?? { ...blankAssignment(workspaceId, person.id, date), kind: "shift" as Kind };
    setD({ ...base, tag_ids: [...base.tag_ids] });
    setMode(base.segments?.length ? "custom" : "template");
    setPriv(notes.private);
    setPub(notes.public);
  }, [open, person, date, current, notes, workspaceId]);

  if (!person || !d) return null;
  const set = (p: Partial<Draft>) => setD((x) => (x ? { ...x, ...p } : x));
  const tplList = data.templates.filter((t) => !t.archived);
  const teamAllowed = data.teamShifts.filter((x) => x.team_id === person.team_id).map((x) => x.shift_template_id);
  const allowed = (id: string) => teamAllowed.length === 0 || teamAllowed.includes(id);
  const tpl = d.shift_template_id ? data.templates.find((t) => t.id === d.shift_template_id) : undefined;
  const segs: Segment[] = mode === "custom" ? d.segments ?? tpl?.segments ?? [{ start: "09:00", end: "18:00" }] : tpl?.segments ?? [];
  const ot = d.overtime_segments ?? [];

  async function save(clear = false) {
    setSaving(true);
    const ok = await onSave({
      assignment: clear ? null : { ...d!, segments: d!.kind === "shift" && mode === "custom" ? segs : null },
      privateNote: clear ? "" : priv,
      publicNote: clear ? "" : pub,
    });
    setSaving(false);
    if (ok) onOpenChange(false);
  }

  const status = d.kind;
  const statuses: { value: Kind; label: string }[] = [
    { value: "shift", label: "Working" },
    { value: "off", label: "Day off" },
    { value: "leave", label: "Leave" },
    { value: "sick", label: "Sick" },
    { value: "pending_leave", label: "Pending" },
  ];
  const byCat = data.categories.filter((c) => !c.archived).map((c) => ({ c, items: tplList.filter((t) => t.category_id === c.id) }));
  const uncategorised = tplList.filter((t) => !t.category_id);

  return (
    <Sheet
      open={open}
      onOpenChange={onOpenChange}
      title={person.full_name}
      subtitle={`${format(parseISO(date), "EEE d MMM yyyy")}${count > 1 ? ` · applies to ${count} cells` : ""}`}
      footer={
        <>
          <Button variant="primary" loading={saving} onClick={() => save()}>
            Save
          </Button>
          <Button variant="ghost" onClick={() => save(true)} disabled={saving}>
            Clear day
          </Button>
          <span className="ml-auto text-[11px] text-text-3">⌘/Ctrl + Enter to save</span>
        </>
      }
    >
      <div
        className="grid gap-5"
        onKeyDown={(e) => {
          if ((e.metaKey || e.ctrlKey) && e.key === "Enter") { e.preventDefault(); save(); }
        }}
      >
        {why && current && count === 1 && (
          <section className="rounded-xl bg-surface-2 px-3 py-2.5">
            <h3 className="mb-1.5 text-[12px] font-medium">Why Smart assign chose this</h3>
            {stillHolds(why, current) ? <WhyLines why={why} /> : <p className="text-[12px] text-text-3">This day has changed since Smart assign filled it, so its reason no longer applies.</p>}
          </section>
        )}
        <div className="flex flex-wrap gap-1.5">
          {statuses.map((s) => (
            <button
              key={s.value}
              onClick={() => set({ kind: s.value, leave_type_id: s.value === "sick" ? data.leaveTypes.find((l) => l.kind === "sick")?.id ?? null : s.value === "leave" || s.value === "pending_leave" ? d.leave_type_id ?? data.leaveTypes.find((l) => l.kind === "leave")?.id ?? null : null })}
              className={cn(
                "press h-8 rounded-full px-3 text-[12px] font-medium",
                status === s.value ? "bg-text text-bg" : "bg-surface-2 text-text-2 hover:bg-surface-3 hover:text-text",
              )}
            >
              {s.label}
            </button>
          ))}
        </div>

        {status === "shift" && (
          <>
            {d.partial_leave && (
              <div className="flex items-center gap-3 rounded-xl bg-surface-2 px-3 py-2.5">
                <div className="min-w-0 flex-1">
                  <div className="text-[13px] font-medium">Half day of leave</div>
                  <div className="text-[11px] text-text-3">{halfDayText(d.partial_leave, new Map(data.leaveTypes.map((l) => [l.id, l]))).replace("Half day off ", "")}</div>
                </div>
                <Button size="sm" onClick={() => { const full = withoutHalfDay(d); setD(full); setMode(full.segments?.length ? "custom" : "template"); }}>Remove</Button>
              </div>
            )}
            <div className="grid gap-3">
              {[...byCat, ...(uncategorised.length ? [{ c: { id: "none", name: "Other", color: "#8a8a8a" }, items: uncategorised }] : [])].map(
                ({ c, items }) =>
                  items.length > 0 && (
                    <div key={c.id}>
                      <div className="mb-1.5 flex items-center gap-1.5 text-[11px] font-medium text-text-3">
                        <span className="size-1.5 rounded-full" style={{ background: c.color }} />
                        {c.name}
                      </div>
                      <div className="grid grid-cols-2 gap-1.5">
                        {items.map((t) => {
                          const on = mode === "template" && d.shift_template_id === t.id;
                          return (
                            <button
                              key={t.id}
                              onClick={() => { setMode("template"); set({ shift_template_id: t.id, segments: null, partial_leave: null }); }}
                              className={cn("press relative rounded-xl px-3 py-2 text-left text-[12px] font-medium", !allowed(t.id) && "opacity-45")}
                              style={{
                                background: alpha(t.color, on ? 0.32 : 0.16),
                                boxShadow: on ? `inset 0 0 0 1.5px ${t.color}` : `inset 0 0 0 1px ${alpha(t.color, 0.3)}`,
                              }}
                              title={allowed(t.id) ? undefined : "Not one of this team's shifts"}
                            >
                              <span className="block truncate">{t.code ? `${t.code} · ${t.name}` : t.name}</span>
                              <span className="block truncate text-[11px] font-normal opacity-70">
                                {t.segments.map(fmtSeg).join(" · ")}
                                {t.requires_key && " · needs key"}
                              </span>
                              {on && <Check size={13} className="absolute right-2 top-2" />}
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  ),
              )}
              <button
                onClick={() => { setMode("custom"); set({ segments: segs.length ? segs : [{ start: "09:00", end: "18:00" }] }); }}
                className={cn(
                  "press rounded-xl border px-3 py-2.5 text-left text-[12px] font-medium",
                  mode === "custom" ? "border-accent bg-accent/10" : "border-line bg-surface-2 hover:border-line-strong",
                )}
              >
                Custom times · set your own start and end, or split the day
              </button>
            </div>

            {mode === "custom" && (
              <div className="anim-rise grid gap-2 rounded-xl bg-surface-2 p-3">
                {segs.map((s, i) => (
                  <div key={i} className="flex items-end gap-2">
                    <Field label={i === 0 ? "Start" : `Start (part ${i + 1})`} className="flex-1">
                      <TimeInput value={s.start} onChange={(v) => { const n = [...segs]; n[i] = { ...s, start: v }; set({ segments: n }); }} />
                    </Field>
                    <Field label="End" className="flex-1">
                      <TimeInput value={s.end} onChange={(v) => { const n = [...segs]; n[i] = { ...s, end: v }; set({ segments: n }); }} />
                    </Field>
                    {segs.length > 1 && (
                      <button aria-label="Remove part" onClick={() => set({ segments: segs.filter((_, j) => j !== i) })} className="press grid size-9 place-items-center rounded-lg text-text-3 hover:bg-surface-3 hover:text-bad">
                        <Trash2 size={14} />
                      </button>
                    )}
                  </div>
                ))}
                <div className="flex items-center justify-between">
                  <button onClick={() => set({ segments: [...segs, { start: "17:00", end: "20:00" }] })} className="press flex items-center gap-1 text-[12px] font-medium text-accent">
                    <Plus size={13} /> Add a second part (split shift)
                  </button>
                  <span className="text-[11px] text-text-3">{hours(segs.reduce((x, s) => x + segMinutes(s), 0))} total</span>
                </div>
              </div>
            )}

            <div className="flex items-center justify-between rounded-xl bg-surface-2 px-3 py-2.5">
              <div>
                <div className="text-[13px] font-medium">Overtime</div>
                <div className="text-[11px] text-text-3">Extra hours the same day, counted separately</div>
              </div>
              <Switch checked={ot.length > 0} onChange={(v) => set({ overtime_segments: v ? [{ start: segs.at(-1)?.end ?? "18:00", end: "20:00" }] : null })} label="Overtime" />
            </div>
            {ot.length > 0 && (
              <div className="anim-rise -mt-3 flex gap-2 rounded-xl bg-surface-2 p-3">
                <Field label="Overtime from" className="flex-1">
                  <TimeInput value={ot[0].start} onChange={(v) => set({ overtime_segments: [{ ...ot[0], start: v }] })} />
                </Field>
                <Field label="To" className="flex-1">
                  <TimeInput value={ot[0].end} onChange={(v) => set({ overtime_segments: [{ ...ot[0], end: v }] })} />
                </Field>
              </div>
            )}

            <Segmented
              value={d.location}
              onChange={(v) => set({ location: v })}
              options={[
                { value: "onsite", label: <><Building2 size={13} /> On site</> },
                { value: "remote", label: <><Home size={13} /> Remote</> },
              ]}
            />

            <Field label="Key for this shift">
              <div className="flex flex-wrap gap-1.5">
                <button onClick={() => set({ key_id: null })} className={cn("press h-8 rounded-full px-3 text-[12px]", !d.key_id ? "bg-text text-bg" : "bg-surface-2 text-text-2 hover:bg-surface-3")}>
                  No key
                </button>
                {data.keys.filter((k) => !k.archived).map((k) => {
                  const holds = heldBy(data.holdings, k.id, person.id);
                  const on = d.key_id === k.id;
                  return (
                    <button
                      key={k.id}
                      onClick={() => set({ key_id: k.id })}
                      className="press flex h-8 items-center gap-1.5 rounded-full px-3 text-[12px]"
                      style={{ background: alpha(k.color, on ? 0.3 : 0.12), boxShadow: on ? `inset 0 0 0 1.5px ${k.color}` : undefined }}
                      aria-label={holds ? k.name : `${k.name} (not claimed by ${person.display_name})`}
                    >
                      <KeyIcon size={12} color={k.color} />
                      {k.name}
                      {!holds && <AlertTriangle size={11} className="text-warn" />}
                    </button>
                  );
                })}
              </div>
              {d.key_id && !heldBy(data.holdings, d.key_id, person.id) && (
                <span className="text-[11px] text-warn">{person.display_name} hasn&apos;t claimed this key on the Keys page.</span>
              )}
            </Field>
          </>
        )}

        {(status === "leave" || status === "pending_leave" || status === "sick") && (
          <Field label="Leave type">
            <div className="flex flex-wrap gap-1.5">
              {data.leaveTypes.filter((l) => !l.archived && (status === "sick" ? l.kind === "sick" : l.kind !== "sick")).map((l) => {
                const on = d.leave_type_id === l.id;
                return (
                  <button
                    key={l.id}
                    onClick={() => set({ leave_type_id: l.id })}
                    className="press h-8 rounded-full px-3 text-[12px] font-medium"
                    style={{ background: alpha(l.color, on ? 0.3 : 0.12), boxShadow: on ? `inset 0 0 0 1.5px ${l.color}` : undefined, color: on ? undefined : l.color }}
                  >
                    {l.name}
                  </button>
                );
              })}
            </div>
          </Field>
        )}

        {data.tags.some((t) => !t.archived) && (
          <Field label="Tags">
            <div className="flex flex-wrap gap-1.5">
              {data.tags.filter((t) => !t.archived).map((t) => {
                const on = d.tag_ids.includes(t.id);
                return (
                  <button
                    key={t.id}
                    title={t.description ?? undefined}
                    onClick={() => set({ tag_ids: on ? d.tag_ids.filter((x) => x !== t.id) : [...d.tag_ids, t.id] })}
                    className={cn("press flex h-8 items-center gap-1.5 rounded-full px-3 text-[12px]", on ? "bg-surface-3 text-text" : "bg-surface-2 text-text-2 hover:bg-surface-3")}
                    style={on ? { boxShadow: `inset 0 0 0 1.5px ${t.color}` } : undefined}
                  >
                    <span className="size-2 rounded-full" style={{ background: t.color }} />
                    {t.name}
                    {on && <Check size={12} />}
                  </button>
                );
              })}
            </div>
          </Field>
        )}

        <div className="grid gap-3">
          {canPrivate && (
            <Field label="Private note" hint="Only managers and team leads see this.">
              <div className="relative">
                <Lock size={12} className="absolute left-3 top-3 text-text-3" />
                <Textarea value={priv} onChange={(e) => setPriv(e.target.value)} placeholder="e.g. Covering for Hani, swap agreed" className="pl-8" />
              </div>
            </Field>
          )}
          <Field label="Public note" hint="The agent sees this on their schedule.">
            <div className="relative">
              <Globe size={12} className="absolute left-3 top-3 text-text-3" />
              <Textarea value={pub} onChange={(e) => setPub(e.target.value)} placeholder="e.g. Training at 10 AM" className="pl-8" />
            </div>
          </Field>
        </div>
      </div>
    </Sheet>
  );
}
