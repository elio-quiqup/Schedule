"use client";
import { useCallback, useEffect, useMemo, useState } from "react";
import { addDays, format, parseISO } from "date-fns";
import { toast } from "sonner";
import { ArrowLeftRight, Check, X, Plus } from "lucide-react";
import { useApp } from "@/components/app-context";
import { Button, Card, Empty, Modal, Skeleton, Textarea, Field } from "@/components/ui";
import { Select } from "@/components/pickers";
import { supabase } from "@/lib/supabase/client";
import { useWorkspaceData, type WorkspaceData } from "@/lib/use-workspace-data";
import { can, type Assignment, type Person } from "@/lib/types";
import { iso, weekStartOf, fmtSeg } from "@/lib/time";
import { cn } from "@/lib/cn";
import { ScheduleTabs } from "./tabs";

export type SwapRequest = {
  id: string; workspace_id: string; team_id: string | null; requester_id: string; partner_id: string; dates: string[];
  before: Record<string, Record<string, Assignment>>; after: Record<string, Record<string, Assignment>> | null;
  note: string | null; status: "pending_partner" | "pending_approval" | "approved" | "declined" | "rejected" | "cancelled";
  partner_responded_at: string | null; decided_by: string | null; decided_at: string | null; decision_note: string | null; created_at: string;
};

const STATUS: Record<SwapRequest["status"], { label: string; tone: string }> = {
  pending_partner: { label: "Waiting for teammate", tone: "bg-warn/12 text-warn" },
  pending_approval: { label: "Waiting for approval", tone: "bg-accent/12 text-accent" },
  approved: { label: "Approved", tone: "bg-ok/12 text-ok" },
  declined: { label: "Declined by teammate", tone: "bg-surface-3 text-text-2" },
  rejected: { label: "Not approved", tone: "bg-bad/12 text-bad" },
  cancelled: { label: "Cancelled", tone: "bg-surface-3 text-text-3" },
};

const day = (d: string) => format(parseISO(d), "EEE d MMM");

/** Short label for a cell: the shift, or Off / Sick / Leave. */
export function cellLabel(a: Assignment | null | undefined, data: WorkspaceData) {
  if (!a) return "Nothing";
  if (a.kind === "shift") {
    if (a.partial_leave) return `${(a.segments ?? data.templates.find((x) => x.id === a.shift_template_id)?.segments ?? []).map(fmtSeg).join(", ")} + half day`;
    const t = data.templates.find((x) => x.id === a.shift_template_id);
    const base = a.segments?.length ? a.segments.map(fmtSeg).join(", ") : t ? (t.code || t.name) : "Shift";
    return a.location === "remote" ? `${base} (WFH)` : base;
  }
  if (a.kind === "off") return "Off";
  if (a.kind === "sick") return "Sick";
  if (a.kind === "pending_leave") return "Leave (pending)";
  return data.leaveTypes.find((l) => l.id === a.leave_type_id)?.name ?? "Leave";
}

export function SwapsView() {
  const { me, workspace } = useApp();
  const { data } = useWorkspaceData(workspace.id);
  const approver = can(me, "swaps.approve");
  const [list, setList] = useState<SwapRequest[] | null>(null);
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);

  const load = useCallback(async () => {
    const { data: rows, error } = await supabase().from("swap_requests").select("*")
      .eq("workspace_id", workspace.id).order("created_at", { ascending: false }).limit(100);
    if (error) { toast.error("Couldn't load swaps", { description: error.message }); return; }
    setList((rows ?? []) as SwapRequest[]);
  }, [workspace.id]);
  useEffect(() => { load(); }, [load]);
  useEffect(() => {
    const sb = supabase();
    const ch = sb.channel(`swaps-${workspace.id}`)
      .on("postgres_changes", { event: "*", schema: "public", table: "swap_requests", filter: `workspace_id=eq.${workspace.id}` }, () => load())
      .subscribe();
    return () => { sb.removeChannel(ch); };
  }, [workspace.id, load]);

  async function act(id: string, fn: string, args: Record<string, unknown>, ok: string, tag = "") {
    setBusy(id + fn + tag);
    const { error } = await supabase().rpc(fn, args);
    setBusy(null);
    if (error) { toast.error(error.message); load(); return; }
    toast.success(ok);
    load();
  }

  const incoming = (list ?? []).filter((r) => r.status === "pending_partner" && r.partner_id === me.id);
  const toApprove = approver ? (list ?? []).filter((r) => r.status === "pending_approval") : [];
  const mine = (list ?? []).filter((r) => (r.requester_id === me.id || r.partner_id === me.id) && !incoming.includes(r) && !toApprove.includes(r));
  const others = approver ? (list ?? []).filter((r) => r.requester_id !== me.id && r.partner_id !== me.id && r.status !== "pending_approval") : [];

  return (
    <div className="flex min-h-full flex-col px-6 pb-10 pt-5">
      <div className="flex flex-wrap items-center gap-3">
        <h1 className="text-[24px] font-semibold tracking-tight">Schedule</h1>
        <ScheduleTabs current="swaps" />
        {me.team_id && <Button size="sm" variant="primary" className="ml-auto" onClick={() => setAsking(true)}><Plus size={14} /> Request a swap</Button>}
      </div>
      <p className="mt-3 text-[13px] text-text-2">
        Swap one or two days with someone in your team. They accept first, then a team lead or manager approves it. Only published days can be swapped, and a swap doesn&apos;t change anyone&apos;s owed points.
      </p>

      {!data || !list ? (
        <div className="mt-5 grid gap-2">{Array.from({ length: 4 }).map((_, i) => <Skeleton key={i} className="h-16" />)}</div>
      ) : (
        <div className="mt-5 grid grid-cols-[minmax(0,1fr)] gap-4">
          {incoming.length > 0 && (
            <Card title="Asked of you" description="A teammate wants to swap with you. If you accept, it goes to a team lead to approve.">
              <div className="grid gap-2">
                {incoming.map((r) => (
                  <SwapRow key={r.id} r={r} data={data} actions={<>
                    <Button size="sm" variant="ghost" loading={busy === r.id + "swap_respond-no"} onClick={() => act(r.id, "swap_respond", { p_id: r.id, p_accept: false }, "Declined", "-no")}>Decline</Button>
                    <Button size="sm" variant="primary" loading={busy === r.id + "swap_respond"} onClick={() => act(r.id, "swap_respond", { p_id: r.id, p_accept: true }, "Accepted. Waiting for approval.")}><Check size={13} /> Accept</Button>
                  </>} />
                ))}
              </div>
            </Card>
          )}
          {approver && (
            <Card title="To approve" description="Both people agreed. Approving changes the published schedule for those days.">
              {toApprove.length === 0 ? <p className="text-[13px] text-text-3">Nothing waiting.</p> : (
                <div className="grid gap-2">
                  {toApprove.map((r) => (
                    <SwapRow key={r.id} r={r} data={data} actions={<>
                      <Button size="sm" variant="ghost" loading={busy === r.id + "swap_decide-no"} onClick={() => act(r.id, "swap_decide", { p_id: r.id, p_approve: false, p_note: null }, "Not approved", "-no")}><X size={13} /> Reject</Button>
                      <Button size="sm" variant="primary" loading={busy === r.id + "swap_decide"} onClick={() => act(r.id, "swap_decide", { p_id: r.id, p_approve: true, p_note: null }, "Swap approved. The schedule is updated.")}><Check size={13} /> Approve</Button>
                    </>} />
                  ))}
                </div>
              )}
            </Card>
          )}
          <Card title="Your swaps">
            {mine.length === 0 ? <Empty title="No swaps yet">Use “Request a swap” to ask a teammate.</Empty> : (
              <div className="grid gap-2">
                {mine.map((r) => (
                  <SwapRow key={r.id} r={r} data={data} actions={r.requester_id === me.id && (r.status === "pending_partner" || r.status === "pending_approval") ? (
                    <Button size="sm" variant="ghost" loading={busy === r.id + "swap_cancel"} onClick={() => act(r.id, "swap_cancel", { p_id: r.id }, "Request cancelled")}>Cancel request</Button>
                  ) : null} />
                ))}
              </div>
            )}
          </Card>
          {others.length > 0 && (
            <Card title="Team history">
              <div className="grid gap-2">{others.slice(0, 30).map((r) => <SwapRow key={r.id} r={r} data={data} />)}</div>
            </Card>
          )}
        </div>
      )}

      {data && <RequestDialog open={asking} onOpenChange={setAsking} data={data} onDone={load} />}
    </div>
  );
}

function SwapRow({ r, data, actions }: { r: SwapRequest; data: WorkspaceData; actions?: React.ReactNode }) {
  const name = (id: string) => data.people.find((p) => p.id === id)?.display_name ?? "Someone";
  const st = STATUS[r.status];
  return (
    <div className="flex flex-wrap items-start gap-3 rounded-xl border border-line px-3 py-2.5">
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-2 text-[13px] font-medium">
          {name(r.requester_id)} <ArrowLeftRight size={13} className="text-text-3" /> {name(r.partner_id)}
          <span className={cn("rounded-md px-1.5 py-0.5 text-[11px] font-medium", st.tone)}>{st.label}</span>
        </div>
        <div className="mt-1 grid gap-0.5 text-[12px] text-text-2">
          {r.dates.map((d) => {
            const b = r.before[d] ?? {};
            return (
              <div key={d}>
                <span className="font-medium text-text">{day(d)}</span>: {name(r.requester_id)} {cellLabel(b[r.requester_id], data)} → {cellLabel(b[r.partner_id], data)} · {name(r.partner_id)} {cellLabel(b[r.partner_id], data)} → {cellLabel(b[r.requester_id], data)}
              </div>
            );
          })}
          {r.note && <div className="text-text-3">“{r.note}”</div>}
          {r.decided_by && <div className="text-text-3">{r.status === "approved" ? "Approved" : "Decided"} by {name(r.decided_by)}{r.decision_note ? `: ${r.decision_note}` : ""}</div>}
        </div>
      </div>
      {actions && <div className="flex items-center gap-1.5">{actions}</div>}
    </div>
  );
}

/** Ask a teammate: pick them, then one or two upcoming published days where your days differ. */
/** initialPartner / initialDate: preselected when opened from the schedule's right-click menu. */
export function RequestDialog({ open, onOpenChange, data, onDone, initialPartner, initialDate }: {
  open: boolean; onOpenChange: (v: boolean) => void; data: WorkspaceData; onDone: () => void; initialPartner?: string; initialDate?: string;
}) {
  const { me, workspace } = useApp();
  const [partner, setPartner] = useState("");
  const [cells, setCells] = useState<Map<string, Assignment> | null>(null);
  const [picked, setPicked] = useState<string[]>([]);
  const [note, setNote] = useState("");
  const [saving, setSaving] = useState(false);
  const mates = useMemo(() => data.people.filter((p: Person) => p.active && p.team_id === me.team_id && p.id !== me.id && p.workspace_id === workspace.id), [data, me, workspace.id]);

  // Published days from tomorrow for the next 4 weeks.
  useEffect(() => {
    if (!open) return;
    setPicked(initialDate ? [initialDate] : []); setNote(""); setCells(null);
    if (initialPartner) setPartner(initialPartner);
    const sb = supabase();
    (async () => {
      const from = iso(weekStartOf(new Date()));
      const { data: weeks } = await sb.from("schedule_weeks").select("id, week_start, version").eq("workspace_id", workspace.id)
        .eq("status", "published").gte("week_start", from).lte("week_start", iso(addDays(parseISO(from), 28)));
      const ids = ((weeks ?? []) as { id: string; version: number }[]).filter((w) => w.version > 0).map((w) => w.id);
      const m = new Map<string, Assignment>();
      if (ids.length) {
        const { data: pa } = await sb.from("published_assignments").select("person_id, date, data").in("week_id", ids);
        for (const r of (pa ?? []) as { person_id: string; date: string; data: Assignment }[]) m.set(`${r.person_id}|${r.date}`, r.data);
      }
      setCells(m);
    })();
  }, [open, workspace.id, initialDate, initialPartner]);

  const tomorrow = iso(addDays(new Date(), 1));
  const days = useMemo(() => {
    if (!cells || !partner) return [];
    const ds = [...new Set([...cells.keys()].map((k) => k.split("|")[1]))].filter((d) => d >= tomorrow).sort();
    return ds.map((d) => ({ d, a: cells.get(`${me.id}|${d}`), b: cells.get(`${partner}|${d}`) }))
      .filter((x) => x.a && x.b && JSON.stringify(work(x.a)) !== JSON.stringify(work(x.b)));
  }, [cells, partner, me.id, tomorrow]);

  async function send() {
    setSaving(true);
    const { error } = await supabase().rpc("swap_request", { p_partner: partner, p_dates: picked, p_note: note || null });
    setSaving(false);
    if (error) { toast.error(error.message); return; }
    toast.success("Request sent", { description: "Your teammate needs to accept it, then a team lead approves it." });
    onOpenChange(false);
    onDone();
  }

  return (
    <Modal
      open={open}
      onOpenChange={onOpenChange}
      title="Request a swap"
      description="Pick a teammate and one or two days. On each day you take their day and they take yours."
      footer={<>
        <Button variant="ghost" onClick={() => onOpenChange(false)}>Cancel</Button>
        <Button variant="primary" loading={saving} disabled={!partner || !picked.length} onClick={send}><ArrowLeftRight size={14} /> Send request</Button>
      </>}
    >
      <div className="grid gap-3">
        <Field label="Teammate">
          <Select value={partner} onChange={(v) => { setPartner(v); setPicked([]); }} placeholder="Choose someone" options={mates.map((p) => ({ value: p.id, label: p.display_name, color: p.color }))} />
        </Field>
        {partner && (
          <div className="grid gap-1.5">
            <span className="text-[12px] font-medium text-text-2">Days ({picked.length}/2)</span>
            {!cells ? <Skeleton className="h-24" /> : days.length === 0 ? (
              <p className="rounded-xl bg-surface-2 px-3 py-2 text-[12px] text-text-3">No upcoming published days where your days differ.</p>
            ) : (
              <div className="max-h-56 overflow-y-auto rounded-xl border border-line">
                {days.map(({ d, a, b }) => {
                  const on = picked.includes(d);
                  const disabled = !on && picked.length >= 2;
                  return (
                    <button
                      key={d}
                      disabled={disabled}
                      onClick={() => setPicked((p) => (on ? p.filter((x) => x !== d) : [...p, d].sort()))}
                      className={cn("flex w-full items-center gap-2 border-b border-line px-3 py-2 text-left text-[13px] last:border-b-0 disabled:opacity-40",
                        on ? "bg-accent/10" : "hover:bg-surface-2")}
                      aria-pressed={on}
                    >
                      <span className={cn("grid size-4 place-items-center rounded border", on ? "border-accent bg-accent text-accent-ink" : "border-line-strong")}>{on && <Check size={11} />}</span>
                      <span className="w-24 font-medium">{day(d)}</span>
                      <span className="text-text-2">You: {cellLabel(a, data)}</span>
                      <span className="ml-auto text-text-2">Them: {cellLabel(b, data)}</span>
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        )}
        <Field label="Note (optional)"><Textarea value={note} onChange={(e) => setNote(e.target.value)} placeholder="Why you'd like to swap" className="min-h-14" /></Field>
      </div>
    </Modal>
  );
}

const work = (a: Assignment) => ({
  kind: a.kind, t: a.shift_template_id, s: a.segments ?? null, o: a.overtime_segments ?? null, l: a.leave_type_id,
  loc: a.location, k: a.key_id, tags: a.tag_ids ?? [],
});
