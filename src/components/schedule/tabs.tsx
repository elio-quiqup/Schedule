"use client";
import { useEffect, useState } from "react";
import Link from "next/link";
import { useApp } from "@/components/app-context";
import { supabase } from "@/lib/supabase/client";
import { can } from "@/lib/types";
import { cn } from "@/lib/cn";

export type ScheduleTab = "week" | "fixed" | "swaps" | "smart";

/** The tab strip, shown next to the page title on each tab. */
export function ScheduleTabs({ current }: { current: ScheduleTab }) {
  const { me, workspace } = useApp();
  const waiting = useSwapsWaiting(workspace.id, me.id, can(me, "swaps.approve"));
  const tabs: { id: ScheduleTab; label: string; badge?: number }[] = [
    { id: "week", label: "Week" },
    { id: "fixed", label: "Fixed day off" },
    { id: "swaps", label: "Swaps", badge: waiting },
    // How Smart assign decides: for the people who run it.
    ...(can(me, "schedule.edit") ? [{ id: "smart" as const, label: "Smart assign" }] : []),
  ];
  return (
    <nav aria-label="Schedule views" className="inline-flex max-w-full overflow-x-auto rounded-xl bg-surface-2 p-1">
      {tabs.map((t) => (
        <Link
          key={t.id}
          href={t.id === "week" ? "/schedule" : `/schedule?tab=${t.id}`}
          aria-current={current === t.id ? "page" : undefined}
          className={cn(
            "press flex h-7 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg px-3 text-[13px] font-medium",
            current === t.id ? "bg-surface text-text shadow-sm" : "text-text-2 hover:text-text",
          )}
        >
          {t.label}
          {!!t.badge && <span className="grid h-4 min-w-4 place-items-center rounded-full bg-accent px-1 text-[10px] font-semibold text-accent-ink">{t.badge}</span>}
        </Link>
      ))}
    </nav>
  );
}

/** Swaps that need something from me: a teammate's request to answer, or (approvers) one to decide. */
function useSwapsWaiting(workspaceId: string, meId: string, approver: boolean) {
  const [n, setN] = useState(0);
  useEffect(() => {
    const sb = supabase();
    let alive = true;
    const load = async () => {
      const { data } = await sb.from("swap_requests").select("status, partner_id")
        .eq("workspace_id", workspaceId).in("status", ["pending_partner", "pending_approval"]);
      if (!alive) return;
      const rows = (data ?? []) as { status: string; partner_id: string }[];
      setN(rows.filter((r) => (r.status === "pending_partner" && r.partner_id === meId) || (approver && r.status === "pending_approval")).length);
    };
    load();
    const ch = sb.channel(`swaps-badge-${workspaceId}`)
      .on("postgres_changes", { event: "*", schema: "public", table: "swap_requests", filter: `workspace_id=eq.${workspaceId}` }, load)
      .subscribe();
    return () => { alive = false; sb.removeChannel(ch); };
  }, [workspaceId, meId, approver]);
  return n;
}
