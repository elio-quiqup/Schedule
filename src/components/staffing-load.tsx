// The staffing numbers added up per day, next to the people there are.
// Shared by this week's staffing and the team defaults in Settings.
import { AlertTriangle } from "lucide-react";
import { cn } from "@/lib/cn";
import type { WeekLoad } from "@/lib/week-load";

export function LoadWarnings({ load }: { load: WeekLoad }) {
  if (!load.needed) return null;
  return (
    <div className="mt-4 grid gap-1.5 text-[12px]" aria-live="polite">
      {load.warnings.map((w) => (
        <p key={w.text} className={cn("flex items-start gap-1.5 rounded-xl px-3 py-2", w.level === "bad" ? "bg-bad/10 text-bad" : "bg-warn/10 text-warn")}>
          <AlertTriangle size={12} className="mt-0.5 shrink-0" /> {w.text}
        </p>
      ))}
      {load.needed <= load.capacity && (
        <p className="px-1 text-text-3">
          {load.needed} shifts needed this week, and the team can work {load.capacity} after days off and leave.
        </p>
      )}
    </div>
  );
}

/** `lead`: empty cells between the label and Monday (the defaults table has an "Every day" column). */
export function LoadRows({ load, lead = 0 }: { load: WeekLoad; lead?: number }) {
  const rows = [
    { label: "People needed", get: (d: WeekLoad["days"][number]) => d.needed, strong: true },
    { label: "Available", get: (d: WeekLoad["days"][number]) => d.available },
    { label: "Can be off", get: (d: WeekLoad["days"][number]) => (d.canBeOff < 0 ? `${-d.canBeOff} short` : d.canBeOff) },
  ];
  return rows.map((r) => (
    <tr key={r.label} className="tabular-nums">
      <td className={cn("py-0.5", r.strong ? "font-medium text-text" : "text-text-3")}>{r.label}</td>
      {Array.from({ length: lead }, (_, i) => <td key={`lead${i}`} />)}
      {load.days.map((d, i) => (
        <td key={i} className={cn("text-center", r.strong && "font-semibold", d.canBeOff < 0 && r.label !== "Available" ? "text-bad" : r.strong ? "text-text" : "text-text-3")}>{r.get(d)}</td>
      ))}
    </tr>
  ));
}
