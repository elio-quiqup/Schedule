"use client";
import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import * as CM from "@radix-ui/react-context-menu";
import { addDays, format, formatDistanceToNowStrict, parseISO } from "date-fns";
import { toast } from "sonner";
import {
  ChevronLeft, ChevronRight, Check, Clock3, Lock, Grid2x2Plus, StickyNote, Trophy, Pencil, Eraser, CalendarDays, History, Info,
} from "lucide-react";
import { useApp } from "./app-context";
import { Button, Card, Empty, Field, Segmented, Sheet, Skeleton, Textarea } from "./ui";
import { Select } from "./pickers";
import { supabase } from "@/lib/supabase/client";
import { useWorkspaceData, type WorkspaceData } from "@/lib/use-workspace-data";
import { can, type Person } from "@/lib/types";
import { iso, weekStartOf, fmtSeg } from "@/lib/time";
import { cn } from "@/lib/cn";
import { Pagination, pageRange } from "./pagination";
import { allowedDayoffs } from "@/lib/fixed-off";
import {
  DEFAULT_SETTINGS, OUTCOME_LABEL, OUTCOME_TONE, WEEK_ORDER, WEEKDAY_NAMES, WEEKDAY_SHORT, allowedTemplates, prefWindow, validatePref,
  type Outcome, type OutcomeRow, type PrefSettings, type Preference, type ResultRow,
} from "@/lib/preferences";

const nextWeek = () => iso(addDays(weekStartOf(new Date()), 7));
const blankPref = (person_id: string, week_start: string): Preference => ({
  person_id, week_start, shift_p1: null, shift_p2: null, dayoff_p1: null, dayoff_p2: null, location_pref: null, note: null,
});

export function PreferencesPage() {
  const { me, workspace } = useApp();
  const { data } = useWorkspaceData(workspace.id);
  const planner = can(me, "schedule.edit");
  const [tab, setTab] = useState<"mine" | "team">(planner ? "team" : "mine");
  const [settings, setSettings] = useState<PrefSettings | null>(null);

  useEffect(() => {
    supabase().from("preference_settings").select("*").eq("workspace_id", workspace.id).maybeSingle()
      .then(({ data: s }: { data: unknown }) => setSettings((s as PrefSettings) ?? DEFAULT_SETTINGS(workspace.id)));
  }, [workspace.id]);

  if (!data || !settings) {
    return <div className="px-6 pt-5"><Skeleton className="h-8 w-64" /><Skeleton className="mt-6 h-72" /></div>;
  }
  const inWorkspace = me.workspace_id === workspace.id;

  return (
    <div className="px-6 pb-12 pt-5">
      <div className="flex flex-wrap items-center gap-3">
        <h1 className="text-[24px] font-semibold tracking-tight">Preferences</h1>
        {planner && inWorkspace && (
          <Segmented size="sm" value={tab} onChange={setTab} options={[{ value: "team", label: "Team" }, { value: "mine", label: "My preferences" }]} />
        )}
      </div>
      <p className="mt-1 text-[13px] text-text-2">
        Pick a 1st and 2nd choice for your shift and day off. When you don&apos;t get your pick, you&apos;re owed points, and whoever is owed the most is served first next time.
      </p>
      <div className="mt-5">
        {tab === "team" && planner ? <TeamView data={data} settings={settings} /> : <MyView data={data} settings={settings} />}
      </div>
    </div>
  );
}

/** The person's fixed day off in a week (if any), for the day-off chips. */
function useFixedDayIn(personId: string | undefined, week: string) {
  const [d, setD] = useState<string | null>(null);
  useEffect(() => {
    if (!personId) return;
    let live = true;
    setD(null);
    supabase().from("fixed_days_off").select("date").eq("person_id", personId).gte("date", week).lte("date", iso(addDays(parseISO(week), 6))).maybeSingle()
      .then(({ data }: { data: { date: string } | null }) => { if (live) setD(data?.date ?? null); });
    return () => { live = false; };
  }, [personId, week]);
  return d;
}

// ───────────────── Agent: submit your own ─────────────────
function MyView({ data, settings }: { data: WorkspaceData; settings: PrefSettings }) {
  const { me, workspace } = useApp();
  const weeks = useMemo(() => [0, 1, 2].map((i) => iso(addDays(parseISO(nextWeek()), 7 * i))), []);
  const [week, setWeek] = useState(() => weeks.find((w) => prefWindow(w, settings).state === "open") ?? weeks[0]);
  const [pref, setPref] = useState<Preference | null>(null);
  const [saved, setSaved] = useState<Preference | null>(null);
  const [saving, setSaving] = useState(false);
  const [score, setScore] = useState<number | null>(null);
  const win = prefWindow(week, settings);
  const locked = win.state !== "open";

  useEffect(() => {
    let live = true;
    setPref(null);
    supabase().from("preferences").select("*").eq("person_id", me.id).eq("week_start", week).maybeSingle()
      .then(({ data: p }: { data: unknown }) => {
        if (!live) return;
        setSaved((p as Preference) ?? null);
        setPref((p as Preference) ?? blankPref(me.id, week));
      });
    return () => { live = false; };
  }, [week, me.id]);

  useEffect(() => {
    supabase().rpc("agent_scores", { p_ws: workspace.id, p_before: week }).then(({ data: rows }: { data: { person_id: string; score: number }[] | null }) =>
      setScore(Number(rows?.find((r) => r.person_id === me.id)?.score ?? 0)));
  }, [workspace.id, me.id, week]);

  const templates = allowedTemplates(me, data);
  const fixedDay = useFixedDayIn(me.id, week);
  const dirty = JSON.stringify(pref && strip(pref)) !== JSON.stringify(strip(saved ?? blankPref(me.id, week)));

  async function save() {
    if (!pref) return;
    const err = validatePref(pref, settings);
    if (err) { toast.error(err); return; }
    setSaving(true);
    const row = { ...strip(pref), person_id: me.id, week_start: week, updated_at: new Date().toISOString() };
    const { data: res, error } = await supabase().from("preferences").upsert(row, { onConflict: "person_id,week_start" }).select().single();
    setSaving(false);
    if (error) { toast.error("Couldn't save your preferences", { description: error.message.includes("row-level") ? "Submissions for this week are closed." : error.message }); return; }
    setSaved(res as Preference); setPref(res as Preference);
    toast.success("Preferences saved", { description: `Week of ${format(parseISO(week), "d MMM")}. You can change them until ${format(win.lastDay, "EEE d MMM")}.` });
  }

  return (
    <div className="grid gap-5 xl:grid-cols-[minmax(0,1fr)_360px]">
      <div className="grid gap-5">
        <div className="flex flex-wrap items-center gap-2">
          {weeks.map((w) => {
            const st = prefWindow(w, settings).state;
            return (
              <button key={w} onClick={() => setWeek(w)} className={cn("press flex h-9 items-center gap-2 rounded-xl border px-3 text-[13px]", week === w ? "border-accent/60 bg-accent/10 text-text" : "border-line bg-surface text-text-2 hover:border-line-strong")}>
                <CalendarDays size={14} />
                {format(parseISO(w), "d MMM")} – {format(addDays(parseISO(w), 6), "d MMM")}
                {st !== "open" && <span className="text-[11px] text-text-3">{st === "soon" ? "opens later" : "closed"}</span>}
              </button>
            );
          })}
        </div>

        <WindowBanner win={win} />

        {!pref ? <Skeleton className="h-96" /> : (
          <Card>
            <PrefForm pref={pref} onChange={setPref} templates={templates} settings={settings} disabled={locked} allowedDays={allowedDayoffs(me.team_id, data.teamRules)} fixedDay={fixedDay} fixedWeekday={data.fixedOff?.weekday ?? 0} />
            <div className="mt-5 flex items-center gap-3 border-t border-line pt-4">
              <Button variant="primary" loading={saving} disabled={locked || !dirty} onClick={save}>
                {saved ? "Update preferences" : "Submit preferences"}
              </Button>
              {saved && !dirty && <span className="anim-rise flex items-center gap-1.5 text-[12px] text-ok"><Check size={14} /> Submitted {saved.updated_at ? formatDistanceToNowStrict(parseISO(saved.updated_at), { addSuffix: true }) : ""}</span>}
              {dirty && !locked && <span className="text-[12px] text-text-3">Unsaved changes</span>}
            </div>
          </Card>
        )}
      </div>

      <div className="grid content-start gap-5">
        <Card title="Your owed points" description={`Points you're owed going into the week of ${format(parseISO(week), "d MMM")}. Higher means you're served first. Only you and your team leads see this.`}>
          <div className="flex items-end gap-2">
            <span className="text-[40px] font-semibold leading-none tracking-tight tabular-nums">{score == null ? "–" : fmtPts(score)}</span>
            <span className="pb-1 text-[12px] text-text-3">points · last {settings.lookback_weeks} weeks</span>
          </div>
        </Card>
        <Card title="Past weeks">
          <ScoreHistory personId={me.id} pageSize={8} empty="No weeks yet. Your first one appears after a week you submitted for is published." />
        </Card>
      </div>
    </div>
  );
}

function WindowBanner({ win }: { win: ReturnType<typeof prefWindow> }) {
  if (win.state === "open")
    return <div className="flex items-center gap-2 rounded-xl bg-ok/10 px-4 py-2.5 text-[13px] text-ok"><Clock3 size={14} /> Open until the end of {format(win.lastDay, "EEEE d MMM")}</div>;
  if (win.state === "soon")
    return <div className="flex items-center gap-2 rounded-xl bg-surface-2 px-4 py-2.5 text-[13px] text-text-2"><Clock3 size={14} /> Opens {format(win.opens, "EEEE d MMM")}</div>;
  return <div className="flex items-center gap-2 rounded-xl bg-surface-2 px-4 py-2.5 text-[13px] text-text-2"><Lock size={14} /> Closed on {format(win.lastDay, "EEEE d MMM")}. Ask your team lead if something changed.</div>;
}

function PrefForm({ pref, onChange, templates, settings, disabled, allowedDays, fixedDay, fixedWeekday }: {
  pref: Preference; onChange: (p: Preference) => void; templates: WorkspaceData["templates"]; settings: PrefSettings; disabled?: boolean;
  /** Weekdays the team may pick as a regular day off; null = any. */
  allowedDays?: number[] | null;
  /** Date of their fixed day off in this week, if they have one: that weekday can't be picked. */
  fixedDay?: string | null; fixedWeekday?: number;
}) {
  const set = (p: Partial<Preference>) => onChange({ ...pref, ...p });
  const req = (m: PrefSettings["shift_choice_mode"], which: 1 | 2) => (m === "p1p2" || (m === "p1" && which === 1) ? "Required" : "Optional");
  const shiftChips = (which: "shift_p1" | "shift_p2") => (
    <div className="flex flex-wrap gap-1.5">
      {templates.map((t) => {
        const on = pref[which] === t.id;
        const other = which === "shift_p1" ? pref.shift_p2 : pref.shift_p1;
        return (
          <button
            key={t.id}
            disabled={disabled || other === t.id}
            onClick={() => set({ [which]: on ? null : t.id } as Partial<Preference>)}
            className={cn(
              "press flex h-9 items-center gap-2 rounded-xl border px-3 text-[13px] disabled:opacity-35",
              on ? "border-transparent font-medium text-text" : "border-line bg-surface-2 text-text-2 hover:border-line-strong",
            )}
            style={on ? { background: `color-mix(in srgb, ${t.color} 22%, transparent)`, boxShadow: `inset 0 0 0 1px ${t.color}` } : undefined}
          >
            <span className="size-2 rounded-full" style={{ background: t.color }} />
            {t.segments.map(fmtSeg).join(" + ")}
            {t.code && <span className="text-[11px] text-text-3">{t.code}</span>}
            {on && <Check size={13} />}
          </button>
        );
      })}
    </div>
  );
  const dayChips = (which: "dayoff_p1" | "dayoff_p2") => (
    <div className="flex flex-wrap gap-1.5">
      {WEEK_ORDER.filter((wd) => !allowedDays || allowedDays.includes(wd) || pref[which] === wd).map((wd) => {
        const on = pref[which] === wd;
        const other = which === "dayoff_p1" ? pref.dayoff_p2 : pref.dayoff_p1;
        const isFixed = !!fixedDay && wd === fixedWeekday;
        return (
          <button
            key={wd}
            title={isFixed ? "Your fixed day off is already this day this week" : undefined}
            disabled={disabled || other === wd || (isFixed && !on)}
            onClick={() => set({ [which]: on ? null : wd } as Partial<Preference>)}
            className={cn("press h-9 w-14 rounded-xl border text-[13px] disabled:opacity-35", on ? "border-accent bg-accent/15 font-medium text-text" : "border-line bg-surface-2 text-text-2 hover:border-line-strong")}
          >
            {WEEKDAY_SHORT[wd]}
          </button>
        );
      })}
    </div>
  );
  return (
    <div className="grid gap-6">
      <section className="grid gap-3">
        <h3 className="text-[14px] font-semibold">Shift for the week</h3>
        <Field label={`1st choice · ${req(settings.shift_choice_mode, 1)}`}>{shiftChips("shift_p1")}</Field>
        <Field label={`2nd choice · ${req(settings.shift_choice_mode, 2)}`}>{shiftChips("shift_p2")}</Field>
      </section>
      <section className="grid gap-3">
        <h3 className="text-[14px] font-semibold">Day off</h3>
        {fixedDay && (
          <p className="-mt-1 rounded-xl bg-ok/10 px-3 py-2 text-[12px] text-ok">
            Your fixed day off this week is {format(parseISO(fixedDay), "EEEE d MMM")}. Pick your regular day off from the other days.
          </p>
        )}
        {allowedDays && <p className="-mt-1 text-[11px] text-text-3">Your team can choose {allowedDays.map((d) => WEEKDAY_NAMES[d]).join(", ")}.</p>}
        <Field label={`1st choice · ${req(settings.dayoff_choice_mode, 1)}`}>{dayChips("dayoff_p1")}</Field>
        <Field label={`2nd choice · ${req(settings.dayoff_choice_mode, 2)}`}>{dayChips("dayoff_p2")}</Field>
      </section>
      {settings.remote_days_allowed > 0 && (
        <Field label="Where would you like to work?" hint={`Up to ${settings.remote_days_allowed} remote day${settings.remote_days_allowed > 1 ? "s" : ""} a week`}>
          <Segmented
            size="sm"
            value={pref.location_pref ?? "any"}
            onChange={(v) => !disabled && set({ location_pref: v === "any" ? null : (v as "onsite" | "remote") })}
            options={[{ value: "any", label: "No preference" }, { value: "onsite", label: "On site" }, { value: "remote", label: "Some remote days" }]}
          />
        </Field>
      )}
      <Field label="Note for your team lead" hint="Optional, e.g. a doctor's appointment on Tuesday morning">
        <Textarea value={pref.note ?? ""} disabled={disabled} onChange={(e) => set({ note: e.target.value || null })} rows={2} />
      </Field>
    </div>
  );
}

// ───────────────── Planner: everyone's picks, live outcomes, scores ─────────────────
type Row = { person: Person; pref?: Preference; score: number; weeks: number; outcome?: OutcomeRow; rank: number };

function TeamView({ data, settings }: { data: WorkspaceData; settings: PrefSettings }) {
  const { workspace } = useApp();
  const [week, setWeek] = useState(nextWeek());
  const [team, setTeam] = useState("all");
  const [prefs, setPrefs] = useState<Map<string, Preference> | null>(null);
  const [scores, setScores] = useState<Map<string, { score: number; weeks: number }>>(new Map());
  const [outcomes, setOutcomes] = useState<Map<string, OutcomeRow>>(new Map());
  const [editing, setEditing] = useState<Person | null>(null);
  const [historyFor, setHistoryFor] = useState<Person | null>(null);
  const win = prefWindow(week, settings);

  const load = useCallback(async () => {
    const sb = supabase();
    const [p, s, o] = await Promise.all([
      sb.from("preferences").select("*").eq("week_start", week),
      sb.rpc("agent_scores", { p_ws: workspace.id, p_before: week }),
      sb.rpc("preview_outcomes", { p_ws: workspace.id, p_week: week }),
    ]);
    if (p.error) toast.error("Couldn't load preferences", { description: p.error.message });
    setPrefs(new Map(((p.data ?? []) as Preference[]).map((x) => [x.person_id, x])));
    setScores(new Map(((s.data ?? []) as { person_id: string; score: number; weeks_counted: number }[]).map((x) => [x.person_id, { score: Number(x.score), weeks: x.weeks_counted }])));
    setOutcomes(new Map(((o.data ?? []) as OutcomeRow[]).map((x) => [x.person_id, x])));
  }, [week, workspace.id]);
  useEffect(() => { setPrefs(null); load(); }, [load]);

  const people = data.people.filter((p) => p.active && p.workspace_id === workspace.id && (team === "all" || p.team_id === team));
  const rows: Row[] = people
    .map((p) => ({ person: p, pref: prefs?.get(p.id), score: scores.get(p.id)?.score ?? 0, weeks: scores.get(p.id)?.weeks ?? 0, outcome: outcomes.get(p.id), rank: 0 }))
    .sort((a, b) => Number(!!b.pref) - Number(!!a.pref) || b.score - a.score || (a.pref?.submitted_at ?? "").localeCompare(b.pref?.submitted_at ?? "") || a.person.display_name.localeCompare(b.person.display_name))
    .map((r, i) => ({ ...r, rank: i + 1 }));
  const submitted = rows.filter((r) => r.pref).length;
  const tpl = (id: string | null) => (id ? data.templates.find((t) => t.id === id) : undefined);

  async function clearPref(p: Person) {
    const { error } = await supabase().from("preferences").delete().eq("person_id", p.id).eq("week_start", week);
    if (error) toast.error("Couldn't clear", { description: error.message });
    else { toast.success(`Cleared ${p.display_name}'s preferences`); load(); }
  }

  return (
    <div className="grid gap-4">
      <div className="flex flex-wrap items-center gap-2">
        <Button size="sm" variant="secondary" aria-label="Previous week" onClick={() => setWeek(iso(addDays(parseISO(week), -7)))}><ChevronLeft size={15} /></Button>
        <span className="min-w-[150px] text-center text-[14px] font-medium">{format(parseISO(week), "d MMM")} – {format(addDays(parseISO(week), 6), "d MMM yyyy")}</span>
        <Button size="sm" variant="secondary" aria-label="Next week" onClick={() => setWeek(iso(addDays(parseISO(week), 7)))}><ChevronRight size={15} /></Button>
        <Select size="sm" ariaLabel="Team" value={team} onChange={setTeam} className="w-44" options={[{ value: "all", label: "All teams" }, ...data.teams.filter((t) => !t.archived).map((t) => ({ value: t.id, label: t.name, color: t.color }))]} />
        <span className={cn("rounded-md px-2 py-1 text-[12px] font-medium", win.state === "open" ? "bg-ok/12 text-ok" : "bg-surface-2 text-text-2")}>
          {win.state === "open" ? `Open until ${format(win.lastDay, "EEE d MMM")}` : win.state === "soon" ? `Opens ${format(win.opens, "EEE d MMM")}` : `Closed ${format(win.lastDay, "EEE d MMM")}`}
        </span>
        <span className="text-[12px] text-text-3">{submitted} of {rows.length} submitted</span>
        <Link href="/schedule" className="ml-auto">
          <Button size="sm" variant="primary"><Grid2x2Plus size={14} /> Smart assign in schedule</Button>
        </Link>
      </div>

      <div className="flex gap-2.5 rounded-xl bg-surface-2 px-4 py-3 text-[12px] leading-relaxed text-text-2">
        <Info size={14} className="mt-0.5 shrink-0 text-accent" />
        <span>Ordered by who&apos;s served first: people who submitted, then most owed points, then earliest submission. <b className="text-text">Outcome</b> compares their picks with the current draft; owed points are saved when the week is published.</span>
      </div>

      <div className="overflow-x-auto rounded-2xl border border-line bg-surface">
        <div className="min-w-[1080px]">
          <div className="grid grid-cols-[44px_minmax(180px,1.3fr)_90px_minmax(170px,1.2fr)_minmax(130px,1fr)_110px_minmax(170px,1.1fr)_70px] border-b border-line bg-surface-2/60 text-[11px] font-medium text-text-3">
            {["#", "Person", "Owed points", "Shift · 1st / 2nd", "Day off · 1st / 2nd", "Location", "Outcome in draft", ""].map((h, i) => <div key={i} className="px-3 py-2.5">{h}</div>)}
          </div>
          {prefs === null ? (
            <div className="grid gap-2 p-4">{Array.from({ length: 6 }).map((_, i) => <Skeleton key={i} className="h-10" />)}</div>
          ) : rows.length === 0 ? (
            <Empty title="No one in this team">Pick another team.</Empty>
          ) : rows.map((r) => (
            <CM.Root key={r.person.id}>
              <CM.Trigger asChild>
                <div className={cn("grid grid-cols-[44px_minmax(180px,1.3fr)_90px_minmax(170px,1.2fr)_minmax(130px,1fr)_110px_minmax(170px,1.1fr)_70px] items-center border-b border-line text-[13px] last:border-b-0 hover:bg-surface-2/30", !r.pref && "text-text-3")}>
                  <div className="px-3 text-[12px] tabular-nums text-text-3">{r.rank}</div>
                  <div className="flex min-w-0 items-center gap-2.5 px-3 py-2.5">
                    <span className="grid size-7 shrink-0 place-items-center rounded-full text-[11px] font-semibold text-black/75" style={{ background: r.person.color }}>{r.person.display_name.slice(0, 1)}</span>
                    <span className="min-w-0">
                      <span className={cn("block truncate font-medium", r.pref ? "text-text" : "text-text-2")}>{r.person.display_name}</span>
                      <span className="block truncate text-[11px] text-text-3">{r.pref ? `Submitted ${r.pref.updated_at ? formatDistanceToNowStrict(parseISO(r.pref.updated_at), { addSuffix: true }) : ""}` : "Not submitted"}</span>
                    </span>
                  </div>
                  <button onClick={() => setHistoryFor(r.person)} className="press mx-2 flex w-fit items-center gap-1 rounded-md px-1.5 py-0.5 text-left tabular-nums hover:bg-surface-3" title="Owed points history">
                    {r.rank <= 3 && r.pref && r.score > 0 && <Trophy size={12} className="text-warn" />}
                    <span className={cn("font-semibold", r.score > 0 ? "text-text" : "text-text-2")}>{fmtPts(r.score)}</span>
                  </button>
                  <div className="flex flex-wrap gap-1 px-3">
                    {r.pref ? [r.pref.shift_p1, r.pref.shift_p2].map((id, i) => <ShiftPill key={i} t={tpl(id)} n={i + 1} />) : "–"}
                  </div>
                  <div className="flex flex-wrap gap-1 px-3">
                    {r.pref ? [r.pref.dayoff_p1, r.pref.dayoff_p2].map((d, i) => (
                      <span key={i} className={cn("rounded-md px-1.5 py-0.5 text-[12px]", d == null ? "text-text-3" : "bg-surface-3 text-text")}>{i + 1}· {d == null ? "–" : WEEKDAY_SHORT[d]}</span>
                    )) : "–"}
                  </div>
                  <div className="px-3 text-[12px] text-text-2">{r.pref?.location_pref === "remote" ? "Some remote" : r.pref?.location_pref === "onsite" ? "On site" : r.pref ? "Any" : "–"}</div>
                  <div className="flex flex-wrap items-center gap-1 px-3">
                    {r.pref && r.outcome ? (
                      <>
                        <OutcomeChip label="Shift" o={r.outcome.shift_outcome} />
                        <OutcomeChip label="Off" o={r.outcome.dayoff_outcome} />
                      </>
                    ) : "–"}
                  </div>
                  <div className="flex items-center justify-end gap-1 px-3">
                    {r.pref?.note && (
                      <span title={r.pref.note} className="grid size-7 place-items-center rounded-lg text-warn"><StickyNote size={14} /></span>
                    )}
                    <button aria-label={`Edit ${r.person.display_name}'s preferences`} onClick={() => setEditing(r.person)} className="press grid size-7 place-items-center rounded-lg text-text-3 hover:bg-surface-3 hover:text-text"><Pencil size={13} /></button>
                  </div>
                </div>
              </CM.Trigger>
              <CM.Portal>
                <CM.Content className="menu-panel anim-pop" collisionPadding={8}>
                  <div className="menu-label">{r.person.full_name}</div>
                  <CM.Item className="menu-item" onSelect={() => setEditing(r.person)}><Pencil size={14} /> {r.pref ? "Edit preferences" : "Add preferences for them"}</CM.Item>
                  <CM.Item className="menu-item" onSelect={() => setHistoryFor(r.person)}><History size={14} /> Owed points history</CM.Item>
                  {r.pref?.note && <div className="max-w-64 px-2.5 py-1.5 text-[12px] text-text-2">“{r.pref.note}”</div>}
                  <div className="menu-sep" />
                  <CM.Item className="menu-item text-bad" disabled={!r.pref} onSelect={() => clearPref(r.person)}><Eraser size={14} /> Clear preferences</CM.Item>
                </CM.Content>
              </CM.Portal>
            </CM.Root>
          ))}
        </div>
      </div>

      <EditSheet person={editing} week={week} data={data} settings={settings} current={editing ? prefs?.get(editing.id) : undefined} onClose={() => setEditing(null)} onSaved={load} />
      <HistorySheet person={historyFor} onClose={() => setHistoryFor(null)} />
    </div>
  );
}

function EditSheet({ person, week, data, settings, current, onClose, onSaved }: {
  person: Person | null; week: string; data: WorkspaceData; settings: PrefSettings; current?: Preference; onClose: () => void; onSaved: () => void;
}) {
  const [pref, setPref] = useState<Preference | null>(null);
  const [saving, setSaving] = useState(false);
  const fixedDay = useFixedDayIn(person?.id, week);
  useEffect(() => { if (person) setPref(current ?? blankPref(person.id, week)); }, [person, current, week]);
  async function save() {
    if (!pref || !person) return;
    const err = validatePref(pref, { ...settings, shift_choice_mode: "optional", dayoff_choice_mode: "optional" });
    if (err) { toast.error(err); return; }
    setSaving(true);
    const { error } = await supabase().from("preferences").upsert({ ...strip(pref), person_id: person.id, week_start: week, updated_at: new Date().toISOString() }, { onConflict: "person_id,week_start" });
    setSaving(false);
    if (error) { toast.error("Couldn't save", { description: error.message }); return; }
    toast.success(`Saved ${person.display_name}'s preferences`);
    onSaved(); onClose();
  }
  return (
    <Sheet
      open={!!person}
      onOpenChange={(o) => !o && onClose()}
      title={person ? `${person.display_name}'s preferences` : ""}
      width={540}
      subtitle={`Week of ${format(parseISO(week), "d MMM yyyy")}. Planners can edit any time, even after the window closes.`}
      footer={<><Button variant="ghost" onClick={onClose}>Cancel</Button><Button variant="primary" loading={saving} onClick={save}>Save</Button></>}
    >
      {pref && person && <PrefForm pref={pref} onChange={setPref} templates={allowedTemplates(person, data)} settings={settings} allowedDays={allowedDayoffs(person.team_id, data.teamRules)} fixedDay={fixedDay} fixedWeekday={data.fixedOff?.weekday ?? 0} />}
    </Sheet>
  );
}

function HistorySheet({ person, onClose }: { person: Person | null; onClose: () => void }) {
  return (
    <Sheet open={!!person} onOpenChange={(o) => !o && onClose()} title={person ? `${person.display_name} · owed points history` : ""} subtitle="Each published week they submitted for. Weeks marked “not counted” had too few working days.">
      {person && <ScoreHistory key={person.id} personId={person.id} pageSize={12} empty="No scored weeks yet." />}
    </Sheet>
  );
}

/** Scored weeks for one person, newest first, paged on the server. */
function ScoreHistory({ personId, pageSize, empty }: { personId: string; pageSize: number; empty: string }) {
  const [rows, setRows] = useState<ResultRow[] | null>(null);
  const [page, setPage] = useState(1);
  const [total, setTotal] = useState(0);
  useEffect(() => {
    let live = true;
    const { from, to } = pageRange(page, pageSize);
    supabase().from("preference_results").select("*", { count: "exact" }).eq("person_id", personId)
      .order("week_start", { ascending: false }).range(from, to)
      .then(({ data, count }: { data: unknown; count: number | null }) => {
        if (!live) return;
        setRows((data as ResultRow[]) ?? []); setTotal(count ?? 0);
      });
    return () => { live = false; };
  }, [personId, page, pageSize]);
  if (rows === null) return <Skeleton className="h-24" />;
  if (total === 0) return <p className="text-[13px] text-text-3">{empty}</p>;
  return (
    <>
      <div className="grid gap-1">{rows.map((h) => <HistoryLine key={h.week_start} h={h} />)}</div>
      {total > pageSize && <Pagination page={page} pageSize={pageSize} total={total} onPage={setPage} label="weeks" />}
    </>
  );
}

function HistoryLine({ h }: { h: ResultRow }) {
  return (
    <div className="flex items-center gap-2 rounded-lg px-2 py-2 hover:bg-surface-2">
      <span className="w-24 text-[12px] text-text-2">{format(parseISO(h.week_start), "d MMM")}</span>
      <OutcomeChip label="Shift" o={h.shift_outcome} />
      <OutcomeChip label="Off" o={h.dayoff_outcome} />
      <span className={cn("ml-auto text-[13px] font-semibold tabular-nums", !h.counted ? "text-text-3 line-through" : Number(h.points) > 0 ? "text-warn" : "text-ok")}>
        {fmtPts(Number(h.points))}
      </span>
      {!h.counted && <span className="text-[10.5px] text-text-3">not counted</span>}
    </div>
  );
}

function OutcomeChip({ label, o }: { label: string; o: Outcome }) {
  return <span className={cn("whitespace-nowrap rounded-md px-1.5 py-0.5 text-[11px] font-medium", OUTCOME_TONE[o])}>{label}: {OUTCOME_LABEL[o]}</span>;
}

function ShiftPill({ t, n }: { t?: WorkspaceData["templates"][number]; n: number }) {
  if (!t) return <span className="rounded-md px-1.5 py-0.5 text-[12px] text-text-3">{n}· –</span>;
  return (
    <span className="flex items-center gap-1 rounded-md bg-surface-3 px-1.5 py-0.5 text-[12px] text-text">
      <span className="size-1.5 rounded-full" style={{ background: t.color }} />{n}· {t.code || t.segments.map(fmtSeg).join("+")}
    </span>
  );
}

const fmtPts = (n: number) => (n > 0 ? `+${+n.toFixed(2)}` : `${+n.toFixed(2)}`);
function strip(p: Preference) {
  return { shift_p1: p.shift_p1, shift_p2: p.shift_p2, dayoff_p1: p.dayoff_p1, dayoff_p2: p.dayoff_p2, location_pref: p.location_pref, note: p.note };
}


// ───────────────── On the schedule: your preferences for a week, open/close ─────────────────
/**
 * A compact panel at the top of the schedule, for people who submit preferences.
 * week: the week shown on the schedule if it's still ahead, otherwise next week.
 * Remembers open/closed per browser.
 */
export function PreferencesPanel({ week, data, settings }: { week: string; data: WorkspaceData; settings: PrefSettings }) {
  const { me } = useApp();
  const [open, setOpen] = useState(false);
  useEffect(() => { setOpen(localStorage.getItem("cadence:prefs-panel") !== "0"); }, []);
  const toggle = () => setOpen((v) => { localStorage.setItem("cadence:prefs-panel", v ? "0" : "1"); return !v; });
  const [pref, setPref] = useState<Preference | null>(null);
  const [saved, setSaved] = useState<Preference | null>(null);
  const [saving, setSaving] = useState(false);
  const win = prefWindow(week, settings);
  const locked = win.state !== "open";
  const fixedDay = useFixedDayIn(me.id, week);

  useEffect(() => {
    let live = true;
    setPref(null);
    supabase().from("preferences").select("*").eq("person_id", me.id).eq("week_start", week).maybeSingle()
      .then(({ data: p }: { data: unknown }) => {
        if (!live) return;
        setSaved((p as Preference) ?? null);
        setPref((p as Preference) ?? blankPref(me.id, week));
      });
    return () => { live = false; };
  }, [week, me.id]);

  const dirty = !!pref && JSON.stringify(strip(pref)) !== JSON.stringify(strip(saved ?? blankPref(me.id, week)));
  async function save() {
    if (!pref) return;
    const err = validatePref(pref, settings);
    if (err) { toast.error(err); return; }
    setSaving(true);
    const row = { ...strip(pref), person_id: me.id, week_start: week, updated_at: new Date().toISOString() };
    const { data: res, error } = await supabase().from("preferences").upsert(row, { onConflict: "person_id,week_start" }).select().single();
    setSaving(false);
    if (error) { toast.error("Couldn't save your preferences", { description: error.message.includes("row-level") ? "Submissions for this week are closed." : error.message }); return; }
    setSaved(res as Preference); setPref(res as Preference);
    toast.success("Preferences saved", { description: `You can change them until ${format(win.lastDay, "EEE d MMM")}.` });
  }

  const t = (id: string | null) => data.templates.find((x) => x.id === id);
  const summary = saved
    ? [t(saved.shift_p1)?.name, saved.dayoff_p1 != null ? `${WEEKDAY_NAMES[saved.dayoff_p1]} off` : null].filter(Boolean).join(" · ") || "Submitted"
    : null;
  const chip = saved ? { text: "Submitted", tone: "bg-ok/15 text-ok" }
    : win.state === "open" ? { text: `Not submitted · closes ${format(win.lastDay, "EEE d MMM")}`, tone: "bg-warn/15 text-warn" }
    : win.state === "soon" ? { text: `Opens ${format(win.opens, "EEE d MMM")}`, tone: "bg-surface-3 text-text-2" }
    : { text: "Closed", tone: "bg-surface-3 text-text-2" };

  return (
    <section className="mt-4 overflow-hidden rounded-2xl border border-line bg-surface">
      <button onClick={toggle} aria-expanded={open} className="press flex w-full flex-wrap items-center gap-x-3 gap-y-1 px-4 py-3 text-left hover:bg-surface-2/50">
        <span className="text-[13.5px] font-semibold">Your preferences</span>
        <span className="text-[12.5px] text-text-3">{format(parseISO(week), "d MMM")} – {format(addDays(parseISO(week), 6), "d MMM")}</span>
        <span className={cn("rounded-md px-1.5 py-0.5 text-[11px] font-medium", chip.tone)}>{chip.text}</span>
        {!open && summary && <span className="truncate text-[12px] text-text-2">{summary}</span>}
        <ChevronRight size={15} className={cn("ml-auto text-text-3 transition-transform", open && "rotate-90")} />
      </button>
      {open && (
        <div className="border-t border-line px-4 pb-4 pt-3">
          {!pref ? <Skeleton className="h-40" /> : (
            <>
              {locked && (
                <p className="mb-3 flex items-center gap-2 rounded-xl bg-surface-2 px-3 py-2 text-[12.5px] text-text-2">
                  <Lock size={13} /> {win.state === "soon" ? `You can submit from ${format(win.opens, "EEEE d MMM")}.` : "Submissions for this week are closed. Ask your team lead if something changed."}
                </p>
              )}
              <PrefForm pref={pref} onChange={setPref} templates={allowedTemplates(me, data)} settings={settings} disabled={locked}
                allowedDays={allowedDayoffs(me.team_id, data.teamRules)} fixedDay={fixedDay} fixedWeekday={data.fixedOff?.weekday ?? 0} />
              <div className="mt-4 flex flex-wrap items-center gap-3 border-t border-line pt-3">
                <Button variant="primary" size="sm" loading={saving} disabled={locked || !dirty} onClick={save}>
                  {saved ? "Update preferences" : "Submit preferences"}
                </Button>
                {saved && !dirty && <span className="flex items-center gap-1.5 text-[12px] text-ok"><Check size={14} /> Submitted</span>}
                {dirty && !locked && <span className="text-[12px] text-text-3">Unsaved changes</span>}
                <Link href="/preferences" className="ml-auto text-[12px] text-text-3 hover:text-text">Other weeks and your owed points</Link>
              </div>
            </>
          )}
        </div>
      )}
    </section>
  );
}
