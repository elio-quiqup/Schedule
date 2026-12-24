"use client";
// Announcements. Everyone: what was sent to them, and answering requests that are still open.
// Senders also: what needs their OK, everything sent, and who has seen, accepted or declined, live.
import { useState } from "react";
import { toast } from "sonner";
import { Check, ChevronDown, Plus, X } from "lucide-react";
import { useApp } from "../app-context";
import { Button, Card, Empty, Modal, Skeleton, Textarea } from "../ui";
import { Avatar, useNow } from "../tasks/task-bits";
import { can } from "@/lib/types";
import { cn } from "@/lib/cn";
import { useWorkspaceData, type WorkspaceData } from "@/lib/use-workspace-data";
import {
  annRpc, canAccept, isUp, myState, phase, readerState, requestHours, summary, useMyAnnouncements, useSentAnnouncements, whenText,
  type Mine, type Phase, type Reader, type Sent,
} from "@/lib/announcements";
import { KIND_ICON, useAnswer } from "./banner";
import { SendSheet } from "./send-sheet";

const PHASE: Record<Phase, { label: string; tone: string }> = {
  later: { label: "Scheduled", tone: "bg-surface-3 text-text-2" },
  up: { label: "Showing now", tone: "bg-ok/12 text-ok" },
  full: { label: "Filled", tone: "bg-ok/12 text-ok" },
  ended: { label: "Ended", tone: "bg-surface-3 text-text-3" },
};
const TONE = { ok: "text-ok", warn: "text-warn", bad: "text-bad", plain: "text-text-2", faint: "text-text-3" };

export function AnnouncementsPage() {
  const { me, workspace } = useApp();
  const sender = can(me, "announcements.send");
  const { data } = useWorkspaceData(workspace.id);
  const mine = useMyAnnouncements(me.id);
  const sent = useSentAnnouncements(workspace.id, sender);
  const now = useNow(15_000);
  const [writing, setWriting] = useState(false);

  const items = mine.data?.items ?? [];
  const board = sent.data ?? [];
  const open = board.filter((a) => phase(a, now) !== "ended");
  const ended = board.filter((a) => phase(a, now) === "ended");
  const waiting = can(me, "leave.approve") && can(me, "schedule.publish")
    ? board.filter((a) => a.kind === "half_day").flatMap((a) => a.people.filter((p) => p.status === "pending" && p.person_id !== me.id).map((p) => ({ a, p }))) : [];

  return (
    <div className="px-6 pb-12 pt-5">
      <div className="flex flex-wrap items-center gap-3">
        <h1 className="text-[24px] font-semibold tracking-tight">Announcements</h1>
        {sender && <Button size="sm" variant="primary" className="ml-auto" onClick={() => setWriting(true)}><Plus size={14} /> New</Button>}
      </div>
      <p className="mt-3 text-[13px] text-text-2">
        {sender ? "Tell teams something, or ask who can take overtime or a half day off. It shows at the top of their screen until it ends."
          : "Messages and requests from your team leads. Open ones also show at the top of your screen."}
      </p>

      <div className="mt-5 grid grid-cols-[minmax(0,1fr)] gap-4">
        {waiting.length > 0 && (
          <Card title="Waiting for your OK" description="They accepted a half day off. Check the leave is on Bayzat, then confirm it: the schedule changes only after that.">
            <ul className="-my-2 divide-y divide-line">{waiting.map(({ a, p }) => <WaitingRow key={a.id + p.person_id} a={a} p={p} data={data} />)}</ul>
          </Card>
        )}

        {sender && (sent.error ? <Empty title="Couldn't load what was sent">{sent.error}</Empty>
          : !sent.data || !data ? <div className="grid gap-2">{[0, 1, 2].map((i) => <Skeleton key={i} className="h-24" />)}</div> : <>
            <Card title="Showing now and scheduled">
              {open.length === 0 ? <p className="text-[13px] text-text-3">Nothing right now.</p>
                : <ul className="-my-4 divide-y divide-line">{open.map((a) => <SentRow key={a.id} a={a} data={data} now={now} startOpen={open.length === 1} />)}</ul>}
            </Card>
            {ended.length > 0 && (
              <Card title="Ended" description="The last 60 days">
                <ul className="-my-4 divide-y divide-line">{ended.map((a) => <SentRow key={a.id} a={a} data={data} now={now} />)}</ul>
              </Card>
            )}
          </>)}

        {(!sender || items.length > 0) && (
          mine.error ? <Empty title="Couldn't load your announcements">{mine.error}</Empty>
            : !mine.data ? <Skeleton className="h-24" />
              : items.length === 0 ? <Empty title="Nothing yet">When a team lead sends something, it shows here and at the top of your screen.</Empty>
                : <Card title={sender ? "Sent to you" : "For you"} description="The last 30 days"><ul className="-my-4 divide-y divide-line">{items.map((a) => <MineRow key={a.id} a={a} now={now} />)}</ul></Card>
        )}
      </div>
      {writing && data && <SendSheet data={data} onClose={() => setWriting(false)} />}
    </div>
  );
}

function MineRow({ a, now }: { a: Mine; now: number }) {
  const { workspace } = useApp();
  const { busy, act } = useAnswer(a);
  const Icon = KIND_ICON[a.kind];
  const state = myState(a, now);
  return (
    <li className="flex flex-wrap items-start gap-x-4 gap-y-2 py-4">
      <Icon size={16} className="mt-0.5 shrink-0 text-text-3" />
      <div className="min-w-0 flex-1 basis-56">
        <p className="break-words text-[13px] font-medium">{a.title}</p>
        {a.body && <p className="mt-1 whitespace-pre-line break-words text-[13px] text-text-2">{a.body}</p>}
        <p className="mt-1 text-[12px] text-text-3">
          {[a.by, a.leave_type, `${isUp(a, now) ? (a.kind === "announcement" ? "until" : "answer by") : "ended"} ${whenText(a.ends_at, workspace.timezone, now)}`].filter(Boolean).join(" · ")}
        </p>
        {state && <p className={cn("mt-1 text-[12px]", a.status === "approved" ? "text-ok" : a.status === "pending" ? "text-warn" : "text-text-2")}>{state}</p>}
        {a.note && <p className="mt-1 break-words text-[12px] text-text-2">Note: {a.note}</p>}
      </div>
      {a.kind === "announcement" && isUp(a, now) && !a.got_it_at && <Button size="sm" loading={busy === "got"} onClick={() => act("got")}>Got it</Button>}
      {canAccept(a, now) && (
        <div className="flex gap-2">
          {!a.answer && <Button size="sm" loading={busy === "no"} onClick={() => act("no")}>Decline</Button>}
          <Button size="sm" variant="primary" loading={busy === "yes"} onClick={() => act("yes")}>{a.answer === "declined" ? "Accept after all" : "Accept"}</Button>
        </div>
      )}
    </li>
  );
}

function audience(a: Sent, data: WorkspaceData): string {
  const teams = a.team_ids.length ? a.team_ids.map((id) => data.teams.find((t) => t.id === id)?.name).filter(Boolean).join(", ") : "All teams";
  const shifts = a.shift_template_ids.map((id) => data.templates.find((t) => t.id === id)).filter(Boolean).map((t) => t!.name).join(", ");
  return shifts ? `${teams} · ${shifts}` : teams;
}

function SentRow({ a, data, now, startOpen = false }: { a: Sent; data: WorkspaceData; now: number; startOpen?: boolean }) {
  const { workspace } = useApp();
  const [open, setOpen] = useState(startOpen);
  const [stopping, setStopping] = useState(false);
  const Icon = KIND_ICON[a.kind];
  const ph = phase(a, now);
  const tz = workspace.timezone;
  async function stop() {
    setStopping(true);
    const { error } = await annRpc("announcement_stop", { p_id: a.id });
    setStopping(false);
    if (error) toast.error(error); else toast.success("Stopped. It's off everyone's screen.");
  }
  return (
    <li className="py-4">
      <div className="flex flex-wrap items-start gap-x-4 gap-y-2">
        <Icon size={16} className="mt-0.5 shrink-0 text-text-3" />
        <div className="min-w-0 flex-1 basis-56">
          <p className="break-words text-[13px] font-medium">{a.title} <span className={cn("ml-1 inline-block rounded-full px-2 py-0.5 align-middle text-[11px]", PHASE[ph].tone)}>{PHASE[ph].label}</span></p>
          {a.body && <p className="mt-1 line-clamp-3 whitespace-pre-line break-words text-[13px] text-text-2">{a.body}</p>}
          <p className="mt-1 text-[12px] text-text-3">
            {[audience(a, data), a.leave_type_id && data.leaveTypes.find((l) => l.id === a.leave_type_id)?.name, a.by,
              ph === "later" ? `${whenText(a.starts_at, tz, now)} to ${whenText(a.ends_at, tz, now)}` : `${ph === "ended" ? "ended" : "until"} ${whenText(a.stopped_at ?? a.ends_at, tz, now)}`].filter(Boolean).join(" · ")}
          </p>
          <button onClick={() => setOpen(!open)} aria-expanded={open} className="hit mt-1.5 flex items-center gap-1 rounded-md text-left text-[12px] font-medium tabular-nums hover:underline hover:underline-offset-4">
            {summary(a)} <ChevronDown size={13} className={cn("shrink-0 transition-transform duration-150", open && "rotate-180")} />
          </button>
        </div>
        {ph !== "ended" && <Button size="sm" loading={stopping} onClick={stop}>{ph === "later" ? "Cancel" : "Stop now"}</Button>}
      </div>
      {open && <People a={a} data={data} />}
    </li>
  );
}

const ORDER = (p: Reader) => (p.status === "pending" ? 0 : p.status === "approved" ? 1 : p.answer ? 2 : p.got_it_at ? 3 : p.seen_at ? 4 : p.login ? 5 : 6);
function People({ a, data }: { a: Sent; data: WorkspaceData }) {
  const { me, workspace } = useApp();
  const [removing, setRemoving] = useState<Reader | null>(null);
  const mayDecide = can(me, "schedule.publish") && (a.kind === "half_day" ? can(me, "leave.approve") : true);
  return (
    <>
      <ul className="mt-3 grid grid-cols-[repeat(auto-fill,minmax(260px,1fr))] gap-x-8 sm:pl-8">
        {[...a.people].sort((x, y) => ORDER(x) - ORDER(y) || x.name.localeCompare(y.name)).map((p) => {
          const s = readerState(a.kind, p);
          const at = p.answered_at ?? p.got_it_at ?? p.seen_at;
          return (
            <li key={p.person_id} className="group flex h-9 items-center gap-2 text-[12px]">
              <Avatar person={{ display_name: p.name, color: p.color }} size="sm" />
              <span className="min-w-0 truncate" title={data.teams.find((t) => t.id === p.team_id)?.name}>{p.name}</span>
              <span className={cn("ml-auto shrink-0", TONE[s.tone])} title={at ? whenText(at, workspace.timezone) : undefined}>{s.text}</span>
              {p.status === "approved" && mayDecide && p.person_id !== me.id && (
                <button onClick={() => setRemoving(p)} aria-label={`Remove ${p.name}`} title="Take them off this" className="press hit grid size-6 shrink-0 place-items-center rounded-md text-text-3 hover:bg-surface-3 hover:text-bad"><X size={13} /></button>
              )}
            </li>
          );
        })}
      </ul>
      {removing && <DecideNo a={a} p={removing} onClose={() => setRemoving(null)} />}
    </>
  );
}

function WaitingRow({ a, p, data }: { a: Sent; p: Reader; data: WorkspaceData | null }) {
  const [busy, setBusy] = useState(false);
  const [no, setNo] = useState(false);
  async function confirm() {
    setBusy(true);
    const { error } = await annRpc("announcement_decide", { p_id: a.id, p_person: p.person_id, p_approve: true, p_note: null });
    setBusy(false);
    if (error) toast.error(error); else toast.success(`Confirmed. ${p.name}'s schedule is updated.`);
  }
  return (
    <li className="flex flex-wrap items-center gap-3 py-2.5">
      <Avatar person={{ display_name: p.name, color: p.color }} />
      <div className="min-w-0 flex-1 basis-48">
        <p className="truncate text-[13px] font-medium">{p.name}</p>
        <p className="text-[12px] text-text-3">{[requestHours(a), data?.leaveTypes.find((l) => l.id === a.leave_type_id)?.name].filter(Boolean).join(" · ")}</p>
      </div>
      <Button size="sm" onClick={() => setNo(true)}>Turn down</Button>
      <Button size="sm" variant="primary" loading={busy} onClick={confirm}><Check size={13} /> It&apos;s on Bayzat, confirm</Button>
      {no && <DecideNo a={a} p={p} onClose={() => setNo(false)} />}
    </li>
  );
}

/** Turning a half day down, or taking someone off again. */
function DecideNo({ a, p, onClose }: { a: Sent; p: Reader; onClose: () => void }) {
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const pending = p.status === "pending";
  async function go() {
    setBusy(true);
    const { error, data } = await annRpc("announcement_decide", { p_id: a.id, p_person: p.person_id, p_approve: false, p_note: note });
    setBusy(false);
    if (error) { toast.error(error); return; }
    if (data === false) toast.warning(`Check ${p.name}'s day on the schedule`, { description: "It was changed by hand since they accepted, so it was left as it is." });
    else toast.success(pending ? "Turned down" : `${p.name} was taken off`);
    onClose();
  }
  return (
    <Modal open onOpenChange={(v) => !v && onClose()} title={pending ? `Turn down ${p.name}'s half day?` : `Take ${p.name} off this?`}
      description={a.kind === "overtime" ? "The overtime comes off their schedule and the place opens again." : "Their shift goes back to its full hours and the place opens again."}
      footer={<><Button variant="ghost" onClick={onClose}>Cancel</Button><Button variant="danger" loading={busy} onClick={go}>{pending ? "Turn down" : "Take off"}</Button></>}>
      <Textarea aria-label="Note" value={note} maxLength={500} onChange={(e) => setNote(e.target.value)} placeholder="Tell them why (optional)" className="min-h-14" />
    </Modal>
  );
}
