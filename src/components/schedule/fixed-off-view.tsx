"use client";
import { useCallback, useEffect, useMemo, useState } from "react";
import { addDays, addMonths, format, parseISO } from "date-fns";
import { toast } from "sonner";
import { AlertTriangle, Check, ChevronLeft, ChevronRight, CalendarCheck2, Lock, Users, X, CalendarPlus } from "lucide-react";
import { useApp } from "@/components/app-context";
import { Button, Card, Empty, Modal, Skeleton } from "@/components/ui";
import { Select } from "@/components/pickers";
import { supabase } from "@/lib/supabase/client";
import { useWorkspaceData } from "@/lib/use-workspace-data";
import { can, type Person } from "@/lib/types";
import { cn } from "@/lib/cn";
import { WEEKDAY_NAMES } from "@/lib/preferences";
import {
  DEFAULT_FIXED_OFF, ORDINAL, capFor, currentFixedOffMonth, fixedOffWindow, monthDates, monthOf, monthPosition,
  planAssignRest, submissionOverview, weekStartOf, type FixedDayOff,
} from "@/lib/fixed-off";
import { ScheduleTabs } from "./tabs";

const day = (d: string) => format(parseISO(d), "EEE d MMM");
const weekRange = (d: string) => { const ws = parseISO(weekStartOf(d)); return `${format(ws, "d MMM")} – ${format(addDays(ws, 6), "d MMM")}`; };

export function FixedOffView() {
  const { me, workspace } = useApp();
  const { data } = useWorkspaceData(workspace.id);
  const planner = can(me, "schedule.edit");
  const settings = data?.fixedOff ?? DEFAULT_FIXED_OFF(workspace.id);
  const [month, setMonth] = useState(() => currentFixedOffMonth(settings));
  useEffect(() => { if (data?.fixedOff) setMonth(currentFixedOffMonth(data.fixedOff)); }, [data?.fixedOff]);
  const win = fixedOffWindow(month, settings);

  return (
    <div className="flex min-h-full flex-col px-6 pb-10 pt-5">
      <div className="flex flex-wrap items-center gap-3">
        <h1 className="text-[24px] font-semibold tracking-tight">Schedule</h1>
        <ScheduleTabs current="fixed" />
        <div className="ml-auto flex items-center gap-1.5">
          <Button size="sm" variant="secondary" aria-label="Previous month" onClick={() => setMonth(monthOf(addMonths(parseISO(month), -1)))}><ChevronLeft size={15} /></Button>
          <span className="min-w-28 text-center text-[14px] font-medium">{format(parseISO(month), "MMMM yyyy")}</span>
          <Button size="sm" variant="secondary" aria-label="Next month" onClick={() => setMonth(monthOf(addMonths(parseISO(month), 1)))}><ChevronRight size={15} /></Button>
        </div>
      </div>
      <p className="mt-3 max-w-3xl text-[13px] text-text-2">
        Everyone gets {settings.days_per_month === 1 ? "one extra day" : `${settings.days_per_month} extra days`} off a month, always on a {WEEKDAY_NAMES[settings.weekday]}.
        Your regular day off is still chosen each week in Preferences.{" "}
        <WindowText state={win.state} opens={win.opens} lastDay={win.lastDay} />
      </p>
      {!data ? (
        <div className="mt-5 grid gap-2">{Array.from({ length: 5 }).map((_, i) => <Skeleton key={i} className="h-16" />)}</div>
      ) : !settings.enabled ? (
        <div className="mt-5"><Empty title="Fixed days off are turned off">A manager can turn them on in Settings → Preferences.</Empty></div>
      ) : planner ? (
        <LeadView month={month} />
      ) : (
        <AgentView month={month} />
      )}
    </div>
  );
}

function WindowText({ state, opens, lastDay }: { state: "soon" | "open" | "closed"; opens: Date; lastDay: Date }) {
  if (state === "open") return <span className="font-medium text-ok">Open until the end of {format(lastDay, "EEE d MMM")}.</span>;
  if (state === "soon") return <span className="font-medium text-text">Opens {format(opens, "EEE d MMM")}.</span>;
  return <span className="font-medium text-text-3">Closed. Ask your team lead to change anything.</span>;
}

// ───────────── Agent ─────────────
type Status = {
  month: string; enabled: boolean; weekday: number; days_per_month: number; no_repeat_months: number; team_id: string | null;
  cap: number; opens_at: string; closes_at: string; is_open: boolean;
  dates: { date: string; position: number; taken: number; cap: number; repeat_blocked: boolean; clash: boolean }[];
  mine: { id: string; date: string; source: "agent" | "lead" | "auto" }[];
};

function AgentView({ month }: { month: string }) {
  const { me, workspace } = useApp();
  const [st, setSt] = useState<Status | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const load = useCallback(async () => {
    const { data, error } = await supabase().rpc("fixed_off_status", { p_month: month });
    if (error) { toast.error("Couldn't load your fixed day off", { description: error.message }); return; }
    setSt(data as Status);
  }, [month]);
  useEffect(() => { setSt(null); load(); }, [load]);
  useEffect(() => {
    const sb = supabase();
    const ch = sb.channel(`fixed-off-agent-${workspace.id}`)
      .on("postgres_changes", { event: "*", schema: "public", table: "fixed_days_off" }, () => load())
      .subscribe();
    return () => { sb.removeChannel(ch); };
  }, [workspace.id, load]);

  if (!st) return <div className="mt-5 grid gap-2">{Array.from({ length: 5 }).map((_, i) => <Skeleton key={i} className="h-16" />)}</div>;
  if (!me.team_id) return <div className="mt-5"><Empty title="You're not in a team yet">Ask your team lead to add you to one.</Empty></div>;

  const mine = st.mine;
  const movable = mine.find((m) => m.source === "agent");
  const full = mine.length >= st.days_per_month;

  async function pick(date: string) {
    setBusy(date);
    const replace = full && movable ? movable.id : null;
    const { error } = await supabase().rpc("fixed_off_submit", { p_date: date, p_replace: replace });
    setBusy(null);
    if (error) { toast.error(error.message); load(); return; }
    toast.success(`${day(date)} is yours`, { description: replace ? "Your earlier pick was released." : undefined });
    load();
  }
  async function cancel(id: string) {
    setBusy(id);
    const { error } = await supabase().rpc("fixed_off_cancel", { p_id: id });
    setBusy(null);
    if (error) { toast.error(error.message); return; }
    toast.success("Released");
    load();
  }

  return (
    <div className="mt-5 grid max-w-3xl gap-3">
      {mine.length > 0 && (
        <div className="anim-rise flex flex-wrap items-center gap-2 rounded-2xl border border-ok/30 bg-ok/10 px-4 py-3 text-[13px]">
          <CalendarCheck2 size={16} className="text-ok" />
          <span>Your fixed day off: <b>{mine.map((m) => day(m.date)).join(", ")}</b></span>
          {mine.some((m) => m.source !== "agent") && <span className="text-text-2">· set by your team lead</span>}
        </div>
      )}
      {st.dates.map((d) => {
        const isMine = mine.find((m) => m.date === d.date);
        const fullDay = d.taken >= d.cap;
        const blocked = !isMine && (fullDay || d.repeat_blocked || d.clash);
        const reason = isMine ? null : fullDay ? "Full" : d.repeat_blocked ? "You had this week recently" : d.clash ? "Your preferred day off that week is the same day" : null;
        const canAct = st.is_open && !blocked && !isMine && (!full || !!movable);
        return (
          <div key={d.date} className={cn("flex items-center gap-4 rounded-2xl border bg-surface px-4 py-3",
            isMine ? "border-ok/40" : "border-line", blocked && "opacity-70")}>
            <div className="w-36">
              <div className="text-[14px] font-semibold">{day(d.date)}</div>
              <div className="text-[11px] text-text-3">{ORDINAL[d.position]} {WEEKDAY_NAMES[st.weekday]} · week {weekRange(d.date)}</div>
            </div>
            <Places taken={d.taken} cap={d.cap} />
            <div className="ml-auto flex items-center gap-2">
              {reason && <span className={cn("rounded-md px-1.5 py-0.5 text-[11px] font-medium", fullDay ? "bg-bad/12 text-bad" : "bg-warn/12 text-warn")}>{reason}</span>}
              {isMine ? (
                <>
                  <span className="flex items-center gap-1 text-[12px] font-medium text-ok"><Check size={13} /> Yours</span>
                  {isMine.source === "agent" && st.is_open
                    ? <Button size="sm" variant="ghost" loading={busy === isMine.id} onClick={() => cancel(isMine.id)}><X size={13} /> Release</Button>
                    : isMine.source !== "agent" && <Lock size={13} className="text-text-3" aria-label="Set by your team lead" />}
                </>
              ) : (
                <Button size="sm" variant={canAct ? "primary" : "secondary"} disabled={!canAct} loading={busy === d.date} onClick={() => pick(d.date)}>
                  {full && movable ? "Move here" : "Take this day"}
                </Button>
              )}
            </div>
          </div>
        );
      })}
      {st.is_open && st.dates.every((d) => d.taken >= d.cap) && !mine.length && (
        <p className="rounded-xl bg-warn/10 px-3 py-2 text-[12px] text-warn">Every week is full. Your team lead will place you.</p>
      )}
      <p className="text-[11px] text-text-3">
        Up to {st.cap} people in your team can take the same day. First come, first served
        {st.no_repeat_months > 0 ? `, but you can't take the same week of the month as in the last ${st.no_repeat_months === 1 ? "month" : `${st.no_repeat_months} months`}` : ""}.
        You can change or release your pick while submissions are open.
      </p>
    </div>
  );
}

function Places({ taken, cap }: { taken: number; cap: number }) {
  return (
    <div className="flex items-center gap-2" aria-label={`${taken} of ${cap} places taken`}>
      <div className="flex gap-1">
        {Array.from({ length: Math.max(cap, taken) }).map((_, i) => (
          <span key={i} className={cn("h-2 w-5 rounded-full", i < taken ? (i >= cap ? "bg-bad" : "bg-accent") : "bg-surface-3")} />
        ))}
      </div>
      <span className={cn("text-[12px] tabular-nums", taken >= cap ? "text-bad" : "text-text-2")}>{taken}/{cap}</span>
    </div>
  );
}

// ───────────── Lead ─────────────
function LeadView({ month }: { month: string }) {
  const { workspace } = useApp();
  const { data } = useWorkspaceData(workspace.id);
  const settings = data?.fixedOff ?? DEFAULT_FIXED_OFF(workspace.id);
  const [rows, setRows] = useState<FixedDayOff[] | null>(null);
  const [prefs, setPrefs] = useState<{ person_id: string; week_start: string; dayoff_p1: number | null; dayoff_p2: number | null }[]>([]);
  const [team, setTeam] = useState<string>("all");
  const [plan, setPlan] = useState<{ teamName: string; items: ReturnType<typeof planAssignRest<Person>> } | null>(null);
  const [saving, setSaving] = useState(false);
  const dates = useMemo(() => monthDates(month, settings.weekday), [month, settings.weekday]);

  const load = useCallback(async () => {
    const sb = supabase();
    const from = monthOf(addMonths(parseISO(month), -Math.max(1, settings.no_repeat_months)));
    const weeks = dates.map(weekStartOf);
    const [r, p] = await Promise.all([
      sb.from("fixed_days_off").select("*").eq("workspace_id", workspace.id).gte("month", from).lte("month", month),
      weeks.length ? sb.from("preferences").select("person_id, week_start, dayoff_p1, dayoff_p2").in("week_start", weeks) : Promise.resolve({ data: [], error: null }),
    ]);
    if (r.error) { toast.error("Couldn't load fixed days off", { description: r.error.message }); return; }
    setRows((r.data ?? []) as FixedDayOff[]);
    setPrefs((p.data ?? []) as typeof prefs);
  }, [workspace.id, month, settings.no_repeat_months, dates]);
  useEffect(() => { setRows(null); load(); }, [load]);
  useEffect(() => {
    const sb = supabase();
    const ch = sb.channel(`fixed-off-lead-${workspace.id}`)
      .on("postgres_changes", { event: "*", schema: "public", table: "fixed_days_off", filter: `workspace_id=eq.${workspace.id}` }, () => load())
      .subscribe();
    return () => { sb.removeChannel(ch); };
  }, [workspace.id, load]);

  if (!data || !rows) return <div className="mt-5 grid gap-2">{Array.from({ length: 5 }).map((_, i) => <Skeleton key={i} className="h-16" />)}</div>;

  const people = data.people.filter((p) => p.active && p.workspace_id === workspace.id);
  const teams = data.teams.filter((t) => !t.archived && (team === "all" || t.id === team));
  const monthRows = rows.filter((r) => r.month === month);
  const overview = submissionOverview(people, monthRows, month, teams);
  const preferredOff = (personId: string, ws: string) => {
    const f = prefs.find((x) => x.person_id === personId && x.week_start === ws);
    return f ? [f.dayoff_p1, f.dayoff_p2] : [];
  };
  const dateOptions = dates.map((d) => ({ value: d, label: `${day(d)} · ${ORDINAL[monthPosition(d)]}` }));

  async function place(person: Person, date: string, replace?: string) {
    const { data: res, error } = await supabase().rpc("fixed_off_set", { p_person: person.id, p_date: date, p_replace: replace ?? null, p_source: "lead" });
    if (error) { toast.error(error.message); return; }
    const warnings = ((res as { warnings: string[] }).warnings ?? []);
    if (warnings.length) toast.warning(`${person.display_name}: ${day(date)}`, { description: warnings.join(" ") });
    else toast.success(`${person.display_name}: ${day(date)}`);
    load();
  }
  async function remove(row: FixedDayOff, person: Person) {
    const { error } = await supabase().rpc("fixed_off_cancel", { p_id: row.id });
    if (error) { toast.error(error.message); return; }
    toast.success(`Removed ${person.display_name}'s ${day(row.date)}`);
    load();
  }
  async function runPlan() {
    if (!plan) return;
    setSaving(true);
    let warned = 0;
    for (const it of plan.items) {
      const { data: res, error } = await supabase().rpc("fixed_off_set", { p_person: it.person.id, p_date: it.date, p_replace: null, p_source: "auto" });
      if (error) { toast.error(`${it.person.display_name}: ${error.message}`); continue; }
      if (((res as { warnings: string[] }).warnings ?? []).length) warned++;
    }
    setSaving(false);
    setPlan(null);
    toast.success(`Placed ${plan.items.length} ${plan.items.length === 1 ? "person" : "people"}`, { description: warned ? `${warned} with a warning (over the cap or a repeat week).` : undefined });
    load();
  }

  return (
    <div className="mt-5 grid gap-4">
      <div className="flex flex-wrap items-center gap-2">
        <Select
          size="sm" ariaLabel="Team" value={team} onChange={setTeam}
          options={[{ value: "all", label: "All teams" }, ...data.teams.filter((t) => !t.archived).map((t) => ({ value: t.id, label: t.name, color: t.color }))]}
          className="min-w-40"
        />
        <span className="text-[12px] text-text-3">
          {overview.reduce((n, g) => n + g.submitted.length, 0)} submitted · {overview.reduce((n, g) => n + g.missing.length, 0)} not yet
        </span>
      </div>
      {overview.length === 0 && <Empty title="No one in this team">Add people to the team in People.</Empty>}
      {overview.map((g) => {
        const cap = capFor(g.team.id, data.teamRules, settings);
        return (
          <Card
            key={g.team.id}
            title={g.team.name}
            description={`Up to ${cap} people off on the same ${WEEKDAY_NAMES[settings.weekday]}`}
            actions={g.missing.length > 0 && (
              <Button size="sm" onClick={() => setPlan({ teamName: g.team.name, items: planAssignRest({ missing: g.missing, month, rows, settings, rules: data.teamRules, preferredOff }) })}>
                <CalendarPlus size={14} /> Assign the rest
              </Button>
            )}
          >
            <div className="grid gap-4">
              <div className="grid gap-2 sm:grid-cols-5">
                {dates.map((d) => {
                  const who = monthRows.filter((r) => r.team_id === g.team.id && r.date === d);
                  return (
                    <div key={d} className="rounded-xl bg-surface-2 px-3 py-2">
                      <div className="text-[12px] font-medium">{day(d)}</div>
                      <div className="mb-1.5 text-[10.5px] text-text-3">{ORDINAL[monthPosition(d)]} · week {weekRange(d)}</div>
                      <Places taken={who.length} cap={cap} />
                    </div>
                  );
                })}
              </div>
              <div className="grid gap-4 lg:grid-cols-2">
                <div>
                  <div className="mb-1.5 flex items-center gap-1.5 text-[12px] font-medium text-text-2"><Check size={13} className="text-ok" /> Submitted · {g.submitted.length}</div>
                  <div className="overflow-hidden rounded-xl border border-line">
                    {g.submitted.length === 0 && <div className="px-3 py-3 text-[12px] text-text-3">No one yet.</div>}
                    {g.submitted.map(({ person, days }) => days.map((r) => (
                      <div key={r.id} className="flex items-center gap-2 border-b border-line px-3 py-1.5 text-[13px] last:border-b-0">
                        <span className="size-2 rounded-full" style={{ background: person.color }} />
                        <span className="min-w-0 flex-1 truncate">{person.display_name}</span>
                        <span className="text-[11px] text-text-3">{r.source === "agent" ? "chose" : r.source === "auto" ? "assigned" : "set by lead"}</span>
                        <Select size="sm" ariaLabel={`Move ${person.display_name}`} value={r.date} onChange={(d) => d !== r.date && place(person, d, r.id)} options={dateOptions} className="w-44" />
                        <Button size="sm" variant="ghost" aria-label={`Remove ${person.display_name}'s day`} onClick={() => remove(r, person)}><X size={13} /></Button>
                      </div>
                    )))}
                  </div>
                </div>
                <div>
                  <div className="mb-1.5 flex items-center gap-1.5 text-[12px] font-medium text-text-2"><Users size={13} className="text-warn" /> Not submitted · {g.missing.length}</div>
                  <div className="overflow-hidden rounded-xl border border-line">
                    {g.missing.length === 0 && <div className="px-3 py-3 text-[12px] text-text-3">Everyone has a day.</div>}
                    {g.missing.map((person) => (
                      <div key={person.id} className="flex items-center gap-2 border-b border-line px-3 py-1.5 text-[13px] last:border-b-0">
                        <span className="size-2 rounded-full" style={{ background: person.color }} />
                        <span className="min-w-0 flex-1 truncate">{person.display_name}</span>
                        <Select size="sm" ariaLabel={`Place ${person.display_name}`} value="" placeholder="Place on…" onChange={(d) => d && place(person, d)} options={dateOptions} className="w-44" />
                      </div>
                    ))}
                  </div>
                </div>
              </div>
            </div>
          </Card>
        );
      })}

      <Modal
        open={!!plan}
        onOpenChange={(o) => !o && setPlan(null)}
        title={`Assign the rest · ${plan?.teamName ?? ""}`}
        description="Each person goes to the week with the most room, avoiding a week they had last time and their preferred day off. You can move anyone afterwards."
        footer={<>
          <Button variant="ghost" onClick={() => setPlan(null)}>Cancel</Button>
          <Button variant="primary" loading={saving} disabled={!plan?.items.length} onClick={runPlan}><Check size={14} /> Place {plan?.items.length ?? 0}</Button>
        </>}
      >
        {plan && (
          <div className="max-h-72 overflow-y-auto rounded-xl border border-line">
            {plan.items.map((it) => (
              <div key={it.person.id} className="flex items-center gap-2 border-b border-line px-3 py-1.5 text-[13px] last:border-b-0">
                <span className="size-2 rounded-full" style={{ background: it.person.color }} />
                <span className="flex-1 truncate">{it.person.display_name}</span>
                <span className="tabular-nums">{day(it.date)}</span>
                {(it.overCap || it.repeat) && (
                  <span className="flex items-center gap-1 rounded-md bg-warn/12 px-1.5 py-0.5 text-[11px] text-warn">
                    <AlertTriangle size={11} /> {it.overCap ? "Over the cap" : "Repeat week"}
                  </span>
                )}
              </div>
            ))}
          </div>
        )}
      </Modal>
    </div>
  );
}
