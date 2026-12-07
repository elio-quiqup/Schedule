"use client";
import { useEffect, useState } from "react";
import Link from "next/link";
import { format, parseISO } from "date-fns";
import { CalendarDays, KeyRound, Home as HomeIcon, Globe, ArrowRight, Building2 } from "lucide-react";
import { useApp } from "./app-context";
import { ClockCard } from "./attendance/clock-card";
import { Card, Skeleton } from "./ui";
import { supabase } from "@/lib/supabase/client";
import { useWorkspaceData } from "@/lib/use-workspace-data";
import type { Assignment } from "@/lib/types";
import { iso, weekDays, weekStartOf } from "@/lib/time";
import { alpha, describe } from "./schedule/logic";
import { cn } from "@/lib/cn";

type Pub = Assignment & { public_note?: string | null };

export function HomePage() {
  const { me, workspace } = useApp();
  const { data } = useWorkspaceData(workspace.id);
  const [mine, setMine] = useState<Map<string, Pub> | null>(null);
  const [published, setPublished] = useState(false);
  const days = weekDays(iso(weekStartOf(new Date())));
  const today = iso(new Date());

  useEffect(() => {
    (async () => {
      const sb = supabase();
      const { data: w } = await sb.from("schedule_weeks").select("id, version").eq("workspace_id", workspace.id).eq("week_start", days[0]).maybeSingle();
      if (!w || !w.version) { setPublished(false); setMine(new Map()); return; }
      setPublished(true);
      const { data: rows } = await sb.from("published_assignments").select("*").eq("week_id", w.id).eq("person_id", me.id);
      setMine(new Map((rows ?? []).map((r: { date: string; data: unknown }) => [r.date, r.data as Pub])));
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [workspace.id, me.id]);

  const templates = new Map((data?.templates ?? []).map((t) => [t.id, t]));
  // Headline: what today is for this person, from the published schedule.
  const todayA = mine?.get(today);
  const todayLeave = todayA?.leave_type_id ? data?.leaveTypes.find((l) => l.id === todayA.leave_type_id) : undefined;
  const todayKey = todayA?.key_id ? data?.keys.find((k) => k.id === todayA.key_id) : undefined;
  const headline = mine === null || !data ? null
    : !published ? "This week isn’t published yet"
    : !todayA ? "Nothing on the schedule for you today"
    : todayA.kind === "shift" ? `On shift ${describe(todayA, templates)}`
    : todayA.kind === "off" ? "Day off today"
    : todayA.kind === "sick" ? "Off sick today"
    : todayA.kind === "pending_leave" ? "Leave pending today"
    : `${todayLeave?.name ?? "Leave"} today`;
  const myKeys = (data?.holdings ?? []).filter((h) => h.person_id === me.id).map((h) => data?.keys.find((k) => k.id === h.key_id)).filter(Boolean);

  return (
    <div className="px-6 pb-12 pt-8">
      <p className="text-[13px] text-text-3">{format(new Date(), "EEEE d MMMM")} · {me.display_name}</p>
      {headline === null ? <Skeleton className="mt-2 h-8 w-72" /> : (
        <h1 className="mt-1 text-[28px] font-semibold tracking-tight">{headline}</h1>
      )}
      {todayA?.kind === "shift" && (
        <p className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-[13px] text-text-2">
          <span className="flex items-center gap-1.5">{todayA.location === "remote" ? <><HomeIcon size={13} /> Remote</> : <><Building2 size={13} /> Onsite</>}</span>
          {todayKey && <span className="flex items-center gap-1.5"><KeyRound size={13} style={{ color: todayKey.color }} /> {todayKey.name} key for this shift</span>}
          {todayA.public_note && <span className="flex items-center gap-1.5"><Globe size={13} /> {todayA.public_note}</span>}
        </p>
      )}

      <div className="mt-6 empty:hidden"><ClockCard home /></div>

      <Card className="mt-4" title="Your week" description="From the published schedule" actions={<Link href="/schedule" className="flex items-center gap-1 text-[12px] font-medium text-accent">Open schedule <ArrowRight size={13} /></Link>}>
        {mine === null || !data ? (
          <Skeleton className="h-24" />
        ) : !published || mine.size === 0 ? (
          <p className="flex items-center gap-2 text-[13px] text-text-2"><CalendarDays size={15} />
            {published ? "You have nothing on the published schedule this week." : "This week isn’t published yet."}</p>
        ) : (
          <div className="grid grid-cols-7 gap-2">
            {days.map((d) => {
              const a = mine.get(d);
              const t = a?.shift_template_id ? templates.get(a.shift_template_id) : undefined;
              const lt = a?.leave_type_id ? data.leaveTypes.find((l) => l.id === a.leave_type_id) : undefined;
              const color = a?.kind === "shift" ? t?.color ?? "#8a8a8a" : lt?.color ?? "#8a8a8a";
              return (
                <div key={d} className={cn("rounded-xl p-3", d === today && "ring-1 ring-accent")} style={{ background: a && a.kind !== "off" ? alpha(color, 0.14) : "var(--surface-2)" }}>
                  <div className="text-[11px] text-text-3">{format(parseISO(d), "EEE d")}</div>
                  <div className="mt-1 text-[12px] font-medium">
                    {!a ? "—" : a.kind === "shift" ? describe(a, templates) : a.kind === "off" ? "Off" : a.kind === "sick" ? "Sick" : a.kind === "pending_leave" ? "Leave pending" : lt?.name ?? "Leave"}
                  </div>
                  <div className="mt-1 flex gap-1 text-text-3">
                    {a?.location === "remote" && a.kind === "shift" && <HomeIcon size={11} />}
                    {a?.key_id && <KeyRound size={11} style={{ color: data.keys.find((k) => k.id === a.key_id)?.color }} />}
                  </div>
                  {a?.public_note && <p className="mt-1.5 flex gap-1 text-[11px] text-text-2"><Globe size={10} className="mt-0.5 shrink-0" />{a.public_note}</p>}
                </div>
              );
            })}
          </div>
        )}
      </Card>

      <Card className="mt-4" title="Your keys" actions={<Link href="/keys" className="flex items-center gap-1 text-[12px] font-medium text-accent">Keys <ArrowRight size={13} /></Link>}>
        {myKeys.length === 0 ? (
          <p className="text-[13px] text-text-2">You haven&apos;t claimed any office key.</p>
        ) : (
          <div className="flex flex-wrap gap-2">
            {myKeys.map((k) => (
              <span key={k!.id} className="flex h-8 items-center gap-1.5 rounded-full px-3 text-[12px] font-medium" style={{ background: alpha(k!.color, 0.16) }}>
                <KeyRound size={13} style={{ color: k!.color }} /> {k!.name}
              </span>
            ))}
          </div>
        )}
      </Card>
    </div>
  );
}
