"use client";
// How Smart assign decides: every step as a box, with the team's live numbers. Reading only.
import { useEffect, useState } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { AlertTriangle, ArrowRight, CornerDownRight, Settings2 } from "lucide-react";
import { useApp } from "@/components/app-context";
import { Segmented, Skeleton } from "@/components/ui";
import { supabase } from "@/lib/supabase/client";
import { useWorkspaceData } from "@/lib/use-workspace-data";
import { useTaskTemplates } from "@/lib/tasks-data";
import { DEFAULT_SETTINGS, type PrefSettings } from "@/lib/preferences";
import { STAGES, STEPS, isStep, type MapContext, type StepId } from "@/lib/smart-map";
import { can } from "@/lib/types";
import { cn } from "@/lib/cn";
import { ScheduleTabs } from "./tabs";

export function SmartMapView() {
  const { me, workspace } = useApp();
  const { data } = useWorkspaceData(workspace.id);
  const { data: tasks } = useTaskTemplates(workspace.id);
  const linked = useSearchParams().get("step");
  const [step, setStep] = useState<StepId>(isStep(linked) ? linked : "filled");
  useEffect(() => { if (isStep(linked)) setStep(linked); }, [linked]);
  const [settings, setSettings] = useState<PrefSettings | null>(null);
  useEffect(() => {
    let alive = true;
    supabase().from("preference_settings").select("*").eq("workspace_id", workspace.id).maybeSingle()
      .then(({ data: s }: { data: unknown }) => { if (alive) setSettings((s as PrefSettings) ?? DEFAULT_SETTINGS(workspace.id)); });
    return () => { alive = false; };
  }, [workspace.id]);
  const teams = data?.teams.filter((t) => !t.archived) ?? [];
  const [picked, setTeam] = useState<string | null>(null);
  const team = picked ?? teams.find((t) => t.id === me.team_id)?.id ?? teams[0]?.id;
  const ctx: MapContext | null = data && tasks && settings && team ? { team, data, settings, tasks } : null;

  const stage = (id: string, across = false) => {
    const s = STAGES.find((x) => x.id === id)!;
    return (
      <section aria-label={s.title} className="flex min-w-0 flex-col rounded-2xl border border-line bg-surface p-4">
        <h2 className="text-[14px] font-semibold">{s.title}</h2>
        <p className="mb-3 text-[12px] text-text-3">{s.note}</p>
        <div className={cn("grid", across && "gap-3 sm:grid-cols-2 2xl:grid-cols-4")}>
          {s.steps.map((x, i) => (
            <div key={x} className="flex min-w-0 flex-col">
              <StepBox id={x} n={across ? i + 1 : undefined} on={step === x} onPick={() => setStep(x)} />
              {!across && i < s.steps.length - 1 && (
                <div className="flex h-7 items-center gap-2 pl-5 text-[11px] text-text-3">
                  <span className="h-full w-px bg-line-strong" />
                  {STEPS[x].yes && !STEPS[x].no ? "No" : x === "off-owed" ? "Yes" : "Then"}
                </div>
              )}
            </div>
          ))}
        </div>
      </section>
    );
  };

  const current = STEPS[step], live = ctx ? current.live?.(ctx) : null;
  return (
    <div className="flex min-h-full flex-col px-6 pb-10 pt-5">
      <div className="flex flex-wrap items-center gap-3">
        <h1 className="text-[24px] font-semibold tracking-tight">Schedule</h1>
        <ScheduleTabs current="smart" />
      </div>
      <div className="mt-4 flex min-h-9 flex-wrap items-center gap-x-4 gap-y-2">
        <p className="text-[13px] text-text-2">How Smart assign fills a week. Pick a step to see the rule and the team&apos;s numbers.</p>
        {team && <div className="max-w-full overflow-x-auto overflow-y-hidden sm:ml-auto [&_button]:whitespace-nowrap"><Segmented size="sm" value={team} onChange={setTeam} options={teams.map((t) => ({ value: t.id, label: t.name }))} /></div>}
      </div>

      <div className="mt-4 grid items-start gap-4 lg:grid-cols-[minmax(0,1fr)_320px]">
        <div className="grid min-w-0 gap-4">
          <div className="grid items-start gap-4 md:grid-cols-2 xl:grid-cols-3">{stage("before")}{stage("off")}{stage("shifts")}</div>
          {stage("cover", true)}
          {stage("after")}
        </div>

        <aside aria-live="polite" className="order-first rounded-2xl border border-line-strong bg-surface p-5 lg:sticky lg:top-16 lg:order-none">
          <h2 className="text-[15px] font-semibold">{current.title}</h2>
          <div className="mt-2 grid gap-2 text-[13px] leading-relaxed text-text-2">{current.text.map((t) => <p key={t}>{t}</p>)}</div>
          {current.live && (
            <div className="mt-4">
              <h3 className="mb-1.5 text-[12px] font-medium text-text-3">Now, for {teams.find((t) => t.id === team)?.name ?? "this team"}</h3>
              {live ? (
                <ul className="grid gap-1 rounded-xl bg-surface-2 px-3 py-2.5 text-[12px] tabular-nums">{live.map((l) => <li key={l}>{l}</li>)}</ul>
              ) : <Skeleton className="h-12" />}
              <p className="mt-1.5 text-[11px] text-text-3">These are the defaults. A week with custom staffing uses its own numbers.</p>
            </div>
          )}
          {current.over && <p className="mt-3 flex items-start gap-1.5 text-[12px] text-warn"><AlertTriangle size={13} className="mt-0.5 shrink-0" /> This step can pass a limit. The preview lists it when it does.</p>}
          {current.setting && can(me, "settings.manage") && (
            <Link href={current.setting.href} className="press mt-4 flex w-fit items-center gap-1.5 rounded-lg border border-line px-3 py-1.5 text-[12px] font-medium hover:border-line-strong">
              <Settings2 size={13} /> Change in {current.setting.label}
            </Link>
          )}
          <p className="mt-4 border-t border-line pt-3 text-[11px] text-text-3 [overflow-wrap:anywhere]">In the code: {current.source}</p>
        </aside>
      </div>
    </div>
  );
}

function StepBox({ id, n, on, onPick }: { id: StepId; n?: number; on: boolean; onPick: () => void }) {
  const s = STEPS[id];
  return (
    <button
      onClick={onPick}
      aria-pressed={on}
      className={cn("press w-full flex-1 rounded-xl border px-3.5 py-2.5 text-left", on ? "border-text bg-surface-3" : "border-line bg-surface-2 hover:border-line-strong")}
    >
      <span className="flex items-start gap-1.5 text-[13px] font-medium">
        {n && <span className="tabular-nums text-text-3">{n}.</span>}
        <span className="min-w-0 flex-1">{s.title}</span>
        {s.over && <AlertTriangle size={13} aria-label="Can pass a limit" className="mt-0.5 shrink-0 text-warn" />}
      </span>
      {s.yes && <span className="mt-1 flex items-center gap-1.5 text-[12px] text-text-2"><ArrowRight size={12} className="shrink-0 text-ok" /> Yes: {s.yes}</span>}
      {s.no && <span className="mt-1 flex items-center gap-1.5 text-[12px] text-text-2"><CornerDownRight size={12} className="shrink-0 text-text-3" /> No: {s.no}</span>}
    </button>
  );
}
