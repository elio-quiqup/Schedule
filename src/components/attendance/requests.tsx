"use client";
// Leads: correction requests to approve or reject, and what was decided lately.
import { useCallback, useEffect, useMemo, useState } from "react";
import { format, formatDistanceToNow, parseISO } from "date-fns";
import { toast } from "sonner";
import { Check, X, Pencil, ArrowRight } from "lucide-react";
import { useApp } from "../app-context";
import { Button, Empty, Modal, Segmented, Skeleton, Textarea } from "../ui";
import { DayEditor } from "./day-editor";
import { supabase } from "@/lib/supabase/client";
import { useWorkspaceData } from "@/lib/use-workspace-data";
import { cn } from "@/lib/cn";
import { fmtClock, fmtMins, type AttBreak, type AttCorrection, type AttDay, type AttShift } from "@/lib/attendance";

type Item = AttCorrection & { shift: AttShift | null; day: AttDay | null; breaks: AttBreak[] };

/** Live count of pending requests in a workspace (for the tab label). */
export function usePendingCount(workspaceId: string, enabled: boolean) {
  const [n, setN] = useState(0);
  const load = useCallback(async () => {
    const { count } = await supabase().from("attendance_corrections").select("id", { count: "exact", head: true })
      .eq("workspace_id", workspaceId).eq("status", "pending");
    setN(count ?? 0);
  }, [workspaceId]);
  useEffect(() => {
    if (!enabled) return;
    load();
    const sb = supabase();
    const ch = sb.channel(`att-corr-count-${workspaceId}`)
      .on("postgres_changes", { event: "*", schema: "public", table: "attendance_corrections", filter: `workspace_id=eq.${workspaceId}` }, () => load())
      .subscribe();
    return () => { sb.removeChannel(ch); };
  }, [workspaceId, enabled, load]);
  return n;
}

export function Requests() {
  const { me, workspace } = useApp();
  const { data } = useWorkspaceData(workspace.id);
  const tz = workspace.timezone;
  const [view, setView] = useState<"pending" | "decided">("pending");
  const [items, setItems] = useState<Item[] | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [rejecting, setRejecting] = useState<Item | null>(null);
  const [note, setNote] = useState("");
  const [editing, setEditing] = useState<Item | null>(null);

  const load = useCallback(async () => {
    const { data: res, error } = await supabase().rpc("att_corrections", { p_ws: workspace.id, p_pending: view === "pending" });
    if (error) { toast.error("Couldn't load requests", { description: error.message }); return; }
    setItems((res ?? []) as Item[]);
  }, [workspace.id, view]);
  useEffect(() => { setItems(null); load(); }, [load]);
  useEffect(() => {
    const sb = supabase();
    const ch = sb.channel(`att-corr-${workspace.id}`)
      .on("postgres_changes", { event: "*", schema: "public", table: "attendance_corrections", filter: `workspace_id=eq.${workspace.id}` }, () => load())
      .subscribe();
    return () => { sb.removeChannel(ch); };
  }, [workspace.id, load]);

  const people = useMemo(() => new Map((data?.people ?? []).map((p) => [p.id, p])), [data]);

  async function decide(it: Item, approve: boolean, n?: string) {
    setBusy(it.id + (approve ? "y" : "n"));
    const { error } = await supabase().rpc("att_decide_correction", { p_id: it.id, p_approve: approve, p_note: n ?? null });
    setBusy(null);
    if (error) { toast.error(error.message); load(); return; }
    toast.success(approve ? "Approved. The day is updated" : "Rejected");
    setRejecting(null); setNote(""); load();
  }

  const t = (s: string | null | undefined) => fmtClock(s, tz);
  const brk = (bs: { start: string; end: string | null }[]) => bs.length ? bs.map((b) => `${t(b.start)}–${t(b.end)}`).join(", ") : "None";

  return (
    <div className="mt-5">
      <Segmented size="sm" value={view} onChange={setView} options={[
        { value: "pending", label: "Waiting" }, { value: "decided", label: "Decided (60 days)" },
      ]} />
      <div className="mt-3 grid gap-3">
        {items === null || !data ? <Skeleton className="h-32" /> : items.length === 0 ? (
          <Empty title={view === "pending" ? "No requests waiting" : "Nothing decided lately"}>
            {view === "pending" ? "When someone asks to fix their times, it shows up here." : undefined}
          </Empty>
        ) : items.map((it) => {
          const p = people.get(it.person_id);
          const nowBreaks = it.breaks.map((b) => ({ start: b.started_at, end: b.ended_at }));
          const changed = {
            in: it.day?.clock_in !== it.want_clock_in && t(it.day?.clock_in) !== t(it.want_clock_in),
            out: it.day?.clock_out !== it.want_clock_out && t(it.day?.clock_out) !== t(it.want_clock_out),
            brk: brk(nowBreaks) !== brk(it.want_breaks),
          };
          const mins = (inn: string | null, out: string | null, bs: { start: string; end: string | null }[]) =>
            inn && out ? fmtMins((Date.parse(out) - Date.parse(inn)) / 60_000 - bs.reduce((n, b) => n + (b.end ? (Date.parse(b.end) - Date.parse(b.start)) / 60_000 : 0), 0)) : "–";
          const own = it.person_id === me.id;
          return (
            <section key={it.id} className="rounded-2xl border border-line bg-surface p-4">
              <div className="flex flex-wrap items-center gap-2">
                <span className="grid size-7 place-items-center rounded-full text-[11px] font-semibold text-black/75" style={{ background: p?.color ?? "#888" }}>{p?.display_name[0] ?? "?"}</span>
                <span className="text-[14px] font-semibold">{p?.display_name ?? "Someone"}</span>
                <span className="text-[13px] text-text-2">· {format(parseISO(it.date), "EEEE d MMM")}</span>
                {it.shift && <span className="text-[12px] text-text-3">· shift {t(it.shift.start)} – {t(it.shift.end)}</span>}
                <span className="ml-auto text-[11.5px] text-text-3">asked {formatDistanceToNow(new Date(it.created_at), { addSuffix: true })}</span>
              </div>

              <div className="mt-3 grid grid-cols-[auto_1fr_auto_1fr] items-center gap-x-3 gap-y-1.5 rounded-xl bg-surface-2 px-3 py-2.5 text-[12.5px]">
                <span className="text-text-3" /><span className="text-[11px] font-medium text-text-3">Now</span><span /><span className="text-[11px] font-medium text-text-3">Asked for</span>
                <Line label="In" a={t(it.day?.clock_in)} b={t(it.want_clock_in)} changed={changed.in} />
                <Line label="Out" a={t(it.day?.clock_out)} b={t(it.want_clock_out)} changed={changed.out} />
                <Line label="Breaks" a={brk(nowBreaks)} b={brk(it.want_breaks)} changed={changed.brk} />
                <Line label="Worked" a={mins(it.day?.clock_in ?? null, it.day?.clock_out ?? null, nowBreaks)} b={mins(it.want_clock_in, it.want_clock_out, it.want_breaks)} changed={false} />
              </div>
              {it.reason && <p className="mt-2 text-[13px] text-text-2">“{it.reason}”</p>}

              {view === "pending" ? (
                <div className="mt-3 flex flex-wrap items-center gap-2">
                  <Button size="sm" variant="primary" loading={busy === it.id + "y"} onClick={() => decide(it, true)}><Check size={14} /> Approve</Button>
                  <Button size="sm" onClick={() => { setRejecting(it); setNote(""); }}><X size={14} /> Reject</Button>
                  <Button size="sm" variant="ghost" onClick={() => setEditing(it)}><Pencil size={13} /> Edit the times instead</Button>
                  {own && <span className="text-[11.5px] text-text-3">This is your own request.</span>}
                </div>
              ) : (
                <p className="mt-2 text-[12px] text-text-3">
                  <span className={cn("font-medium", it.status === "approved" ? "text-ok" : it.status === "rejected" ? "text-bad" : "text-text-2")}>
                    {it.status === "approved" ? "Approved" : it.status === "rejected" ? "Rejected" : "Cancelled"}
                  </span>
                  {it.decided_by && it.decided_by !== it.person_id && <> by {people.get(it.decided_by)?.display_name ?? "a lead"}</>}
                  {it.decided_at && <> · {format(new Date(it.decided_at), "d MMM, h:mm a")}</>}
                  {it.decision_note && <> · “{it.decision_note}”</>}
                </p>
              )}
            </section>
          );
        })}
      </div>

      <Modal open={!!rejecting} onOpenChange={(v) => !v && setRejecting(null)} title="Reject this request?"
        description={rejecting ? `${people.get(rejecting.person_id)?.display_name ?? "They"} will see your note.` : undefined}
        footer={<>
          <Button onClick={() => setRejecting(null)}>Back</Button>
          <Button variant="danger" loading={!!rejecting && busy === rejecting.id + "n"} onClick={() => rejecting && decide(rejecting, false, note)}>Reject</Button>
        </>}>
        <Textarea value={note} onChange={(e) => setNote(e.target.value)} rows={2} placeholder="Why (optional), e.g. The door log shows 7:40" />
      </Modal>

      {editing && (
        <DayEditor open onOpenChange={(v) => !v && setEditing(null)} mode="lead"
          person={people.get(editing.person_id) ?? { id: editing.person_id, display_name: "Someone" }}
          date={editing.date} tz={tz} shift={editing.shift} day={editing.day} breaks={editing.breaks}
          pending={editing} onSaved={load} />
      )}
    </div>
  );
}

function Line({ label, a, b, changed }: { label: string; a: string; b: string; changed: boolean }) {
  return (
    <>
      <span className="text-text-3">{label}</span>
      <span className={cn("tabular-nums", changed && "text-text-3 line-through")}>{a}</span>
      <ArrowRight size={12} className={changed ? "text-accent" : "text-text-3/40"} />
      <span className={cn("tabular-nums", changed && "font-semibold text-accent")}>{b}</span>
    </>
  );
}
