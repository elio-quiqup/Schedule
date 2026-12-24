"use client";
// People free per hour, as rows of the same table so the days line up. Shared by this week's staffing and the
// team defaults in Settings. Counts the shift minimums, or the real schedule for a team that keeps people free every hour.
import { cn } from "@/lib/cn";
import { fmtTime } from "@/lib/time";
import { useTaskTemplates } from "@/lib/tasks-data";
import { hourCoverage, offChatTasks, type HourCell, type HourShift } from "@/lib/hour-coverage";
import { useApp } from "./app-context";

const clock = (h: number) => fmtTime(`${h % 24}:00`);
const DEFAULT_LIMIT = 2;

function explain(c: HourCell) {
  const away = [...c.tasks, ...(c.onBreak ? [`${c.onBreak} on a break`] : [])];
  return `${c.free} free of ${c.onShift} on shift${away.length ? `. Away at the thinnest point: ${away.join(", ")}` : ""}`;
}

export function HourRows({ team, days, limit, minFree, weekendFree, lead = 0 }: {
  team: string;
  days: { weekday: number; date?: string; shifts: HourShift[] }[];
  /** The team's "warn before a break" number: this many free or fewer is thin. */
  limit?: number | null;
  /** People to keep free every hour. When set, `shifts` are the people really on the schedule. */
  minFree?: number | null;
  /** The same on Saturday and Sunday. */ weekendFree?: number | null;
  /** Empty cells between the label and Monday. */ lead?: number;
}) {
  const { workspace } = useApp();
  const { data: templates } = useTaskTemplates(workspace.id);
  if (!templates) return null;
  const thin = limit ?? DEFAULT_LIMIT;
  const lowest = (weekday: number) => (minFree == null ? thin : (weekday % 6 === 0 ? weekendFree ?? minFree : minFree) - 1);
  const tasks = days.map((d) => offChatTasks(templates, team, d.weekday, d.date));
  const cols = days.map((d, i) => new Map(hourCoverage(
    d.shifts, tasks[i].timed,
  ).map((c) => [c.hour, c])));
  const hours = [...new Set(cols.flatMap((c) => [...c.keys()]))].sort((a, b) => a - b);
  if (!hours.length) return minFree == null ? null : (
    <tr><td colSpan={8 + lead} className="pt-4 text-[12px] text-text-3">Nobody is on this week&rsquo;s schedule yet, so there are no hours to show.</td></tr>
  );
  const missing = [...new Set(tasks.flatMap((t) => t.noEstimate))], whole = [...new Set(tasks.flatMap((t) => t.wholeTeam))];

  return <>
    <tr>
      <td colSpan={8 + lead} className="pt-4 text-[11px] text-text-3">
        <span className="font-medium">Free for chats and calls, hour by hour</span>
        <span className="ml-1.5">free / on shift · red means {minFree == null ? `${thin} or fewer free` : `fewer than ${minFree} free${weekendFree != null && weekendFree !== minFree ? `, or ${weekendFree} on weekends` : ""}`}</span>
      </td>
    </tr>
    {hours.map((h) => (
      <tr key={h} className="tabular-nums">
        <td className="whitespace-nowrap py-0.5 text-text-3">{clock(h)} – {clock(h + 1)}</td>
        {Array.from({ length: lead }, (_, i) => <td key={`lead${i}`} />)}
        {cols.map((c, i) => {
          const x = c.get(h);
          if (!x || !x.onShift) return <td key={i} className="text-center text-text-3">–</td>;
          const low = x.free <= lowest(days[i].weekday);
          return (
            <td key={i} title={explain(x)} aria-label={explain(x)} className={cn("rounded-md py-0.5 text-center", low && "bg-bad/10")}>
              <span className={cn("font-semibold", low ? "text-bad" : "text-text")}>{x.free}</span>
              <span className="text-text-3"> / {x.onShift}</span>
            </td>
          );
        })}
      </tr>
    ))}
    <tr>
      <td colSpan={8 + lead} className="pt-1 text-[12px] text-text-3">
        Based on {minFree != null ? "who is on this week\u2019s schedule" : "the minimums above"}. {days.some((d) => d.shifts.some((s) => s.booked?.length)) ? "Booked breaks count at their booked time; the others" : "Breaks"} are placed where most people are free, inside each shift&rsquo;s allowed times, so this is the best case.
        Tasks count from their start time, or just before their deadline when they only have that.
        {missing.length > 0 && <span className="text-warn"> Not counted, because they have no time estimate: {missing.join(", ")}.</span>}
        {whole.length > 0 && <> Not counted, because everyone does their own part when they can: {whole.join(", ")}.</>}
      </td>
    </tr>
  </>;
}
