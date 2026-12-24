"use client";
// Theme-aware replacements for native <select>, <input type="time"> and <input type="date">.
import { useEffect, useRef, useState } from "react";
import * as RS from "@radix-ui/react-select";
import * as Popover from "@radix-ui/react-popover";
import {
  addDays, addMonths, endOfMonth, format, isSameDay, isSameMonth, parseISO, startOfMonth, startOfWeek,
} from "date-fns";
import { Check, ChevronDown, ChevronLeft, ChevronRight, Clock3 } from "lucide-react";
import { cn } from "@/lib/cn";

// ── Select ──
export type Option = { value: string; label: string; color?: string };
const EMPTY = "__empty__"; // Radix Select doesn't allow "" as an item value

export function Select({
  value, onChange, options, placeholder, size = "md", className, ariaLabel, disabled,
}: {
  value: string; onChange: (v: string) => void; options: Option[]; placeholder?: string;
  size?: "sm" | "md"; className?: string; ariaLabel?: string; disabled?: boolean;
}) {
  const current = options.find((o) => o.value === value);
  return (
    <RS.Root disabled={disabled} value={value === "" ? EMPTY : value} onValueChange={(v) => onChange(v === EMPTY ? "" : v)}>
      <RS.Trigger
        aria-label={ariaLabel}
        className={cn(
          "press inline-flex min-w-0 items-center gap-2 border border-line bg-surface-2 text-left outline-none disabled:pointer-events-none disabled:opacity-50 hover:border-line-strong focus-visible:border-accent/60 data-[state=open]:border-accent/60",
          size === "sm" ? "h-8 rounded-lg px-2.5 text-[12px]" : "h-10 rounded-xl px-3 text-[13px]",
          className,
        )}
      >
        {current?.color && <span className="size-2 shrink-0 rounded-full" style={{ background: current.color }} />}
        <span className={cn("truncate", !current && "text-text-3")}>{current?.label ?? placeholder ?? "Choose…"}</span>
        <RS.Icon className="ml-auto shrink-0 text-text-3"><ChevronDown size={14} /></RS.Icon>
      </RS.Trigger>
      <RS.Portal>
        <RS.Content position="popper" sideOffset={6} collisionPadding={8} className="menu-panel anim-pop max-h-[min(360px,var(--radix-select-content-available-height))] min-w-[var(--radix-select-trigger-width)] overflow-hidden [transform-origin:var(--radix-select-content-transform-origin)]">
          <RS.Viewport>
            {options.map((o) => (
              <RS.Item key={o.value || EMPTY} value={o.value === "" ? EMPTY : o.value} className="menu-item">
                {o.color && <span className="size-2 shrink-0 rounded-full" style={{ background: o.color }} />}
                <RS.ItemText>{o.label}</RS.ItemText>
                <RS.ItemIndicator className="ml-auto text-accent"><Check size={14} /></RS.ItemIndicator>
              </RS.Item>
            ))}
          </RS.Viewport>
        </RS.Content>
      </RS.Portal>
    </RS.Root>
  );
}

// ── Time ──
// Values are "HH:mm" (24h, what the database and zonedIso use). On screen they read like the
// rest of the app, "9:05 AM". Typing accepts "9", "905", "9:05", "9:05 pm" or "21:05".
const pad = (n: number) => String(n).padStart(2, "0");
function normalizeTime(raw: string): string | null {
  let s = raw.trim().toLowerCase();
  const pm = /p\.?m?\.?$/.test(s), am = /a\.?m?\.?$/.test(s);
  s = s.replace(/\s*[ap]\.?m?\.?$/, "").replace(/[.\s]/g, ":");
  let h: number, m: number;
  const hm = s.match(/^(\d{1,2}):(\d{1,2})$/);
  const digits = s.match(/^(\d{1,4})$/);
  if (hm) { h = +hm[1]; m = +hm[2]; }
  else if (digits) {
    const d = digits[1];
    if (d.length <= 2) { h = +d; m = 0; } else { h = +d.slice(0, d.length - 2); m = +d.slice(-2); }
  } else return null;
  if (pm || am) {
    if (h < 1 || h > 12) return null;
    h = (h % 12) + (pm ? 12 : 0);
  }
  if (h > 24 || m > 59 || (h === 24 && m > 0)) return null;
  return `${pad(h === 24 ? 0 : h)}:${pad(m)}`;
}
/** "21:05" → "9:05 PM" */
export function time12(v: string): string {
  if (!v) return "";
  const [h, m] = v.split(":").map(Number);
  return `${h % 12 || 12}:${pad(m)} ${h < 12 ? "AM" : "PM"}`;
}
const hourLabel = (h: number) => `${h % 12 || 12} ${h < 12 ? "AM" : "PM"}`;

export function TimeInput({
  value, onChange, className, step = 5, ariaLabel, size = "sm", allowEmpty = false, placeholder = "--:--", disabled = false,
}: {
  value: string; onChange: (v: string) => void; className?: string; step?: number; ariaLabel?: string;
  /** sm matches small selects and buttons (h-8); md matches Input (h-10). */
  size?: "sm" | "md";
  /** Clearing the field sets "" (e.g. "no check-out yet"). */
  allowEmpty?: boolean; placeholder?: string; disabled?: boolean;
}) {
  const [text, setText] = useState(time12(value));
  const [open, setOpen] = useState(false);
  const [bad, setBad] = useState(false);
  useEffect(() => setText(time12(value)), [value]);
  const [h, m] = value ? value.split(":").map(Number) : [-1, -1];
  const hourCol = useRef<HTMLDivElement>(null);
  const minCol = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const id = requestAnimationFrame(() => {
      for (const col of [hourCol.current, minCol.current]) {
        (col?.querySelector<HTMLElement>("[data-on=true]") ?? col?.querySelector<HTMLElement>("[data-default=true]"))?.scrollIntoView({ block: "center" });
      }
    });
    return () => cancelAnimationFrame(id);
  }, [open]);

  const commit = () => {
    if (!text.trim() && allowEmpty) { setBad(false); if (value) onChange(""); return; }
    const t = normalizeTime(text);
    if (t) { setBad(false); setText(time12(t)); if (t !== value) onChange(t); }
    else { setBad(true); setText(time12(value)); setTimeout(() => setBad(false), 320); }
  };
  const mins = Array.from({ length: Math.ceil(60 / step) }, (_, i) => i * step);
  if (m >= 0 && !mins.includes(m)) mins.push(m), mins.sort((a, b) => a - b);
  const curH = h >= 0 ? h : 9, curM = m >= 0 ? m : 0;

  return (
    <Popover.Root open={open} onOpenChange={(v) => !disabled && setOpen(v)}>
      <Popover.Anchor asChild>
        <div className={cn(
          "flex items-center border border-line bg-surface-2 transition-colors focus-within:border-accent/60 focus-within:bg-surface hover:border-line-strong",
          size === "md" ? "h-10 rounded-xl" : "h-8 rounded-lg",
          disabled && "pointer-events-none opacity-50",
          bad && "anim-shake border-bad/60", className,
        )}>
          <input
            aria-label={ariaLabel}
            value={text}
            disabled={disabled}
            placeholder={placeholder}
            onChange={(e) => setText(e.target.value)}
            onBlur={commit}
            onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); commit(); } }}
            className={cn("h-full w-full min-w-0 bg-transparent tabular-nums text-text outline-none placeholder:text-text-3",
              size === "md" ? "px-3 text-[13px]" : "px-2.5 text-[13px]")}
          />
          <Popover.Trigger asChild>
            <button type="button" aria-label="Pick a time" disabled={disabled}
              className="press grid h-full w-8 shrink-0 place-items-center text-text-3 hover:text-text">
              <Clock3 size={14} />
            </button>
          </Popover.Trigger>
        </div>
      </Popover.Anchor>
      <Popover.Portal>
        <Popover.Content align="start" sideOffset={6} collisionPadding={8} onOpenAutoFocus={(e) => e.preventDefault()} className="menu-panel anim-pop flex !min-w-0 flex-col p-1.5">
          <div className="flex gap-1">
            {[
              { ref: hourCol, items: Array.from({ length: 24 }, (_, i) => i), on: h, def: curH, fmt: hourLabel, set: (v: number) => onChange(`${pad(v)}:${pad(curM)}`), label: "Hour", w: "w-[68px]" },
              { ref: minCol, items: mins, on: m, def: curM, fmt: (v: number) => pad(v), set: (v: number) => onChange(`${pad(curH)}:${pad(v)}`), label: "Minute", w: "w-12" },
            ].map((col) => (
              <div key={col.label} ref={col.ref} role="listbox" aria-label={col.label} className={cn("h-56 overflow-y-auto [scrollbar-width:none]", col.w)}>
                {col.items.map((v) => (
                  <button
                    type="button"
                    key={v}
                    role="option"
                    aria-selected={v === col.on}
                    data-on={v === col.on}
                    data-default={v === col.def}
                    onClick={() => col.set(v)}
                    className={cn(
                      "press block h-8 w-full rounded-lg text-[13px] tabular-nums",
                      v === col.on ? "bg-accent font-semibold text-accent-ink" : "text-text hover:bg-surface-3",
                    )}
                  >
                    {col.fmt(v)}
                  </button>
                ))}
              </div>
            ))}
          </div>
          {allowEmpty && value && (
            <button type="button" onClick={() => { onChange(""); setOpen(false); }}
              className="press mt-1 h-7 rounded-lg text-[12px] text-text-2 hover:bg-surface-3">Clear</button>
          )}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}

// ── Date ──
export function DatePicker({
  value, onChange, children, align = "end", min,
}: { value?: string; onChange: (iso: string) => void; children: React.ReactNode; align?: "start" | "end" | "center"; /** Earliest day they can pick. */ min?: string }) {
  const [open, setOpen] = useState(false);
  const selected = value ? parseISO(value) : undefined;
  const [month, setMonth] = useState(() => startOfMonth(selected ?? new Date()));
  useEffect(() => { if (open) setMonth(startOfMonth(selected ?? new Date())); }, [open]); // eslint-disable-line react-hooks/exhaustive-deps
  const first = startOfWeek(startOfMonth(month), { weekStartsOn: 1 });
  const last = endOfMonth(month);
  const cells: Date[] = [];
  for (let d = first; d <= last || cells.length % 7; d = addDays(d, 1)) cells.push(d);
  const today = new Date();

  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger asChild>{children}</Popover.Trigger>
      <Popover.Portal>
        <Popover.Content align={align} sideOffset={6} collisionPadding={8} className="menu-panel anim-pop w-[264px] p-3">
          <div className="mb-2 flex items-center">
            <span className="text-[13px] font-semibold">{format(month, "MMMM yyyy")}</span>
            <button type="button" aria-label="Previous month" onClick={() => setMonth(addMonths(month, -1))} className="press ml-auto grid size-7 place-items-center rounded-lg text-text-2 hover:bg-surface-3"><ChevronLeft size={15} /></button>
            <button type="button" aria-label="Next month" onClick={() => setMonth(addMonths(month, 1))} className="press grid size-7 place-items-center rounded-lg text-text-2 hover:bg-surface-3"><ChevronRight size={15} /></button>
          </div>
          <div className="grid grid-cols-7 gap-0.5 text-center">
            {["M", "T", "W", "T", "F", "S", "S"].map((d, i) => <span key={i} className="py-1 text-[11px] font-medium text-text-3">{d}</span>)}
            {cells.map((d) => {
              const on = selected && isSameDay(d, selected);
              return (
                <button
                  key={d.toISOString()}
                  disabled={!!min && format(d, "yyyy-MM-dd") < min}
                  onClick={() => { onChange(format(d, "yyyy-MM-dd")); setOpen(false); }}
                  className={cn(
                    "press grid h-8 place-items-center rounded-lg text-[13px] tabular-nums disabled:pointer-events-none disabled:opacity-35",
                    on ? "bg-accent font-semibold text-accent-ink" : "hover:bg-surface-3",
                    !on && !isSameMonth(d, month) && "text-text-3",
                    !on && isSameDay(d, today) && "font-semibold text-accent",
                  )}
                >
                  {format(d, "d")}
                </button>
              );
            })}
          </div>
          <button onClick={() => { onChange(format(today, "yyyy-MM-dd")); setOpen(false); }} className="press mt-2 h-8 w-full rounded-lg text-[12px] font-medium text-text-2 hover:bg-surface-3">Today</button>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
