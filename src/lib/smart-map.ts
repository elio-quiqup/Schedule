// The Smart assign map: every step it goes through, in plain words, with the live numbers behind it.
// The logic itself is smartAssign() in preferences.ts and bestMixes() in cover-hours.ts. Change one, change this.
// OUTCOMES has one step per rule that can fill a cell, so a new rule without a step doesn't compile.
import type { WorkspaceData } from "./use-workspace-data";
import type { TaskTemplate } from "./tasks";
import { allowedTemplates, WEEK_ORDER, WEEKDAY_SHORT, type PrefSettings, type SmartRule } from "./preferences";
import { defaultCoverage, defaultStaffing } from "./week-staffing";
import { isSplit, minFreeOn, mixShifts, peopleNeeded, teamHours } from "./cover-hours";
import { offChatTasks } from "./hour-coverage";
import { DEFAULT_FIXED_OFF } from "./fixed-off";
import { OFF_STEPS, readRules, SHIFT_STEPS, type OffKey, type PeopleKey, type SmartRules } from "./smart-rules";
import { fmtTime } from "./time";

export type MapContext = { team: string; data: WorkspaceData; settings: PrefSettings; tasks: TaskTemplate[] };
export type StepId = SmartRule | "filled" | "order" | "off-owed" | "max" | "minimums" | "hours" | "split" | "report";
export type MapStep = {
  /** The question asked, or what is done. */
  title: string;
  /** What happens on a yes. Steps without one always happen. */
  yes?: string;
  /** What happens on a no. Without one, the next step is tried. */
  no?: string;
  text: string[];
  /** Today's numbers for a team. */
  live?: (c: MapContext) => string[];
  source: string;
  setting?: { label: string; href: string };
  /** This step can pass a limit. */
  over?: boolean;
  /** What reads differently under other rules. Everything else here describes the built-in ones. */
  when?: (r: SmartRules) => Partial<Omit<MapStep, "when">>;
};

const STAFFING = { label: "Staffing and coverage", href: "/settings?tab=staffing" };
const POINTS = { label: "Preferences and scoring", href: "/settings?tab=preferences" };
const ENGINE = "src/lib/preferences.ts, smartAssign()", COVER = "src/lib/cover-hours.ts, bestMixes()";

export const PEOPLE_LABEL: Record<PeopleKey, string> = {
  sent: "People who sent preferences for the week", points: "Most owed points", earliest: "Whoever sent their preferences first",
};
export const OFF_LABEL: Record<OffKey, string> = {
  limit: "A day under the limit of people off", spare: "The day with the most people to spare", weekend: "Weekend before weekday", fewest: "The day with the fewest people off",
};
const inOrder = (labels: string[]) => labels.map((l, i) => `${i + 1}. ${l}`).join(" · ");

export const people = (n: number) => `${n} ${n === 1 ? "person" : "people"}`;
/** "Mon–Fri: 3 · Sat–Sun: 2", with days that say the same joined up. Days without a value are left out. */
export function byDays(value: (weekday: number) => string | null): string {
  const runs: { from: number; to: number; text: string | null }[] = [];
  WEEK_ORDER.forEach((wd) => {
    const text = value(wd), last = runs[runs.length - 1];
    if (last && last.text === text) last.to = wd; else runs.push({ from: wd, to: wd, text });
  });
  return runs.filter((r) => r.text != null).map((r) => (runs.length === 1 ? `Every day: ${r.text}`
    : `${WEEKDAY_SHORT[r.from]}${r.to === r.from ? "" : `–${WEEKDAY_SHORT[r.to]}`}: ${r.text}`)).join(" · ");
}

export const shifts = (c: MapContext) => allowedTemplates({ team_id: c.team }, c.data);
export const crew = (c: MapContext) => c.data.people.filter((p) => p.active && p.workspace_id === c.settings.workspace_id && p.team_id === c.team).length;
/** One line per shift with a number, or `none` when no shift has one. */
const perShift = (c: MapContext, side: "min" | "max", none: string) => {
  const rows = shifts(c).map((t) => ({ t, days: byDays((wd) => { const n = defaultStaffing(c.data, c.team, t.id, wd)[side]; return n == null ? null : `${n}`; }) })).filter((r) => r.days);
  return rows.length ? rows.map((r) => `${r.t.name} · ${r.days}`) : [none];
};
export const needed = (c: MapContext, wd: number) => {
  const tpls = shifts(c), free = tpls.length ? minFreeOn(c.data.teamRules, c.team, wd) : null;
  if (free == null) return tpls.reduce((s, t) => s + (defaultStaffing(c.data, c.team, t.id, wd).min ?? 0), 0);
  return peopleNeeded({ shifts: mixShifts(tpls, (id) => defaultStaffing(c.data, c.team, id, wd), readRules(c.data.smartRules).splitAsked), tasks: offChatTasks(c.tasks, c.team, wd).timed, hours: teamHours(tpls), minFree: free }, crew(c));
};
const dayRoom = (c: MapContext) => [
  `People needed · ${byDays((wd) => `${needed(c, wd)} of ${crew(c)}`)}`,
  `Most people off · ${byDays((wd) => { const m = defaultCoverage(c.data, c.team, wd); return m == null ? null : `${m}`; }) || "no limit"}`,
];

const UNDER_LIMIT = "The day must be empty and under its limit of people off. People on leave count toward that limit.";
const OUTCOMES: Record<SmartRule, MapStep> = {
  "off-fixed": {
    title: "Place fixed days off, for everyone", over: true,
    text: [
      "Fixed days off that people picked or were given go in before anyone's weekly choices.",
      "They count toward the day's limit of people off, but the limit doesn't stop them.",
      "Someone with a fixed day off that week still gets their usual day off as well.",
    ],
    live: (c) => { const f = c.data.fixedOff ?? DEFAULT_FIXED_OFF(c.settings.workspace_id); return [f.enabled ? `${f.days_per_month} a month, on ${WEEKDAY_SHORT[f.weekday]}` : "Turned off, so no new ones are picked"]; },
    source: `${ENGINE}, part 0`, setting: POINTS,
  },
  "off-first": {
    title: "Can they have their 1st-choice day off?", yes: "They get it",
    text: [
      UNDER_LIMIT,
      "It must also be able to spare someone: more people available than needed. If every other free day is as tight or tighter, they still get their choice.",
    ],
    when: (r) => (r.offNeedsSpare ? {} : { text: [UNDER_LIMIT, "The day doesn't need to spare anyone, so a choice can leave it short of people."] }),
    live: dayRoom, source: `${ENGINE}, part 1`, setting: STAFFING,
  },
  "off-second": {
    title: "Can they have their 2nd-choice day off?", yes: "They get it",
    text: ["The same two checks as the 1st choice.", "It is also tried after a 1st choice that was given, when someone is still owed another day off."],
    when: (r) => (r.offSteps.includes("off-first") ? {} : { text: ["The day must be empty, under its limit of people off, and able to spare someone. 1st choices are switched off, so this is the only choice tried."] }),
    live: dayRoom, source: `${ENGINE}, part 1`, setting: STAFFING,
  },
  "off-best": {
    title: "Give the day that can best spare someone", over: true,
    text: [
      "Also for anyone who picked no day off. Days are compared in this order: under the limit of people off, most people to spare, weekend before weekday, fewest people already off.",
      "If every free day is at its limit, the limit is passed so that everyone gets their day off.",
    ],
    when: (r) => ({
      over: r.passOffLimit,
      text: [
        `Also for anyone who picked no day off. Days are compared in this order: ${inOrder(r.offOrder.map((k) => OFF_LABEL[k]))}.`,
        r.passOffLimit ? "If every free day is at its limit, the limit is passed so that everyone gets their day off."
          : "The limit is never passed. If every free day is at its limit, they go without a day off that week and the preview lists them.",
      ],
    }),
    live: dayRoom, source: `${ENGINE}, part 1`, setting: STAFFING,
  },
  "shift-first": {
    title: "Can they have their 1st-choice shift?", yes: "They get it",
    text: ["Asked for each empty day, Monday to Sunday. The shift must be one of the team's, and the day must still be covered afterwards (step 4)."],
    live: (c) => [`The team's shifts · ${shifts(c).map((t) => t.name).join(" · ") || "none"}`],
    source: `${ENGINE}, part 2`, setting: { label: "Teams", href: "/settings?tab=teams" },
  },
  "shift-second": {
    title: "Can they have their 2nd-choice shift?", yes: "They get it",
    text: ["The same checks as the 1st choice."],
    source: `${ENGINE}, part 2`,
  },
  "shift-steady": {
    title: "Does their steady shift fit the day?", yes: "They get it",
    text: [
      "One shift is chosen per person for the whole week, so people without a choice, or who can't get it, don't jump between shifts.",
      "In a team that covers every hour: the shift that fits the most of their empty days, then the one closest to their 1st choice. In other teams: the shift most short of people over the week.",
    ],
    source: `${ENGINE}, part 2`,
  },
  "shift-closest": {
    title: "Is any shift under its maximum?", yes: "They get the closest one",
    text: [
      "In a team that covers every hour: a shift that still covers the day, starting closest to their 1st choice, or to their steady shift if they picked none. If no shift covers the day as well as possible, they still get the closest one.",
      "In other teams: the shift most short of people that day, then the one with the fewest people.",
    ],
    source: `${ENGINE}, part 2`,
  },
  "shift-full": {
    title: "Go past a maximum", over: true,
    text: ["Every shift is full, so they get their 1st choice, or their steady shift if they picked none. The maximum is passed so the day isn't left empty. The preview lists it."],
    when: (r) => (r.passMaximum ? {} : { title: "Leave the day empty", over: false, text: ["Every shift is full. A maximum is never passed, so the day stays empty for them and the preview lists it."] }),
    source: `${ENGINE}, part 2`, setting: STAFFING,
  },
};

export const STEPS: Record<StepId, MapStep> = {
  ...OUTCOMES,
  filled: {
    title: "Does the day already have something?", yes: "It stays as it is", no: "Smart assign fills it",
    text: ["Shifts, days off, leave and sick days already on the schedule are never changed. They still count toward the day's numbers.", "Only the people in view are filled. Filter the schedule to one team to fill only that team."],
    source: ENGINE,
  },
  order: {
    title: "Decide who goes first",
    text: [
      "People who sent preferences for the week go before people who didn't. Then the most owed points, then whoever sent their preferences first, then by name.",
      "The same order is used for days off and for shifts.",
    ],
    when: (r) => ({ text: [`Compared in this order: ${inOrder(r.people.map((k) => PEOPLE_LABEL[k]))}. Then by name.`, "The same order is used for days off and for shifts."] }),
    live: ({ settings: s }) => [
      `Owed points · +${s.p1_miss_points} for missing the 1st choice, +${s.p2_miss_points} more for missing both, −${s.granted_relief_points} for getting the 1st`,
      `Shift counts ${s.shift_weight}%, day off ${100 - s.shift_weight}%`,
      `Counted over the last ${s.lookback_weeks} weeks`,
    ],
    source: `${ENGINE}, "order"; points come from agent_scores() in the database`, setting: POINTS,
  },
  "off-owed": {
    title: "Are they still owed a day off?", no: "On to shifts",
    text: ["The week's days off minus the ones already on the schedule. Leave and sick days are not days off, so they don't use one up."],
    live: ({ settings: s }) => { const n = Math.max(0, 7 - s.working_days_per_week); return [`${n} ${n === 1 ? "day" : "days"} off a week (${s.working_days_per_week} working days), and 1 more in a week with a fixed day off`]; },
    source: `${ENGINE}, part 1`, setting: POINTS,
  },
  max: {
    title: "The shift is under its maximum",
    text: ["A shift at its maximum is never given while another shift still has room."],
    live: (c) => perShift(c, "max", "No shift has a maximum"),
    source: `${ENGINE}, "underMax"; ${COVER}`, setting: STAFFING,
  },
  minimums: {
    title: "The minimums can still be met",
    text: ["Either this shift is short of people, or the people still to place that day can fill every shift that is.", "If a day has too few people for its minimums, the fewest possible places stay short."],
    when: (r) => (r.coverFirst === "minimums" ? {} : { text: ["In a team that covers every hour, the hours come first: among the ways that cover them best, the one that meets the most minimums is used. So a minimum can be missed.", "In other teams nothing changes: the minimums are met first."] }),
    live: (c) => perShift(c, "min", "No shift has a minimum"),
    source: `${ENGINE}, "blocked"; ${COVER}`, setting: STAFFING,
  },
  hours: {
    title: "Every hour keeps enough people free",
    text: [
      "Only for teams with a number set. Free means on shift, not on a break and not on a task that takes them offline.",
      "Every way to spread the day's people over the shifts is compared, and only the ones that cover the hours best stay open. The minimums come first, so an hour can stay low when they use everyone.",
      "In a very big team there are too many ways to compare them all, so the last people are added one by one.",
    ],
    when: (r) => (r.coverFirst === "minimums" ? {} : { text: ["Only for teams with a number set. Free means on shift, not on a break and not on a task that takes them offline.", "Every way to spread the day's people over the shifts is compared, and only the ones that cover the hours best stay open. The hours win over the minimums."] }),
    live: (c) => {
      const on = shifts(c).length ? byDays((wd) => { const n = minFreeOn(c.data.teamRules, c.team, wd); return n == null ? null : `${n} free`; }) : "";
      if (!on) return ["This team has no number set, so this check is skipped"];
      const h = teamHours(shifts(c)), clock = (x: number) => fmtTime(`${String(x % 24).padStart(2, "0")}:00`);
      return [on, ...(h.length ? [`Hours covered · ${clock(h[0])} to ${clock(h[h.length - 1] + 1)}`] : [])];
    },
    source: `${COVER}, thinHours()`, setting: STAFFING,
  },
  split: {
    title: "A split shift is wanted",
    text: ["Only for teams that cover every hour: a split shift goes to someone who picked it as their 1st choice, or where it has a minimum."],
    when: (r) => (r.splitAsked ? {} : { title: "A split shift counts like any other", text: ["Anyone can be given a split shift when it covers the day best, also people who didn't ask for one."] }),
    live: (c) => { const s = shifts(c).filter(isSplit); return [s.length ? `Split shifts · ${s.map((t) => t.name).join(" · ")}` : "This team has no split shifts"]; },
    source: `${ENGINE}, "blocked"`,
  },
  report: {
    title: "List what couldn't be met",
    text: [
      "The preview lists limits that were passed, shifts under their minimum, hours with too few people free, and anyone left without a day off.",
      "Nothing is saved until you press Fill. Undo takes it back.",
    ],
    live: (c) => [`${people(crew(c))} in this team`],
    source: `${ENGINE}, "short", "thin" and "noDayOff"`,
  },
};

/** A step as it reads under these rules. */
export const stepFor = (id: StepId, r: SmartRules): MapStep => { const s = STEPS[id]; return s.when ? { ...s, ...s.when(r) } : s; };

export type Stage = { id: string; title: string; note: string; steps: StepId[]; /** Switched off, so never tried. */ off?: StepId[] };
/** The steps in the order these rules run them. */
export const stagesFor = (r: SmartRules): Stage[] => STAGES.map((s) =>
  s.id === "off" ? { ...s, steps: ["off-owed", ...r.offSteps, "off-best"], off: OFF_STEPS.filter((x) => !r.offSteps.includes(x)) }
    : s.id === "shifts" ? { ...s, steps: [...r.shiftSteps, "shift-closest", "shift-full"], off: SHIFT_STEPS.filter((x) => !r.shiftSteps.includes(x)) }
    : s.id === "cover" && r.coverFirst === "hours" ? { ...s, steps: ["max", "split", "hours", "minimums"] } : s);

/** The built-in order. Together the stages hold every step once. */
export const STAGES: Stage[] = [
  { id: "before", title: "1. Before anyone is placed", note: "Once", steps: ["filled", "order", "off-fixed"] },
  { id: "off", title: "2. Days off", note: "One person at a time, in that order", steps: ["off-owed", "off-first", "off-second", "off-best"] },
  { id: "shifts", title: "3. Shifts", note: "Same order, each empty day", steps: ["shift-first", "shift-second", "shift-steady", "shift-closest", "shift-full"] },
  { id: "cover", title: "4. Can the day still be covered?", note: "Checked for every shift in step 3. The people needed in step 2 follow the same numbers.", steps: ["max", "split", "minimums", "hours"] },
  { id: "after", title: "5. What's left", note: "Once", steps: ["report"] },
];
export const isStep = (id: string | null): id is StepId => !!id && id in STEPS;
