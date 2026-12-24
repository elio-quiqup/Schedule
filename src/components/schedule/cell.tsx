"use client";
import { memo } from "react";
import { Home, Lock, Globe, Clock3, AlertTriangle } from "lucide-react";
import { KeyIcon } from "../key-icon";
import type { Assignment, LeaveType, OfficeKey, ShiftTemplate, Tag } from "@/lib/types";
import { alpha, describe, halfDayText, overtimeMinutes, segmentsOf } from "./logic";
import { fmtSeg } from "@/lib/time";
import { hours } from "@/lib/time";
import { cn } from "@/lib/cn";

export type CellProps = {
  a: Assignment | undefined;
  selected: boolean;
  active: boolean;
  templates: Map<string, ShiftTemplate>;
  tags: Map<string, Tag>;
  keys: Map<string, OfficeKey>;
  leaveTypes: Map<string, LeaveType>;
  privateNote?: string;
  publicNote?: string;
  keyNotHeld?: boolean;
  justChanged?: boolean;
  /** What was here before a published change ("Was 8 AM–5 PM"). Set only while changes are shown. */
  was?: string;
};

export const Cell = memo(function Cell({
  a, selected, active, templates, tags, keys, leaveTypes, privateNote, publicNote, keyNotHeld, justChanged, was,
}: CellProps) {
  let body: React.ReactNode;
  let style: React.CSSProperties = {};
  let cls = "";

  if (!a) {
    body = <span className="text-text-3/0 group-hover/cell:text-text-3">+</span>;
    cls = "border border-dashed border-transparent group-hover/cell:border-line-strong";
  } else if (a.kind === "shift") {
    const t = a.shift_template_id ? templates.get(a.shift_template_id) : undefined;
    const color = t?.color ?? "#8a8a8a";
    const custom = !!a.segments?.length && !a.partial_leave;
    const split = !was && (a.segments?.length ?? t?.segments.length ?? 0) > 1;
    style = { background: alpha(color, 0.2), boxShadow: `inset 0 0 0 1px ${alpha(color, 0.35)}` };
    const ot = overtimeMinutes(a);
    const half = a.partial_leave;
    const halfTitle = half ? halfDayText(half, leaveTypes) : undefined;
    const halfWord = half?.status === "pending" ? "pending" : (half?.leave_type_id && leaveTypes.get(half.leave_type_id)?.code) || "leave";
    const stacked = !half && !split && !was && ot > 0;
    body = stacked ? (
      // Overtime gets its own line too, so it never cuts off the shift's hours.
      <span className="flex min-w-0 flex-1 flex-col justify-center leading-[1.25]" title={`${describe(a, templates)} · Overtime ${hours(ot)}`}>
        <span className="truncate">{t?.code && <span className="mr-1 font-semibold">{t.code}</span>}{describe(a, templates) || t?.name || "Shift"}</span>
        <span className="flex items-center gap-1 truncate text-[10px] opacity-75"><Clock3 size={9} />+{hours(ot)}{custom && " · custom"}</span>
      </span>
    ) : half && !split && !was ? (
      // A half day off gets its own line, so the hours always show however narrow the column is.
      <span className="flex min-w-0 flex-1 flex-col justify-center leading-[1.25]" title={`${describe(a, templates)} · ${halfTitle}${ot > 0 ? ` · Overtime ${hours(ot)}` : ""}`}>
        <span className="truncate">{t?.code && <span className="mr-1 font-semibold">{t.code}</span>}{describe(a, templates) || t?.name || "Shift"}</span>
        <span className={cn("truncate text-[10px]", half.status === "pending" ? "text-warn" : "opacity-75")}>½ {halfWord}{ot > 0 && ` · +${hours(ot)}`}</span>
      </span>
    ) : (
      <>
        {split ? (
          // A split shift: one line per part, so both parts fit however narrow the column is.
          <span className="flex min-w-0 flex-1 flex-col justify-center text-[11px] leading-[1.25]" title={`${t?.name ?? "Split shift"} · ${describe(a, templates)}`}>
            {segmentsOf(a, templates).map((sg, i) => (
              <span key={i} className="truncate">
                {i === 0 && t?.code && <span className="mr-1 font-semibold">{t.code}</span>}
                <span className={cn(t?.code && "opacity-80")}>{fmtSeg(sg)}</span>
              </span>
            ))}
          </span>
        ) : (
          <span className="min-w-0 flex-1 truncate">
            {t?.code && <span className="mr-1 font-semibold">{t.code}</span>}
            <span className={cn(t?.code && "opacity-80")}>{describe(a, templates) || t?.name || "Shift"}</span>
            {custom && <span className="ml-1 rounded bg-black/20 px-1 text-[10px] uppercase tracking-wide">custom</span>}
          </span>
        )}
        {half && <span title={`${halfTitle}${ot > 0 ? ` · Overtime ${hours(ot)}` : ""}`} className={cn("shrink-0 rounded px-1 text-[10px]", half.status === "pending" ? "bg-warn/20 text-warn" : "bg-black/25")}>½</span>}
        {ot > 0 && !(was && half) && (
          <span className="flex shrink-0 items-center gap-0.5 rounded bg-black/25 px-1 text-[10px]" title={`Overtime ${hours(ot)}`}>
            <Clock3 size={9} />+{hours(ot)}
          </span>
        )}
      </>
    );
  } else if (a.kind === "off") {
    body = <span className="text-text-3">Off</span>;
    cls = "bg-surface-2";
  } else if (a.kind === "sick") {
    body = <span>Sick</span>;
    cls = "bg-sick/15 text-sick";
  } else {
    const lt = a.leave_type_id ? leaveTypes.get(a.leave_type_id) : undefined;
    const color = lt?.color ?? "#6b8afd";
    const pending = a.kind === "pending_leave";
    body = <span className="truncate">{pending ? `Pending · ${lt?.code ?? "leave"}` : lt?.name ?? "Leave"}</span>;
    style = pending
      ? { background: alpha(color, 0.08), boxShadow: `inset 0 0 0 1px ${alpha(color, 0.5)}`, color }
      : { background: alpha(color, 0.18), color };
    if (pending) cls = "[background-image:repeating-linear-gradient(135deg,transparent_0_6px,rgb(255_255_255/0.04)_6px_12px)]";
  }

  const key = a?.key_id ? keys.get(a.key_id) : undefined;
  const tagList = (a?.tag_ids ?? []).map((id) => tags.get(id)).filter(Boolean) as Tag[];

  const iconCount = [a?.location === "remote" && a.kind === "shift", key, privateNote, publicNote].filter(Boolean).length;

  return (
    <div
      className={cn(
        "group/cell relative flex h-[44px] items-center px-1 py-1",
        selected && "z-[1]",
      )}
    >
      <div
        className={cn(
          "relative flex h-full w-full items-center gap-1 overflow-hidden rounded-[9px] px-2 text-[12px] font-medium transition-[box-shadow,transform,opacity] duration-150",
          cls,
          justChanged && "anim-changed",
        )}
        style={style}
      >
        {was ? (
          <span className="flex min-w-0 flex-1 flex-col justify-center leading-[1.25]" title={was}>
            <span className="flex min-w-0 items-center gap-1">{a ? body : <span className="text-text-3">Nothing</span>}</span>
            <span className="truncate text-[10px] font-medium text-warn">{was}</span>
          </span>
        ) : body}
        {/* Two or more icons go in two rows, so the hours keep their room. */}
        <span className={cn("ml-auto shrink-0 items-center gap-0.5 pl-1", iconCount > 1 ? "grid grid-flow-col grid-rows-2 justify-items-center" : "flex")}>
          {a?.location === "remote" && a.kind === "shift" && <Home size={11} className="opacity-75" aria-label="Remote" />}
          {key && (
            <span title={keyNotHeld ? `${key.name} · not held by this person` : key.name} className="relative">
              <KeyIcon size={12} color={key.color} />
              {keyNotHeld && <AlertTriangle size={8} className="absolute -right-1 -top-1 text-warn" />}
            </span>
          )}
          {privateNote && <Lock size={10} className="opacity-70" aria-label="Private note" />}
          {publicNote && <Globe size={10} className="opacity-70" aria-label="Public note" />}
        </span>
        {tagList.length > 0 && (
          <span className={cn("absolute bottom-[3px] flex gap-[3px]", iconCount > 2 ? "right-9" : iconCount === 2 ? "right-6" : "right-2")}>
            {tagList.map((t) => (
              <span key={t.id} title={t.name} className="size-[5px] rounded-full" style={{ background: t.color }} />
            ))}
          </span>
        )}
      </div>
      {was && <div className="pointer-events-none absolute inset-x-1 inset-y-1 rounded-[9px] ring-2 ring-inset ring-warn" />}
      {selected && (
        <div
          className={cn(
            "pointer-events-none absolute inset-[2px] rounded-[11px] bg-accent/8 ring-2",
            active ? "ring-accent" : "ring-accent/55",
          )}
        />
      )}
    </div>
  );
});
