"use client";
// How many people are on each shift, per day. Opens under the schedule grid.
import { useMemo, useState } from "react";
import * as Tooltip from "@radix-ui/react-tooltip";
import { format, parseISO } from "date-fns";
import { X } from "lucide-react";
import type { Assignment, Person, ShiftTemplate, Team } from "@/lib/types";
import { fmtSeg, toMin } from "@/lib/time";
import { cn } from "@/lib/cn";
import { Select } from "@/components/pickers";
import { cellKey, segmentsOf } from "./logic";

type Row = { id: string; label: string; sub?: string; color: string; start: number; byDay: Person[][]; kind: "shift" | "status" };

export function ShiftCounts({
  days, cells, people, teams, templates, today, initialTeam, onClose,
}: {
  days: string[]; cells: Map<string, Assignment>; people: Person[]; teams: Team[];
  templates: Map<string, ShiftTemplate>; today: string; initialTeam: string; onClose: () => void;
}) {
  const [team, setTeam] = useState(initialTeam);
  const inView = useMemo(() => people.filter((p) => team === "all" || p.team_id === team), [people, team]);

  const { shiftRows, statusRows, totals } = useMemo(() => {
    const shifts = new Map<string, Row>();
    const status: Record<string, Row> = {
      off: { id: "off", label: "Day off", color: "var(--text-3)", start: 0, byDay: days.map(() => []), kind: "status" },
      leave: { id: "leave", label: "Leave", color: "#60a5fa", start: 1, byDay: days.map(() => []), kind: "status" },
      pending_leave: { id: "pending_leave", label: "Pending leave", color: "#fbbf24", start: 2, byDay: days.map(() => []), kind: "status" },
      sick: { id: "sick", label: "Sick", color: "#f87171", start: 3, byDay: days.map(() => []), kind: "status" },
      none: { id: "none", label: "Not scheduled", color: "var(--line-strong)", start: 4, byDay: days.map(() => []), kind: "status" },
    };
    const totals = days.map(() => 0);
    for (const p of inView) {
      days.forEach((d, i) => {
        const a = cells.get(cellKey(p.id, d));
        if (!a) { status.none.byDay[i].push(p); return; }
        if (a.kind !== "shift") { status[a.kind]?.byDay[i].push(p); return; }
        const segs = segmentsOf(a, templates);
        const custom = !!a.segments?.length;
        const t = a.shift_template_id ? templates.get(a.shift_template_id) : undefined;
        const id = custom || !t ? `custom:${segs.map((s) => `${s.start}-${s.end}`).join(",")}` : t.id;
        let row = shifts.get(id);
        if (!row) {
          const times = segs.map(fmtSeg).join(" + ") || "No times";
          row = {
            id,
            label: times,
            sub: custom || !t ? (segs.length > 1 ? "Custom split" : "Custom") : [t.code, /\d/.test(t.name) ? "" : t.name].filter(Boolean).join(" · ") || undefined,
            color: t && !custom ? t.color : "var(--text-2)",
            start: segs[0] ? toMin(segs[0].start) : 9999,
            byDay: days.map(() => []),
            kind: "shift",
          };
          shifts.set(id, row);
        }
        row.byDay[i].push(p);
        totals[i]++;
      });
    }
    return {
      shiftRows: [...shifts.values()].sort((a, b) => a.start - b.start || a.label.localeCompare(b.label)),
      statusRows: Object.values(status).filter((r) => r.byDay.some((x) => x.length)),
      totals,
    };
  }, [inView, days, cells, templates]);

  const cols = "grid-cols-[220px_repeat(7,minmax(120px,1fr))_96px]";
  const line = (r: Row) => (
    <div key={r.id} className={cn("grid border-b border-line last:border-b-0 hover:bg-surface-2/30", cols)}>
      <div className="flex min-w-0 items-center gap-2.5 px-4 py-2">
        <span className="h-6 w-1 shrink-0 rounded-full" style={{ background: r.color }} />
        <span className="min-w-0">
          <span className="block truncate text-[13px] font-medium">{r.label}</span>
          {r.sub && <span className="block truncate text-[11px] text-text-3">{r.sub}</span>}
        </span>
      </div>
      {r.byDay.map((list, i) => (
        <div key={days[i]} className={cn("flex items-center border-l border-line px-3", days[i] === today && "bg-accent/[0.03]")}>
          {list.length === 0 ? (
            <span className="text-[13px] text-text-3/60">–</span>
          ) : (
            <Tooltip.Root>
              <Tooltip.Trigger asChild>
                <span className={cn("cursor-default rounded-md px-1.5 py-0.5 text-[13px] font-semibold tabular-nums", r.kind === "shift" ? "bg-surface-3" : "text-text-2")}>
                  {list.length}
                </span>
              </Tooltip.Trigger>
              <Tooltip.Portal>
                <Tooltip.Content sideOffset={6} className="menu-panel anim-pop !min-w-0 max-w-64 px-3 py-2 text-[12px]">
                  <div className="mb-1 text-[11px] text-text-3">{format(parseISO(days[i]), "EEE d MMM")} · {r.label}</div>
                  {list.map((p) => (
                    <div key={p.id} className="flex items-center gap-1.5 py-0.5">
                      <span className="size-1.5 rounded-full" style={{ background: p.color }} />{p.display_name}
                    </div>
                  ))}
                </Tooltip.Content>
              </Tooltip.Portal>
            </Tooltip.Root>
          )}
        </div>
      ))}
      <div className="flex items-center border-l border-line px-3 text-[12px] text-text-3 tabular-nums">
        {r.byDay.reduce((s, x) => s + x.length, 0) || ""}
      </div>
    </div>
  );

  return (
    <section className="anim-rise mt-6 overflow-hidden rounded-2xl border border-line bg-surface">
      <div className="flex flex-wrap items-center gap-3 border-b border-line px-4 py-3">
        <h2 className="text-[15px] font-semibold">Shift counts</h2>
        <span className="text-[12px] text-text-3">How many people are on each shift, per day</span>
        <div className="ml-auto flex items-center gap-2">
          <Select
            size="sm"
            ariaLabel="Team"
            value={team}
            onChange={setTeam}
            className="w-44"
            options={[{ value: "all", label: "All teams" }, ...teams.map((t) => ({ value: t.id, label: t.name, color: t.color }))]}
          />
          <button aria-label="Close shift counts" onClick={onClose} className="press grid size-8 place-items-center rounded-lg text-text-3 hover:bg-surface-3 hover:text-text">
            <X size={15} />
          </button>
        </div>
      </div>

      <div className={cn("grid border-b border-line bg-surface-2/60", cols)}>
        <div className="px-4 py-2 text-[11px] font-medium text-text-3">{inView.length} people</div>
        {days.map((d) => (
          <div key={d} className={cn("border-l border-line px-3 py-2 text-[12px]", d === today && "bg-accent/[0.06]")}>
            <span className="text-text-3">{format(parseISO(d), "EEE")}</span> <span className="font-semibold">{format(parseISO(d), "d")}</span>
          </div>
        ))}
        <div className="border-l border-line px-3 py-2 text-[11px] text-text-3">Week</div>
      </div>

      {shiftRows.length === 0 && statusRows.length === 0 ? (
        <div className="p-10 text-center text-[13px] text-text-3">No one in this team yet.</div>
      ) : (
        <>
          {shiftRows.length === 0 && <div className="border-b border-line px-4 py-6 text-[13px] text-text-3">No shifts this week yet.</div>}
          {shiftRows.map(line)}
          {shiftRows.length > 0 && (
            <div className={cn("grid border-y border-line bg-surface-2/60 font-semibold", cols)}>
              <div className="px-4 py-2 text-[12px]">On shift</div>
              {totals.map((n, i) => <div key={days[i]} className="border-l border-line px-3 py-2 text-[13px] tabular-nums">{n}</div>)}
              <div className="border-l border-line px-3 py-2 text-[12px] tabular-nums text-text-2">{totals.reduce((a, b) => a + b, 0)}</div>
            </div>
          )}
          {statusRows.map(line)}
        </>
      )}
    </section>
  );
}
