"use client";
// Tasks: the Templates tab (managers).
//  - Templates, grouped by team: the tasks a team does again and again. Each can repeat on chosen
//    weekdays by itself, for named people or as an open task.
//  - Skills: what a task can need and a person can have. Quick assign suggests people who have them all.
//  - People's skills: who can do what.
// Every save goes through a database function (task_template_save, task_template_archive,
// task_skill_save, task_person_skills_set); the lists refresh by themselves afterwards.
import { useEffect, useMemo, useRef, useState } from "react";
import { format, parseISO } from "date-fns";
import { toast } from "sonner";
import { Archive, ArchiveRestore, ArrowDown, ArrowUp, CalendarDays, Check, Plus, Repeat, Search, Trash2, X } from "lucide-react";
import { useApp } from "../app-context";
import { Button, Card, ColorPicker, Empty, Field, Input, SWATCHES, Segmented, Sheet, Skeleton, Switch, Textarea } from "../ui";
import { DatePicker, Select } from "../pickers";
import { Avatar, PriorityFlag, TimeFields, templateTimes, timesBad } from "./task-bits";
import { alpha } from "../schedule/logic";
import { cn } from "@/lib/cn";
import { setCached } from "@/lib/cache";
import { supabase } from "@/lib/supabase/client";
import { todayIn } from "@/lib/attendance";
import { can, type Person, type Team } from "@/lib/types";
import { useWorkspaceData } from "@/lib/use-workspace-data";
import { taskRpc, useTaskPeople, useTaskSkills, useTaskTemplates } from "@/lib/tasks-data";
import { PRIORITY_LABEL, fmtDuration, type TaskPerson, type TaskPriority, type TaskSkill, type TaskTemplate } from "@/lib/tasks";

const GREY = "#8a8a8a";
const PRIORITIES: TaskPriority[] = ["low", "normal", "high", "urgent"];
// Shown Monday first; the database counts 0 = Sunday … 6 = Saturday.
const DAYS: { value: number; label: string }[] = [
  { value: 1, label: "Mon" }, { value: 2, label: "Tue" }, { value: 3, label: "Wed" }, { value: 4, label: "Thu" },
  { value: 5, label: "Fri" }, { value: 6, label: "Sat" }, { value: 0, label: "Sun" },
];
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const fmtDay = (d: string) => format(parseISO(d), "d MMM yyyy");

function daysText(weekdays: number[]): string {
  const on = DAYS.map((d) => weekdays.includes(d.value));
  const n = on.filter(Boolean).length;
  if (n === 7) return "every day";
  const first = on.indexOf(true), last = on.lastIndexOf(true);
  if (n >= 3 && last - first + 1 === n) return `${DAYS[first].label}–${DAYS[last].label}`;
  return DAYS.filter((_, i) => on[i]).map((d) => d.label).join(", ");
}
function namesText(names: string[]): string {
  if (names.length <= 1) return names[0] ?? "";
  if (names.length <= 3) return `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
  return `${names.slice(0, 2).join(", ")} and ${names.length - 2} others`;
}
/** "Repeats Mon–Fri for Ahmad and Farah", or null when the template does not repeat. */
function repeatSummary(weekdays: number[], names: string[], from: string | null, until: string | null, teamWide = false): string | null {
  if (!weekdays.length) return null;
  const who = teamWide ? "for everyone on shift" : names.length ? `for ${namesText(names)}` : "as an open task";
  const when = from && until ? `, from ${fmtDay(from)} to ${fmtDay(until)}` : from ? `, from ${fmtDay(from)}` : until ? `, until ${fmtDay(until)}` : "";
  return `Repeats ${daysText(weekdays)} ${who}${when}`;
}

type Draft = {
  id: string | null; archived: boolean; team_id: string; title: string; instructions: string; priority: TaskPriority;
  start_time: string; due_time: string; est: string; checklist: string[]; skill_ids: string[]; offline: boolean; team_wide: boolean;
  weekdays: number[]; who: "people" | "open"; person_ids: string[]; from: string; until: string;
};
const blank = (team_id: string): Draft => ({
  id: null, archived: false, team_id, title: "", instructions: "", priority: "normal", start_time: "", due_time: "", est: "", checklist: [],
  skill_ids: [], offline: true, team_wide: false, weekdays: [], who: "people", person_ids: [], from: "", until: "",
});
const draftOf = (t: TaskTemplate): Draft => ({
  id: t.id, archived: t.archived, team_id: t.team_id, title: t.title, instructions: t.instructions ?? "", priority: t.priority,
  start_time: t.start_time?.slice(0, 5) ?? "", due_time: t.due_time?.slice(0, 5) ?? "", est: t.est_minutes ? String(t.est_minutes) : "", checklist: [...t.checklist],
  skill_ids: [...t.skill_ids], offline: t.offline, team_wide: !!t.team_wide, weekdays: [...t.repeat_weekdays], who: t.repeat_weekdays.length && !t.repeat_person_ids.length ? "open" : "people",
  person_ids: [...t.repeat_person_ids], from: t.repeat_from ?? "", until: t.repeat_until ?? "",
});

function Retry({ text, again }: { text: string; again: () => void }) {
  return (
    <div className="rounded-xl border border-line p-6 text-center text-[13px]">
      <p className="text-bad">{text}</p>
      <Button size="sm" className="mt-3" onClick={again}>Try again</Button>
    </div>
  );
}
/** A labelled group of buttons. Field is a <label>, which would press the first button when clicked. */
function Group({ label, hint, children }: { label: string; hint?: React.ReactNode; children: React.ReactNode }) {
  return (
    <div role="group" aria-label={label} className="grid gap-1.5">
      <span className="text-[12px] font-medium text-text-2">{label}</span>
      {children}
      {hint && <span className="text-[11px] text-text-3">{hint}</span>}
    </div>
  );
}
function Chip({ on, color, disabled, onClick, children }: { on: boolean; color: string; disabled?: boolean; onClick: () => void; children: React.ReactNode }) {
  return (
    <button type="button" aria-pressed={on} disabled={disabled} onClick={onClick}
      className="press flex h-8 items-center gap-1.5 rounded-full px-3 text-[12px] disabled:opacity-50"
      style={on ? { background: alpha(color, 0.22), boxShadow: `inset 0 0 0 1px ${color}` } : { background: "var(--surface-2)", color: "var(--text-3)" }}>
      {on && <Check size={12} />}{children}
    </button>
  );
}

export function TemplatesView() {
  const { me, workspace } = useApp();
  const ws = workspace.id;
  const { data: wsData, error: wsError, reload: reloadWs } = useWorkspaceData(ws);
  const skillsQ = useTaskSkills(ws);

  const teams = useMemo(() => wsData?.teams ?? [], [wsData]);
  const people = useMemo(() => {
    const order = new Map(teams.map((t, i) => [t.id, i]));
    return (wsData?.people ?? []).filter((p) => p.active && p.workspace_id === ws)
      .sort((a, b) => (order.get(a.team_id ?? "") ?? 999) - (order.get(b.team_id ?? "") ?? 999) || a.display_name.localeCompare(b.display_name));
  }, [wsData, teams, ws]);

  if (!can(me, "tasks.manage")) return <div className="mt-5"><Empty title="Templates are for managers">Ask an admin for the &ldquo;Manage tasks&rdquo; permission to set them up.</Empty></div>;
  if (wsError && !wsData) return <div className="mt-5"><Retry text={`Couldn't load the workspace: ${wsError}`} again={reloadWs} /></div>;

  return (
    <div className="mt-5 grid gap-5">
      <TemplatesCard ws={ws} teams={teams} people={people} skills={skillsQ.data} ready={!!wsData} />
      <SkillsCard ws={ws} q={skillsQ} />
      <PeopleSkillsCard ws={ws} tz={workspace.timezone} teams={teams} people={people} skills={skillsQ.data} ready={!!wsData} />
    </div>
  );
}

// ───────────────── Templates ─────────────────
function TemplatesCard({ ws, teams, people, skills, ready }: { ws: string; teams: Team[]; people: Person[]; skills: TaskSkill[] | undefined; ready: boolean }) {
  const { data, error, reload } = useTaskTemplates(ws);
  const [edit, setEdit] = useState<Draft | null>(null);
  const [saving, setSaving] = useState(false);
  const [archiving, setArchiving] = useState<string | null>(null);
  const [showArchived, setShowArchived] = useState(false);

  const liveTeams = teams.filter((t) => !t.archived);
  const peopleById = useMemo(() => new Map(people.map((p) => [p.id, p])), [people]);
  const skillById = useMemo(() => new Map((skills ?? []).map((s) => [s.id, s])), [skills]);
  const all = data ?? [];
  const shown = all.filter((t) => showArchived || !t.archived);
  const groups = [
    ...teams.map((t) => ({ id: t.id, name: t.archived ? `${t.name} (archived team)` : t.name, color: t.color, live: !t.archived })),
    { id: "", name: "Team removed", color: GREY, live: false },
  ].map((g) => ({ ...g, items: shown.filter((t) => (teams.some((x) => x.id === t.team_id) ? t.team_id : "") === g.id) }))
    .filter((g) => g.items.length > 0 || (g.live && all.length > 0));

  const names = (ids: string[]) => ids.map((id) => peopleById.get(id)?.display_name).filter((n): n is string => !!n);
  const line = (t: TaskTemplate) => [
    t.team_wide ? "Everyone on the team" : null,
    templateTimes(t),
    t.est_minutes ? fmtDuration(t.est_minutes * 60) : null,
    t.checklist.length ? plural(t.checklist.length, "step") : null,
    ...t.skill_ids.map((id) => skillById.get(id)?.name),
  ].filter(Boolean).join(" · ");

  async function archive(t: { id: string; title: string; archived: boolean }) {
    if (archiving) return false;
    setArchiving(t.id);
    const r = await taskRpc("task_template_archive", { p_id: t.id, p_archived: !t.archived });
    setArchiving(null);
    if (!r.ok) { toast.error(t.archived ? "Couldn't restore the template" : "Couldn't archive the template", { description: r.error }); return false; }
    // An archived row leaves the list, so say where it went. A restored one is back in view.
    if (!t.archived) toast.success(`${t.title} archived`, { description: "It stops repeating. Tasks already created stay. Turn on Show archived to bring it back." });
    return true;
  }

  async function save() {
    if (!edit || saving) return;
    const title = edit.title.trim();
    if (!edit.team_id) { toast.error("Pick a team"); return; }
    if (!title) { toast.error("Give the template a name"); return; }
    const est = edit.est.trim() === "" ? null : Number(edit.est);
    if (est !== null && (!Number.isInteger(est) || est <= 0)) { toast.error("The estimate must be a whole number of minutes, more than 0"); return; }
    if (timesBad(edit.start_time, edit.due_time)) { toast.error("The deadline must be after the start time"); return; }
    const repeats = edit.weekdays.length > 0;
    if (repeats && edit.from && edit.until && edit.until < edit.from) { toast.error("The end date must be after the start date"); return; }
    setSaving(true);
    const r = await taskRpc<string>("task_template_save", {
      p_id: edit.id, p_team: edit.team_id, p_title: title, p_instructions: edit.instructions.trim() || null,
      p_priority: edit.priority, p_due_time: edit.due_time || null, p_est_minutes: est,
      p_checklist: edit.checklist.map((s) => s.trim()).filter(Boolean), p_skill_ids: edit.skill_ids,
      p_repeat_weekdays: [...edit.weekdays].sort((a, b) => a - b),
      // The database refuses people who are no longer active here, so they are dropped.
      p_repeat_person_ids: repeats && !edit.team_wide && edit.who === "people" ? edit.person_ids.filter((id) => peopleById.has(id)) : [],
      p_repeat_from: repeats ? edit.from || null : null, p_repeat_until: repeats ? edit.until || null : null,
      p_offline: edit.offline, p_start_time: edit.start_time || null, p_team_wide: edit.team_wide,
    });
    setSaving(false);
    if (!r.ok) { toast.error("Couldn't save the template", { description: r.error }); return; }
    setEdit(null);
  }

  const add = (teamId?: string) => setEdit(blank(teamId ?? liveTeams[0]?.id ?? ""));

  return (
    <Card title="Templates" description="The tasks your teams do again and again. Assign them by hand from Assign tasks, or let them repeat by themselves."
      actions={<>
        {all.some((t) => t.archived) && (
          <label className="flex items-center gap-2 text-[12px] text-text-3">Show archived <Switch checked={showArchived} onChange={setShowArchived} label="Show archived templates" /></label>
        )}
        <Button size="sm" variant="primary" disabled={!ready || liveTeams.length === 0} onClick={() => add()}><Plus size={14} /> New template</Button>
      </>}>
      {error && !data ? <Retry text={`Couldn't load the templates: ${error}`} again={reload} />
        : !data || !ready ? <div className="grid gap-2">{Array.from({ length: 4 }).map((_, i) => <Skeleton key={i} className="h-14 rounded-xl" />)}</div>
        : liveTeams.length === 0 && all.length === 0 ? <Empty title="Add a team first">Templates belong to a team. Add one in Settings, then come back.</Empty>
        : all.length === 0 ? (
          <Empty title="No templates yet">
            <p>Write each regular task once: what to do, the steps, when to start. Then assigning the day takes a few clicks.</p>
            <Button size="sm" variant="primary" className="mt-4" onClick={() => add()}><Plus size={14} /> New template</Button>
          </Empty>
        ) : (
          <div className="grid gap-4">
            {groups.map((g) => (
              <div key={g.id || "none"}>
                <div className="mb-1.5 flex h-7 items-center gap-1.5 text-[12px] font-medium text-text-2">
                  <span className="size-2 rounded-full" style={{ background: g.color }} />{g.name}
                  <span className="font-normal text-text-3">{g.items.length}</span>
                  {g.live && (
                    <button type="button" onClick={() => add(g.id)} className="press ml-auto flex items-center gap-1 rounded-lg px-1.5 py-1 text-[12px] font-medium text-accent hover:bg-surface-2">
                      <Plus size={13} /> Add
                    </button>
                  )}
                </div>
                {g.items.length === 0 ? (
                  <p className="rounded-xl border border-dashed border-line px-4 py-3 text-[13px] text-text-3">
                    {all.some((t) => t.team_id === g.id) ? "Every template of this team is archived." : "No templates for this team yet."}
                  </p>
                ) : (
                  <div className="divide-y divide-line rounded-xl border border-line">
                    {g.items.map((t) => {
                      const sub = line(t);
                      const repeat = repeatSummary(t.repeat_weekdays, names(t.repeat_person_ids), t.repeat_from, t.repeat_until, t.team_wide);
                      return (
                        <div key={t.id} className={cn("flex items-center gap-1 pr-2", t.archived && "opacity-50")}>
                          <button type="button" onClick={() => setEdit(draftOf(t))} className="min-w-0 flex-1 px-3 py-2.5 text-left hover:bg-surface-2/50">
                            <span className="flex items-center gap-2">
                              <span className="truncate text-[13px] font-medium">{t.title}</span>
                              <PriorityFlag priority={t.priority} />
                              {t.archived && <span className="shrink-0 text-[11px] text-text-3">Archived</span>}
                            </span>
                            {(sub || repeat) && (
                              <span className="mt-0.5 flex min-w-0 flex-wrap items-center gap-x-3 gap-y-0.5 text-[12px] text-text-3">
                                {sub && <span className="truncate">{sub}</span>}
                                {repeat && <span className="flex min-w-0 items-center gap-1 text-text-2"><Repeat size={11} className="shrink-0" /><span className="truncate">{repeat}</span></span>}
                              </span>
                            )}
                          </button>
                          <button type="button" aria-label={t.archived ? `Restore ${t.title}` : `Archive ${t.title}`} title={t.archived ? "Restore" : "Archive"}
                            disabled={archiving === t.id} onClick={() => archive(t)}
                            className="press grid size-8 shrink-0 place-items-center rounded-lg text-text-3 hover:bg-surface-2 hover:text-text disabled:opacity-50">
                            {t.archived ? <ArchiveRestore size={14} /> : <Archive size={14} />}
                          </button>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            ))}
          </div>
        )}

      <Sheet open={!!edit} onOpenChange={(o) => !o && !saving && setEdit(null)} width={520}
        title={edit?.id ? "Edit template" : "New template"}
        subtitle={edit?.id ? "Changes apply to tasks created from now on, not to ones already assigned." : undefined}
        footer={<>
          <Button variant="primary" loading={saving} onClick={save}>Save template</Button>
          <Button variant="ghost" disabled={saving} onClick={() => setEdit(null)}>Cancel</Button>
          {edit?.id && (
            <Button variant="ghost" className="ml-auto" disabled={saving} loading={archiving === edit.id}
              onClick={async () => { if (await archive({ id: edit.id!, title: edit.title, archived: edit.archived })) setEdit(null); }}>
              {archiving !== edit.id && (edit.archived ? <ArchiveRestore size={14} /> : <Archive size={14} />)} {edit.archived ? "Restore" : "Archive"}
            </Button>
          )}
        </>}>
        {edit && <Editor d={edit} set={setEdit} teams={teams} people={people} skills={skills ?? []} onSubmit={save} />}
      </Sheet>
    </Card>
  );
}

function Editor({ d, set, teams, people, skills, onSubmit }: {
  d: Draft; set: (d: Draft) => void; teams: Team[]; people: Person[]; skills: TaskSkill[]; onSubmit: () => void;
}) {
  const patch = (p: Partial<Draft>) => set({ ...d, ...p });
  const teamOptions = teams.filter((t) => !t.archived || t.id === d.team_id);
  const skillOptions = skills.filter((s) => !s.archived || d.skill_ids.includes(s.id));
  const known = new Set(people.map((p) => p.id));
  const gone = d.person_ids.filter((id) => !known.has(id)).length;
  const chosen = people.filter((p) => d.person_ids.includes(p.id));
  const repeats = d.weekdays.length > 0;
  const summary = repeatSummary(d.weekdays, d.who === "people" ? chosen.map((p) => p.display_name) : [], d.from || null, d.until || null, d.team_wide);
  const setDays = (days: number[]) => patch({ weekdays: days });
  const step = (i: number, text: string) => patch({ checklist: d.checklist.map((s, j) => (j === i ? text : s)) });
  const move = (i: number, by: number) => {
    const n = [...d.checklist]; const j = i + by;
    if (j < 0 || j >= n.length) return;
    [n[i], n[j]] = [n[j], n[i]]; patch({ checklist: n });
  };
  const dateButton = (value: string, onChange: (v: string) => void, empty: string, label: string) => (
    <span className="flex items-center gap-1">
      <DatePicker value={value || undefined} onChange={onChange} align="start">
        <button type="button" aria-label={label} className="press flex h-10 min-w-0 flex-1 items-center gap-2 rounded-xl border border-line bg-surface-2 px-3 text-left text-[13px] hover:border-line-strong">
          <CalendarDays size={14} className="shrink-0 text-text-3" />
          <span className={cn("truncate", !value && "text-text-3")}>{value ? fmtDay(value) : empty}</span>
        </button>
      </DatePicker>
      {value && <button type="button" aria-label={`Clear ${label.toLowerCase()}`} onClick={() => onChange("")} className="press grid size-8 shrink-0 place-items-center rounded-lg text-text-3 hover:bg-surface-2 hover:text-text"><X size={14} /></button>}
    </span>
  );

  return (
    <div className="grid gap-4" onKeyDown={(e) => { if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) { e.preventDefault(); onSubmit(); } }}>
      <Field label="Task name">
        <Input autoFocus value={d.title} maxLength={200} placeholder="For example: Reply to overnight tickets" onChange={(e) => patch({ title: e.target.value })} />
      </Field>
      <Field label="Team" hint="Open tasks from this template can be taken by people in this team.">
        <Select value={d.team_id} onChange={(v) => patch({ team_id: v })} placeholder="Pick a team"
          options={teamOptions.map((t) => ({ value: t.id, label: t.archived ? `${t.name} (archived)` : t.name, color: t.color }))} />
      </Field>
      <Field label="Instructions" hint="Shown on the task. Leave empty if the name says it all.">
        <Textarea value={d.instructions} maxLength={4000} placeholder="What to do, where to find things, who to ask" onChange={(e) => patch({ instructions: e.target.value })} />
      </Field>
      <div className="grid grid-cols-2 gap-3">
        <Field label="Priority">
          <Select value={d.priority} onChange={(v) => patch({ priority: v as TaskPriority })} options={PRIORITIES.map((p) => ({ value: p, label: PRIORITY_LABEL[p] }))} />
        </Field>
        <Field label="Estimate (minutes)">
          <Input type="number" min={1} step={5} inputMode="numeric" placeholder="None" value={d.est} onChange={(e) => patch({ est: e.target.value })} />
        </Field>
      </div>
      <TimeFields start={d.start_time} due={d.due_time}
        onChange={(p) => patch({ ...(p.start !== undefined && { start_time: p.start }), ...(p.due !== undefined && { due_time: p.due }) })} />

      <label className="flex items-center justify-between gap-4 rounded-xl bg-surface-2 px-4 py-3">
        <span>
          <span className="block text-[13px] font-medium">Takes them off chats and calls</span>
          <span className="block text-[12px] text-text-3">Starting it warns them if few teammates would be left. Turn off for work done between chats.</span>
        </span>
        <Switch checked={d.offline} onChange={(v) => patch({ offline: v })} label="Takes them off chats and calls" />
      </label>
      <label className="flex items-center justify-between gap-4 rounded-xl bg-surface-2 px-4 py-3">
        <span>
          <span className="block text-[13px] font-medium">Everyone on the team does this</span>
          <span className="block text-[12px] text-text-3">Each person on shift that day starts and completes their own part. You see one card, like &ldquo;3 of 7 done&rdquo;.</span>
        </span>
        <Switch checked={d.team_wide} onChange={(v) => patch({ team_wide: v })} label="Everyone on the team does this" />
      </label>

      <Group label="Steps" hint="Each task gets its own copy to tick off.">
        {d.checklist.length > 0 && (
          <div className="grid gap-1.5">
            {d.checklist.map((s, i) => (
              <div key={i} className="flex items-center gap-1">
                <span className="w-5 shrink-0 text-center text-[12px] tabular-nums text-text-3">{i + 1}</span>
                <Input value={s} maxLength={300} aria-label={`Step ${i + 1}`} placeholder="What to do"
                  autoFocus={i === d.checklist.length - 1 && s === ""} className="h-9"
                  onChange={(e) => step(i, e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key !== "Enter" || e.metaKey || e.ctrlKey) return;
                    e.preventDefault();
                    if (i === d.checklist.length - 1 && s.trim()) patch({ checklist: [...d.checklist, ""] });
                  }} />
                <button type="button" aria-label={`Move step ${i + 1} up`} disabled={i === 0} onClick={() => move(i, -1)}
                  className="press grid size-8 shrink-0 place-items-center rounded-lg text-text-3 hover:bg-surface-2 hover:text-text disabled:opacity-30"><ArrowUp size={14} /></button>
                <button type="button" aria-label={`Move step ${i + 1} down`} disabled={i === d.checklist.length - 1} onClick={() => move(i, 1)}
                  className="press grid size-8 shrink-0 place-items-center rounded-lg text-text-3 hover:bg-surface-2 hover:text-text disabled:opacity-30"><ArrowDown size={14} /></button>
                <button type="button" aria-label={`Remove step ${i + 1}`} onClick={() => patch({ checklist: d.checklist.filter((_, j) => j !== i) })}
                  className="press grid size-8 shrink-0 place-items-center rounded-lg text-text-3 hover:text-bad"><Trash2 size={14} /></button>
              </div>
            ))}
          </div>
        )}
        <button type="button" onClick={() => patch({ checklist: [...d.checklist, ""] })} className="press flex w-fit items-center gap-1 text-[12px] font-medium text-accent">
          <Plus size={13} /> Add a step
        </button>
      </Group>

      <Group label="Skills needed" hint={skillOptions.length ? "Quick assign suggests people who have all of them." : undefined}>
        {skillOptions.length === 0 ? <p className="text-[12px] text-text-3">No skills yet. Add them under Skills on this page, then tag templates and people.</p> : (
          <div className="flex flex-wrap gap-1.5">
            {skillOptions.map((s) => {
              const on = d.skill_ids.includes(s.id);
              return <Chip key={s.id} on={on} color={s.color} onClick={() => patch({ skill_ids: on ? d.skill_ids.filter((x) => x !== s.id) : [...d.skill_ids, s.id] })}>{s.name}{s.archived && " (archived)"}</Chip>;
            })}
          </div>
        )}
      </Group>

      <div className="grid gap-3 rounded-xl border border-line p-3">
        <Group label="Repeat">
          <div className="flex flex-wrap items-center gap-1.5">
            {DAYS.map((day) => {
              const on = d.weekdays.includes(day.value);
              return (
                <button key={day.value} type="button" aria-pressed={on} onClick={() => setDays(on ? d.weekdays.filter((x) => x !== day.value) : [...d.weekdays, day.value])}
                  className={cn("press h-8 w-11 rounded-lg text-[12px] font-medium", on ? "bg-accent text-accent-ink" : "bg-surface-2 text-text-2 hover:bg-surface-3")}>
                  {day.label}
                </button>
              );
            })}
          </div>
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[12px] font-medium text-accent">
            <button type="button" className="press" onClick={() => setDays([1, 2, 3, 4, 5])}>Mon–Fri</button>
            <button type="button" className="press" onClick={() => setDays([0, 1, 2, 3, 4, 5, 6])}>Every day</button>
            {repeats && <button type="button" className="press text-text-2" onClick={() => setDays([])}>Don&apos;t repeat</button>}
          </div>
        </Group>

        {repeats && (
          <>
            {!d.team_wide && <Group label="Who gets it">
              <div>
                <Segmented size="sm" value={d.who} onChange={(v) => patch({ who: v })} options={[
                  { value: "people", label: "Named people" },
                  { value: "open", label: "Leave open" },
                ]} />
              </div>
              {d.who === "open" ? <p className="text-[12px] text-text-3">One open task each day. Anyone in the team can take it.</p> : (
                <>
                  <div className="flex max-h-44 flex-wrap gap-1.5 overflow-y-auto">
                    {people.map((p) => {
                      const on = d.person_ids.includes(p.id);
                      return <Chip key={p.id} on={on} color={p.color} onClick={() => patch({ person_ids: on ? d.person_ids.filter((x) => x !== p.id) : [...d.person_ids, p.id] })}>{p.display_name}</Chip>;
                    })}
                  </div>
                  <p className="text-[11px] text-text-3">
                    Each person gets their own task. Someone who is off that day is skipped and their task is left open.
                    {gone > 0 && ` ${plural(gone, "person", "people")} on this template ${gone === 1 ? "is" : "are"} no longer active and will be removed when you save.`}
                  </p>
                </>
              )}
            </Group>}
            <div className="grid grid-cols-2 gap-3">
              <Group label="From">{dateButton(d.from, (v) => patch({ from: v }), "Straight away", "Start date")}</Group>
              <Group label="Until">{dateButton(d.until, (v) => patch({ until: v }), "No end date", "End date")}</Group>
            </div>
          </>
        )}
        <p className={cn("flex items-start gap-1.5 text-[13px]", repeats ? "text-text" : "text-text-3")} role="status">
          <Repeat size={13} className="mt-0.5 shrink-0 text-text-3" />
          <span>
            {summary ? `${summary}. ${d.team_wide ? "Anyone who hasn't finished their part shows as Not done" : "If nobody finishes it, it closes as Not done"} when the day ends.` : "Does not repeat. Assign it by hand from Assign tasks."}
            {repeats && !d.team_wide && d.who === "people" && chosen.length === 0 && " Pick people above to give it to them instead."}
          </span>
        </p>
      </div>
    </div>
  );
}

// ───────────────── Skills ─────────────────
/** Text input that saves when you leave it, with a quiet tick on success. */
function InlineText({ value, onSave, label, className }: { value: string; onSave: (v: string) => Promise<boolean>; label: string; className?: string }) {
  const [v, setV] = useState(value);
  const [ok, setOk] = useState(false);
  // Escape blurs at once, before the state update lands, so the blur handler must be told not to save.
  const cancelled = useRef(false);
  useEffect(() => setV(value), [value]);
  return (
    <span className={cn("relative block", className)}>
      <input value={v} aria-label={label} maxLength={60}
        onChange={(e) => setV(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter") e.currentTarget.blur();
          if (e.key === "Escape") { cancelled.current = true; setV(value); e.currentTarget.blur(); }
        }}
        onBlur={async () => {
          if (cancelled.current) { cancelled.current = false; setV(value); return; }
          if (v.trim() === value) { setV(value); return; }
          if (v.trim() && await onSave(v.trim())) { setOk(true); setTimeout(() => setOk(false), 1100); } else setV(value);
        }}
        className="h-9 w-full rounded-lg border border-transparent bg-transparent px-2 text-[13px] outline-none transition-colors placeholder:text-text-3 hover:border-line focus:border-accent/60 focus:bg-surface-2" />
      {ok && <Check size={13} className="anim-pop absolute right-2 top-2.5 text-ok" data-state="open" />}
    </span>
  );
}

function SkillsCard({ ws, q }: { ws: string; q: ReturnType<typeof useTaskSkills> }) {
  const [showArchived, setShowArchived] = useState(false);
  const [name, setName] = useState("");
  const [adding, setAdding] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const rows = q.data ?? [];
  const shown = rows.filter((s) => showArchived || !s.archived);

  // Null colour or archived means "keep what it has".
  const saveSkill = async (s: TaskSkill, patch: { name?: string; color?: string; archived?: boolean }, failed: string) => {
    setBusy(s.id);
    const r = await taskRpc<string>("task_skill_save", {
      p_id: s.id, p_ws: ws, p_name: patch.name ?? s.name, p_color: patch.color ?? null, p_archived: patch.archived ?? null,
    });
    setBusy(null);
    if (!r.ok) toast.error(failed, { description: r.error });
    return r.ok;
  };
  async function addSkill() {
    const n = name.trim();
    if (!n || adding) return;
    setAdding(true);
    const r = await taskRpc<string>("task_skill_save", { p_id: null, p_ws: ws, p_name: n, p_color: SWATCHES[(rows.length * 3) % SWATCHES.length], p_archived: false });
    setAdding(false);
    if (!r.ok) { toast.error("Couldn't add the skill", { description: r.error }); return; }
    setName("");
  }

  return (
    <Card title="Skills" description="What a task can need and a person can do, like Refunds or Arabic. Quick assign suggests people who have every skill a task needs.">
      {q.error && !q.data ? <Retry text={`Couldn't load the skills: ${q.error}`} again={q.reload} />
        : !q.data ? <div className="grid gap-2">{Array.from({ length: 3 }).map((_, i) => <Skeleton key={i} className="h-10 rounded-xl" />)}</div>
        : (
          <>
            <div className="divide-y divide-line rounded-xl border border-line">
              {shown.length === 0 && <p className="px-4 py-6 text-center text-[13px] text-text-3">{rows.length ? "Every skill is archived." : "No skills yet. Add the first one below."}</p>}
              {shown.map((s) => (
                <div key={s.id} className={cn("flex items-center gap-2 px-3 py-1.5", s.archived && "opacity-50")}>
                  <ColorPicker value={s.color} onChange={(c) => { if (c !== s.color) saveSkill(s, { color: c }, "Couldn't change the colour"); }} />
                  <InlineText value={s.name} label={`Name of ${s.name}`} className="w-56" onSave={(v) => saveSkill(s, { name: v }, "Couldn't rename the skill")} />
                  {s.archived && <span className="text-[11px] text-text-3">Archived</span>}
                  <button type="button" aria-label={s.archived ? `Restore ${s.name}` : `Archive ${s.name}`} title={s.archived ? "Restore" : "Archive"} disabled={busy === s.id}
                    onClick={() => saveSkill(s, { archived: !s.archived }, s.archived ? "Couldn't restore the skill" : "Couldn't archive the skill")}
                    className="press ml-auto grid size-8 place-items-center rounded-lg text-text-3 hover:bg-surface-2 hover:text-text disabled:opacity-50">
                    {s.archived ? <ArchiveRestore size={14} /> : <Archive size={14} />}
                  </button>
                </div>
              ))}
            </div>
            <form className="mt-3 flex flex-wrap items-center gap-2" onSubmit={(e) => { e.preventDefault(); addSkill(); }}>
              <Input value={name} maxLength={60} placeholder="New skill, for example Refunds" aria-label="New skill name" className="h-8 w-64 rounded-lg" onChange={(e) => setName(e.target.value)} />
              <Button type="submit" size="sm" loading={adding} disabled={!name.trim()}>{!adding && <Plus size={14} />} Add skill</Button>
              {rows.some((s) => s.archived) && (
                <label className="ml-auto flex items-center gap-2 text-[12px] text-text-3">Show archived <Switch checked={showArchived} onChange={setShowArchived} label="Show archived skills" /></label>
              )}
            </form>
          </>
        )}
    </Card>
  );
}

// ───────────────── People's skills ─────────────────
function PeopleSkillsCard({ ws, tz, teams, people, skills, ready }: {
  ws: string; tz: string; teams: Team[]; people: Person[]; skills: TaskSkill[] | undefined; ready: boolean;
}) {
  // task_people is read per day; any day gives the same skills, so today's is used.
  const day = todayIn(tz);
  const { data, error, reload } = useTaskPeople(ws, day);
  const [q, setQ] = useState("");
  const [saving, setSaving] = useState<Set<string>>(new Set());
  // What was just clicked, shown while it saves. After that the list is the truth again,
  // so a change someone else makes later is never hidden by an old click.
  const [local, setLocal] = useState<Record<string, string[]>>({});

  const live = (skills ?? []).filter((s) => !s.archived);
  const teamById = useMemo(() => new Map(teams.map((t) => [t.id, t])), [teams]);
  const server = useMemo(() => new Map((data ?? []).map((p) => [p.person_id, p.skill_ids])), [data]);
  const skillsOf = (id: string) => local[id] ?? server.get(id) ?? [];
  const needle = q.trim().toLowerCase();
  const shown = people.filter((p) => !needle || p.display_name.toLowerCase().includes(needle) || p.full_name.toLowerCase().includes(needle));

  async function toggle(p: Person, skillId: string) {
    if (saving.has(p.id)) return;
    const cur = skillsOf(p.id).filter((id) => live.some((s) => s.id === id));
    const next = cur.includes(skillId) ? cur.filter((x) => x !== skillId) : [...cur, skillId];
    setLocal((m) => ({ ...m, [p.id]: next }));
    setSaving((s) => new Set(s).add(p.id));
    // Saving replaces the person's whole set, and the list above leaves archived skills out. Keep those,
    // so restoring a skill later finds everyone who had it.
    const r = await (async () => {
      const held = await supabase().from("person_skills").select("skill_id").eq("person_id", p.id);
      if (held.error) return { ok: false as const, error: held.error.message };
      const archived = ((held.data ?? []) as { skill_id: string }[]).map((x) => x.skill_id).filter((id) => !live.some((s) => s.id === id));
      return taskRpc("task_person_skills_set", { p_person: p.id, p_skills: [...next, ...archived] });
    })();
    setSaving((s) => { const n = new Set(s); n.delete(p.id); return n; });
    // Saved: put the answer in the list now (the refresh that follows confirms it).
    if (r.ok) setCached<TaskPerson[]>(`tasks:people:${ws}:${day}`, (old) => {
      const rows = old ?? [];
      return rows.some((x) => x.person_id === p.id)
        ? rows.map((x) => (x.person_id === p.id ? { ...x, skill_ids: next } : x))
        : [...rows, { person_id: p.id, working: null, open_tasks: 0, skill_ids: next }];
    });
    else toast.error(`Couldn't save ${p.display_name}'s skills`, { description: r.error });
    setLocal((m) => { const n = { ...m }; delete n[p.id]; return n; });
  }

  return (
    <Card title="People's skills" description="Tick what each person can do. Changes save as you click."
      actions={people.length > 8 ? (
        <div className="relative">
          <Search size={14} className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-text-3" />
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Find a person…" aria-label="Find a person"
            className="h-8 w-48 rounded-lg border border-line bg-surface-2 pl-8 pr-2 text-[13px] outline-none placeholder:text-text-3 focus:border-accent/60" />
        </div>
      ) : undefined}>
      {error && !data ? <Retry text={`Couldn't load people's skills: ${error}`} again={reload} />
        : !data || !skills || !ready ? <div className="grid gap-2">{Array.from({ length: 5 }).map((_, i) => <Skeleton key={i} className="h-11 rounded-xl" />)}</div>
        : people.length === 0 ? <Empty title="Nobody here yet">Add people on the People page, then tag what they can do.</Empty>
        : live.length === 0 ? <Empty title="Add a skill first">Skills you add above show here, ready to tick for each person.</Empty>
        : shown.length === 0 ? <p className="rounded-xl border border-dashed border-line p-6 text-center text-[13px] text-text-3">Nobody matches that search.</p>
        : (
          <div className="divide-y divide-line rounded-xl border border-line">
            {shown.map((p) => {
              const has = skillsOf(p.id);
              const busy = saving.has(p.id);
              return (
                <div key={p.id} role="group" aria-label={`${p.display_name}'s skills`} className="grid items-center gap-x-4 gap-y-2 px-3 py-2 sm:grid-cols-[200px_minmax(0,1fr)]">
                  <span className="flex min-w-0 items-center gap-2">
                    <Avatar person={p} size="sm" />
                    <span className="min-w-0">
                      <span className="block truncate text-[13px] font-medium">{p.display_name}</span>
                      <span className="block truncate text-[12px] text-text-3">{(p.team_id && teamById.get(p.team_id)?.name) || "No team"}</span>
                    </span>
                  </span>
                  <span className="flex flex-wrap gap-1.5">
                    {live.map((s) => (
                      <Chip key={s.id} on={has.includes(s.id)} color={s.color} disabled={busy} onClick={() => toggle(p, s.id)}>{s.name}</Chip>
                    ))}
                  </span>
                </div>
              );
            })}
          </div>
        )}
    </Card>
  );
}
