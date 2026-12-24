"use client";
// Booked breaks: 30 or 60 minutes, for today or tomorrow. The database decides what is allowed
// (break_book); the pure functions here say the same thing for the buttons, and are tested.
import { useEffect } from "react";
import { invalidate, useCached } from "./cache";
import { fmtClock, hhmmIn } from "./attendance";
import { supabase } from "./supabase/client";
import { onTableChange } from "./supabase/live";
import { toMin } from "./time";
import type { Task } from "./tasks";

const MIN = 60_000, HALF = 30 * MIN;
export type BreakLength = 30 | 60;
export type BreakBooking = { id: string; workspace_id: string; person_id: string; date: string; starts_at: string; minutes: BreakLength; created_by: string | null };
/** One half hour of the day, and teammates already on a booked break then. */
export type BreakSlot = { at: string; people: string[] };
export type BreakDay = {
  date: string; now: string; shift_start: string | null; shift_end?: string; from?: string; until?: string;
  /** Minutes of break the shift has, and how many teammates can be on a booked break at once. */
  allowance?: number; max?: number; slots: BreakSlot[]; mine: BreakBooking[];
};
export type StartOption = { at: string; people: string[]; state: "free" | "full" | "past" | "mine" };

const ms = (iso: string) => Date.parse(iso);
export const breakEnd = (b: Pick<BreakBooking, "starts_at" | "minutes">) => ms(b.starts_at) + b.minutes * MIN;
/** "12:00 PM – 1:00 PM" */
export const breakTimes = (b: Pick<BreakBooking, "starts_at" | "minutes">, tz: string) =>
  `${fmtClock(b.starts_at, tz)} – ${fmtClock(new Date(breakEnd(b)).toISOString(), tz)}`;

/** Minutes this person can still book that day. moving = a booking being moved, which gives its minutes back. */
export function minutesLeft(day: BreakDay, moving?: string): number {
  return Math.max(0, (day.allowance ?? 0) - day.mine.reduce((n, b) => n + (b.id === moving ? 0 : b.minutes), 0));
}

/** The times a break of this length could start, with who else is away then. */
export function startOptions(day: BreakDay, minutes: BreakLength, now: number, moving?: string): StartOption[] {
  const at = new Map(day.slots.map((s) => [ms(s.at), s]));
  const mine = day.mine.filter((b) => b.id !== moving);
  return day.slots.flatMap((s) => {
    const start = ms(s.at), halves = [s, ...(minutes === 60 ? [at.get(start + HALF)] : [])];
    if (halves.some((h) => !h)) return []; // runs past the allowed times, or into the gap of a split shift
    const people = [...new Set(halves.flatMap((h) => h!.people))];
    const state = start < now ? "past"
      : mine.some((b) => ms(b.starts_at) < start + minutes * MIN && breakEnd(b) > start) ? "mine"
      : halves.some((h) => h!.people.length >= (day.max ?? 2)) ? "full" : "free";
    return [{ at: s.at, people, state }];
  });
}

/** This person's own tasks that take them off chats and calls and fall in the break. */
export function breakClashes(tasks: Task[], person: string, start: string, minutes: number): Task[] {
  const a = ms(start), b = a + minutes * MIN;
  return tasks.filter((t) => t.assignee_id === person && t.offline && t.start_at
    && (t.status === "todo" || t.status === "in_progress" || t.status === "paused" || t.status === "blocked")
    && ms(t.start_at) < b && ms(t.start_at) + (t.est_minutes ?? 30) * MIN > a);
}

/** The booking to show for a person: the one under way or next, else none. */
export const nextBreak = (list: BreakBooking[], person: string, now: number) =>
  list.filter((b) => b.person_id === person && breakEnd(b) > now).sort((a, b) => ms(a.starts_at) - ms(b.starts_at))[0] ?? null;

/** Minutes after midnight of the shift's day, for the hour-by-hour view. */
export function breakMinute(b: BreakBooking, tz: string, shiftStart: string): number {
  const m = toMin(hhmmIn(b.starts_at, tz));
  return m < toMin(shiftStart) ? m + 1440 : m; // a night shift's break after midnight
}

// ── Data ──
export const breaksChanged = () => invalidate("breaks:", { broadcast: true });

function useBreaksLive(ws: string) {
  // No filter: a removed booking arrives with only its id, so a filtered subscription would never hear it.
  useEffect(() => onTableChange("break_bookings", undefined, () => invalidate("breaks:")), [ws]);
}

/** Everyone's booked breaks in a workspace, from one day to another. */
export function useBreakBookings(ws: string, from: string, to: string) {
  useBreaksLive(ws);
  return useCached<BreakBooking[]>(`breaks:list:${ws}:${from}:${to}`, async () => {
    const { data, error } = await supabase().from("break_bookings").select("id, workspace_id, person_id, date, starts_at, minutes, created_by")
      .eq("workspace_id", ws).gte("date", from).lte("date", to).order("starts_at");
    if (error) throw new Error(error.message);
    return (data ?? []) as BreakBooking[];
  });
}

/** One person's day for the booking window. */
export function useBreakDay(person: string, date: string) {
  return useCached<BreakDay>(`breaks:day:${person}:${date}`, async () => {
    const { data, error } = await supabase().rpc("break_day", { p_date: date, p_person: person });
    if (error) throw new Error(error.message);
    return data as BreakDay;
  });
}

/** Book, move or remove. The error is the database's own sentence, ready to show. */
export async function breakRpc(fn: "break_book" | "break_cancel", args: Record<string, unknown>): Promise<string | null> {
  const { error } = await supabase().rpc(fn, args);
  breaksChanged(); // also after a refusal: someone else may have just taken the place
  return error?.message ?? null;
}
