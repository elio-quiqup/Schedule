"use client";
// Live statuses from connected platforms (Maqsam, Freshchat…) on Team status.
//   - PlatformBar: one line per enabled platform: when it last updated, how many are in each state,
//     and a notice if it's failing (the page keeps working with the last known statuses).
//   - PlatformChips: a person's status on each platform, with the platform's name.
//   - TeamPlatforms: the read-only team view everyone gets: what each teammate is working on (Tasks) and
//     their platform statuses when a platform is connected. No attendance details.
import { useMemo, useState } from "react";
import { AlertTriangle, Search } from "lucide-react";
import { Skeleton } from "../ui";
import { Select } from "../pickers";
import { cn } from "@/lib/cn";
import type { Person, Team } from "@/lib/types";
import {
  TONE_CLASS, ago, providerName, sourceNotice, statusesFor, type PersonStatus, type PresenceBoard, type Tone,
} from "@/lib/integrations";
import { WorkingOn } from "../tasks/working-on";
import { currentTaskFor, type TaskPresence } from "@/lib/tasks";

const TONE_ORDER: Tone[] = ["available", "busy", "away", "offline", "unknown"];
const TONE_WORD: Record<Tone, string> = { available: "available", busy: "busy", away: "away", offline: "offline", unknown: "unknown" };
const clock = (iso: string) => new Date(iso).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });

/** A status picked in the platform bar: show only people with that status on that platform. */
export type PlatformPick = { provider: string; tone: Tone } | null;
export const matchesPick = (statuses: PersonStatus[], pick: PlatformPick) =>
  !pick || statuses.some((s) => !s.missing && s.provider === pick.provider && s.tone === pick.tone);

export function PlatformBar({ board, personIds, now, pick, onPick }: {
  board: PresenceBoard | undefined; personIds: string[]; now: number; pick?: PlatformPick; onPick?: (p: PlatformPick) => void;
}) {
  if (!board?.sources.length) return null;
  const ids = new Set(personIds);
  return (
    <div className="mt-3 grid gap-1.5">
      {board.sources.map((s) => {
        const rows = board.rows.filter((r) => r.provider === s.provider && ids.has(r.person_id));
        const count = (t: Tone) => rows.filter((r) => r.tone === t).length;
        const notice = sourceNotice(s, now);
        const bad = s.health !== "ok";
        return (
          <div key={s.provider} className={cn("flex flex-wrap items-center gap-x-1.5 gap-y-1 rounded-xl border px-3 py-1 text-[12px]",
            bad ? "border-warn/40 bg-warn/[0.06]" : "border-line bg-surface")}>
            <span className="mr-1.5 font-semibold">{providerName(s.provider)}</span>
            {TONE_ORDER.filter((t) => count(t) > 0).map((t) => {
              const on = pick?.provider === s.provider && pick.tone === t;
              const body = (
                <>
                  <span className={cn("size-1.5 rounded-full", TONE_CLASS[t].dot)} />
                  <span className="tabular-nums">{count(t)}</span> {TONE_WORD[t]}
                </>
              );
              return onPick ? (
                <button key={t} type="button" aria-pressed={on} onClick={() => onPick(on ? null : { provider: s.provider, tone: t })}
                  title={on ? "Show everyone" : `Show only people ${TONE_WORD[t]} on ${providerName(s.provider)}`}
                  className={cn("flex items-center gap-1.5 rounded-md border px-1.5 py-0.5 transition-colors",
                    on ? "border-accent/60 bg-accent/10 text-text" : "border-transparent text-text-2 hover:border-line hover:bg-surface-2")}>
                  {body}
                </button>
              ) : (
                <span key={t} className="flex items-center gap-1.5 px-1.5 text-text-2">{body}</span>
              );
            })}
            {rows.length === 0 && <span className="text-text-3">No one here is matched yet</span>}
            {notice && <span className={cn("flex items-center gap-1", bad ? "text-warn" : "text-text-3")}>{bad && <AlertTriangle size={12} />}{notice}</span>}
            <span className="ml-auto text-text-3" title={s.last_sync_at ? new Date(s.last_sync_at).toLocaleString() : undefined}>
              Updated {ago(s.last_sync_at, now)}
            </span>
          </div>
        );
      })}
    </div>
  );
}

const since = (s: { since: string | null }, now: number) => s.since ? ago(s.since, now).replace(" ago", "").replace("just now", "now") : null;
const tip = (s: Extract<PersonStatus, { missing: false }>, now: number) =>
  `${s.name}: ${s.label}${s.since ? ` since ${clock(s.since)}` : ""} · updated ${ago(s.updatedAt, now)}${s.stale ? " (last known)" : ""}`;

/** On a person's card: one line per platform, the platform on the left and the status on the right. */
export function PlatformRows({ statuses, now, className }: { statuses: PersonStatus[]; now: number; className?: string }) {
  if (!statuses.length) return null;
  return (
    <div className={cn("grid gap-1 rounded-lg bg-surface-2/60 px-2.5 py-1.5 text-[12px]", className)}>
      {statuses.map((s) => (
        <div key={s.provider} className="flex items-center gap-2">
          <span className="w-16 shrink-0 text-text-3">{s.name}</span>
          {s.missing ? (
            <span className="text-text-3" title={`Not matched to anyone on ${s.name}. A lead can link them in Settings → Integrations.`}>Not matched</span>
          ) : (
            <>
              <span title={tip(s, now)} className={cn("flex min-w-0 items-center gap-1.5 font-medium", TONE_CLASS[s.tone].chip.split(" ").find((c) => c.startsWith("text-")), s.stale && "opacity-60")}>
                <span className={cn("size-1.5 shrink-0 rounded-full", TONE_CLASS[s.tone].dot)} />
                <span className="truncate">{s.label}</span>
              </span>
              {since(s, now) && <span className="ml-auto shrink-0 tabular-nums text-text-3">{since(s, now)}</span>}
            </>
          )}
        </div>
      ))}
    </div>
  );
}

export function PlatformChips({ statuses, now, className, stacked }: { statuses: PersonStatus[]; now: number; className?: string; stacked?: boolean }) {
  if (!statuses.length) return null;
  return (
    <span className={cn("flex gap-1", stacked ? "flex-col items-end" : "flex-wrap", className)}>
      {statuses.map((s) => s.missing ? (
        <span key={s.provider} title={`Not matched to anyone on ${s.name}. A lead can link them in Settings → Integrations.`}
          className="whitespace-nowrap rounded-md border border-dashed border-line-strong px-1.5 py-[1px] text-[11px] text-text-3">
          Not on {s.name}
        </span>
      ) : (
        <span key={s.provider}
          title={tip(s, now)}
          className={cn("flex items-center gap-1 whitespace-nowrap rounded-md px-1.5 py-0.5 text-[11px] font-medium", TONE_CLASS[s.tone].chip, s.stale && "opacity-60")}>
          <span className="font-normal opacity-75">{s.name}</span>
          <span className={cn("size-1.5 rounded-full", TONE_CLASS[s.tone].dot)} />
          {s.label}
          {s.since && <span className="font-normal opacity-75">· {since(s, now)}</span>}
        </span>
      ))}
    </span>
  );
}

type Busy = "all" | "working" | "free";
/** Everyone's view: what teammates are working on and who's available where, by team. No attendance details.
 *  Works with no platform connected (board undefined or without sources) and with no task feed. */
export function TeamPlatforms({ board, tasks, people, teams, positions, now, loading, breaks }: {
  board: PresenceBoard | undefined; tasks?: TaskPresence; people: Person[]; teams: Team[]; positions: Map<string, string>; now: number; loading: boolean;
  /** Person → their booked breaks still to come today, as text. */ breaks?: Map<string, string>;
}) {
  const [q, setQ] = useState("");
  const [team, setTeam] = useState("all");
  const [pick, setPick] = useState<PlatformPick>(null);
  const [busy, setBusy] = useState<Busy>("all");
  const hasSources = (board?.sources.length ?? 0) > 0;
  const needle = q.trim().toLowerCase();
  const rank = (statuses: PersonStatus[]) => Math.min(...statuses.map((s) => (s.missing ? 9 : TONE_ORDER.indexOf(s.tone))), 9);
  const items = useMemo(() => people
    .filter((p) => team === "all" || p.team_id === team)
    .filter((p) => !needle || p.display_name.toLowerCase().includes(needle) || p.full_name.toLowerCase().includes(needle))
    .map((p) => {
      const task = currentTaskFor(tasks, p.id);
      return {
        p, statuses: statusesFor(board, p.id, now), task, working: task?.status === "in_progress",
        count: tasks?.counts.find((c) => c.person_id === p.id) ?? null,
      };
    })
    .filter((x) => !hasSources || matchesPick(x.statuses, pick))
    .filter((x) => busy === "all" || (busy === "working") === x.working)
    // People working on something first, then paused or blocked, then by platform status and name.
    .sort((a, b) => (a.working ? 0 : a.task ? 1 : 2) - (b.working ? 0 : b.task ? 1 : 2)
      || rank(a.statuses) - rank(b.statuses) || a.p.display_name.localeCompare(b.p.display_name)),
  [people, team, needle, board, tasks, now, pick, busy, hasSources]);
  const groups = [...teams.filter((t) => !t.archived).map((t) => ({ id: t.id, name: t.name, color: t.color })), { id: "", name: "No team", color: "#8a8a8a" }]
    .map((g) => ({ ...g, items: items.filter((x) => (x.p.team_id ?? "") === g.id) }))
    .filter((g) => g.items.length > 0);

  return (
    <>
      <div className="mt-5 flex flex-wrap items-center gap-2">
        <div className="relative">
          <Search size={14} className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-text-3" />
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Find a teammate…" aria-label="Find a teammate"
            className="h-8 w-52 rounded-lg border border-line bg-surface-2 pl-8 pr-2 text-[13px] outline-none placeholder:text-text-3 focus:border-accent/60" />
        </div>
        <Select size="sm" ariaLabel="Team" className="w-40" value={team} onChange={setTeam}
          options={[{ value: "all", label: "All teams" }, ...teams.filter((t) => !t.archived).map((t) => ({ value: t.id, label: t.name, color: t.color }))]} />
        <Select size="sm" ariaLabel="Tasks" className="w-48" value={busy} onChange={(v) => setBusy(v as Busy)}
          options={[{ value: "all", label: "Everyone" }, { value: "working", label: "Working on a task" }, { value: "free", label: "No task in progress" }]} />
        <span className="ml-auto flex items-center gap-1.5 text-[12px] text-text-2"><span className="size-1.5 animate-pulse rounded-full bg-ok" /> Live</span>
      </div>
      <PlatformBar board={board} personIds={people.map((p) => p.id)} now={now} pick={pick} onPick={setPick} />
      {loading ? (
        <div className="mt-3 grid gap-2">{Array.from({ length: 5 }).map((_, i) => <Skeleton key={i} className="h-12 rounded-xl" />)}</div>
      ) : groups.length === 0 ? (
        <p className="mt-3 rounded-2xl border border-dashed border-line p-10 text-center text-[13px] text-text-3">No one matches.</p>
      ) : (
        <div className="mt-3 grid gap-5">
          {groups.map((g) => (
            <section key={g.id || "none"}>
              <div className="mb-2 flex items-center gap-2 border-b border-line pb-1.5">
                <span className="size-2 rounded-full" style={{ background: g.color }} />
                <h2 className="text-[13px] font-semibold">{g.name}</h2>
                <span className="text-[12px] text-text-3">{g.items.length}</span>
              </div>
              <div className="grid gap-2 md:grid-cols-2 xl:grid-cols-3">
                {g.items.map(({ p, statuses, task, count }) => (
                  <div key={p.id} className="flex items-center gap-3 rounded-xl border border-line bg-surface px-3 py-2.5">
                    <span className="grid size-8 shrink-0 place-items-center rounded-full text-[11px] font-semibold text-black/75" style={{ background: p.color }}>
                      {p.display_name.split(/\s+/).map((w) => w[0]).slice(0, 2).join("").toUpperCase()}
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-[13px] font-medium">{p.display_name}</span>
                      <span className="block truncate text-[12px] text-text-3">{(p.position_id && positions.get(p.position_id)) || "No position"}</span>
                      <WorkingOn row={task} count={count} now={now} compact hideAttendance className="mt-1" />
                      {breaks?.get(p.id) && <span className="mt-1 block truncate text-[12px] tabular-nums text-text-2">Break booked {breaks.get(p.id)}</span>}
                    </span>
                    <PlatformChips statuses={statuses} now={now} stacked className="max-w-[50%]" />
                  </div>
                ))}
              </div>
            </section>
          ))}
        </div>
      )}
    </>
  );
}
