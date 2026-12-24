// Task rules as the screens see them. The database enforces the same rules (task_action, task_assign).
import { describe, expect, it } from "vitest";
import {
  BOARD_STATUSES, PRIORITY_ORDER, STATUS_LABEL, allowedActions, canDrop, currentTaskFor, describeEvent, filterTasks,
  fmtDuration, groupByStatus, isOverdue, lateFor, nextStatus, planAssign, planTeamWide, rankAgents, recursOn, sortTasks, splitTeamTasks, teamTaskLine, workedSeconds,
  type Actor, type Task, type TaskAction, type TaskPresence, type TaskStatus, type TaskTemplate,
} from "./tasks";

const now = Date.parse("2026-12-15T10:00:00Z");
const iso = (minAgo: number) => new Date(now - minAgo * 60_000).toISOString();
const CS = "team-cs", FF = "team-ff";
let n = 0;
const task = (over: Partial<Task> = {}): Task => ({
  id: `t${++n}`, workspace_id: "ws", team_id: CS, template_id: null, title: "Task", details: null, date: "2026-12-15",
  assignee_id: "ahmad", status: "todo", priority: "normal", due_at: null, est_minutes: null, blocked_reason: null,
  pause_cause: null, checklist: [], skill_ids: [], source: "quick", status_since: iso(5), started_at: null,
  completed_at: null, completed_by: null, created_by: "elio", created_at: iso(60), updated_at: iso(5),
  assistants: [], worked_seconds: 0, session_started_at: null, comments: 0, checklist_done: 0, checklist_total: 0, offline: true, start_at: null, ...over,
});
const manager: Actor = { id: "elio", manage: true, teamId: null };
const assignee: Actor = { id: "ahmad", manage: false, teamId: CS };
const assistant: Actor = { id: "farah", manage: false, teamId: CS };
const teammate: Actor = { id: "charbel", manage: false, teamId: CS };
const outsider: Actor = { id: "omar", manage: false, teamId: FF };

const STATUSES: TaskStatus[] = ["todo", "in_progress", "paused", "blocked", "done", "not_done", "cancelled"];
const ACTIONS: TaskAction[] = ["claim", "start", "pause", "block", "unblock", "complete", "reopen", "cancel"];

describe("nextStatus", () => {
  // Rows: action. Columns: todo, in_progress, paused, blocked, done, not_done, cancelled. Assigned, never started.
  const table: Record<TaskAction, (TaskStatus | null)[]> = {
    claim: [null, null, null, null, null, null, null],
    start: ["in_progress", null, "in_progress", "in_progress", null, null, null],
    pause: [null, "paused", null, null, null, null, null],
    block: ["blocked", "blocked", "blocked", null, null, null, null],
    unblock: [null, null, null, "todo", null, null, null],
    complete: ["done", "done", "done", "done", null, "done", null],
    reopen: [null, null, null, null, "todo", "todo", "todo"],
    cancel: ["cancelled", "cancelled", "cancelled", "cancelled", "cancelled", "cancelled", null],
  };
  it("covers every action from every status", () => {
    for (const a of ACTIONS) {
      expect(STATUSES.map((s) => nextStatus({ status: s, started_at: null, assignee_id: "ahmad" }, a)), a).toEqual(table[a]);
    }
  });
  it("goes back to Paused, not To do, once the task was started", () => {
    expect(nextStatus({ status: "blocked", started_at: iso(30), assignee_id: "ahmad" }, "unblock")).toBe("paused");
    expect(nextStatus({ status: "done", started_at: iso(30), assignee_id: "ahmad" }, "reopen")).toBe("paused");
    expect(nextStatus({ status: "cancelled", started_at: iso(30), assignee_id: "ahmad" }, "reopen")).toBe("paused");
  });
  it("claims only an open task that is to do, paused or blocked, and keeps its status", () => {
    expect(STATUSES.map((s) => nextStatus({ status: s, started_at: null, assignee_id: null }, "claim")))
      .toEqual(["todo", null, "paused", "blocked", null, null, null]);
  });
  it("cannot start a task nobody has", () => {
    expect(nextStatus({ status: "todo", started_at: null, assignee_id: null }, "start")).toBeNull();
    expect(nextStatus({ status: "todo", started_at: null, assignee_id: null }, "complete")).toBe("done");
  });
});

describe("allowedActions", () => {
  it("lets the assignee change the status but not remove", () => {
    expect(allowedActions(task(), assignee)).toEqual(["start", "block", "complete"]);
    expect(allowedActions(task({ status: "in_progress" }), assignee)).toEqual(["pause", "block", "complete"]);
    expect(allowedActions(task({ status: "paused" }), assignee)).toEqual(["start", "block", "complete"]);
    expect(allowedActions(task({ status: "blocked" }), assignee)).toEqual(["start", "unblock", "complete"]);
    expect(allowedActions(task({ status: "done" }), assignee)).toEqual(["reopen"]);
    expect(allowedActions(task({ status: "not_done" }), assignee)).toEqual(["complete", "reopen"]);
    expect(allowedActions(task({ status: "cancelled" }), assignee)).toEqual([]);
  });
  it("lets a manager do everything, including remove and bring back", () => {
    expect(allowedActions(task(), manager)).toEqual(["start", "block", "complete", "cancel"]);
    expect(allowedActions(task({ status: "done" }), manager)).toEqual(["reopen", "cancel"]);
    expect(allowedActions(task({ status: "cancelled" }), manager)).toEqual(["reopen"]);
  });
  it("gives an assisting person no status actions", () => {
    expect(allowedActions(task({ status: "in_progress", assistants: ["farah"] }), assistant)).toEqual([]);
  });
  it("gives a teammate and someone from another team nothing on an assigned task", () => {
    expect(allowedActions(task(), teammate)).toEqual([]);
    expect(allowedActions(task(), outsider)).toEqual([]);
  });
  it("lets the task's team take an open task, and nobody else except managers", () => {
    const open = task({ assignee_id: null });
    expect(allowedActions(open, teammate)).toEqual(["claim"]);
    expect(allowedActions(open, outsider)).toEqual([]);
    expect(allowedActions(open, { id: "x", manage: false, teamId: null })).toEqual([]);
    expect(allowedActions(task({ assignee_id: null, team_id: null }), { id: "x", manage: false, teamId: null })).toEqual([]);
    expect(allowedActions(open, manager)).toEqual(["claim", "block", "complete", "cancel"]);
    expect(allowedActions(task({ assignee_id: null, status: "done" }), teammate)).toEqual([]);
    expect(allowedActions(task({ assignee_id: null, status: "not_done" }), teammate)).toEqual([]);
  });
});

describe("canDrop", () => {
  it("maps a column to the action that gets there", () => {
    const t = task();
    expect(canDrop(t, "in_progress", assignee)).toBe("start");
    expect(canDrop(t, "blocked", assignee)).toBe("block");
    expect(canDrop(t, "done", assignee)).toBe("complete");
    expect(canDrop(t, "paused", assignee)).toBeNull();
    expect(canDrop(t, "todo", assignee)).toBeNull();
    expect(canDrop(task({ status: "in_progress" }), "paused", assignee)).toBe("pause");
  });
  it("sends a blocked or done task back to the right column", () => {
    expect(canDrop(task({ status: "blocked" }), "todo", assignee)).toBe("unblock");
    expect(canDrop(task({ status: "blocked" }), "paused", assignee)).toBeNull();
    expect(canDrop(task({ status: "blocked", started_at: iso(20) }), "paused", assignee)).toBe("unblock");
    expect(canDrop(task({ status: "done", started_at: iso(20) }), "paused", assignee)).toBe("reopen");
    expect(canDrop(task({ status: "done" }), "todo", assignee)).toBe("reopen");
  });
  it("refuses people who may not change the status, and never claims by dragging", () => {
    expect(BOARD_STATUSES.map((s) => canDrop(task(), s, teammate))).toEqual([null, null, null, null, null]);
    expect(BOARD_STATUSES.map((s) => canDrop(task({ assistants: ["farah"] }), s, assistant))).toEqual([null, null, null, null, null]);
    expect(BOARD_STATUSES.map((s) => canDrop(task({ assignee_id: null }), s, teammate))).toEqual([null, null, null, null, null]);
    expect(canDrop(task({ assignee_id: null }), "in_progress", manager)).toBeNull();
  });
  it("lets only managers remove", () => {
    expect(canDrop(task(), "cancelled", manager)).toBe("cancel");
    expect(canDrop(task(), "cancelled", assignee)).toBeNull();
  });
});

describe("planAssign", () => {
  const CS = "cs", FF = "ff";
  const people = [
    { id: "a", name: "Ahmad", load: 2, team_id: CS }, { id: "f", name: "Farah", load: 0, team_id: CS },
    { id: "c", name: "Charbel", load: 0, team_id: CS },
  ];
  const T = (...ids: string[]) => ids.map((id) => ({ id, team_id: CS }));
  it("each: everyone gets every template", () => {
    const p = planAssign("each", T("t1", "t2"), people, []);
    expect(p.pairs).toHaveLength(6);
    expect(p.skipped).toBe(0);
    expect(p.pairs.filter((x) => x.assignee_id === "a").map((x) => x.template_id)).toEqual(["t1", "t2"]);
  });
  it("each: skips a template a person already has that day", () => {
    const p = planAssign("each", T("t1", "t2"), people, [{ template_id: "t1", assignee_id: "a" }, { template_id: "t9", assignee_id: "f" }, { template_id: null, assignee_id: "f" }]);
    expect(p.pairs).toHaveLength(5);
    expect(p.skipped).toBe(1);
    expect(p.pairs).not.toContainEqual({ template_id: "t1", assignee_id: "a" });
  });
  it("spread: lightest load first, counting what this batch gives out; ties go by name", () => {
    const p = planAssign("spread", T("t1", "t2", "t3", "t4"), people, []);
    // loads a2 c0 f0 → Charbel (tie with Farah, by name) → c1; Farah → f1; Charbel (tie, by name) → c2; Farah (1 < 2)
    expect(p.pairs.map((x) => x.assignee_id)).toEqual(["c", "f", "c", "f"]);
    expect(p.skipped).toBe(0);
  });
  it("spread: keeps each task in its own team when someone from that team is ticked", () => {
    const mixed = [...people, { id: "j", name: "Jamila", load: 0, team_id: FF }];
    const p = planAssign("spread", [{ id: "cs1", team_id: CS }, { id: "ff1", team_id: FF }, { id: "ff2", team_id: FF }], mixed, []);
    expect(p.pairs).toEqual([
      { template_id: "cs1", assignee_id: "c" }, { template_id: "ff1", assignee_id: "j" }, { template_id: "ff2", assignee_id: "j" },
    ]);
  });
  it("spread: falls back to everyone ticked when nobody from the template's team is", () => {
    const p = planAssign("spread", [{ id: "ff1", team_id: FF }, { id: "x", team_id: null }], people, []);
    expect(p.pairs).toEqual([{ template_id: "ff1", assignee_id: "c" }, { template_id: "x", assignee_id: "f" }]);
  });
  it("spread: a template any ticked person already has is skipped, so assigning twice adds nothing", () => {
    // Charbel's load already counts the t1 he has
    const loaded = people.map((x) => (x.id === "c" ? { ...x, load: 1 } : x));
    const p = planAssign("spread", T("t1", "t2"), loaded, [{ template_id: "t1", assignee_id: "c" }]);
    expect(p.pairs).toEqual([{ template_id: "t2", assignee_id: "f" }]);
    expect(p.skipped).toBe(1);
    const again = planAssign("spread", T("t1", "t2"), loaded, [...p.pairs, { template_id: "t1", assignee_id: "c" }]);
    expect(again).toEqual({ pairs: [], skipped: 2 });
  });
  it("open: one unassigned task per template, people ignored", () => {
    const p = planAssign("open", T("t1", "t2"), people, [{ template_id: "t1", assignee_id: null }, { template_id: "t2", assignee_id: "a" }]);
    expect(p.pairs).toEqual([{ template_id: "t2", assignee_id: null }]);
    expect(p.skipped).toBe(1);
    expect(planAssign("open", T("t1"), [], []).pairs).toEqual([{ template_id: "t1", assignee_id: null }]);
  });
  it("creates nothing without people or templates", () => {
    expect(planAssign("each", T("t1"), [], [])).toEqual({ pairs: [], skipped: 0 });
    expect(planAssign("spread", T("t1"), [], [])).toEqual({ pairs: [], skipped: 0 });
    expect(planAssign("each", [], people, [])).toEqual({ pairs: [], skipped: 0 });
  });
  it("ignores a template or person ticked twice", () => {
    expect(planAssign("each", T("t1", "t1"), [people[0], people[0]], [])).toEqual({ pairs: [{ template_id: "t1", assignee_id: "a" }], skipped: 0 });
  });
});

describe("filterTasks", () => {
  const a = task({ title: "Refund queue", assignee_id: "ahmad" });
  const b = task({ title: "Call backs", details: "Check the REFUND list", assignee_id: "farah", status: "blocked", team_id: FF, assistants: ["ahmad"] });
  const c = task({ title: "Inbox sweep", assignee_id: null, status: "done" });
  const all = [a, b, c];
  it("keeps everything with no filter, or with the 'all' choices", () => {
    expect(filterTasks(all, {})).toEqual(all);
    expect(filterTasks(all, { team: "all", person: "all", statuses: [], q: "  " })).toEqual(all);
  });
  it("filters by team", () => expect(filterTasks(all, { team: FF })).toEqual([b]));
  it("filters by person, and 'open' means nobody has it", () => {
    expect(filterTasks(all, { person: "ahmad" })).toEqual([a]);
    expect(filterTasks(all, { person: "open" })).toEqual([c]);
  });
  it("filters by statuses", () => expect(filterTasks(all, { statuses: ["blocked", "done"] })).toEqual([b, c]));
  it("searches title and details, any case", () => {
    expect(filterTasks(all, { q: "refund" })).toEqual([a, b]);
    expect(filterTasks(all, { q: "SWEEP" })).toEqual([c]);
  });
  it("mine: tasks the person owns or assists on", () => {
    expect(filterTasks(all, { mine: "ahmad" })).toEqual([a, b]);
    expect(filterTasks(all, { mine: "farah" })).toEqual([b]);
  });
  it("combines filters", () => expect(filterTasks(all, { mine: "ahmad", team: FF, q: "call" })).toEqual([b]));
});

describe("sortTasks and groupByStatus", () => {
  it("puts in progress first, then overdue, priority, due time, title", () => {
    const low = task({ title: "Low", priority: "low" });
    const urgent = task({ title: "Urgent", priority: "urgent" });
    const overdue = task({ title: "Overdue", priority: "low", due_at: iso(10) });
    const working = task({ title: "Working", priority: "low", status: "in_progress" });
    const dueSoon = task({ title: "Zed", due_at: iso(-30) });
    const dueLater = task({ title: "Alpha", due_at: iso(-90) });
    const noDueB = task({ title: "Beta" }), noDueA = task({ title: "Able" });
    const input = [low, noDueB, dueLater, urgent, overdue, noDueA, working, dueSoon];
    const copy = [...input];
    expect(sortTasks(input, now).map((t) => t.title)).toEqual(["Working", "Overdue", "Urgent", "Zed", "Alpha", "Able", "Beta", "Low"]);
    expect(input).toEqual(copy);
  });
  it("does not treat a finished task as overdue", () => {
    const done = task({ title: "Done", status: "done", due_at: iso(10) });
    const todo = task({ title: "Todo", priority: "high" });
    expect(sortTasks([done, todo], now).map((t) => t.title)).toEqual(["Todo", "Done"]);
  });
  it("groups by status with every status present", () => {
    const g = groupByStatus([task(), task({ status: "done" }), task()]);
    expect(Object.keys(g).sort()).toEqual([...STATUSES].sort());
    expect([g.todo.length, g.done.length, g.blocked.length]).toEqual([2, 1, 0]);
  });
  it("orders priorities most pressing first and labels a removed task", () => {
    expect(PRIORITY_ORDER).toEqual(["urgent", "high", "normal", "low"]);
    expect(STATUS_LABEL.cancelled).toBe("Removed");
  });
});

describe("time", () => {
  it("adds the running session to the finished ones", () => {
    expect(workedSeconds(task({ worked_seconds: 600 }), now)).toBe(600);
    expect(workedSeconds(task({ worked_seconds: 600, session_started_at: iso(5) }), now)).toBe(900);
    expect(workedSeconds(task({ worked_seconds: 0, session_started_at: iso(-1) }), now)).toBe(0); // clock skew
  });
  it("formats durations", () => {
    expect([0, 59, 60, 45 * 60, 3600, 3900, 2 * 3600 + 30 * 60].map(fmtDuration)).toEqual(["0m", "0m", "1m", "45m", "1h 00m", "1h 05m", "2h 30m"]);
  });
  it("is overdue only after the due time and while unfinished", () => {
    expect(isOverdue(task({ due_at: iso(1) }), now)).toBe(true);
    expect(isOverdue(task({ due_at: iso(-1) }), now)).toBe(false);
    expect(isOverdue(task(), now)).toBe(false);
    expect(isOverdue(task({ due_at: iso(1), status: "blocked" }), now)).toBe(true);
    expect(isOverdue(task({ due_at: iso(1), status: "done" }), now)).toBe(false);
    expect(isOverdue(task({ due_at: iso(1), status: "not_done" }), now)).toBe(false);
    expect(isOverdue(task({ due_at: iso(1), status: "cancelled" }), now)).toBe(false);
  });
  it("a start time is missed when nobody started within 5 minutes, however long the work takes", () => {
    const start = (min: number, over: Partial<Task> = {}) => isOverdue(task({ start_at: iso(min), ...over }), now);
    expect([start(4), start(6), start(6, { status: "blocked" })]).toEqual([false, true, true]);
    expect(start(120, { status: "in_progress", started_at: iso(119) })).toBe(false);
    expect(start(120, { status: "paused", started_at: iso(119) })).toBe(false);
  });
  it("with a start and a deadline, says which one was missed; the deadline wins", () => {
    const late = (s: number, d: number, over: Partial<Task> = {}) => lateFor(task({ start_at: iso(s), due_at: iso(d), ...over }), now);
    expect([late(-60, -120), late(10, -60), late(120, 10)]).toEqual([null, "start", "due"]);
    expect(late(120, -10, { status: "in_progress", started_at: iso(100) })).toBeNull();
    expect(late(120, 10, { status: "in_progress", started_at: iso(119) })).toBe("due");
  });
});

describe("rankAgents", () => {
  const p = (person_id: string, working: boolean | null, open_tasks: number, skill_ids: string[] = []) =>
    ({ person_id, name: person_id, working, open_tasks, skill_ids });
  it("orders by skills, then on shift, then load, then name", () => {
    const r = rankAgents(["refunds", "arabic"], [
      p("noskill", true, 0), p("off", false, 0, ["refunds", "arabic"]), p("busy", true, 4, ["refunds", "arabic", "calls"]),
      p("unknown", null, 0, ["arabic", "refunds"]), p("light", true, 1, ["refunds", "arabic"]), p("half", true, 0, ["refunds"]),
      p("alight", true, 1, ["refunds", "arabic"]),
    ]);
    expect(r.map((x) => x.person_id)).toEqual(["alight", "light", "busy", "unknown", "off", "half", "noskill"]);
    expect(r.filter((x) => x.suggested).map((x) => x.person_id)).toEqual(["alight", "light", "busy", "unknown"]);
    expect(r[0]).toEqual({ person_id: "alight", hasSkills: true, working: true, load: 1, suggested: true });
  });
  it("counts everyone as skilled when no skill is asked for", () => {
    const r = rankAgents([], [p("b", false, 0), p("a", true, 3)]);
    expect(r.map((x) => [x.person_id, x.hasSkills, x.suggested])).toEqual([["a", true, true], ["b", true, false]]);
  });
});

describe("recursOn", () => {
  const tpl = (over: Partial<TaskTemplate> = {}): TaskTemplate => ({
    id: "tpl", workspace_id: "ws", team_id: CS, title: "Morning check", instructions: null, priority: "normal", due_time: null,
    est_minutes: null, checklist: [], skill_ids: [], repeat_weekdays: [1, 3], repeat_person_ids: [], repeat_from: null,
    repeat_until: null, sort: 0, archived: false, offline: true, start_time: null, ...over,
  });
  it("follows the weekdays (0 = Sunday)", () => {
    expect(recursOn(tpl(), "2026-12-14")).toBe(true);  // Monday
    expect(recursOn(tpl(), "2026-12-15")).toBe(false); // Tuesday
    expect(recursOn(tpl(), "2026-12-16")).toBe(true);  // Wednesday
    expect(recursOn(tpl({ repeat_weekdays: [0] }), "2026-12-13")).toBe(true); // Sunday
    expect(recursOn(tpl({ repeat_weekdays: [] }), "2026-12-14")).toBe(false);
  });
  it("stays inside from and until, both included", () => {
    const t = tpl({ repeat_from: "2026-12-14", repeat_until: "2026-12-16" });
    expect(["2026-12-07", "2026-12-14", "2026-12-16", "2026-12-21"].map((d) => recursOn(t, d))).toEqual([false, true, true, false]);
  });
  it("never repeats an archived template", () => expect(recursOn(tpl({ archived: true }), "2026-12-14")).toBe(false));
});

describe("currentTaskFor", () => {
  const row = (person_id: string, task_id: string, status: TaskStatus, role: "assignee" | "assisting" = "assignee") =>
    ({ person_id, task_id, title: task_id, status, since: iso(3), role, blocked_reason: null, pause_cause: null });
  const p: TaskPresence = {
    date: "2026-12-15", counts: [],
    rows: [
      row("ahmad", "assist", "in_progress", "assisting"), row("ahmad", "own", "in_progress"),
      row("farah", "paused", "paused"), row("farah", "assist", "in_progress", "assisting"),
      row("charbel", "blocked", "blocked"),
    ],
  };
  it("prefers the person's own task in progress", () => expect(currentTaskFor(p, "ahmad")?.task_id).toBe("own"));
  it("then a task they assist on", () => expect(currentTaskFor(p, "farah")?.task_id).toBe("assist"));
  it("then their paused or blocked task", () => expect(currentTaskFor(p, "charbel")?.task_id).toBe("blocked"));
  it("is null for nobody, and before the data arrives", () => {
    expect(currentTaskFor(p, "omar")).toBeNull();
    expect(currentTaskFor(undefined, "ahmad")).toBeNull();
  });
});

describe("describeEvent", () => {
  const name = (id: string | null) => (id ? id[0].toUpperCase() + id.slice(1) : "Someone");
  const ev = (action: string, detail: Record<string, unknown> | null = null, actor_id: string | null = "elio") =>
    describeEvent({ id: 1, action, at: iso(1), actor_id, detail }, name);
  it("writes a line for each kind of change", () => {
    expect(ev("reassigned", { from: "ahmad", to: "farah" })).toBe("Elio moved this from Ahmad to Farah");
    expect(ev("reassigned", { from: "ahmad", to: null })).toBe("Elio made this an open task (it was with Ahmad)");
    expect(ev("assigned", { to: "ahmad" })).toBe("Elio gave this to Ahmad");
    expect(ev("assigned", { to: "ahmad" }, null)).toBe("Given to Ahmad by the repeating template");
    expect(ev("claimed", null, "ahmad")).toBe("Ahmad took this task");
    expect(ev("paused", { cause: "manual" }, "ahmad")).toBe("Ahmad paused");
    expect(ev("paused", { cause: "break" }, "ahmad")).toBe("Paused: Ahmad on break");
    expect(ev("paused", { cause: "reassigned" })).toBe("Paused: given to someone else");
    // A manager starting Ahmad's other task is the actor: the line must not name the manager.
    expect(ev("paused", { cause: "switched" })).toBe("Paused: another task was started");
    expect(ev("paused", { cause: "check_out" }, "ahmad")).toBe("Paused: Ahmad checked out");
    expect(ev("blocked", { reason: "Waiting for finance" }, "ahmad")).toBe("Ahmad marked this blocked: Waiting for finance");
    expect(ev("checklist", { index: 2, done: true }, "farah")).toBe("Farah ticked step 3");
    expect(ev("checklist", { index: 0, done: false }, "farah")).toBe("Farah unticked step 1");
    expect(ev("comment", { body: "On it" }, "farah")).toBe("Farah: On it");
    expect(ev("day_closed", { from: "todo" }, null)).toBe("Closed as Not done: its day ended");
    expect(ev("cancelled")).toBe("Elio removed this task");
    expect(ev("created")).toBe("Elio created this task");
    expect(ev("created", { skipped_person: "ahmad" }, null)).toBe("Created from a repeating template. Ahmad is not scheduled that day, so it was left open");
    expect(ev("something_new")).toBe("Elio something new");
  });
});

describe("whole-team tasks", () => {
  const part = (assignee_id: string, status: TaskStatus, over: Partial<Task> = {}) => task({ assignee_id, status, team_wide: true, template_id: "fleet", ...over });
  const one = (...s: TaskStatus[]) => splitTeamTasks(s.map((x, i) => part(`p${i}`, x))).groups[0];
  it("are one card per day, and leave other tasks alone", () => {
    const { groups, rest } = splitTeamTasks([part("a", "done"), task(), part("b", "todo"), part("a", "todo", { date: "2026-12-16" })]);
    expect(groups.map((g) => [g.done, g.parts.length])).toEqual([[1, 2], [0, 1]]);
    expect(rest).toHaveLength(1);
  });
  it("are done only when everyone is, and not done when the day closed on somebody", () => {
    expect([one("todo", "todo"), one("done", "todo"), one("done", "done"), one("done", "not_done"), one("blocked", "todo")].map((g) => g.status))
      .toEqual(["todo", "in_progress", "done", "not_done", "in_progress"]);
    expect(teamTaskLine(one("done", "todo", "in_progress", "todo").parts)).toBe("1 working on it · 2 not started");
  });
  it("go to everyone on shift in the team who has no part yet", () => {
    const people = [{ id: "a", team_id: CS, working: true }, { id: "b", team_id: CS, working: false }, { id: "c", team_id: CS, working: null }, { id: "d", team_id: FF, working: true }];
    expect(planTeamWide([{ id: "t", team_id: CS }], people, [{ template_id: "t", assignee_id: "a" }])).toEqual({ pairs: [{ template_id: "t", assignee_id: "c" }], skipped: 0 });
    expect(planTeamWide([{ id: "t", team_id: "x" }], people, [])).toEqual({ pairs: [], skipped: 1 });
  });
});
