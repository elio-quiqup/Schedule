import { describe, expect, it } from "vitest";
import { toCsv } from "./attendance-report";
import {
  blockSec, blockTable, byPerson, byTemplate, onTime, personTable, ranLate, taskTable, templateTable, timed,
  type ReportTask, type TaskReport,
} from "./task-report";

const base: ReportTask = {
  id: "x", date: "2026-12-19", title: "T", team_id: "cs", template_id: null, assignee_id: null, status: "todo", priority: "normal",
  source: "quick", start_at: null, due_at: null, est_minutes: null, blocked_reason: null, started_at: null, completed_at: null, completed_by: null,
  assistant_ids: [], spent_sec: 0, spent_by: {}, times_blocked: 0,
};
const task = (o: Partial<ReportTask>): ReportTask => ({ ...base, ...o });
const NOW = Date.parse("2026-12-21T10:00:00Z");
const TODAY = "2026-12-21";

const report: TaskReport = {
  tasks: [
    // Ahmad: on time, 30 min, Farah assisting
    task({ id: "a", template_id: "tpl", title: "Callbacks", assignee_id: "ahmad", status: "done", due_at: "2026-12-19T12:00:00Z",
      completed_at: "2026-12-19T11:00:00Z", spent_sec: 1800, spent_by: { ahmad: 1800 }, assistant_ids: ["farah"], est_minutes: 20 }),
    // Farah: done late; Ahmad worked 20 min of it first
    task({ id: "b", template_id: "tpl", title: "Callbacks", assignee_id: "farah", status: "done", due_at: "2026-12-19T09:00:00Z",
      completed_at: "2026-12-19T10:00:00Z", spent_sec: 1800, spent_by: { ahmad: 1200, farah: 600 }, times_blocked: 1, est_minutes: 20 }),
    // Ahmad: blocked, from an earlier day → unfinished, past due → ran late
    task({ id: "c", title: "Stock check", assignee_id: "ahmad", status: "blocked", blocked_reason: "No access", due_at: "2026-12-20T09:00:00Z", date: "2026-12-20" }),
    // Ahmad: today's open task, due later → neither unfinished nor late
    task({ id: "d", title: "Today", assignee_id: "ahmad", date: TODAY, due_at: "2026-12-21T15:00:00Z" }),
    // done with no due time: not in the on-time %
    task({ id: "e", title: "No due", assignee_id: "ahmad", status: "done", completed_at: "2026-12-19T08:00:00Z", spent_sec: 600, spent_by: { ahmad: 600 } }),
    // open task nobody has
    task({ id: "f", title: "Open", date: "2026-12-18" }),
  ],
  blocks: [
    { task_id: "b", person_id: "farah", by: "ahmad", reason: "Waiting on warehouse", at: "2026-12-19T08:00:00Z", ended_at: "2026-12-19T08:45:00Z" },
    { task_id: "c", person_id: "ahmad", by: "ahmad", reason: "No access", at: "2026-12-21T09:00:00Z", ended_at: null },
  ],
};

describe("byPerson", () => {
  const rows = Object.fromEntries(byPerson(report, TODAY).map((r) => [r.person_id, r]));
  it("counts assigned, done, on time and unfinished", () => {
    expect(rows.ahmad).toMatchObject({ assigned: 4, done: 2, onTime: 1, withDue: 1, onTimePct: 1, unfinished: 1 });
    expect(rows.farah).toMatchObject({ assigned: 1, done: 1, onTime: 0, withDue: 1, onTimePct: 0, unfinished: 0 });
  });
  it("splits time by who worked and averages over their done tasks", () => {
    expect(rows.ahmad.spentSec).toBe(1800 + 1200 + 600);
    expect(rows.farah.spentSec).toBe(600);
    expect(rows.ahmad.avgSec).toBe((1800 + 600) / 2);
    expect(rows.farah.avgSec).toBe(1800);
  });
  it("counts blocks and assisting", () => {
    expect(rows.ahmad.blocked).toBe(1);
    expect(rows.farah.blocked).toBe(1);
    expect(rows.farah.assisted).toBe(1);
    expect(rows.ahmad.assisted).toBe(0);
  });
  it("counts a repeating task that closed as Not done as unfinished, never as done", () => {
    const [z] = byPerson({ tasks: [task({ assignee_id: "z", status: "not_done", date: "2026-12-20" })], blocks: [] }, TODAY);
    expect(z).toMatchObject({ assigned: 1, done: 0, unfinished: 1 });
  });
  it("leaves open tasks out of everyone's rows", () => {
    expect(Object.keys(rows).sort()).toEqual(["ahmad", "farah"]);
  });
  it("has no on-time % without a due time", () => {
    const r = byPerson({ tasks: [task({ assignee_id: "z", status: "done", spent_sec: 60 })], blocks: [] }, TODAY);
    expect(r[0].onTimePct).toBeNull();
  });
});

describe("tasks with a start time", () => {
  const rto = (o: Partial<ReportTask>) => task({ start_at: "2026-12-19T10:00:00Z", ...o });
  const done = (started_at: string | null, completed_at: string) => rto({ status: "done", started_at, completed_at });
  it("are on time when they start on time, even if they finish two hours later", () => {
    const t = done("2026-12-19T10:04:00Z", "2026-12-19T12:00:00Z");
    expect([onTime(t), ranLate(t, NOW)]).toEqual([true, false]);
  });
  it("are late when they start late or never start; ticked off without the timer, nobody knows", () => {
    const t = done("2026-12-19T10:20:00Z", "2026-12-19T10:40:00Z"), ticked = done(null, "2026-12-19T12:00:00Z");
    expect([onTime(t), ranLate(t, NOW), ranLate(rto({}), NOW)]).toEqual([false, true, true]);
    expect([timed(ticked), onTime(ticked), ranLate(ticked, NOW)]).toEqual([false, false, false]);
    expect(ranLate(rto({ status: "paused", started_at: "2026-12-19T10:00:00Z" }), NOW)).toBe(false);
  });
});
describe("tasks with a start time and a deadline", () => {
  const both = (o: Partial<ReportTask>) => task({ status: "done", start_at: "2026-12-19T10:00:00Z", due_at: "2026-12-19T12:00:00Z", ...o });
  it("have to keep both", () => {
    const run = (s: string | null, e: string) => onTime(both({ started_at: s && `2026-12-19T${s}:00Z`, completed_at: `2026-12-19T${e}:00Z` }));
    expect([run("10:00", "11:50"), run("10:20", "11:50"), run("10:00", "12:10"), run(null, "11:50")]).toEqual([true, false, false, true]);
  });
  it("are late once the deadline passes, even when they started on time", () => {
    expect(ranLate(both({ status: "in_progress", started_at: "2026-12-19T10:00:00Z" }), NOW)).toBe(true);
  });
});
describe("ranLate", () => {
  it("is late when finished after the due time, or still open past it", () => {
    expect(ranLate(report.tasks[0], NOW)).toBe(false);
    expect(ranLate(report.tasks[1], NOW)).toBe(true);
    expect(ranLate(report.tasks[2], NOW)).toBe(true);
    expect(ranLate(report.tasks[3], NOW)).toBe(false);
    expect(ranLate(report.tasks[4], NOW)).toBe(false);
  });
});

describe("byTemplate", () => {
  const rows = byTemplate(report, NOW, (id) => (id === "tpl" ? { title: "QA callbacks", est: 20 } : null));
  it("groups by template with one-off tasks last", () => {
    expect(rows.map((r) => r.title)).toEqual(["QA callbacks", "One-off tasks"]);
  });
  it("works out done %, average time, estimate and late", () => {
    expect(rows[0]).toMatchObject({ given: 2, done: 2, donePct: 1, avgSec: 1800, estMin: 20, late: 1 });
    expect(rows[1]).toMatchObject({ given: 4, done: 1, donePct: 0.25, avgSec: 600, estMin: null, late: 1 });
  });
  it("falls back to the task title for a deleted template", () => {
    const r = byTemplate({ tasks: [task({ template_id: "gone", title: "Old one" })], blocks: [] }, NOW, () => null);
    expect(r[0].title).toBe("Old one");
  });
});

describe("blocks", () => {
  it("measures a block, up to now while still blocked", () => {
    expect(blockSec(report.blocks[0], NOW)).toBe(45 * 60);
    expect(blockSec(report.blocks[1], NOW)).toBe(60 * 60);
  });
});

describe("export tables", () => {
  const name = (id: string) => ({ ahmad: "Ahmad", farah: "Farah" } as Record<string, string>)[id] ?? "Someone";
  it("have one row per item and headers matching the cells", () => {
    const tables = [
      personTable(byPerson(report, TODAY), name, () => "CS"),
      templateTable(byTemplate(report, NOW, () => null)),
      blockTable(report.blocks, (id) => id, name, "Asia/Beirut", NOW),
      taskTable(report.tasks, name, () => "CS", () => "QA callbacks", "Asia/Beirut"),
    ];
    for (const t of tables) {
      expect(t.widths.length).toBe(t.header.length);
      for (const r of t.rows) expect(r.length).toBe(t.header.length);
    }
    expect(tables[0].rows.length).toBe(2);
    expect(tables[3].rows.length).toBe(6);
  });
  it("write task rows people can read", () => {
    const t = taskTable(report.tasks, name, () => "CS", () => "QA callbacks", "Asia/Beirut");
    const row = t.rows[0];
    expect(row.slice(0, 7)).toEqual(["2026-12-19", "Callbacks", "Done", "Ahmad", "Farah", "CS", "QA callbacks"]);
    expect([row[8], row[9], row[12]]).toEqual(["", t.rows[0][9], 30]);
    expect(row[9]).not.toBe("");
    expect(row[14]).toBe("Yes");
    expect(t.rows[2][15]).toBe("No access");
    expect(t.rows[5][3]).toBe("Open task");
    const b = blockTable(report.blocks, () => "Stock check", name, "Asia/Beirut", NOW);
    expect(b.rows[1].slice(6)).toEqual([60, "Yes"]);
    expect(toCsv(b).split("\r\n")[0]).toContain("Blocked for (min)");
  });
});
