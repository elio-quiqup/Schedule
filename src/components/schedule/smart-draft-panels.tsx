"use client";
// Under the map in Draft mode: what changed, what looks wrong, saved versions, and Apply.
import { useState } from "react";
import { format, parseISO } from "date-fns";
import { AlertTriangle, ArrowRight, Trash2, Undo2 } from "lucide-react";
import { toast } from "sonner";
import { useApp } from "@/components/app-context";
import { Button, Field, Input, Modal, Skeleton } from "@/components/ui";
import { invalidate, useCached } from "@/lib/cache";
import { cn } from "@/lib/cn";
import { supabase } from "@/lib/supabase/client";
import { can } from "@/lib/types";
import { wsKey } from "@/lib/use-workspace-data";
import { liveBehind, readDraft, type Change, type Draft, type Problem, type Setup } from "@/lib/smart-draft";
import type { StepId } from "@/lib/smart-map";

type Version = { id: string; name: string; kind: "saved" | "before"; draft: unknown; created_by: string | null; created_at: string };
const versionsKey = (ws: string) => `smart-versions:${ws}`;
const box = "min-w-0 rounded-2xl border border-line bg-surface p-5";
const Row = ({ c, teamName }: { c: Change; teamName: (id: string | null) => string }) => (
  <span className="min-w-0 flex-1">
    <span className="font-medium">{c.what}</span> <span className="text-text-3">· {teamName(c.team)}</span>
    {c.from.length + c.to.length > 30 ? (
      <span className="mt-0.5 grid text-text-2"><span>Today: {c.from}</span><span className="text-text">Draft: {c.to}</span></span>
    ) : <span className="mt-0.5 flex items-center gap-x-1.5 text-text-2"><span>{c.from}</span><ArrowRight size={11} className="shrink-0 text-text-3" /><span className="text-text">{c.to}</span></span>}
  </span>
);

export function Changes({ changes, teamName, edit, go }: { changes: Change[]; teamName: (id: string | null) => string; edit: (f: (d: Draft) => Draft) => void; go: (step: StepId, team: string | null) => void }) {
  return (
    <section aria-label="Changes" className={box}>
      <h2 className="text-[14px] font-semibold">Changes {changes.length > 0 && <span className="tabular-nums text-text-3">{changes.length}</span>}</h2>
      {!changes.length ? <p className="mt-1 text-[12px] text-text-3">Nothing changed yet. Pick a step on the map and change its numbers or order.</p> : (
        <ul className="mt-2 grid max-h-[28rem] overflow-y-auto text-[12px]">
          {changes.map((c) => (
            <li key={c.id} className="flex items-start gap-2 border-t border-line py-2 first:border-t-0">
              <button onClick={() => go(c.steps[0], c.team)} className="flex min-w-0 flex-1 text-left hover:opacity-80"><Row c={c} teamName={teamName} /></button>
              <button onClick={() => edit(c.without)} className="press flex shrink-0 items-center gap-1 rounded-lg px-2 py-1 text-text-2 hover:bg-surface-2 hover:text-text" aria-label={`Undo: ${c.what}`}><Undo2 size={12} /> Undo</button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

export function Problems({ problems, already, teamName, go }: { problems: Problem[]; /** Ids that are true with today's rules too. */ already: Set<string>; teamName: (id: string | null) => string; go: (step: StepId, team: string | null) => void }) {
  const rank = (p: Problem) => (already.has(p.id) ? 2 : 0) + (p.level === "bad" ? 0 : 1);
  return (
    <section aria-label="Warnings" className={box}>
      <h2 className="text-[14px] font-semibold">Warnings {problems.length > 0 && <span className="tabular-nums text-text-3">{problems.length}</span>}</h2>
      {!problems.length ? <p className="mt-1 text-[12px] text-text-3">No conflicts found between the numbers and the rules.</p> : (
        <ul className="mt-2 grid max-h-[28rem] gap-1.5 overflow-y-auto text-[12px]">
          {[...problems].sort((a, b) => rank(a) - rank(b)).map((p) => (
            <li key={p.id}>
              <button onClick={() => go(p.step, p.team)} className={cn("press flex w-full items-start gap-1.5 rounded-xl px-3 py-2 text-left", p.level === "bad" ? "bg-bad/10 text-bad" : "bg-warn/10 text-warn")}>
                <AlertTriangle size={12} className="mt-0.5 shrink-0" />
                <span className="min-w-0"><span className="font-medium">{teamName(p.team)}:</span> {p.text}{already.has(p.id) && <span className="opacity-70"> Already so today.</span>}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

export function Versions({ draft, dirty, load }: { draft: Draft; dirty: boolean; load: (d: Draft, name: string) => void }) {
  const { me, workspace } = useApp();
  const { data, error } = useCached<{ rows: Version[]; names: Map<string, string> }>(versionsKey(workspace.id), async () => {
    const sb = supabase();
    const [v, p] = await Promise.all([sb.from("smart_versions").select("*").eq("workspace_id", workspace.id).order("created_at", { ascending: false }).limit(50), sb.from("people").select("id, display_name")]);
    if (v.error) throw new Error(v.error.message);
    return { rows: (v.data ?? []) as Version[], names: new Map(((p.data ?? []) as { id: string; display_name: string }[]).map((x) => [x.id, x.display_name])) };
  });
  const [naming, setNaming] = useState<string | null>(null);
  const [removing, setRemoving] = useState<Version | null>(null);
  const [busy, setBusy] = useState(false);
  async function save() {
    if (!naming?.trim()) return;
    setBusy(true);
    const { error: e } = await supabase().from("smart_versions").insert({ workspace_id: workspace.id, name: naming.trim(), draft, created_by: me.id });
    setBusy(false);
    if (e) { toast.error("Couldn't save the version", { description: e.message }); return; }
    setNaming(null); toast.success("Version saved"); invalidate(versionsKey(workspace.id));
  }
  async function remove() {
    setBusy(true);
    const { data: gone, error: e } = await supabase().from("smart_versions").delete().eq("id", removing!.id).select("id");
    setBusy(false);
    if (e || !gone?.length) { toast.error("Couldn't delete the version", { description: e?.message }); return; }
    setRemoving(null); invalidate(versionsKey(workspace.id));
  }
  return (
    <section aria-label="Versions" className={box}>
      <div className="flex items-start gap-3">
        <div className="min-w-0 flex-1">
          <h2 className="text-[14px] font-semibold">Versions</h2>
          <p className="text-[12px] text-text-3">Loading one replaces your draft. Everyone who edits the schedule can see them.</p>
        </div>
        <Button size="sm" disabled={!dirty} onClick={() => setNaming("")}>Save version</Button>
      </div>
      {error ? <p className="mt-3 text-[12px] text-bad">Couldn&apos;t load the versions.</p> : !data ? <Skeleton className="mt-3 h-16" /> : !data.rows.length ? <p className="mt-3 text-[12px] text-text-3">No versions yet.</p> : (
        <ul className="mt-2 grid max-h-[28rem] overflow-y-auto text-[12px]">
          {data.rows.map((v) => (
            <li key={v.id} className="flex items-center gap-2 border-t border-line py-2 first:border-t-0">
              <span className="min-w-0 flex-1">
                <span className="font-medium [overflow-wrap:anywhere]">{v.name}</span>
                <span className="block text-[11px] text-text-3">{v.kind === "before" ? "What was live before an Apply" : "Saved draft"} · {data.names.get(v.created_by ?? "") ?? "Someone"} · {format(parseISO(v.created_at), "d MMM, h:mm a")}</span>
              </span>
              <Button size="sm" variant="ghost" onClick={() => load(readDraft(v.draft), v.name)}>Load</Button>
              {(can(me, "*") || (v.kind === "saved" && v.created_by === me.id)) && (
                <button onClick={() => setRemoving(v)} aria-label={`Delete ${v.name}`} className="press grid size-8 shrink-0 place-items-center rounded-lg text-text-3 hover:bg-surface-2 hover:text-bad"><Trash2 size={13} /></button>
              )}
            </li>
          ))}
        </ul>
      )}
      <Modal open={naming !== null} onOpenChange={(o) => !o && setNaming(null)} title="Save this draft" description="Only the draft is saved. Smart assign keeps working as it does today."
        footer={<><Button variant="ghost" onClick={() => setNaming(null)}>Cancel</Button><Button variant="primary" loading={busy} disabled={!naming?.trim()} onClick={save}>Save version</Button></>}>
        <form onSubmit={(e) => { e.preventDefault(); if (!busy) void save(); }}>
          <Field label="Name"><Input autoFocus maxLength={80} value={naming ?? ""} onChange={(e) => setNaming(e.target.value)} placeholder="Two people on Saturday nights" /></Field>
        </form>
      </Modal>
      <Modal open={!!removing} onOpenChange={(o) => !o && setRemoving(null)} title="Delete this version?" description={`"${removing?.name}" will be gone for good. ${removing?.kind === "before" ? "It is the way back to what was live before an Apply." : "What is live doesn't change."}`}
        footer={<><Button variant="ghost" onClick={() => setRemoving(null)}>Cancel</Button><Button variant="danger" loading={busy} onClick={remove}>Delete</Button></>} />
    </section>
  );
}

/** The only button that changes the live Smart assign. The database lets the organization owner through and nobody else. */
export function ApplyDialog({ open, close, draft, changes, problems, live, teamName, done }: {
  open: boolean; close: () => void; draft: Draft; changes: Change[]; problems: Problem[]; live: Setup; teamName: (id: string | null) => string; done: () => void;
}) {
  const { workspace } = useApp();
  const [busy, setBusy] = useState(false);
  async function apply() {
    setBusy(true);
    const { error } = await supabase().rpc("smart_apply", { p_ws: workspace.id, p_draft: draft, p_was: liveBehind(draft, live), p_name: `Before ${format(new Date(), "d MMM, h:mm a")}` });
    setBusy(false);
    // Whatever the answer, the live numbers on screen may be old by now.
    invalidate(wsKey(workspace.id), { broadcast: true }); invalidate(versionsKey(workspace.id));
    if (error) { toast.error("Nothing was applied", { description: error.message }); return; }
    close(); done();
    toast.success("Smart assign now uses these rules", { description: "What was live before is under Versions, so you can go back." });
  }
  const bad = problems.filter((p) => p.level === "bad");
  return (
    <Modal open={open} onOpenChange={(o) => !o && !busy && close()} width={560} title={`Apply ${changes.length} ${changes.length === 1 ? "change" : "changes"} to the live Smart assign?`}
      description="The next Smart assign uses them. Schedules that are already filled don't change, and weeks with their own staffing numbers keep those."
      footer={<><Button variant="ghost" onClick={close}>Cancel</Button><Button variant="primary" loading={busy} disabled={!changes.length} onClick={apply}>Apply</Button></>}>
      <div className="grid max-h-[50vh] gap-3 overflow-y-auto text-[12px]">
        <ul className="rounded-xl border border-line px-3">{changes.map((c) => <li key={c.id} className="flex border-t border-line py-2 first:border-t-0"><Row c={c} teamName={teamName} /></li>)}</ul>
        {bad.map((p) => <p key={p.id} className="flex items-start gap-1.5 rounded-xl bg-bad/10 px-3 py-2 text-bad"><AlertTriangle size={12} className="mt-0.5 shrink-0" /><span><span className="font-medium">{teamName(p.team)}:</span> {p.text}</span></p>)}
        <p className="text-text-3">Numbers also change in Settings and in the staffing warnings on the schedule, because they are the same numbers. What is live now is saved under Versions first.</p>
      </div>
    </Modal>
  );
}
