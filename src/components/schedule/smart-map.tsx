"use client";
// How Smart assign decides: every step as a box, with the team's numbers. Live is for reading. Draft is for trying
// changes: they stay in this browser until someone saves a version, and reach the live rules only through Apply.
import { useCallback, useDeferredValue, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { AlertTriangle, ArrowRight, CornerDownRight, Settings2 } from "lucide-react";
import { toast } from "sonner";
import { useApp } from "@/components/app-context";
import { Button, Segmented, Skeleton } from "@/components/ui";
import { supabase } from "@/lib/supabase/client";
import { useCached } from "@/lib/cache";
import { useWorkspaceData, wsKey } from "@/lib/use-workspace-data";
import { useTaskTemplates } from "@/lib/tasks-data";
import { DEFAULT_SETTINGS, type PrefSettings } from "@/lib/preferences";
import { isStep, stagesFor, stepFor, type MapContext, type MapStep, type StepId } from "@/lib/smart-map";
import { readRules } from "@/lib/smart-rules";
import { changesOf, EMPTY, isEmpty, problemsOf, readDraft, tidy, withDraft, type Draft, type Setup } from "@/lib/smart-draft";
import { can } from "@/lib/types";
import { cn } from "@/lib/cn";
import { ScheduleTabs } from "./tabs";
import { StepEditor } from "./smart-editor";
import { ApplyDialog, Changes, Problems, Versions } from "./smart-draft-panels";
import { SmartTry } from "./smart-try";

/** The draft someone is working on, kept in their browser. */
function useDraft(ws: string) {
  const key = `smart-draft:${ws}`;
  const [draft, set] = useState<Draft>(EMPTY);
  useEffect(() => {
    let d = EMPTY;
    try { d = readDraft(JSON.parse(localStorage.getItem(key) ?? "null")); } catch { /* unreadable: start clean */ }
    set(d);
  }, [key]);
  const save = useCallback((f: (d: Draft) => Draft) => set((old) => {
    const d = f(old);
    try { if (isEmpty(d)) localStorage.removeItem(key); else localStorage.setItem(key, JSON.stringify(d)); } catch { /* full or blocked: it still works until the page closes */ }
    return d;
  }), [key]);
  return [draft, save] as const;
}

export function SmartMapView() {
  const { me, workspace } = useApp();
  const { data } = useWorkspaceData(workspace.id);
  const { data: tasks } = useTaskTemplates(workspace.id);
  const linked = useSearchParams().get("step");
  const [step, setStep] = useState<StepId>(isStep(linked) ? linked : "filled");
  useEffect(() => { if (isStep(linked)) setStep(linked); }, [linked]);
  // Under the workspace's key, so Apply refreshes it with the rest.
  const { data: settings } = useCached<PrefSettings>(`${wsKey(workspace.id)}:preference-settings`, async () => {
    const { data: s, error } = await supabase().from("preference_settings").select("*").eq("workspace_id", workspace.id).maybeSingle();
    if (error) throw new Error(error.message);
    return (s as PrefSettings) ?? DEFAULT_SETTINGS(workspace.id);
  });
  const teams = data?.teams.filter((t) => !t.archived) ?? [];
  const [picked, setTeam] = useState<string | null>(null);
  const team = picked ?? teams.find((t) => t.id === me.team_id)?.id ?? teams[0]?.id;
  const teamName = (id: string | null) => (id ? teams.find((t) => t.id === id)?.name ?? "A team" : "Every team");

  const [mode, setMode] = useState<"live" | "draft">("live");
  const [applying, setApplying] = useState(false);
  const [raw, saveDraft] = useDraft(workspace.id);
  const live = useMemo<Setup | null>(() => (data && settings ? { data, settings } : null), [data, settings]);
  const draft = useMemo(() => (live ? tidy(raw, live) : EMPTY), [raw, live]);
  const drafted = useMemo(() => (live ? withDraft(live, draft) : null), [live, draft]);
  const changes = useMemo(() => (live ? changesOf(draft, live) : []), [draft, live]);
  const edit = useCallback((f: (d: Draft) => Draft) => saveDraft((d) => (live ? tidy(f(tidy(d, live)), live) : d)), [saveDraft, live]);
  const drafting = mode === "draft";
  // Checking the hours of every team takes a moment, so typing doesn't wait for it.
  const later = useDeferredValue(drafting ? drafted : null);
  const problems = useMemo(() => (later && tasks ? problemsOf(later, tasks) : []), [later, tasks]);
  const already = useMemo(() => new Set(drafting && live && tasks ? problemsOf(live, tasks).map((p) => p.id) : []), [drafting, live, tasks]);
  const shown = drafting ? drafted : live;
  const ctx: MapContext | null = shown && tasks && team ? { team, ...shown, tasks } : null;
  const rules = readRules(shown?.data.smartRules);
  const stages = stagesFor(rules);
  const touched = new Set(drafting ? changes.filter((c) => !c.team || c.team === team).flatMap((c) => c.steps) : []);
  // Once the new step is drawn: its height moves everything under it.
  const show = () => setTimeout(() => document.getElementById("smart-step")?.scrollIntoView({ behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" }), 50);
  const go = (s: StepId, t: string | null) => { setStep(s); if (t) setTeam(t); show(); };
  // On a narrow screen the details sit above the map, so a tap brings them into view.
  const pick = (s: StepId) => { setStep(s); if (window.innerWidth < 1024) show(); };
  /** Replaces the whole draft, with a way back. */
  const replace = (d: Draft, said: string) => { const old = raw; edit(() => d); toast.success(said, isEmpty(old) ? undefined : { action: { label: "Undo", onClick: () => saveDraft(() => old) } }); };

  const stage = (id: string, across = false) => {
    const s = stages.find((x) => x.id === id)!;
    return (
      <section aria-label={s.title} className="flex min-w-0 flex-col rounded-2xl border border-line bg-surface p-4">
        <h2 className="text-[14px] font-semibold">{s.title}</h2>
        <p className="mb-3 text-[12px] text-text-3">{s.note}</p>
        <div className={cn("grid", across && "gap-3 sm:grid-cols-2 2xl:grid-cols-4")}>
          {s.steps.map((x, i) => (
            <div key={x} className="flex min-w-0 flex-col">
              <StepBox s={stepFor(x, rules)} n={across ? i + 1 : undefined} on={step === x} changed={touched.has(x)} onPick={() => pick(x)} />
              {!across && i < s.steps.length - 1 && (
                <div className="flex h-7 items-center gap-2 pl-5 text-[11px] text-text-3">
                  <span className="h-full w-px bg-line-strong" />
                  {stepFor(x, rules).yes && !stepFor(x, rules).no ? "No" : x === "off-owed" ? "Yes" : "Then"}
                </div>
              )}
            </div>
          ))}
          {s.off?.map((x) => <div key={x} className="mt-3"><StepBox s={stepFor(x, rules)} off on={step === x} changed={touched.has(x)} onPick={() => pick(x)} /></div>)}
        </div>
      </section>
    );
  };

  const current = stepFor(step, rules), numbers = ctx ? current.live?.(ctx) : null;
  const owner = can(me, "*");
  return (
    <div className="flex min-h-full flex-col px-6 pb-10 pt-5">
      <div className="flex flex-wrap items-center gap-3">
        <h1 className="text-[24px] font-semibold tracking-tight">Schedule</h1>
        <ScheduleTabs current="smart" />
      </div>
      <div className="mt-4 flex min-h-9 flex-wrap items-center gap-x-4 gap-y-2">
        <Segmented size="sm" value={mode} onChange={setMode} options={[{ value: "live", label: "Live" }, { value: "draft", label: <>Draft{changes.length > 0 && <span className="tabular-nums text-text-3">{changes.length}</span>}</> }]} />
        <p className="text-[13px] text-text-2">{drafting ? "Your draft. Smart assign keeps using the live rules until the draft is applied." : "How Smart assign fills a week. Pick a step to see the rule and the team\u2019s numbers."}</p>
        {team && <div className="max-w-full overflow-x-auto overflow-y-hidden sm:ml-auto [&_button]:whitespace-nowrap"><Segmented size="sm" value={team} onChange={setTeam} options={teams.map((t) => ({ value: t.id, label: t.name }))} /></div>}
      </div>

      <div className={cn("mt-4 grid grid-cols-[minmax(0,1fr)] items-start gap-4", drafting ? "lg:grid-cols-[minmax(0,1fr)_400px]" : "lg:grid-cols-[minmax(0,1fr)_320px]")}>
        <div className="grid min-w-0 gap-4">
          <div className="grid items-start gap-4 md:grid-cols-2 xl:grid-cols-3">{stage("before")}{stage("off")}{stage("shifts")}</div>
          {stage("cover", true)}
          {stage("after")}
        </div>

        <aside id="smart-step" aria-live="polite" className="order-first min-w-0 scroll-mt-28 rounded-2xl border border-line-strong bg-surface p-5 lg:sticky lg:top-16 lg:order-none lg:max-h-[calc(100dvh-5rem)] lg:overflow-y-auto">
          <h2 className="text-[15px] font-semibold">{current.title}</h2>
          <div className="mt-2 grid gap-2 text-[13px] leading-relaxed text-text-2">{current.text.map((t) => <p key={t}>{t}</p>)}</div>
          {drafting && live && drafted && tasks && team && (
            <div key={`${step}|${team}`} className="mt-4 grid grid-cols-[minmax(0,1fr)] gap-4 border-t border-line pt-4">
              <StepEditor step={step} team={team} teamName={teamName(team)} live={live} now={drafted} tasks={tasks} edit={edit} />
            </div>
          )}
          {current.live && (
            <div className="mt-4">
              <h3 className="mb-1.5 text-[12px] font-medium text-text-3">{drafting ? "In your draft" : "Now"}, for {team ? teamName(team) : "this team"}</h3>
              {numbers ? (
                <ul className="grid gap-1 rounded-xl bg-surface-2 px-3 py-2.5 text-[12px] tabular-nums">{numbers.map((l) => <li key={l}>{l}</li>)}</ul>
              ) : <Skeleton className="h-12" />}
              <p className="mt-1.5 text-[11px] text-text-3">These are the defaults. A week with custom staffing uses its own numbers.</p>
            </div>
          )}
          {current.over && <p className="mt-3 flex items-start gap-1.5 text-[12px] text-warn"><AlertTriangle size={13} className="mt-0.5 shrink-0" /> This step can pass a limit. The preview lists it when it does.</p>}
          {!drafting && current.setting && can(me, "settings.manage") && (
            <Link href={current.setting.href} className="press mt-4 flex w-fit items-center gap-1.5 rounded-lg border border-line px-3 py-1.5 text-[12px] font-medium hover:border-line-strong">
              <Settings2 size={13} /> Change in {current.setting.label}
            </Link>
          )}
          <p className="mt-4 border-t border-line pt-3 text-[11px] text-text-3 [overflow-wrap:anywhere]">In the code: {current.source}</p>
        </aside>
      </div>

      {drafting && live && drafted && tasks && team && (
        <div className="mt-4 grid grid-cols-[minmax(0,1fr)] gap-4">
          <div className="flex flex-wrap items-center gap-2 rounded-2xl border border-line-strong bg-surface px-5 py-3">
            <p className="min-w-0 flex-1 basis-60 text-[13px]" aria-live="polite">
              {changes.length ? `${changes.length} ${changes.length === 1 ? "change" : "changes"} in your draft. Not live.` : "Your draft is the same as live."}
              {!owner && <span className="block text-[12px] text-text-3">Only the organization owner can apply a draft. Save a version so they can load it.</span>}
            </p>
            <Button size="sm" variant="ghost" disabled={!changes.length} onClick={() => replace(EMPTY, "Back to live")}>Reset to live</Button>
            {owner && <Button size="sm" variant="primary" disabled={!changes.length} onClick={() => setApplying(true)}>Apply…</Button>}
          </div>
          <div className="grid grid-cols-[minmax(0,1fr)] items-start gap-4 md:grid-cols-2 xl:grid-cols-3">
            <Changes changes={changes} teamName={teamName} edit={edit} go={go} />
            <Problems problems={problems} already={already} teamName={teamName} go={go} />
            <Versions draft={draft} dirty={changes.length > 0} load={(d, name) => replace(d, `Loaded "${name}"`)} />
          </div>
          <SmartTry team={team} teamName={teamName(team)} live={live} draft={drafted} tasks={tasks} changed={changes.length > 0} />
          {owner && <ApplyDialog open={applying} close={() => setApplying(false)} draft={draft} changes={changes} problems={problems} live={live} teamName={teamName} done={() => { saveDraft(() => EMPTY); setMode("live"); }} />}
        </div>
      )}
    </div>
  );
}

function StepBox({ s, n, on, off, changed, onPick }: { s: MapStep; n?: number; on: boolean; /** Switched off. */ off?: boolean; changed?: boolean; onPick: () => void }) {
  return (
    <button
      onClick={onPick}
      aria-pressed={on}
      className={cn("press w-full flex-1 rounded-xl border px-3.5 py-2.5 text-left", on ? "border-text bg-surface-3" : "border-line bg-surface-2 hover:border-line-strong", off && "border-dashed opacity-60")}
    >
      <span className="flex items-start gap-1.5 text-[13px] font-medium">
        {n && <span className="tabular-nums text-text-3">{n}.</span>}
        <span className="min-w-0 flex-1">{s.title}</span>
        {changed && <span className="shrink-0 rounded-md bg-text px-1.5 py-0.5 text-[10px] font-semibold text-bg">Changed</span>}
        {s.over && <AlertTriangle size={13} aria-label="Can pass a limit" className="mt-0.5 shrink-0 text-warn" />}
      </span>
      {off && <span className="mt-1 block text-[12px] text-text-2">Switched off, so it is skipped</span>}
      {!off && s.yes && <span className="mt-1 flex items-center gap-1.5 text-[12px] text-text-2"><ArrowRight size={12} className="shrink-0 text-ok" /> Yes: {s.yes}</span>}
      {s.no && <span className="mt-1 flex items-center gap-1.5 text-[12px] text-text-2"><CornerDownRight size={12} className="shrink-0 text-text-3" /> No: {s.no}</span>}
    </button>
  );
}
