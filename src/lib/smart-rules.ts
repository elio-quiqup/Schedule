// The order and switches Smart assign follows. The built-in ones are DEFAULT_RULES; a workspace can have its own
// (smart_rules in the database, only changed by the owner's Apply). The numbers live in the staffing tables.
export const PEOPLE_KEYS = ["sent", "points", "earliest"] as const;
export const OFF_KEYS = ["limit", "spare", "weekend", "fewest"] as const;
export const SHIFT_STEPS = ["shift-first", "shift-second", "shift-steady"] as const;
export const OFF_STEPS = ["off-first", "off-second"] as const;
export type PeopleKey = (typeof PEOPLE_KEYS)[number];
export type OffKey = (typeof OFF_KEYS)[number];
export type ShiftStep = (typeof SHIFT_STEPS)[number];
export type OffStep = (typeof OFF_STEPS)[number];

export type SmartRules = {
  /** Who goes first. Names settle what's left. */
  people: PeopleKey[];
  /** Day-off choices that are tried. */
  offSteps: OffStep[];
  /** How the best day off is picked when no choice was given. */
  offOrder: OffKey[];
  /** A day-off choice needs a day that can spare someone. */
  offNeedsSpare: boolean;
  /** Go past the limit of people off, so everyone gets their day off. */
  passOffLimit: boolean;
  /** The tries for a shift, in order. "Closest" always comes last. */
  shiftSteps: ShiftStep[];
  /** Go past a shift's maximum when every shift is full, so the day isn't left empty. */
  passMaximum: boolean;
  /** Which wins when both can't be met. Only for teams that keep people free every hour. */
  coverFirst: "minimums" | "hours";
  /** Split shifts only for who asked for one, or where one has a minimum. Same teams. */
  splitAsked: boolean;
};

export const DEFAULT_RULES: SmartRules = {
  people: [...PEOPLE_KEYS], offSteps: [...OFF_STEPS], offOrder: [...OFF_KEYS], offNeedsSpare: true, passOffLimit: true,
  shiftSteps: [...SHIFT_STEPS], passMaximum: true, coverFirst: "minimums", splitAsked: true,
};

/** Rules as saved, made safe to run: anything missing or unknown falls back to the built-in rule. */
export function readRules(raw: unknown): SmartRules {
  const r = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const known = <T extends string>(v: unknown, all: readonly T[]) => [...new Set((v as unknown[]).filter((x): x is T => all.includes(x as T)))];
  const order = <T extends string>(v: unknown, all: readonly T[]) => { const k = Array.isArray(v) ? known(v, all) : []; return [...k, ...all.filter((x) => !k.includes(x))]; };
  const some = <T extends string>(v: unknown, all: readonly T[]) => (Array.isArray(v) ? known(v, all) : [...all]);
  const flag = (v: unknown, d: boolean) => (typeof v === "boolean" ? v : d);
  return {
    people: order(r.people, PEOPLE_KEYS), offSteps: some(r.offSteps, OFF_STEPS), offOrder: order(r.offOrder, OFF_KEYS),
    offNeedsSpare: flag(r.offNeedsSpare, true), passOffLimit: flag(r.passOffLimit, true),
    shiftSteps: some(r.shiftSteps, SHIFT_STEPS), passMaximum: flag(r.passMaximum, true),
    coverFirst: r.coverFirst === "hours" ? "hours" : "minimums", splitAsked: flag(r.splitAsked, true),
  };
}
export const sameRules = (a: SmartRules, b: SmartRules) => JSON.stringify(readRules(a)) === JSON.stringify(readRules(b));
