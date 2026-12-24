"use client";
import { useEffect, useState } from "react";
import Link from "next/link";
import { format, parseISO } from "date-fns";
import { CalendarDays, KeyRound, Home as HomeIcon, Globe, ArrowRight, Building2, ClipboardList, CheckCircle2 } from "lucide-react";
import { useApp } from "./app-context";
import { ClockCard } from "./attendance/clock-card";
import { Button, Card, Skeleton } from "./ui";
import { StatusChip, TaskActions, TaskMeta, useNow } from "./tasks/task-bits";
import { useTasks, useTasksLive } from "@/lib/tasks-data";
import { filterTasks, sortTasks, type Actor, type Task } from "@/lib/tasks";
import { todayIn } from "@/lib/attendance";
import { supabase } from "@/lib/supabase/client";
import { useWorkspaceData } from "@/lib/use-workspace-data";
import { can, type Assignment } from "@/lib/types";
import { fmtSeg, iso, weekDays, weekStartOf } from "@/lib/time";
import { alpha, describe, halfDayText } from "./schedule/logic";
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
          {(todayA.overtime_segments ?? []).map((s) => <span key={s.start}>Overtime {fmtSeg(s)}</span>)}
          {todayA.partial_leave && <span>{halfDayText(todayA.partial_leave, new Map((data?.leaveTypes ?? []).map((l) => [l.id, l])))}</span>}
          {todayKey && <span className="flex items-center gap-1.5"><KeyRound size={13} style={{ color: todayKey.color }} /> {todayKey.name} key for this shift</span>}
          {todayA.public_note && <span className="flex items-center gap-1.5"><Globe size={13} /> {todayA.public_note}</span>}
        </p>
      )}

      <div className="mt-6 empty:hidden"><ClockCard home /></div>

      <TasksToday />

      <Card className="mt-4" title="Your week" description="From the published schedule" actions={<Link href="/schedule" className="hit flex items-center gap-1 rounded-md text-[12px] font-medium text-accent hover:underline hover:underline-offset-4">Open schedule <ArrowRight size={13} /></Link>}>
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
                  {a?.kind === "shift" && (a.overtime_segments ?? []).map((s) => <div key={s.start} className="mt-0.5 text-[11px] text-text-2">+ Overtime {fmtSeg(s)}</div>)}
                  {a?.partial_leave && <div className="mt-0.5 text-[11px] text-text-2">Half day off {fmtSeg(a.partial_leave)}{a.partial_leave.status === "pending" && " (pending)"}</div>}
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

// ── Your tasks today: the task in progress, what is next, and how far along the day is ──
const NEXT_SHOWN = 3;
function TasksToday() {
  const { me, workspace } = useApp();
  const date = todayIn(workspace.timezone);
  const { data, error, reload } = useTasks(workspace.id, date);
  useTasksLive(workspace.id);
  const now = useNow(15_000);
  const actor: Actor = { id: me.id, manage: can(me, "tasks.manage"), teamId: me.team_id };

  const mine = data ? filterTasks(data, { mine: me.id }) : [];
  const done = mine.filter((t) => t.status === "done").length;
  const current = mine.find((t) => t.status === "in_progress" && t.assignee_id === me.id) ?? mine.find((t) => t.status === "in_progress");
  const waiting = sortTasks(mine.filter((t) => t !== current && (t.status === "todo" || t.status === "paused" || t.status === "blocked")), now);
  const next = waiting.slice(0, NEXT_SHOWN);

  return (
    <Card className="mt-4" title="Your tasks today"
      description={data && mine.length > 0 ? `${done} of ${mine.length} done` : undefined}
      actions={<Link href="/tasks" className="hit flex items-center gap-1 rounded-md text-[12px] font-medium text-accent hover:underline hover:underline-offset-4">Go to Tasks <ArrowRight size={13} /></Link>}>
      {!data && error ? (
        <div className="flex flex-wrap items-center gap-3 text-[13px]">
          <span className="text-bad">Couldn&apos;t load your tasks: {error}</span>
          <Button size="sm" variant="secondary" onClick={reload}>Try again</Button>
        </div>
      ) : !data ? (
        <Skeleton className="h-14 rounded-xl" />
      ) : mine.length === 0 ? (
        <p className="flex items-center gap-2 text-[13px] text-text-2"><ClipboardList size={15} />
          Nothing assigned to you today. Go to Tasks to take an open task from your team.</p>
      ) : !current && next.length === 0 ? (
        <p className="flex items-center gap-2 text-[13px] text-text-2"><CheckCircle2 size={15} className="text-ok" />
          All done for today.</p>
      ) : (
        <div className="grid gap-2">
          {current && <TaskRow task={current} actor={actor} now={now} meId={me.id} current />}
          {next.map((t) => <TaskRow key={t.id} task={t} actor={actor} now={now} meId={me.id} />)}
          {waiting.length > next.length && (
            <p className="text-[12px] text-text-3">{waiting.length - next.length} more to do. <Link href="/tasks" className="font-medium text-accent">See them all</Link></p>
          )}
        </div>
      )}
    </Card>
  );
}

function TaskRow({ task, actor, now, meId, current = false }: { task: Task; actor: Actor; now: number; meId: string; current?: boolean }) {
  const assisting = task.assignee_id !== meId;
  return (
    <div className={cn("flex flex-wrap items-center gap-x-3 gap-y-2 rounded-xl border px-3 py-2.5", current ? "border-accent/40 bg-accent/[0.06]" : "border-line")}>
      <div className="min-w-0 flex-1 basis-56">
        <div className="flex items-center gap-2">
          {current && <span className="shrink-0 text-[12px] font-medium text-accent">{assisting ? "Assisting on" : "Working on"}</span>}
          <span className="min-w-0 truncate text-[13px] font-medium" title={task.title}>{task.title}</span>
          {!current && task.status !== "todo" && <StatusChip status={task.status} />}
          {!current && assisting && <span className="shrink-0 text-[12px] text-text-3">Assisting</span>}
        </div>
        <TaskMeta task={task} now={now} reason className="mt-1" />
      </div>
      <TaskActions task={task} actor={actor} compact={!current} />
    </div>
  );
}
