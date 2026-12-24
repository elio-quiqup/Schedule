"use client";
// Tasks: quick assign. The manager ticks templates on the left and people on the right, picks how to
// share them out, and assigns the lot in one go. Built for the morning routine: the team is remembered,
// the footer always says what will be created, and the sheet stays open for a second batch.
//
//  QuickAssign({ open, onOpenChange, date, team })
//    date: the day the tasks are for (yyyy-mm-dd). team: "all" or a team id; a team id wins over the
//    remembered one. Calls task_assign; the preview count comes from planAssign, which mirrors it.
import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { format, parseISO } from "date-fns";
import { toast } from "sonner";
import { AlertTriangle, CalendarDays, Check, Repeat, Search } from "lucide-react";
import { useApp } from "../app-context";
import { Button, Segmented, Sheet, Skeleton } from "../ui";
import { Select } from "../pickers";
import { Avatar, PriorityFlag, templateTimes } from "./task-bits";
import { cn } from "@/lib/cn";
import { todayIn } from "@/lib/attendance";
import { useWorkspaceData } from "@/lib/use-workspace-data";
import { taskRpc, useTaskPeople, useTaskSkills, useTaskTemplates, useTasks } from "@/lib/tasks-data";
import { fmtDuration, planAssign, planTeamWide, rankAgents, type TaskTemplate } from "@/lib/tasks";

type Mode = "each" | "spread" | "open";
const TEAM_KEY = "tasks-assign-team";
const MODE_KEY = "tasks-assign-mode";
const NO_TEAM = "#8a8a8a";
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

export function QuickAssign({
  open, onOpenChange, date, team,
}: { open: boolean; onOpenChange: (v: boolean) => void; date: string; team: string }) {
  const { workspace } = useApp();
  const ws = workspace.id;
  const { data: wsData, error: wsError, reload: reloadWs } = useWorkspaceData(ws);
  const templatesQ = useTaskTemplates(ws);
  const peopleQ = useTaskPeople(ws, date);
  const tasksQ = useTasks(ws, date);
  const skillsQ = useTaskSkills(ws);

  const [teamSel, setTeamSel] = useState(team);
  const [mode, setMode] = useState<Mode>("each");
  const [q, setQ] = useState("");
  const [pq, setPq] = useState("");
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [who, setWho] = useState<Set<string>>(new Set());
  const [others, setOthers] = useState(false);
  const [saving, setSaving] = useState(false);
  const [result, setResult] = useState<{ created: number; skipped: number; mode: Mode } | null>(null);

  // Each time the sheet opens: start clean, on the page's team or else the team used last time.
  // Only on opening: a live refresh that changes the page's team filter must not wipe the ticks.
  useEffect(() => {
    if (!open) return;
    const savedMode = localStorage.getItem(MODE_KEY);
    setTeamSel(team !== "all" ? team : localStorage.getItem(TEAM_KEY) || "all");
    setMode(savedMode === "spread" ? "spread" : "each");
    setQ(""); setPq(""); setPicked(new Set()); setWho(new Set()); setOthers(false); setResult(null);
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps

  const teams = useMemo(() => (wsData?.teams ?? []).filter((t) => !t.archived), [wsData]);
  const teamById = useMemo(() => new Map(teams.map((t) => [t.id, t])), [teams]);
  // A remembered team that was archived since falls back to every team.
  const activeTeam = teamSel !== "all" && wsData && !teamById.has(teamSel) ? "all" : teamSel;

  const templates = useMemo(
    () => (templatesQ.data ?? []).filter((t) => !t.archived && (!wsData || teamById.has(t.team_id))),
    [templatesQ.data, wsData, teamById],
  );
  const needle = q.trim().toLowerCase();
  const shownTemplates = templates.filter((t) => (activeTeam === "all" || t.team_id === activeTeam) && (!needle || t.title.toLowerCase().includes(needle)));
  const pickedList = useMemo(() => templates.filter((t) => picked.has(t.id)), [templates, picked]);

  const skills = useMemo(() => new Map((skillsQ.data ?? []).map((s) => [s.id, s])), [skillsQ.data]);
  // The skills the ticked tasks need between them. Archived skills are not counted: nobody can have one.
  const needed = useMemo(() => {
    const ids = new Set(pickedList.flatMap((t) => t.skill_ids));
    return [...ids].filter((id) => !skillsQ.data || (skills.has(id) && !skills.get(id)!.archived));
  }, [pickedList, skills, skillsQ.data]);

  // Everyone active in the workspace, with what the database knows about their day. Someone it has no
  // row for is still listed, with their shift unknown.
  const people = useMemo(() => {
    const base = (wsData?.people ?? []).filter((p) => p.active && p.workspace_id === ws);
    const byId = new Map(base.map((p) => [p.id, p]));
    const info = new Map((peopleQ.data ?? []).map((p) => [p.person_id, p]));
    const ranked = rankAgents(needed, base.map((p) => {
      const i = info.get(p.id);
      return { person_id: p.id, name: p.display_name, working: i?.working ?? null, open_tasks: i?.open_tasks ?? 0, skill_ids: i?.skill_ids ?? [] };
    }));
    // rankAgents order, with people who are off that day moved to the end.
    return [...ranked.filter((r) => r.working !== false), ...ranked.filter((r) => r.working === false)].map((r) => ({
      ...r, person: byId.get(r.person_id)!,
      missing: needed.filter((s) => !(info.get(r.person_id)?.skill_ids ?? []).includes(s)),
    }));
  }, [wsData, ws, peopleQ.data, needed]);

  const pNeedle = pq.trim().toLowerCase();
  const inTeam = (teamId: string | null) => activeTeam === "all" || teamId === activeTeam;
  const shownPeople = people
    .filter((p) => inTeam(p.person.team_id) || others || who.has(p.person_id))
    .filter((p) => !pNeedle || p.person.display_name.toLowerCase().includes(pNeedle) || p.person.full_name.toLowerCase().includes(pNeedle));
  const otherCount = people.filter((p) => !inTeam(p.person.team_id) && !who.has(p.person_id)).length;
  const whoList = people.filter((p) => who.has(p.person_id));
  const suggestedShown = shownPeople.filter((p) => p.suggested);

  const existing = tasksQ.data;
  const already = useMemo(() => {
    const m = new Map<string, number>();
    for (const t of existing ?? []) if (t.template_id) m.set(t.template_id, (m.get(t.template_id) ?? 0) + 1);
    return m;
  }, [existing]);
  // Whole-team tasks go to everyone on shift in their team, whoever is ticked.
  const whole = pickedList.filter((t) => t.team_wide), rest = pickedList.filter((t) => !t.team_wide);
  const plan = useMemo(() => planAssign(
    mode, pickedList.filter((t) => !t.team_wide).map((t) => ({ id: t.id, team_id: t.team_id })),
    mode === "open" ? [] : whoList.map((p) => ({ id: p.person_id, name: p.person.display_name, load: p.load, team_id: p.person.team_id })),
    (existing ?? []).map((t) => ({ template_id: t.template_id, assignee_id: t.assignee_id })),
  ), [mode, pickedList, whoList, existing]);
  const teamPlan = planTeamWide(whole, people.map((p) => ({ id: p.person_id, team_id: p.person.team_id, working: p.working })), existing ?? []);
  const needPeople = rest.length > 0 && mode !== "open" && whoList.length === 0;
  const count = needPeople ? 0 : plan.pairs.length + teamPlan.pairs.length, skipped = plan.skipped + teamPlan.skipped;

  const today = todayIn(workspace.timezone);
  const isToday = date === today;
  const dayLabel = format(parseISO(date), "EEE d MMM");

  const pickTeam = (v: string) => {
    setTeamSel(v); localStorage.setItem(TEAM_KEY, v); setOthers(false); setResult(null);
    // Ticked tasks of a team that is no longer on screen would be assigned unseen: untick them.
    if (v !== "all") setPicked((old) => new Set(templates.filter((t) => old.has(t.id) && t.team_id === v).map((t) => t.id)));
  };
  const pickMode = (v: Mode) => { setMode(v); setResult(null); if (v !== "open") localStorage.setItem(MODE_KEY, v); };
  const toggle = (set: Set<string>, id: string) => { const n = new Set(set); if (n.has(id)) n.delete(id); else n.add(id); return n; };
  const tickTemplate = (id: string) => { setPicked((s) => toggle(s, id)); setResult(null); };
  const tickPerson = (id: string) => { setWho((s) => toggle(s, id)); setResult(null); };

  async function assign() {
    if (saving || count === 0) return;
    setSaving(true);
    const r = await taskRpc<{ created: number; skipped: number }>("task_assign", {
      p_ws: ws, p_date: date, p_templates: pickedList.map((t) => t.id),
      p_people: mode === "open" ? [] : whoList.map((p) => p.person_id), p_mode: mode,
    });
    setSaving(false);
    if (!r.ok) { toast.error("Couldn't assign the tasks", { description: r.error }); return; }
    // Keep the people and the mode ticked: the next batch usually goes to the same group.
    setResult({ created: Number(r.data?.created) || 0, skipped: Number(r.data?.skipped) || 0, mode: rest.length ? mode : "each" });
    setPicked(new Set());
  }

  const templateLine = (t: TaskTemplate) => {
    const n = already.get(t.id) ?? 0;
    return [
      t.team_wide ? "Everyone on shift" : null,
      templateTimes(t),
      t.est_minutes ? fmtDuration(t.est_minutes * 60) : null,
      t.checklist.length ? plural(t.checklist.length, "step") : null,
      ...t.skill_ids.map((id) => skills.get(id)).filter((s) => s && !s.archived).map((s) => s!.name),
      n ? `Already on ${dayLabel}: ${n}` : null,
    ].filter(Boolean).join(" · ");
  };
  const groups = (activeTeam === "all" ? teams : teams.filter((t) => t.id === activeTeam))
    .map((t) => ({ team: t, items: shownTemplates.filter((x) => x.team_id === t.id) }))
    .filter((g) => g.items.length > 0);

  const search = (value: string, set: (v: string) => void, label: string) => (
    <div className="relative mt-2">
      <Search size={14} className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-text-3" />
      <input value={value} onChange={(e) => set(e.target.value)} placeholder={`${label}…`} aria-label={label}
        className="h-8 w-full rounded-lg border border-line bg-surface-2 pl-8 pr-2 text-[13px] outline-none placeholder:text-text-3 focus:border-accent/60" />
    </div>
  );
  const retry = (text: string, again: () => void) => (
    <div className="rounded-xl border border-line p-6 text-center text-[13px]">
      <p className="text-bad">{text}</p>
      <Button size="sm" className="mt-3" onClick={again}>Try again</Button>
    </div>
  );

  // "Share out evenly" picks the person, so say who gets what before anything is created.
  const spreadLine = mode === "spread"
    ? plan.pairs.map((x) => `${templates.find((t) => t.id === x.template_id)?.title ?? "Task"} → ${
        people.find((p) => p.person_id === x.assignee_id)?.person.display_name ?? "?"}`).join(" · ")
    : "";

  const preview = result ? (
    <p className="flex items-center gap-1.5 text-[13px] font-medium text-ok">
      <Check size={14} className="shrink-0" />
      <span className="min-w-0">
        {result.created === 0 ? "Nothing new was created: these were already assigned."
          : `${plural(result.created, "task")} ${result.mode === "open" ? "left open" : "assigned"}${result.skipped ? ` · ${result.skipped} already assigned, skipped` : ""}.`}
        <span className="font-normal text-text-3"> Tick more to assign another batch, or close.</span>
      </span>
    </p>
  ) : pickedList.length === 0 ? (
    <p className="text-[13px] text-text-3">Tick the tasks to assign.</p>
  ) : needPeople ? (
    <p className="text-[13px] text-text-3">{plural(pickedList.length, "task")} ticked. Now tick who gets {rest.length === 1 ? (whole.length ? "the one that isn't for the whole team" : "it") : "them"}.</p>
  ) : (
    <div>
      <p className="text-[13px] font-medium">
        {count === 0 ? "Nothing to create" : `Creates ${plural(count, "task")}`}
        {skipped > 0 && <span className="font-normal text-text-2"> · {skipped} already assigned, skipped</span>}
      </p>
      {whole.length > 0 && <p className="text-[12px] text-text-3">{whole.map((t) => t.title).join(", ")}: {teamPlan.pairs.length ? `one part for everyone on shift in the team (${teamPlan.pairs.length})` : "everyone on shift already has their part"}</p>}
      {rest.length > 0 && <p className="text-[12px] text-text-3">
        {mode === "open" ? "Nobody owns them yet. People in each task's team can take one."
          : mode === "each" ? `${plural(rest.length, "task")} for each of ${plural(whoList.length, "person", "people")}`
          : `${plural(rest.length, "task")} shared between ${plural(whoList.length, "person", "people")}: same team first, lightest load first`}
      </p>}
      {mode === "spread" && plan.pairs.length > 0 && (
        <p className="mt-0.5 truncate text-[12px] text-text-2" title={spreadLine}>{spreadLine}</p>
      )}
    </div>
  );

  return (
    <Sheet open={open} onOpenChange={onOpenChange} width={880} title="Assign tasks"
      subtitle={`Tasks for ${dayLabel}${isToday ? " · today" : ""}`}
      footer={<>
        <div className="min-w-0 flex-1" role="status" aria-live="polite">{preview}</div>
        <Button variant="ghost" disabled={saving} onClick={() => onOpenChange(false)}>{result ? "Done" : "Close"}</Button>
        <Button variant="primary" loading={saving} disabled={count === 0} onClick={assign}>
          {mode === "open" && !whole.length ? `Create ${plural(count, "open task")}` : `Assign ${plural(count, "task")}`}{!isToday && ` for ${dayLabel}`}
        </Button>
      </>}>
      {wsError && !wsData ? retry(`Couldn't load the workspace: ${wsError}`, reloadWs) : (
        <div onKeyDown={(e) => { if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) { e.preventDefault(); assign(); } }}>
          {!isToday && (
            <p className="mb-3 flex items-center gap-2 rounded-xl bg-warn/10 px-3 py-2 text-[13px] text-warn">
              <CalendarDays size={14} className="shrink-0" />
              <span>These tasks are for {format(parseISO(date), "EEEE d MMMM")}, {date < today ? "a day that has already passed" : "not today"}.</span>
            </p>
          )}
          <div className="flex flex-wrap items-center gap-2">
            <Select size="sm" ariaLabel="Team" className="w-44" value={activeTeam} onChange={pickTeam}
              options={[{ value: "all", label: "All teams" }, ...teams.map((t) => ({ value: t.id, label: t.name, color: t.color }))]} />
            <div className="ml-auto">
              <Segmented size="sm" value={mode} onChange={pickMode} options={[
                { value: "each", label: "Everyone gets each" },
                { value: "spread", label: "Share out evenly" },
                { value: "open", label: "Leave open" },
              ]} />
            </div>
          </div>

          <div className="mt-3 grid items-start gap-5 *:min-w-0 min-[760px]:grid-cols-2">
            {/* ── Tasks ── */}
            <section className="min-w-0" aria-label="Tasks to assign">
              <div className="sticky top-0 z-10 bg-surface pb-2">
                <div className="flex h-8 items-center gap-2">
                  <h3 className="text-[13px] font-semibold">Tasks</h3>
                  <span className="text-[12px] tabular-nums text-text-3">{pickedList.length} ticked</span>
                  <span className="ml-auto flex items-center gap-1">
                    {pickedList.length > 0 && <Button size="sm" variant="ghost" onClick={() => { setPicked(new Set()); setResult(null); }}>Clear</Button>}
                    <Button size="sm" disabled={shownTemplates.length === 0}
                      onClick={() => { setPicked((s) => new Set([...s, ...shownTemplates.map((t) => t.id)])); setResult(null); }}>Select all</Button>
                  </span>
                </div>
                {search(q, setQ, "Find a task")}
              </div>
              {templatesQ.error && !templatesQ.data ? retry(`Couldn't load the templates: ${templatesQ.error}`, templatesQ.reload)
                : !templatesQ.data || !wsData ? <div className="grid gap-2">{Array.from({ length: 6 }).map((_, i) => <Skeleton key={i} className="h-12 rounded-xl" />)}</div>
                : templates.length === 0 ? (
                  <div className="rounded-xl border border-dashed border-line-strong px-5 py-8 text-center">
                    <p className="text-[13px] font-medium">No templates yet</p>
                    <p className="mt-1 text-[13px] text-text-3">Add the team&apos;s usual tasks once, then assign them here every morning.</p>
                    <Link href="/tasks?tab=templates" onClick={() => onOpenChange(false)}
                      className="press mt-3 inline-flex h-8 items-center rounded-xl border border-line bg-surface-2 px-3 text-[12px] font-medium hover:border-line-strong hover:bg-surface-3">Go to Templates</Link>
                  </div>
                ) : groups.length === 0 ? (
                  <p className="rounded-xl border border-dashed border-line p-6 text-center text-[13px] text-text-3">
                    {needle ? "No task matches that search." : "This team has no templates yet. Pick another team, or add some in Templates."}
                  </p>
                ) : (
                  <div className="grid grid-cols-1 gap-3">
                    {groups.map((g) => (
                      <div key={g.team.id}>
                        {activeTeam === "all" && (
                          <div className="mb-1.5 flex items-center gap-1.5 text-[12px] font-medium text-text-2">
                            <span className="size-2 rounded-full" style={{ background: g.team.color }} />{g.team.name}
                          </div>
                        )}
                        <div className="overflow-hidden rounded-xl border border-line">
                          {g.items.map((t) => {
                            const on = picked.has(t.id);
                            const line = templateLine(t);
                            return (
                              <label key={t.id} className={cn("flex cursor-pointer items-start gap-3 border-b border-line px-3 py-2.5 last:border-b-0", on ? "bg-accent/10" : "hover:bg-surface-2")}>
                                <input type="checkbox" checked={on} onChange={() => tickTemplate(t.id)} className="mt-0.5 size-4 shrink-0 accent-[var(--accent)]" />
                                <span className="min-w-0 flex-1">
                                  <span className="flex items-center gap-2">
                                    <span className="truncate text-[13px] font-medium">{t.title}</span>
                                    <PriorityFlag priority={t.priority} />
                                    {t.repeat_weekdays.length > 0 && <span title="Also repeats by itself"><Repeat size={12} className="shrink-0 text-text-3" aria-label="Also repeats by itself" /></span>}
                                  </span>
                                  {line && <span className="mt-0.5 block truncate text-[12px] text-text-3">{line}</span>}
                                </span>
                              </label>
                            );
                          })}
                        </div>
                      </div>
                    ))}
                  </div>
                )}
            </section>

            {/* ── People ── */}
            <fieldset disabled={mode === "open"} className="min-w-0" aria-label="Who gets them">
              <div className="sticky top-0 z-10 bg-surface pb-2">
                <div className={cn("flex min-h-8 flex-wrap items-center gap-x-2 gap-y-1", mode === "open" && "opacity-50")}>
                  <h3 className="text-[13px] font-semibold">People</h3>
                  <span className="text-[12px] tabular-nums text-text-3">{whoList.length} ticked</span>
                  <span className="ml-auto flex items-center gap-1">
                    {whoList.length > 0 && <Button size="sm" variant="ghost" onClick={() => { setWho(new Set()); setResult(null); }}>Clear</Button>}
                    <Button size="sm" disabled={suggestedShown.length === 0}
                      title={needed.length ? "People who have the skills these tasks need and are not off" : "People who are not off that day"}
                      onClick={() => { setWho(new Set(suggestedShown.map((p) => p.person_id))); setResult(null); }}>Select suggested</Button>
                    <Button size="sm" disabled={shownPeople.length === 0}
                      onClick={() => { setWho((s) => new Set([...s, ...shownPeople.map((p) => p.person_id)])); setResult(null); }}>Select all</Button>
                  </span>
                </div>
                {mode === "open"
                  ? <p className="mt-2 flex min-h-8 items-center rounded-lg bg-surface-2 px-2.5 py-1.5 text-[12px] text-text-2">Open tasks have no owner, so there is nobody to pick. The team takes them from My tasks.</p>
                  : search(pq, setPq, "Find a person")}
              </div>
              <div className={cn(mode === "open" && "opacity-50")}>
                {needed.length > 0 && (
                  <p className="mb-2 flex flex-wrap items-center gap-x-2 gap-y-1 text-[12px] text-text-3">
                    Needs
                    {needed.map((id) => (
                      <span key={id} className="flex items-center gap-1 text-text-2">
                        <span className="size-2 rounded-full" style={{ background: skills.get(id)?.color ?? NO_TEAM }} />{skills.get(id)?.name ?? "A skill"}
                      </span>
                    ))}
                  </p>
                )}
                {peopleQ.error && !peopleQ.data && (
                  <p className="mb-2 flex items-center gap-2 rounded-lg bg-warn/10 px-2.5 py-1.5 text-[12px] text-warn">
                    <AlertTriangle size={13} className="shrink-0" />
                    <span className="min-w-0 flex-1">Couldn&apos;t load shifts, loads and skills, so nobody is suggested.</span>
                    <button type="button" onClick={peopleQ.reload} className="press shrink-0 font-medium underline">Try again</button>
                  </p>
                )}
                {!wsData || (!peopleQ.data && !peopleQ.error) ? <div className="grid gap-2">{Array.from({ length: 6 }).map((_, i) => <Skeleton key={i} className="h-12 rounded-xl" />)}</div>
                  : people.length === 0 ? (
                    <p className="rounded-xl border border-dashed border-line p-6 text-center text-[13px] text-text-3">Nobody is active in this workspace yet. Add people on the People page.</p>
                  ) : shownPeople.length === 0 ? (
                    <p className="rounded-xl border border-dashed border-line p-6 text-center text-[13px] text-text-3">
                      {pNeedle ? "Nobody matches that search." : "Nobody is in this team yet."}
                    </p>
                  ) : (
                    <div className="overflow-hidden rounded-xl border border-line">
                      {shownPeople.map((p) => {
                        const on = who.has(p.person_id);
                        const t = p.person.team_id ? teamById.get(p.person.team_id) : undefined;
                        return (
                          <label key={p.person_id} className={cn("flex items-center gap-3 border-b border-line px-3 py-2 last:border-b-0",
                            mode !== "open" && "cursor-pointer", on ? "bg-accent/10" : mode !== "open" && "hover:bg-surface-2")}>
                            <input type="checkbox" checked={on} onChange={() => tickPerson(p.person_id)} className="size-4 shrink-0 accent-[var(--accent)]" />
                            <Avatar person={p.person} size="sm" />
                            <span className={cn("min-w-0 flex-1", p.working === false && "opacity-60")}>
                              <span className="block truncate text-[13px] font-medium">{p.person.display_name}</span>
                              <span className="block truncate text-[12px] text-text-3">
                                {activeTeam === "all" || !inTeam(p.person.team_id) ? `${t?.name ?? "No team"} · ` : ""}
                                {peopleQ.data ? (p.load ? plural(p.load, "open task") : "No open tasks") : "Load unknown"}
                                {p.missing.length > 0 && ` · Missing ${p.missing.map((id) => skills.get(id)?.name ?? "a skill").join(", ")}`}
                              </span>
                            </span>
                            {needed.length > 0 && p.suggested && <span className="shrink-0 whitespace-nowrap rounded-md bg-accent/15 px-1.5 py-0.5 text-[11px] font-medium text-accent">Suggested</span>}
                            {p.working === true && <span className="shrink-0 whitespace-nowrap text-[12px] text-ok">On shift</span>}
                            {p.working === false && <span className="shrink-0 whitespace-nowrap text-[12px] text-text-3">{isToday ? "Off today" : "Off that day"}</span>}
                          </label>
                        );
                      })}
                    </div>
                  )}
                {activeTeam !== "all" && !pNeedle && (otherCount > 0 || others) && (
                  <button type="button" onClick={() => setOthers((v) => !v)} className="press mt-2 text-[12px] font-medium text-accent">
                    {others ? "Show this team only" : `Show people from other teams (${otherCount})`}
                  </button>
                )}
              </div>
            </fieldset>
          </div>
        </div>
      )}
    </Sheet>
  );
}
