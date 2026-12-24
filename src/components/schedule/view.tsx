"use client";
import { useSearchParams } from "next/navigation";
import { ScheduleBoard } from "./board";
import { FixedOffView } from "./fixed-off-view";
import { SwapsView } from "./swaps-view";
import { SmartMapView } from "./smart-map";
import { useApp } from "@/components/app-context";
import { can } from "@/lib/types";
import type { ScheduleTab } from "./tabs";

/** Schedule page: Week (the board) · Fixed day off · Swaps · Smart assign, chosen with ?tab=. */
export function ScheduleView() {
  const { me } = useApp();
  const tab = (useSearchParams().get("tab") as ScheduleTab | null) ?? "week";
  if (tab === "fixed") return <FixedOffView />;
  if (tab === "swaps") return <SwapsView />;
  if (tab === "smart" && can(me, "schedule.edit")) return <SmartMapView />;
  return <ScheduleBoard />;
}
