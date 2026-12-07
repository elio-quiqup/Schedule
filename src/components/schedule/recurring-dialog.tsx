"use client";
// Recurring shifts: "this person works this shift on these days, from a date, until a date or
// with no end". A rule fills each draft week once, the first time a planner opens it, and only
// empty cells (never a fixed day off). The database does the filling (recurring_apply).
import { useCallback, useEffect, useMemo, useState } from "react";
import { addDays, format, parseISO } from "date-fns";
import { toast } from "sonner";
import { Repeat, Pencil, CalendarDays, Home, Building2, ArrowLeft } from "lucide-react";
import { Button, Field, Modal, Segmented, Skeleton, Switch } from "@/components/ui";
import { DatePicker, Select } from "@/components/pickers";
import { supabase } from "@/lib/supabase/client";
import type { WorkspaceData } from "@/lib/use-workspace-data";
import type { Person } from "@/lib/types";
import { iso } from "@/lib/time";
import { cn } from "@/lib/cn";
import { WEEK_ORDER, WEEKDAY_SHORT } from "@/lib/preferences";

export type RecurringRule = {
  id: string; workspace_id: string; person_id: string; shift_template_id: string; weekdays: number[];
  location: "onsite" | "remote"; starts_on: string; ends_on: string | null; created_at: string;
};

/** "Mon–Fri", "Mon, Wed, Sun"… in Monday-first order. */
export function daysLabel(days: number[]) {
  const idx = WEEK_ORDER.map((d, i) => (days.includes(d) ? i : -1)).filter((i) => i >= 0);
  if (idx.length === 7) return "Every day";
  const runs: number[][] = [];
  for (const i of idx) { const last = runs.at(-1); if (last && last.at(-1) === i - 1) last.push(i); else runs.push([i]); }
  return runs.map((r) => (r.length >= 3 ? `${WEEKDAY_SHORT[WEEK_ORDER[r[0]]]}–${WEEKDAY_SHORT[WEEK_ORDER[r.at(-1)!]]}` : r.map((i) => WEEKDAY_SHORT[WEEK_ORDER[i]]).join(", "))).join(", ");
}

type Draft = { id: string | null; person: string; template: string; days: number[]; location: "onsite" | "remote"; starts: string; ends: string | null };

export function RecurringDialog({ open, onOpenChange, workspaceId, data, people, defaultStart, startWith, onChanged }: {
  open: boolean; onOpenChange: (v: boolean) => void; workspaceId: string; data: WorkspaceData;
  /** People in view on the board: the list shows their rules first, and the person picker offers them. */
  people: Person[];
  /** First day for a new rule (the shown week, or today if that's in the past). */
  defaultStart: string;
  /** Open straight on a new rule for this person. */
  startWith?: string | null;
  onChanged: () => void;
}) {
  const [rules, setRules] = useState<RecurringRule[] | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [ending, setEnding] = useState<{ rule: RecurringRule; last: string; remove: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  const today = iso(new Date());
  const templates = data.templates.filter((t) => !t.archived);
  const tpl = (id: string) => data.templates.find((t) => t.id === id);
  const person = (id: string) => data.people.find((p) => p.id === id);
  const blank = useCallback((personId = ""): Draft => ({
    id: null, person: personId, template: "", days: [1, 2, 3, 4, 5], location: "onsite", starts: defaultStart, ends: null,
  }), [defaultStart]);

  const load = useCallback(async () => {
    const { data: rows, error } = await supabase().from("recurring_shifts").select("*").eq("workspace_id", workspaceId).order("created_at");
    if (error) { toast.error("Couldn't load recurring shifts", { description: error.message }); setRules([]); return; }
    setRules((rows ?? []) as RecurringRule[]);
  }, [workspaceId]);

  useEffect(() => {
    if (!open) return;
    setRules(null); setEnding(null);
    setDraft(startWith ? blank(startWith) : null);
    load();
  }, [open, startWith, blank, load]);

  const inView = useMemo(() => new Set(people.map((p) => p.id)), [people]);
  const shown = useMemo(() => {
    const list = (rules ?? []).filter((r) => !r.ends_on || r.ends_on >= today);
    return [...list].sort((a, b) => Number(inView.has(b.person_id)) - Number(inView.has(a.person_id))
      || (person(a.person_id)?.display_name ?? "").localeCompare(person(b.person_id)?.display_name ?? ""));
  }, [rules, inView, today]); // eslint-disable-line react-hooks/exhaustive-deps
  const ended = (rules ?? []).length - shown.length;

  async function save() {
    if (!draft) return;
    if (!draft.person) { toast.error("Pick a person"); return; }
    if (!draft.template) { toast.error("Pick a shift"); return; }
    if (!draft.days.length) { toast.error("Pick at least one day"); return; }
    setBusy(true);
    const { error } = await supabase().rpc("recurring_save", {
      p_id: draft.id, p_person: draft.person, p_template: draft.template, p_weekdays: draft.days,
      p_location: draft.location, p_starts: draft.starts, p_ends: draft.ends,
    });
    setBusy(false);
    if (error) { toast.error(error.message); return; }
    toast.success(draft.id ? "Recurring shift updated" : "Recurring shift added", {
      description: draft.id
        ? "Weeks it already filled stay as they are; the change applies to weeks it hasn't filled yet."
        : `It fills empty cells from ${format(parseISO(draft.starts), "d MMM")}, each week the first time it's opened. Publish as usual.`,
    });
    setDraft(null);
    await load();
    onChanged();
  }

  async function end() {
    if (!ending) return;
    setBusy(true);
    const { data: n, error } = await supabase().rpc("recurring_end", { p_id: ending.rule.id, p_last_day: ending.last, p_remove: ending.remove });
    setBusy(false);
    if (error) { toast.error(error.message); return; }
    const deleted = ending.last < ending.rule.starts_on;
    toast.success(deleted ? "Recurring shift deleted" : `Ends after ${format(parseISO(ending.last), "d MMM")}`,
      { description: ending.remove ? `${n ?? 0} placed shift${n === 1 ? "" : "s"} removed from the draft.` : undefined });
    setEnding(null);
    await load();
    onChanged();
  }

  const personOptions = useMemo(() => {
    const ids = new Set(people.map((p) => p.id));
    const rest = data.people.filter((p) => p.active && !ids.has(p.id) && p.workspace_id === workspaceId);
    return [...people, ...rest].map((p) => ({ value: p.id, label: p.display_name, color: p.color }));
  }, [people, data.people, workspaceId]);

  // ── Form ──
  if (draft) {
    const d = draft;
    const set = (patch: Partial<Draft>) => setDraft({ ...d, ...patch });
    return (
      <Modal
        open={open}
        onOpenChange={onOpenChange}
        title={d.id ? "Edit recurring shift" : "New recurring shift"}
        description="Fills empty draft cells only. Leave, days off you've set and fixed days off are never replaced."
        footer={<>
          <Button variant="ghost" onClick={() => (startWith && !d.id ? onOpenChange(false) : setDraft(null))}>{startWith && !d.id ? "Cancel" : <><ArrowLeft size={14} /> Back</>}</Button>
          <Button variant="primary" loading={busy} onClick={save}><Repeat size={14} /> {d.id ? "Save changes" : "Add recurring shift"}</Button>
        </>}
      >
        <div className="grid gap-4">
          <div className="grid grid-cols-2 gap-3">
            <Field label="Person"><Select value={d.person} onChange={(v) => set({ person: v })} placeholder="Choose someone" options={personOptions} /></Field>
            <Field label="Shift"><Select value={d.template} onChange={(v) => set({ template: v })} placeholder="Choose a shift" options={templates.map((t) => ({ value: t.id, label: `${t.code ? `${t.code} · ` : ""}${t.name}`, color: t.color }))} /></Field>
          </div>
          <Field label="Days">
            <div className="flex flex-wrap gap-1.5">
              {WEEK_ORDER.map((wd) => {
                const on = d.days.includes(wd);
                return (
                  <button key={wd} onClick={() => set({ days: on ? d.days.filter((x) => x !== wd) : [...d.days, wd] })} aria-pressed={on}
                    className={cn("press h-8 min-w-[46px] rounded-lg border px-2 text-[12.5px] font-medium",
                      on ? "border-accent/60 bg-accent/15 text-text" : "border-line bg-surface-2 text-text-2 hover:border-line-strong")}>
                    {WEEKDAY_SHORT[wd]}
                  </button>
                );
              })}
            </div>
          </Field>
          <Field label="Where">
            <Segmented size="sm" value={d.location} onChange={(v) => set({ location: v })}
              options={[{ value: "onsite", label: <><Building2 size={13} /> Onsite</> }, { value: "remote", label: <><Home size={13} /> Remote</> }]} />
          </Field>
          <div className="grid grid-cols-2 gap-3">
            <Field label="From">
              <DatePicker value={d.starts} onChange={(v) => set({ starts: v, ends: d.ends && d.ends < v ? v : d.ends })} align="start">
                <button className="press flex h-9 w-full items-center gap-2 rounded-xl border border-line bg-surface-2 px-3 text-[13px] hover:border-line-strong">
                  <CalendarDays size={14} className="text-text-3" /> {format(parseISO(d.starts), "EEE d MMM yyyy")}
                </button>
              </DatePicker>
            </Field>
            <Field label="Until">
              <div className="grid gap-2">
                <Segmented size="sm" value={d.ends ? "date" : "none"} onChange={(v) => set({ ends: v === "none" ? null : iso(addDays(parseISO(d.starts), 7 * 12 - 1)) })}
                  options={[{ value: "none", label: "No end date" }, { value: "date", label: "End date" }]} />
                {d.ends && (
                  <DatePicker value={d.ends} onChange={(v) => set({ ends: v < d.starts ? d.starts : v })} align="start">
                    <button className="press flex h-9 w-full items-center gap-2 rounded-xl border border-line bg-surface-2 px-3 text-[13px] hover:border-line-strong">
                      <CalendarDays size={14} className="text-text-3" /> {format(parseISO(d.ends), "EEE d MMM yyyy")}
                    </button>
                  </DatePicker>
                )}
              </div>
            </Field>
          </div>
        </div>
      </Modal>
    );
  }

  // ── End a rule ──
  if (ending) {
    const e = ending;
    const deletes = e.last < e.rule.starts_on;
    return (
      <Modal
        open={open}
        onOpenChange={onOpenChange}
        title={`End ${person(e.rule.person_id)?.display_name ?? ""}'s recurring shift`}
        description={`${tpl(e.rule.shift_template_id)?.name ?? "Shift"} · ${daysLabel(e.rule.weekdays)} · from ${format(parseISO(e.rule.starts_on), "d MMM yyyy")}`}
        footer={<>
          <Button variant="ghost" onClick={() => setEnding(null)}><ArrowLeft size={14} /> Back</Button>
          <Button variant="danger" loading={busy} onClick={end}>{deletes ? "Delete rule" : "End rule"}</Button>
        </>}
      >
        <div className="grid gap-4">
          <Field label="Last day it applies" hint={deletes ? "That's before it starts, so the rule is deleted." : undefined}>
            <DatePicker value={e.last} onChange={(v) => setEnding({ ...e, last: v })} align="start">
              <button className="press flex h-9 w-full items-center gap-2 rounded-xl border border-line bg-surface-2 px-3 text-[13px] hover:border-line-strong">
                <CalendarDays size={14} className="text-text-3" /> {format(parseISO(e.last), "EEE d MMM yyyy")}
              </button>
            </DatePicker>
          </Field>
          <label className="flex items-start gap-3 rounded-xl bg-surface-2 px-3 py-2.5 text-[12.5px]">
            <Switch checked={e.remove} onChange={(v) => setEnding({ ...e, remove: v })} label="Remove placed shifts" />
            <span>
              <span className="block font-medium">Also remove the shifts it already placed after that day</span>
              <span className="text-text-3">Only ones nobody has changed. They come off the draft; publish to update agents.</span>
            </span>
          </label>
        </div>
      </Modal>
    );
  }

  // ── List ──
  return (
    <Modal
      open={open}
      onOpenChange={onOpenChange}
      title="Recurring shifts"
      description="Each rule fills empty draft cells, one week at a time, the first time that week is opened. Clearing or changing a placed cell sticks."
      footer={<>
        <Button variant="ghost" onClick={() => onOpenChange(false)}>Close</Button>
        <Button variant="primary" onClick={() => setDraft(blank())}><Repeat size={14} /> New recurring shift</Button>
      </>}
    >
      {!rules ? <Skeleton className="h-32" /> : shown.length === 0 ? (
        <p className="rounded-xl bg-surface-2 px-4 py-6 text-center text-[13px] text-text-3">No recurring shifts yet.</p>
      ) : (
        <div className="grid max-h-[50vh] gap-1.5 overflow-y-auto">
          {shown.map((r) => {
            const p = person(r.person_id), t = tpl(r.shift_template_id);
            return (
              <div key={r.id} className={cn("flex items-center gap-3 rounded-xl bg-surface-2 px-3 py-2.5", !inView.has(r.person_id) && "opacity-70")}>
                <span className="grid size-7 shrink-0 place-items-center rounded-full text-[11px] font-semibold text-black/75" style={{ background: p?.color ?? "#888" }}>{p?.display_name.slice(0, 1)}</span>
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-1.5 text-[13px] font-medium">
                    {p?.display_name ?? "Someone"}
                    <span className="rounded-md px-1.5 py-0.5 text-[11px]" style={{ background: `${t?.color ?? "#888"}33` }}>{t?.code || t?.name || "Shift"}</span>
                    {r.location === "remote" && <span className="flex items-center gap-1 rounded-md bg-surface-3 px-1.5 py-0.5 text-[11px] text-text-2"><Home size={10} /> Remote</span>}
                  </div>
                  <div className="text-[12px] text-text-3">
                    {daysLabel(r.weekdays)} · from {format(parseISO(r.starts_on), "d MMM yyyy")} · {r.ends_on ? `until ${format(parseISO(r.ends_on), "d MMM yyyy")}` : "no end date"}
                  </div>
                </div>
                <Button size="sm" variant="ghost" aria-label="Edit" title="Edit" onClick={() => setDraft({ id: r.id, person: r.person_id, template: r.shift_template_id, days: r.weekdays, location: r.location, starts: r.starts_on, ends: r.ends_on })}><Pencil size={14} /></Button>
                <Button size="sm" variant="secondary" onClick={() => setEnding({ rule: r, last: r.starts_on > today ? iso(addDays(parseISO(r.starts_on), -1)) : today, remove: true })}>End…</Button>
              </div>
            );
          })}
        </div>
      )}
      {ended > 0 && <p className="mt-2 text-[11.5px] text-text-3">{ended} ended rule{ended === 1 ? "" : "s"} not shown.</p>}
    </Modal>
  );
}
