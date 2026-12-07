"use client";
import { useSearchParams } from "next/navigation";
import { ScheduleBoard } from "./board";
import { FixedOffView } from "./fixed-off-view";
import { SwapsView } from "./swaps-view";
import type { ScheduleTab } from "./tabs";

/** Schedule page: Week (the board) · Fixed day off · Swaps, chosen with ?tab=. */
export function ScheduleView() {
  const tab = (useSearchParams().get("tab") as ScheduleTab | null) ?? "week";
  if (tab === "fixed") return <FixedOffView />;
  if (tab === "swaps") return <SwapsView />;
  return <ScheduleBoard />;
}
