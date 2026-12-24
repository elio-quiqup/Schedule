// Announcements and requests: shared shapes, the two lists (mine, and the senders' board) and the wording.
// The database does everything that matters (see the announcements migration); nothing here can change a schedule.
import { useEffect } from "react";
import { format, parseISO } from "date-fns";
import { supabase } from "./supabase/client";
import { onTableChange } from "./supabase/live";
import { invalidate, useCached } from "./cache";
import { fmtClock, todayIn } from "./attendance";
import { fmtSeg } from "./time";

export type AnnKind = "announcement" | "overtime" | "half_day";
export type AnnStatus = "pending" | "approved" | "rejected" | "removed";
export type Mine = {
  id: string; kind: AnnKind; title: string; body: string | null; date: string | null; start_time: string | null; end_time: string | null;
  starts_at: string; ends_at: string; by: string | null; leave_type: string | null; full: boolean;
  seen_at: string | null; got_it_at: string | null; answer: "accepted" | "declined" | null; status: AnnStatus | null; note: string | null;
};
export type Reader = {
  person_id: string; name: string; color: string; team_id: string | null; login: boolean;
  seen_at: string | null; got_it_at: string | null; answer: "accepted" | "declined" | null; answered_at: string | null; status: AnnStatus | null; note: string | null;
};
export type Sent = {
  id: string; kind: AnnKind; title: string; body: string | null; team_ids: string[]; shift_template_ids: string[];
  date: string | null; start_time: string | null; end_time: string | null; needed: number | null; leave_type_id: string | null;
  starts_at: string; ends_at: string; told_at: string | null; stopped_at: string | null; by: string | null; people: Reader[];
};

export const KIND_LABEL: Record<AnnKind, string> = { announcement: "Announcement", overtime: "Overtime", half_day: "Half day off" };

// ── Wording and rules (tested) ──
/** One of mine that hasn't ended. The database only returns started ones, so the start isn't checked against this
 *  computer's clock (which may be behind, or read before it was sent). */
export const isUp = (a: { ends_at: string }, now: number) => now < Date.parse(a.ends_at);
/** Still in the banner: up, and this person hasn't dealt with it. A full request is over for everyone else. */
export const inBanner = (a: Mine, now: number) =>
  isUp(a, now) && (a.kind === "announcement" ? !a.got_it_at : !a.answer && !a.full);
/** They can still say yes: while it is up and has places, also after a "no". */
export const canAccept = (a: Mine, now: number) => a.kind !== "announcement" && isUp(a, now) && !a.full && !a.status;

export const taken = (a: Sent) => a.people.filter((p) => p.status === "pending" || p.status === "approved").length;
export type Phase = "later" | "up" | "full" | "ended";
export function phase(a: Sent, now: number): Phase {
  if (a.stopped_at || Date.parse(a.ends_at) <= now) return "ended";
  if (!a.told_at && Date.parse(a.starts_at) > now) return "later"; // told_at: the database sent it, whatever this clock says
  return a.needed != null && taken(a) >= a.needed ? "full" : "up";
}
/** "Seen by 8 of 12 · 6 pressed Got it" or "2 of 3 places taken · 1 declined · 9 no answer". */
export function summary(a: Sent): string {
  const n = a.people.length;
  if (a.kind === "announcement") {
    return `Seen by ${a.people.filter((p) => p.seen_at).length} of ${n} · ${a.people.filter((p) => p.got_it_at).length} pressed Got it`;
  }
  const declined = a.people.filter((p) => p.answer === "declined").length;
  return `${taken(a)} of ${a.needed} place${a.needed === 1 ? "" : "s"} taken · ${declined} declined · ${a.people.filter((p) => !p.answer).length} no answer · seen by ${a.people.filter((p) => p.seen_at).length} of ${n}`;
}
/** What one person did, for the sender. */
export function readerState(kind: AnnKind, p: Reader): { text: string; tone: "ok" | "warn" | "bad" | "plain" | "faint" } {
  if (p.status === "approved") return { text: kind === "half_day" ? "Confirmed" : "Accepted", tone: "ok" };
  if (p.status === "pending") return { text: "Accepted, waiting for your OK", tone: "warn" };
  if (p.status === "rejected") return { text: "Turned down", tone: "bad" };
  if (p.status === "removed") return { text: "Removed", tone: "bad" };
  if (p.answer === "declined") return { text: "Declined", tone: "plain" };
  if (p.got_it_at) return { text: "Got it", tone: "ok" };
  if (p.seen_at) return { text: kind === "announcement" ? "Seen" : "Seen, no answer yet", tone: "plain" };
  return { text: p.login ? "Not seen yet" : "No sign-in yet", tone: "faint" };
}
/** What it means for me, once dealt with. */
export function myState(a: Mine, now: number): string {
  if (a.kind === "announcement") return a.got_it_at ? "You pressed Got it" : isUp(a, now) ? "" : "Ended";
  if (a.status === "approved") return a.kind === "overtime" ? "You accepted. It's on your schedule." : "Confirmed. Your schedule is updated.";
  if (a.status === "pending") return "You accepted. Raise it on Bayzat too; your lead confirms it after that.";
  if (a.status === "rejected") return "Your lead didn't approve it";
  if (a.status === "removed") return "Your lead took you off this";
  if (a.answer === "declined") return "You declined";
  return isUp(a, now) ? (a.full ? "All places are taken" : "") : "Ended without an answer from you";
}
/** "5:00 PM" today, otherwise "Tue 5 Jan, 5:00 PM", in the workspace's time zone. */
export function whenText(iso: string, tz: string, now = Date.now()): string {
  const d = todayIn(tz, new Date(iso));
  return `${d === todayIn(tz, new Date(now)) ? "" : `${format(parseISO(d), "EEE d MMM")}, `}${fmtClock(iso, tz)}`;
}
export const requestHours = (a: { date: string | null; start_time: string | null; end_time: string | null }) =>
  a.date && a.start_time && a.end_time ? `${format(parseISO(a.date), "EEE d MMM")}, ${fmtSeg({ start: a.start_time, end: a.end_time })}` : "";

// ── Lists ──
export function useMyAnnouncements(personId: string) {
  const key = `ann:mine:${personId}`;
  const r = useCached<{ items: Mine[]; next_at: string | null }>(key, async () => {
    const { data, error } = await supabase().rpc("announcements_mine");
    if (error) throw new Error(error.message);
    return data as { items: Mine[]; next_at: string | null };
  });
  useEffect(() => onTableChange("announcement_people", `person_id=eq.${personId}`, () => invalidate(key)), [personId, key]);
  return r;
}
export function useSentAnnouncements(workspaceId: string, on: boolean) {
  const key = on ? `ann:sent:${workspaceId}` : null;
  const r = useCached<Sent[]>(key, async () => {
    const { data, error } = await supabase().rpc("announcements_board", { p_ws: workspaceId });
    if (error) throw new Error(error.message);
    return data as Sent[];
  });
  useEffect(() => {
    if (!key) return;
    const again = () => invalidate(key);
    const off = [onTableChange("announcement_people", `workspace_id=eq.${workspaceId}`, again), onTableChange("announcements", `workspace_id=eq.${workspaceId}`, again)];
    return () => off.forEach((f) => f());
  }, [workspaceId, key]);
  return r;
}

/** One change, then fresh lists. Returns the database's message when it refuses. */
export async function annRpc(fn: string, args: Record<string, unknown>): Promise<{ error?: string; data?: unknown }> {
  const { data, error } = await supabase().rpc(fn, args);
  invalidate("ann:", { broadcast: true });
  return error ? { error: error.message } : { data };
}
