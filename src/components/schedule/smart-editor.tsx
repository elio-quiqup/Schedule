"use client";
// The draft side of one step on the Smart assign map: its numbers, its order, its switches. Changes the draft only.
import { useState } from "react";
import { ArrowDown, ArrowUp } from "lucide-react";
import { Segmented, Switch } from "@/components/ui";
import { cn } from "@/lib/cn";
import { WEEK_ORDER, WEEKDAY_NAMES, WEEKDAY_SHORT } from "@/lib/preferences";
import { defaultCoverage, defaultStaffing } from "@/lib/week-staffing";
import { NUMBERS, type Draft, type NumKey, type Setup } from "@/lib/smart-draft";
import { OFF_LABEL, PEOPLE_LABEL, shifts, STEPS, type StepId } from "@/lib/smart-map";
import { OFF_STEPS, readRules, SHIFT_STEPS, type OffStep, type ShiftStep, type SmartRules } from "@/lib/smart-rules";
import type { TaskTemplate } from "@/lib/tasks";

/** Steps with nothing of their own to change, and where that is decided instead. */
const FIXED: Partial<Record<StepId, string>> = {
  filled: "Nothing to change here. Cells that already have something always stay.",
  "off-fixed": "Nothing to change here. Fixed days off always go in first. How many there are, and on which day, is set in Settings.",
  "shift-closest": "Nothing to change here. This always comes after the tries above, so nobody is skipped while a shift has room.",
  report: "Nothing to change here. The preview always lists everything that couldn't be met.",
};

export function StepEditor({ step, team, teamName, live, now, tasks, edit }: {
  step: StepId; team: string; teamName: string;
  /** What runs today, and today with the draft on top. */
  live: Setup; now: Setup; tasks: TaskTemplate[];
  edit: (f: (d: Draft) => Draft) => void;
}) {
  const rules = readRules(now.data.smartRules);
  const setRule = (r: Partial<SmartRules>) => edit((d) => ({ ...d, rules: { ...rules, ...r } }));
  const numbers = (...keys: NumKey[]) => (
    <div className="grid gap-2">
      {keys.map((k) => (
        <label key={k} className="flex items-center gap-3 text-[12px]">
          <span className="min-w-0 flex-1">{NUMBERS[k].label}</span>
          <NumberBox value={Number(now.settings[k])} was={Number(live.settings[k])} {...NUMBERS[k]} onChange={(v) => v != null && edit((d) => ({ ...d, settings: { ...d.settings, [k]: v } }))} />
        </label>
      ))}
    </div>
  );
  const maxOff = (
    <Group title={`Most people off, ${teamName}`} hint="Empty means no limit.">
      <Grid rows={[{ id: "off", name: "" }]} cell={(_, wd) => (
        <NumberBox label={`Most people off on ${WEEKDAY_NAMES[wd]}`} empty value={defaultCoverage(now.data, team, wd)} was={defaultCoverage(live.data, team, wd)} min={0} max={200} by={1}
          onChange={(v) => edit((d) => ({ ...d, off: { ...d.off, [`${team}|${wd}`]: v } }))} />
      )} />
    </Group>
  );
  const staffing = (side: "min" | "max") => {
    const tpls = shifts({ team, data: now.data, settings: now.settings, tasks });
    return (
      <Group title={`${side === "min" ? "Minimum" : "Maximum"} people, ${teamName}`} hint={`Empty means no ${side === "min" ? "minimum" : "maximum"}.`}>
        {tpls.length ? (
          <Grid rows={tpls} cell={(tpl, wd) => {
            const at = defaultStaffing(now.data, team, tpl, wd);
            return <NumberBox label={`${tpls.find((t) => t.id === tpl)?.name}, ${WEEKDAY_NAMES[wd]}`} empty value={at[side]} was={defaultStaffing(live.data, team, tpl, wd)[side]} min={0} max={200} by={1}
              onChange={(v) => edit((d) => ({ ...d, staffing: { ...d.staffing, [`${team}|${tpl}|${wd}`]: { ...at, [side]: v } } }))} />;
          }} />
        ) : <p className="text-[12px] text-text-3">This team has no shifts.</p>}
      </Group>
    );
  };
  const which = (
    <Group title="When a day can't meet both" hint="Only for teams that keep people free every hour.">
      <div><Segmented size="sm" value={rules.coverFirst} onChange={(coverFirst) => setRule({ coverFirst })} options={[{ value: "minimums", label: "Minimums win" }, { value: "hours", label: "Hours win" }]} /></div>
    </Group>
  );
  const everyone = <p className="text-[11px] text-text-3">The order and the switches are the same for every team.</p>;

  if (step === "order") return <>
    <Group title="Who goes first"><Order items={rules.people} label={(k) => PEOPLE_LABEL[k]} onChange={(people) => setRule({ people })} last="Then by name" /></Group>
    <Group title="Owed points">{numbers("p1_miss_points", "p2_miss_points", "granted_relief_points", "shift_weight", "lookback_weeks")}
      <p className="text-[11px] text-text-3">Points already given out stay as they are. New amounts count from the next week that is published. The number of weeks counts right away.</p></Group>
    {everyone}
  </>;
  if (step === "off-owed") return <>{numbers("working_days_per_week")}<p className="text-[11px] text-text-3">The same for every team.</p></>;
  if (step === "off-first" || step === "off-second") {
    const on = rules.offSteps.includes(step);
    return <>
      <Toggle label="Try this step" on={on} set={(v) => setRule({ offSteps: OFF_STEPS.filter((s: OffStep) => (s === step ? v : rules.offSteps.includes(s))) })} />
      <Toggle label="Only on a day that can spare someone" on={rules.offNeedsSpare} set={(offNeedsSpare) => setRule({ offNeedsSpare })} hint="For both choices." />
      {maxOff}{everyone}
    </>;
  }
  if (step === "off-best") return <>
    <Group title="How the best day is picked"><Order items={rules.offOrder} label={(k) => OFF_LABEL[k]} onChange={(offOrder) => setRule({ offOrder })} /></Group>
    <Toggle label="Pass the limit when every free day is at it" on={rules.passOffLimit} set={(passOffLimit) => setRule({ passOffLimit })} hint="Off means that person gets no day off that week." />
    {maxOff}{everyone}
  </>;
  if (step === "shift-first" || step === "shift-second" || step === "shift-steady") {
    const on = rules.shiftSteps.includes(step);
    return <>
      <Toggle label="Try this step" on={on} set={(v) => {
        const rest = rules.shiftSteps.filter((s) => s !== step);
        // Back in before whatever the built-in order puts after it, so an order of your own survives.
        const at = rest.findIndex((s) => SHIFT_STEPS.indexOf(s) > SHIFT_STEPS.indexOf(step));
        setRule({ shiftSteps: v ? rest.toSpliced(at < 0 ? rest.length : at, 0, step) : rest });
      }} />
      {rules.shiftSteps.length > 1 && <Group title="Order of the tries"><Order items={rules.shiftSteps} label={(k: ShiftStep) => ({ "shift-first": "1st-choice shift", "shift-second": "2nd-choice shift", "shift-steady": "Their steady shift" })[k]} onChange={(shiftSteps) => setRule({ shiftSteps })} last="Then the closest shift with room" /></Group>}
      {everyone}
    </>;
  }
  if (step === "shift-full") return <>
    <Toggle label="Go past a maximum" on={rules.passMaximum} set={(passMaximum) => setRule({ passMaximum })} hint="Off means the day stays empty for that person, and the preview lists it." />
    {everyone}
  </>;
  if (step === "max") return staffing("max");
  if (step === "minimums") return <>{staffing("min")}{which}</>;
  if (step === "hours") {
    const free = (s: Setup) => { const r = s.data.teamRules.find((x) => x.team_id === team); return { week: r?.min_free ?? null, weekend: r?.min_free_weekend ?? null }; };
    const n = free(now), was = free(live);
    const box = (k: "week" | "weekend", label: string) => (
      <label className={cn("flex items-center gap-3 text-[12px]", k === "weekend" && n.week == null && "opacity-50")}>
        <span className="min-w-0 flex-1">{label}</span>
        <NumberBox label={label} empty disabled={k === "weekend" && n.week == null} value={n[k]} was={was[k]} min={k === "week" ? 1 : 0} max={50} by={1}
          onChange={(v) => edit((d) => ({ ...d, free: { ...d.free, [team]: k === "week" ? { week: v, weekend: v == null ? null : n.weekend } : { ...n, weekend: v } } }))} />
      </label>
    );
    return <>
      <Group title={`People free every hour, ${teamName}`} hint="Leave weekdays empty to skip this check. Empty weekends use the weekday number, and 0 means no check on weekends.">
        <div className="grid gap-2">{box("week", "Monday to Friday")}{box("weekend", "Saturday and Sunday")}</div>
      </Group>
      {which}
    </>;
  }
  if (step === "split") return <>
    <Toggle label="Only for who asked, or where one has a minimum" on={rules.splitAsked} set={(splitAsked) => setRule({ splitAsked })} hint="Only for teams that keep people free every hour." />
    {everyone}
  </>;
  return <p className="text-[12px] text-text-2">{FIXED[step] ?? `Nothing to change for "${STEPS[step].title}".`}</p>;
}

function Group({ title, hint, children }: { title: string; hint?: string; children: React.ReactNode }) {
  return (
    <section aria-label={title} className="grid grid-cols-[minmax(0,1fr)] gap-1.5">
      <h4 className="text-[12px] font-medium">{title}</h4>
      {children}
      {hint && <p className="text-[11px] text-text-3">{hint}</p>}
    </section>
  );
}

function Toggle({ label, hint, on, set }: { label: string; hint?: string; on: boolean; set: (v: boolean) => void }) {
  return (
    <div className="flex items-start gap-3">
      <div className="min-w-0 flex-1 text-[12px]">{label}{hint && <p className="mt-0.5 text-[11px] text-text-3">{hint}</p>}</div>
      <Switch checked={on} onChange={set} label={label} />
    </div>
  );
}

/** A short list to put in order, with buttons, so it works with a keyboard and on a phone. */
function Order<T extends string>({ items, label, onChange, last }: { items: T[]; label: (k: T) => string; onChange: (v: T[]) => void; last?: string }) {
  const move = (i: number, by: number) => { const next = [...items]; [next[i], next[i + by]] = [next[i + by], next[i]]; onChange(next); };
  const btn = "press grid size-7 place-items-center rounded-lg text-text-2 hover:bg-surface-3 hover:text-text disabled:pointer-events-none disabled:opacity-25";
  return (
    <ol className="grid gap-1">
      {items.map((k, i) => (
        <li key={k} className="flex items-center gap-2 rounded-xl border border-line bg-surface-2 py-1 pl-3 pr-1 text-[12px]">
          <span className="tabular-nums text-text-3">{i + 1}.</span>
          <span className="min-w-0 flex-1">{label(k)}</span>
          <button className={btn} disabled={i === 0} onClick={() => move(i, -1)} aria-label={`Move up: ${label(k)}`}><ArrowUp size={13} /></button>
          <button className={btn} disabled={i === items.length - 1} onClick={() => move(i, 1)} aria-label={`Move down: ${label(k)}`}><ArrowDown size={13} /></button>
        </li>
      ))}
      {last && <li className="px-3 text-[11px] text-text-3">{last}</li>}
    </ol>
  );
}

function Grid({ rows, cell }: { rows: { id: string; name: string }[]; cell: (row: string, weekday: number) => React.ReactNode }) {
  const named = rows.some((r) => r.name);
  return (
    <div className="overflow-x-auto">
      <div className={cn("grid items-center gap-1", named ? "min-w-[350px] grid-cols-[minmax(84px,1fr)_repeat(7,34px)]" : "min-w-[260px] grid-cols-7")}>
        {named && <span />}
        {WEEK_ORDER.map((wd) => <span key={wd} className="text-center text-[11px] text-text-3">{WEEKDAY_SHORT[wd]}</span>)}
        {rows.map((r) => [
          named && <span key={r.id} className="pr-1 text-[11px] leading-tight">{r.name}</span>,
          ...WEEK_ORDER.map((wd) => <span key={`${r.id}${wd}`} className="contents">{cell(r.id, wd)}</span>),
        ])}
      </div>
    </div>
  );
}

/** A number, marked when it isn't today's. Typing something that isn't allowed changes nothing. */
function NumberBox({ label, value, was, min, max, by, empty, disabled, onChange }: {
  label: string; value: number | null; was: number | null; min: number; max: number; by: number; empty?: boolean; disabled?: boolean; onChange: (v: number | null) => void;
}) {
  const [typed, setTyped] = useState<string | null>(null);
  const read = (t: string): number | null | undefined => {
    if (!t.trim()) return empty ? null : undefined;
    const n = Number(t.replace(",", "."));
    return Number.isFinite(n) && n >= min && n <= max && (by < 1 || Number.isInteger(n)) ? n : undefined;
  };
  const changed = value !== was, bad = typed != null && read(typed) === undefined;
  return (
    <input
      inputMode={by < 1 ? "decimal" : "numeric"} aria-label={label} aria-invalid={bad || undefined} disabled={disabled} placeholder={empty ? "–" : undefined}
      title={bad ? `Use a number from ${min} to ${max}` : changed ? `Today: ${was ?? "none"}` : undefined}
      value={typed ?? (value == null ? "" : `${value}`)}
      onChange={(e) => { setTyped(e.target.value); const n = read(e.target.value); if (n !== undefined && n !== value) onChange(n); }}
      onFocus={(e) => e.target.select()} onBlur={() => setTyped(null)}
      className={cn("h-8 w-full min-w-0 max-w-16 rounded-lg border bg-surface-2 text-center text-[13px] tabular-nums outline-none placeholder:text-text-3 focus:border-accent/60 max-sm:text-[16px]",
        bad ? "border-bad" : changed ? "border-text font-semibold" : "border-line")}
    />
  );
}
