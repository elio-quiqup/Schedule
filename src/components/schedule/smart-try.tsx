"use client";
// Runs Smart assign twice on a real week, with today's rules and with the draft. In memory only: nothing is saved.
import { useDeferredValue, useMemo, useState } from "react";
import { addDays, format, parseISO } from "date-fns";
import { AlertTriangle, ArrowRight } from "lucide-react";
import { useApp } from "@/components/app-context";
import { Select } from "@/components/pickers";
import { Segmented, Skeleton } from "@/components/ui";
import { useCached } from "@/lib/cache";
import { cn } from "@/lib/cn";
import { fmtTime, weekStartOf } from "@/lib/time";
import { supabase } from "@/lib/supabase/client";
import type { Preference, SmartResult } from "@/lib/preferences";
import type { Assignment } from "@/lib/types";
import type { TaskTemplate } from "@/lib/tasks";
import { differences, SCORES, tryWeek, type PastPick, type PastResult, type Setup, type WeekFacts } from "@/lib/smart-draft";
import { cellKey } from "./logic";
import { WhyLines } from "./why";

const iso = (d: Date) => format(d, "yyyy-MM-dd");

export function SmartTry({ team, teamName, live, draft, tasks, changed }: { team: string; teamName: string; live: Setup; draft: Setup; tasks: TaskTemplate[]; changed: boolean }) {
  const { workspace } = useApp();
  const weeks = useMemo(() => { const m = weekStartOf(new Date()); return Array.from({ length: 11 }, (_, i) => iso(addDays(m, 7 * (i - 5)))); }, []);
  const [week, setWeek] = useState(weeks[6]);
  const [fill, setFill] = useState<"refill" | "empty">("refill");
  const people = useMemo(() => live.data.people.filter((p) => p.active && p.workspace_id === workspace.id && p.team_id === team).map((p) => p.id), [live.data, team, workspace.id]);
  const back = Math.max(live.settings.lookback_weeks, draft.settings.lookback_weeks);
  const { data: facts, error } = useCached<WeekFacts & { custom: boolean }>(`smart-try:${workspace.id}:${team}:${week}:${back}`, async () => {
    const sb = supabase(), days = Array.from({ length: 7 }, (_, i) => iso(addDays(parseISO(week), i))), from = iso(addDays(parseISO(week), -7 * back));
    const all = await Promise.all([
      sb.from("assignments").select("*").eq("workspace_id", workspace.id).gte("date", days[0]).lte("date", days[6]),
      sb.from("preferences").select("*").eq("week_start", week).in("person_id", people),
      sb.from("fixed_days_off").select("person_id, date").eq("workspace_id", workspace.id).gte("date", days[0]).lte("date", days[6]),
      sb.from("preference_results").select("person_id, week_start, shift_outcome, dayoff_outcome, counted, points").in("person_id", people).gte("week_start", from).lt("week_start", week),
      sb.from("preferences").select("person_id, week_start, shift_p2, dayoff_p2").in("person_id", people).gte("week_start", from).lt("week_start", week),
      sb.from("week_staffing").select("team_id").eq("workspace_id", workspace.id).eq("week_start", week).eq("team_id", team).limit(1),
      sb.from("week_coverage").select("team_id").eq("workspace_id", workspace.id).eq("week_start", week).eq("team_id", team).limit(1),
    ]);
    const bad = all.find((r) => r.error);
    if (bad?.error) throw new Error(bad.error.message);
    const [a, p, f, past, picks, ws, wc] = all.map((r) => (r.data ?? []) as unknown[]);
    return {
      days, custom: ws.length + wc.length > 0,
      cells: new Map((a as Assignment[]).map((x) => [cellKey(x.person_id, x.date), x])),
      prefs: new Map((p as Preference[]).map((x) => [x.person_id, x])),
      fixedOff: new Set((f as { person_id: string; date: string }[]).map((x) => cellKey(x.person_id, x.date))),
      past: past as PastResult[], picks: picks as PastPick[],
    };
  });
  // Typing stays quick: the run follows a moment later.
  const later = useDeferredValue(draft);
  const runs = useMemo(() => {
    if (!facts) return null;
    const a = tryWeek(live, live, facts, team, tasks, fill === "refill"), b = tryWeek(later, live, facts, team, tasks, fill === "refill");
    return { a: a.result, b: b.result, cells: a.cells, diff: differences(a.result, b.result) };
  }, [facts, live, later, team, tasks, fill]);

  const range = (w: string) => `${format(parseISO(w), "d MMM")} – ${format(addDays(parseISO(w), 6), "d MMM")}`;
  return (
    <section aria-label="Test on a real week" className="min-w-0 rounded-2xl border border-line bg-surface p-5">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <div className="min-w-0 flex-1 basis-64">
          <h2 className="text-[14px] font-semibold">Test on a real week</h2>
          <p className="text-[12px] text-text-3">Smart assign runs twice for {teamName}: with today&apos;s rules and with your draft. Nothing is saved to the schedule.</p>
        </div>
        <Segmented size="sm" value={fill} onChange={setFill} options={[{ value: "refill", label: "Refill the week" }, { value: "empty", label: "Only empty days" }]} />
        <Select size="sm" ariaLabel="Week" className="w-44" value={week} onChange={setWeek} options={weeks.map((w) => ({ value: w, label: `${range(w)}${w === weeks[5] ? " (this week)" : ""}` }))} />
      </div>
      {error ? <p className="mt-4 text-[13px] text-bad">Couldn&apos;t load that week. {error}</p>
        : !runs || !facts ? <Skeleton className="mt-4 h-64" />
        : !people.length ? <p className="mt-4 text-[13px] text-text-3">Nobody is in this team.</p>
        : <Result key={`${team}|${week}|${fill}`} {...runs} facts={facts} live={live} changed={changed} fill={fill} />}
    </section>
  );
}

function Result({ a, b, cells, diff, facts, live, changed, fill }: { a: SmartResult; b: SmartResult; cells: Map<string, Assignment>; diff: Set<string>; facts: WeekFacts & { custom: boolean }; live: Setup; changed: boolean; fill: "refill" | "empty" }) {
  const [picked, setPicked] = useState<string | null>(null);
  const templates = new Map(live.data.templates.map((t) => [t.id, t]));
  const was = new Map(a.changes.map((c) => [c.key, c])), now = new Map(b.changes.map((c) => [c.key, c]));
  const label = (x: Assignment | undefined) => {
    const start = x?.kind === "shift" ? (x.segments ?? templates.get(x.shift_template_id ?? "")?.segments)?.[0]?.start : null;
    return !x ? "Empty" : start ? fmtTime(start) : x.kind === "shift" ? "Shift" : x.kind === "off" ? "Off" : x.kind === "sick" ? "Sick" : "Leave";
  };
  const full = (x: Assignment | undefined) => (!x ? "Left empty" : x.kind === "off" ? "Day off" : templates.get(x.shift_template_id ?? "")?.name ?? "Shift");
  const person = b.order.find((o) => picked?.startsWith(o.person.id))?.person, day = facts.days.find((d) => person && cellKey(person.id, d) === picked);
  const cols = "grid min-w-[760px] grid-cols-[minmax(140px,1fr)_repeat(7,minmax(80px,1fr))] items-center gap-1 pr-3";
  return (
    <div className="mt-4 grid grid-cols-[minmax(0,1fr)] gap-4 xl:grid-cols-[minmax(0,1fr)_380px]">
      <div className="order-2 grid min-w-0 content-start gap-2 xl:order-none">
        <p className="text-[12px] text-text-2" aria-live="polite">
          {!changed ? "Your draft has no changes yet, so both runs are the same."
            : diff.size ? `${diff.size} ${diff.size === 1 ? "day changes" : "days change"} with your draft. They are outlined below, with today's result first.`
            : "Your draft gives exactly the same week."} Pick a day to see why.
        </p>
        <div className="overflow-auto rounded-xl border border-line">
          <div className={cn(cols, "border-b border-line py-1.5 text-center text-[11px] text-text-3")}>
            <span className="sticky left-0 h-full bg-surface" />{facts.days.map((d) => <span key={d}>{format(parseISO(d), "EEE d")}</span>)}
          </div>
          {b.order.map(({ person: p, score }, i) => (
            <div key={p.id} className={cn(cols, "border-b border-line py-1 last:border-b-0")}>
              <span className="sticky left-0 z-[1] flex h-full min-w-0 items-center gap-2 bg-surface pl-3 text-[13px]">
                <span className="w-4 shrink-0 text-[11px] tabular-nums text-text-3">{i + 1}</span>
                <span className="truncate">{p.display_name}</span>
                <span title="Owed points, with your draft" className="ml-auto pr-1 text-[11px] tabular-nums text-text-3">{score > 0 ? "+" : ""}{+score.toFixed(1)}</span>
              </span>
              {facts.days.map((d) => {
                const k = cellKey(p.id, d), x = was.get(k)?.after, y = now.get(k)?.after, moved = diff.has(k);
                if (cells.has(k)) return <span key={d} title="Already on the schedule, so it stays" className="text-center text-[11px] text-text-3 opacity-60">{label(cells.get(k))}</span>;
                return (
                  <button key={d} onClick={() => setPicked(picked === k ? null : k)} aria-pressed={picked === k}
                    aria-label={`${p.display_name}, ${format(parseISO(d), "EEEE")}: ${moved ? `${full(x)} today, ${full(y)} with your draft` : full(y)}`}
                    className={cn("press flex h-7 items-center justify-center gap-1 rounded-md border text-[11px] tabular-nums", moved ? "border-text font-semibold" : "border-transparent",
                      picked === k ? "bg-text text-bg" : y?.kind === "off" ? cn("bg-surface-2", !moved && "text-text-3") : y ? "bg-surface-3" : "bg-warn/15 text-warn")}>
                    {moved && <><span className="font-normal opacity-60">{label(x)}</span><ArrowRight size={9} className="shrink-0 opacity-60" /></>}{label(y)}
                  </button>
                );
              })}
            </div>
          ))}
        </div>
        {person && day && (
          <div aria-live="polite" className="grid gap-3 rounded-xl bg-surface-2 p-3 sm:grid-cols-2">
            <p className="text-[12px] font-medium sm:col-span-2">{person.display_name} · {format(parseISO(day), "EEE d MMM")}</p>
            {([["Today's rules", was.get(picked!)], ["Your draft", now.get(picked!)]] as const).map(([t, c]) => (
              <div key={t} className="min-w-0">
                <h3 className="mb-1 text-[12px] text-text-3">{t}: <span className="font-medium text-text">{full(c?.after)}</span></h3>
                {c ? <WhyLines why={c.why} /> : <p className="text-[12px] text-text-2">No shift had room, and these rules don&apos;t go past a maximum.</p>}
              </div>
            ))}
          </div>
        )}
      </div>

      <div className="order-1 min-w-0 xl:order-none">
        <table className="w-full text-[12px]">
          <thead><tr className="text-right text-[11px] text-text-3"><th className="pb-1 text-left font-normal">For the whole week</th><th className="w-14 pb-1 font-normal">Today</th><th className="w-14 pb-1 font-normal">Draft</th></tr></thead>
          <tbody>
            {SCORES.map((s) => {
              const x = s.value(a), y = s.value(b), good = s.better === "more" ? y > x : y < x;
              return (
                <tr key={s.id} className="border-t border-line align-top">
                  <td className="py-1.5 pr-2">{s.label}<div className="text-[11px] text-text-3">{s.hint}</div></td>
                  <td className="py-1.5 text-right tabular-nums text-text-2">{x}</td>
                  <td className={cn("py-1.5 text-right font-semibold tabular-nums", x !== y && (good ? "text-ok" : "text-bad"))}>{y}{x !== y && <span className="sr-only">{good ? " (better)" : " (worse)"}</span>}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
        <div className="mt-2 grid gap-1.5 border-t border-line pt-2 text-[11px] text-text-3">
          <p>Each side is counted against its own numbers, so a lower minimum also gives fewer people missing.</p>
          {fill === "refill" && <p>The team&apos;s shifts and days off are cleared for the test, also ones placed by hand. Leave and sick days stay.</p>}
          {facts.custom && <p className="flex items-start gap-1.5 text-warn"><AlertTriangle size={12} className="mt-px shrink-0" /> This week has its own staffing numbers. The test uses the team&apos;s defaults, so the real Smart assign can give something else for it.</p>}
          {!facts.prefs.size && <p className="flex items-start gap-1.5 text-warn"><AlertTriangle size={12} className="mt-px shrink-0" /> Nobody in this team sent preferences for this week, so the choices have no effect.</p>}
        </div>
      </div>
    </div>
  );
}
