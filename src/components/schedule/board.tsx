"use client";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import * as CM from "@radix-ui/react-context-menu";
import * as Tooltip from "@radix-ui/react-tooltip";
import * as Dropdown from "@radix-ui/react-dropdown-menu";
import { addDays, format, parseISO } from "date-fns";
import { toast } from "sonner";
import {
  ChevronLeft, ChevronRight, Copy, Redo2, Undo2, Search, KeyRound, Home, Building2, Tag as TagIcon, CalendarOff,
  Plane, Thermometer, Hourglass, Eraser, ClipboardPaste, Pencil, StickyNote, AlertTriangle, Check, Clock3, MousePointer2,
  ChevronDown, Send, Users, CalendarDays, LayoutList, Grid2x2Plus, SlidersHorizontal, CalendarCheck2,
  MoreHorizontal, Eye, EyeOff, ArrowLeftRight, X, Repeat, ListOrdered, User, History, UserCheck, CircleHelp,
} from "lucide-react";
import { KeyIcon } from "../key-icon";
import { useApp } from "@/components/app-context";
import { Button, Modal, Skeleton } from "@/components/ui";
import { supabase } from "@/lib/supabase/client";
import { useWorkspaceData } from "@/lib/use-workspace-data";
import { can, type Assignment, type Kind, type Person, type ShiftTemplate, type Week } from "@/lib/types";
import { iso, weekDays, weekStartOf, weekdayIndex, hours, fmtTime } from "@/lib/time";
import { offChatTasks } from "@/lib/hour-coverage";
import { cellShift, minFreeOn, teamHours, thinHours, thinText, type ThinHour } from "@/lib/cover-hours";
import { useTaskTemplates } from "@/lib/tasks-data";
import type { TaskTemplate } from "@/lib/tasks";
import { cn } from "@/lib/cn";
import { Cell } from "./cell";
import { CellEditor, type EditorSave } from "./cell-editor";
import { ShiftCounts } from "./shift-counts";
import { StaffingDialog } from "./staffing-dialog";
import { applyWeekOverrides, NO_OVERRIDES, type WeekOverrides, type WeekCoverage, type WeekStaffing } from "@/lib/week-staffing";
import { DatePicker } from "@/components/pickers";
import { DEFAULT_SETTINGS, WEEKDAY_SHORT, allowedTemplates, smartAssign, type OutcomeRow, type PrefSettings, type Preference, type SmartResult } from "@/lib/preferences";
import { ScheduleTabs } from "./tabs";
import { RequestDialog, cellLabel } from "./swaps-view";
import { PreferencesPanel } from "@/components/preferences-page";
import { RecurringDialog } from "./recurring-dialog";
import { PublishDialog, SeenDialog, useWeekChanges } from "./changes";
import { wasText } from "@/lib/schedule-changes";
import { loadReasons, saveReasons, stillHolds, type SavedWhy } from "@/lib/smart-reasons";
import { WhyLines } from "./why";
import {
  blankAssignment, cellKey, heldBy, keyFlags, overtimeMinutes, splitKey, staffingFor, toRow, withoutHalfDay, workedMinutes,
} from "./logic";

type Change = { key: string; before: Assignment | null; after: Assignment | null };
type Pos = { r: number; c: number };
type MenuTarget = { type: "cell" } | { type: "person"; personId: string } | { type: "day"; date: string } | { type: "swap"; date: string } | null;
type NoteMap = Map<string, { private?: string; public?: string }>;

// What the board last showed, kept while you move around the app, so coming back to the
// schedule shows it at once (then refreshes quietly) instead of loading from blank.
type WeekSnap = {
  week: Week | null; fixedOff: Set<string>; prefSettings: PrefSettings | null; overrides: WeekOverrides;
  cells: Map<string, Assignment>; notes: NoteMap; points: Map<string, { now: number; after: number | null }>;
  reasons: Map<string, SavedWhy>;
};
const weekSnaps = new Map<string, WeekSnap>();
const lastView: { weekStart?: string; team?: string; mine?: boolean } = {};

/** The Monday of a ?week= date, or null when it isn't a date. */
const linkedWeek = (w: string | null) =>
  w && /^\d{4}-\d{2}-\d{2}$/.test(w) && !Number.isNaN(parseISO(w).getTime()) ? iso(weekStartOf(parseISO(w))) : null;

export function ScheduleBoard() {
  const { me, workspace } = useApp();
  const editable = can(me, "schedule.edit");
  const canPublish = can(me, "schedule.publish");
  // Staffing numbers are for planners; agents don't get the counts table or the per-team totals.
  const canCounts = can(me, "schedule.counts");
  const canPrivate = can(me, "notes.private");
  const { data } = useWorkspaceData(workspace.id);
  const router = useRouter();

  const params = useSearchParams();
  const weekParam = params.get("week"), changesParam = params.get("changes");
  // A link to a week (?week=) opens on it straight away, not on the current week first.
  const [weekStart, setWeekStart] = useState(() => linkedWeek(weekParam) ?? lastView.weekStart ?? iso(weekStartOf(new Date())));
  const [team, setTeam] = useState<string>(() => lastView.team ?? "all");
  // "My schedule": only your own row.
  const [mine, setMine] = useState(() => lastView.mine ?? false);
  useEffect(() => { lastView.weekStart = weekStart; lastView.team = team; lastView.mine = mine; }, [weekStart, team, mine]);
  const [query, setQuery] = useState("");
  const [searchOpen, setSearchOpen] = useState(false);
  // Top-bar search links here with ?q=<name> to filter the board to that person.
  const qParam = params.get("q");
  useEffect(() => {
    if (qParam == null) return;
    setQuery(qParam); setSearchOpen(true); setTeam("all");
  }, [qParam]);
  // Published changes marked on the board. Notifications link here with ?week=<Monday>&changes=1.
  const [showChanges, setShowChanges] = useState(false);
  const [seenOpen, setSeenOpen] = useState(false);
  const [publishOpen, setPublishOpen] = useState(false);
  useEffect(() => {
    if (!weekParam) return;
    const linked = linkedWeek(weekParam);
    if (linked) {
      setWeekStart(linked);
      setShowChanges(changesParam === "1");
    }
    // So the same link works again later. Only the address changes: router.replace would reload the page first.
    window.history.replaceState(null, "", "/schedule");
  }, [weekParam, changesParam]);
  const [cells, setCells] = useState<Map<string, Assignment>>(new Map());
  const [notes, setNotes] = useState<NoteMap>(new Map());
  const [week, setWeek] = useState<Week | null>(null);
  const [loading, setLoading] = useState(true);
  const [sel, setSel] = useState<Set<string>>(new Set());
  const [anchor, setAnchor] = useState<Pos | null>(null);
  const [active, setActive] = useState<Pos | null>(null);
  const [undoStack, setUndo] = useState<Change[][]>([]);
  const [redoStack, setRedo] = useState<Change[][]>([]);
  const [editor, setEditor] = useState<{ personId: string; date: string } | null>(null);
  const [menu, setMenu] = useState<MenuTarget>(null);
  const [flash, setFlash] = useState<Set<string>>(new Set());
  const [copyOpen, setCopyOpen] = useState(false);
  const [clearOpen, setClearOpen] = useState(false);
  // Recurring shifts dialog: open (false = closed), optionally straight on a new rule for one person.
  const [recurring, setRecurring] = useState<{ person: string | null } | null>(null);
  // An agent's swap request started from their own cell (right-click → Swap with…).
  const [swapAsk, setSwapAsk] = useState<{ partner: string; date: string } | null>(null);
  const swapTarget = useRef<string | null>(null); // the date an agent right-clicked, if it can be swapped
  const [publishing, setPublishing] = useState(false);
  const [showCounts, setShowCounts] = useState(false);
  const [smart, setSmart] = useState<{ plan: SmartResult | null; loading: boolean; prefs: number } | null>(null);
  // Why Smart assign filled each cell of this week. Planners only.
  const [reasons, setReasons] = useState<Map<string, SavedWhy>>(new Map());
  // This week's staffing/coverage overrides (team defaults apply where there are none).
  const [overrides, setOverrides] = useState<WeekOverrides>(NO_OVERRIDES);
  const [staffingOpen, setStaffingOpen] = useState(false);
  // Fixed days off this week (planners see everyone's, agents their own), keyed like cells.
  const [fixedOff, setFixedOff] = useState<Set<string>>(new Set());
  const [prefSettings, setPrefSettings] = useState<PrefSettings | null>(null);
  // Owed points in the name column: planners only, remembered per browser.
  const [showPoints, setShowPoints] = useState(false);
  useEffect(() => { setShowPoints(localStorage.getItem("cadence:show-points") === "1"); }, []);
  const togglePoints = () => setShowPoints((v) => { localStorage.setItem("cadence:show-points", v ? "0" : "1"); return !v; });
  const [points, setPoints] = useState<Map<string, { now: number; after: number | null }>>(new Map());
  // Agents' preferences for the week, under each name. Planners only (agents can read only their own).
  const [showPrefs, setShowPrefs] = useState(false);
  useEffect(() => { setShowPrefs(localStorage.getItem("cadence:show-prefs") === "1"); }, []);
  const togglePrefs = () => setShowPrefs((v) => { localStorage.setItem("cadence:show-prefs", v ? "0" : "1"); return !v; });
  const [weekPrefs, setWeekPrefs] = useState<Map<string, Preference> | null>(null);
  const effData = useMemo(() => (data ? applyWeekOverrides(data, overrides) : null), [data, overrides]);
  const customStaffing = overrides.staffing.length + overrides.coverage.length > 0;
  const dragging = useRef(false);
  const clipboard = useRef<{ dr: number; dc: number; a: Assignment | null }[] | null>(null);
  const pendingWrites = useRef(0);
  const gridRef = useRef<HTMLDivElement>(null);

  const days = useMemo(() => weekDays(weekStart), [weekStart]);
  const today = iso(new Date());

  const maps = useMemo(() => {
    if (!data) return null;
    return {
      templates: new Map(data.templates.map((t) => [t.id, t])),
      tags: new Map(data.tags.map((t) => [t.id, t])),
      keys: new Map(data.keys.map((k) => [k.id, k])),
      leaveTypes: new Map(data.leaveTypes.map((l) => [l.id, l])),
    };
  }, [data]);

  // ── Rows: people in view, grouped by team ──
  const groups = useMemo(() => {
    if (!data) return [];
    const q = query.trim().toLowerCase();
    const people = data.people.filter(
      (p) => p.active && p.workspace_id === workspace.id && (mine ? p.id === me.id : (team === "all" || p.team_id === team) &&
        (!q || p.full_name.toLowerCase().includes(q) || p.display_name.toLowerCase().includes(q))),
    );
    const teams = data.teams.filter((t) => !t.archived && (team === "all" || t.id === team));
    const out = teams.map((t) => ({ team: t, people: people.filter((p) => p.team_id === t.id) })).filter((g) => g.people.length);
    const loose = people.filter((p) => !p.team_id || !teams.some((t) => t.id === p.team_id));
    if (loose.length && team === "all") out.push({ team: { id: "none", name: "No team", color: "#8a8a8a" } as never, people: loose });
    return out;
  }, [data, team, query, workspace.id, mine, me.id]);
  const rows: Person[] = useMemo(() => groups.flatMap((g) => g.people), [groups]);
  const teamIdsInView = useMemo(() => groups.map((g) => g.team.id).filter((x) => x !== "none"), [groups]);
  // Teams that keep a number of people free every hour, and the hours that are under it once someone is on the schedule.
  const coversHours = useMemo(() => new Set((data?.teamRules ?? []).filter((r) => r.min_free != null).map((r) => r.team_id)), [data]);
  const { data: taskTemplates } = useTaskTemplates(workspace.id);
  const thinByDay = useMemo(() => {
    const out = new Map<string, { team: { id: string; name: string }; min: number; hours: ThinHour[] }[]>();
    if (!data || !taskTemplates) return out;
    const byId = new Map(data.templates.map((t) => [t.id, t]));
    for (const team of data.teams) {
      if (!coversHours.has(team.id) || !teamIdsInView.includes(team.id)) continue;
      const crew = data.people.filter((p) => p.active && p.team_id === team.id), covers = teamHours(allowedTemplates({ team_id: team.id }, data));
      for (const d of days) {
        const on = crew.flatMap((p) => cellShift(cells.get(cellKey(p.id, d)), byId) ?? []);
        const min = minFreeOn(data.teamRules, team.id, weekdayIndex(d));
        if (!on.length || min == null) continue;
        const thin = thinHours(on, offChatTasks(taskTemplates, team.id, weekdayIndex(d), d).timed, covers, min);
        out.set(d, [...(out.get(d) ?? []), ...(thin.length ? [{ team, min, hours: thin }] : [])]);
      }
    }
    return out;
  }, [data, taskTemplates, coversHours, teamIdsInView, days, cells]);

  // ── Load the week ──
  // Which week the state on screen belongs to (state, so it changes in the same render as the data).
  const [shownKey, setShownKey] = useState<string | null>(null);
  const wantKey = useRef<string | null>(null); // the week the user is looking at now
  const loadWeek = useCallback(async () => {
    const sb = supabase();
    const from = days[0], to = days[6];
    const key = `${workspace.id}|${from}|${editable ? "draft" : "published"}`;
    const { data: w } = await sb.from("schedule_weeks").select("*").eq("workspace_id", workspace.id).eq("week_start", from).maybeSingle();
    const [fo, ps] = await Promise.all([
      sb.from("fixed_days_off").select("person_id, date").eq("workspace_id", workspace.id).gte("date", from).lte("date", to),
      sb.from("preference_settings").select("*").eq("workspace_id", workspace.id).maybeSingle(),
    ]);
    let ov: WeekOverrides = NO_OVERRIDES;
    if (canCounts) {
      const [os, oc] = await Promise.all([
        sb.from("week_staffing").select("*").eq("workspace_id", workspace.id).eq("week_start", from),
        sb.from("week_coverage").select("*").eq("workspace_id", workspace.id).eq("week_start", from),
      ]);
      ov = { staffing: (os.data ?? []) as WeekStaffing[], coverage: (oc.data ?? []) as WeekCoverage[] };
    }
    const next = new Map<string, Assignment>();
    const nextNotes: NoteMap = new Map();
    if (editable) {
      // Recurring shifts fill empty cells the first time a week is opened (current week on).
      const { data: placed } = await sb.rpc("recurring_apply", { p_ws: workspace.id, p_week: from });
      if (placed && wantKey.current === key) toast(`Placed ${placed} recurring shift${placed === 1 ? "" : "s"} in this week`, { description: "From your recurring shifts. They're in the draft until you publish." });
      const [{ data: rowsA, error }, { data: rowsN }, why] = await Promise.all([
        sb.from("assignments").select("*").eq("workspace_id", workspace.id).gte("date", from).lte("date", to),
        sb.from("cell_notes").select("*").eq("workspace_id", workspace.id).gte("date", from).lte("date", to),
        loadReasons(workspace.id, from, to),
      ]);
      if (wantKey.current === key) setReasons(why);
      if (error) toast.error("Couldn't load the schedule", { description: error.message });
      for (const a of rowsA ?? []) next.set(cellKey(a.person_id, a.date), a as Assignment);
      for (const n of rowsN ?? []) {
        const k = cellKey(n.person_id, n.date);
        nextNotes.set(k, { ...nextNotes.get(k), [n.visibility]: n.body });
      }
    } else if (w && (w as Week).version > 0) {
      const { data: pub } = await sb.from("published_assignments").select("*").eq("week_id", (w as Week).id);
      for (const r of pub ?? []) {
        const a = r.data as Assignment & { public_note?: string | null };
        next.set(cellKey(r.person_id, r.date), a);
        if (a.public_note) nextNotes.set(cellKey(r.person_id, r.date), { public: a.public_note });
      }
    }
    if (wantKey.current !== key) return; // the user moved to another week meanwhile
    setWeek(w as Week | null);
    setFixedOff(new Set(((fo.data ?? []) as { person_id: string; date: string }[]).map((r) => cellKey(r.person_id, r.date))));
    setPrefSettings((ps.data as PrefSettings | null) ?? DEFAULT_SETTINGS(workspace.id));
    setOverrides(ov);
    setShownKey(key);
    setCells(next);
    setNotes(nextNotes);
    setLoading(false);
  }, [days, workspace.id, editable, canCounts]);

  const snapKey = `${workspace.id}|${days[0]}|${editable ? "draft" : "published"}`;
  wantKey.current = snapKey;
  useEffect(() => {
    const snap = weekSnaps.get(snapKey);
    if (snap) {
      setWeek(snap.week); setFixedOff(snap.fixedOff); setPrefSettings(snap.prefSettings); setOverrides(snap.overrides);
      setCells(snap.cells); setNotes(snap.notes); setPoints(snap.points); setReasons(snap.reasons); setLoading(false);
      setShownKey(snapKey);
    } else { setLoading(true); setReasons(new Map()); }
    setSel(new Set()); setActive(null); loadWeek();
  }, [loadWeek]); // eslint-disable-line react-hooks/exhaustive-deps
  // Keep the snapshot current with every change (including edits made here).
  useEffect(() => {
    if (!loading && shownKey === snapKey) weekSnaps.set(snapKey, { week, fixedOff, prefSettings, overrides, cells, notes, points, reasons });
  }, [snapKey, shownKey, loading, week, fixedOff, prefSettings, overrides, cells, notes, points, reasons]);

  // Live updates from other planners
  useEffect(() => {
    const sb = supabase();
    let t: ReturnType<typeof setTimeout>;
    const ch = sb
      .channel(`sched-${workspace.id}`)
      .on("postgres_changes", { event: "*", schema: "public", table: "assignments", filter: `workspace_id=eq.${workspace.id}` }, () => {
        clearTimeout(t);
        t = setTimeout(() => { if (pendingWrites.current === 0) loadWeek(); }, 900);
      })
      // A publish or an approved swap: people who see the published schedule get it straight away.
      .on("postgres_changes", { event: "*", schema: "public", table: "schedule_weeks", filter: `workspace_id=eq.${workspace.id}` }, () => {
        if (editable) return; // planners look at the draft, covered above
        clearTimeout(t);
        t = setTimeout(loadWeek, 900);
      })
      .subscribe();
    return () => { clearTimeout(t); sb.removeChannel(ch); };
  }, [workspace.id, loadWeek, editable]);

  useEffect(() => {
    if (!editable || !showPrefs) return;
    let alive = true;
    const load = () => supabase().from("preferences").select("*").eq("week_start", weekStart)
      .then(({ data: rows }: { data: Preference[] | null }) => { if (alive) setWeekPrefs(new Map((rows ?? []).map((r) => [r.person_id, r]))); });
    load();
    const ch = supabase().channel(`prefs-${workspace.id}-${weekStart}`)
      .on("postgres_changes", { event: "*", schema: "public", table: "preferences", filter: `week_start=eq.${weekStart}` }, load)
      .subscribe();
    return () => { alive = false; supabase().removeChannel(ch); };
  }, [editable, showPrefs, weekStart, workspace.id]);

  // Owed points going into this week, and what they'd be if this draft were published.
  // "If published" = the counted results of the weeks that stay in the look-back, plus this draft's outcome.
  useEffect(() => {
    if (!editable || !showPoints) return;
    let alive = true;
    const t = setTimeout(async () => {
      const sb = supabase();
      const L = prefSettings?.lookback_weeks ?? DEFAULT_SETTINGS(workspace.id).lookback_weeks;
      const keepFrom = iso(addDays(parseISO(weekStart), -7 * (L - 1)));
      const [sc, pv, res] = await Promise.all([
        sb.rpc("agent_scores", { p_ws: workspace.id, p_before: weekStart }),
        sb.rpc("preview_outcomes", { p_ws: workspace.id, p_week: weekStart }),
        sb.from("preference_results").select("person_id, points, counted").eq("workspace_id", workspace.id).gte("week_start", keepFrom).lt("week_start", weekStart),
      ]);
      if (!alive) return;
      if (sc.error) { toast.error("Couldn't load owed points", { description: sc.error.message }); return; }
      const kept = new Map<string, number>();
      for (const r of (res.data ?? []) as { person_id: string; points: number; counted: boolean }[]) if (r.counted) kept.set(r.person_id, (kept.get(r.person_id) ?? 0) + Number(r.points));
      const preview = new Map(((pv.data ?? []) as OutcomeRow[]).map((o) => [o.person_id, o]));
      const m = new Map<string, { now: number; after: number | null }>();
      for (const r of (sc.data ?? []) as { person_id: string; score: number }[]) {
        const o = preview.get(r.person_id);
        m.set(r.person_id, { now: Number(r.score), after: o ? (kept.get(r.person_id) ?? 0) + (o.counted ? Number(o.points) : 0) : null });
      }
      setPoints(m);
    }, 500);
    return () => { alive = false; clearTimeout(t); };
  }, [editable, showPoints, weekStart, workspace.id, prefSettings?.lookback_weeks, cells]);

  // ── Writes ──
  const persist = useCallback(
    async (changes: Change[]) => {
      const sb = supabase();
      const ups = changes.filter((c) => c.after).map((c) => ({ ...toRow(c.after!), updated_by: me.id, updated_at: new Date().toISOString() }));
      const dels = changes.filter((c) => !c.after && c.before);
      pendingWrites.current++;
      try {
        if (ups.length) {
          const { error } = await sb.from("assignments").upsert(ups, { onConflict: "person_id,date" });
          if (error) throw error;
        }
        const byPerson = new Map<string, string[]>();
        for (const c of dels) {
          const { personId, date } = splitKey(c.key);
          byPerson.set(personId, [...(byPerson.get(personId) ?? []), date]);
        }
        for (const [personId, dates] of byPerson) {
          const { error } = await sb.from("assignments").delete().eq("person_id", personId).in("date", dates);
          if (error) throw error;
        }
        // key log for shift key changes
        const logs = changes
          .filter((c) => (c.before?.key_id ?? null) !== (c.after?.key_id ?? null))
          .flatMap((c) => {
            const { personId, date } = splitKey(c.key);
            const out = [];
            if (c.before?.key_id) out.push({ key_id: c.before.key_id, person_id: personId, actor_id: me.id, action: "shift_unassigned", shift_date: date });
            if (c.after?.key_id) out.push({ key_id: c.after.key_id, person_id: personId, actor_id: me.id, action: "shift_assigned", shift_date: date });
            return out;
          });
        if (logs.length) await sb.from("key_logs").insert(logs);
        return true;
      } catch (e) {
        toast.error("Couldn't save that change", { description: (e as Error).message });
        return false;
      } finally {
        pendingWrites.current--;
      }
    },
    [me.id],
  );

  const apply = useCallback(
    async (afters: { key: string; after: Assignment | null }[], opts: { record?: boolean; quiet?: boolean } = {}) => {
      const changes: Change[] = afters
        .map(({ key, after }) => ({ key, before: cells.get(key) ?? null, after }))
        .filter((c) => JSON.stringify(c.before && toRow(c.before)) !== JSON.stringify(c.after && toRow(c.after)));
      if (!changes.length) return true;
      const prev = cells;
      setCells((m) => {
        const n = new Map(m);
        for (const c of changes) { if (c.after) n.set(c.key, c.after); else n.delete(c.key); }
        return n;
      });
      setFlash(new Set(changes.map((c) => c.key)));
      setTimeout(() => setFlash(new Set()), 300);
      if (opts.record !== false) { setUndo((u) => [...u.slice(-49), changes]); setRedo([]); }
      setWeek((w) => (w ? { ...w, has_unpublished_changes: true } : w));
      const ok = await persist(changes);
      if (!ok) {
        setCells(prev);
        if (opts.record !== false) setUndo((u) => u.slice(0, -1));
      } else if (!opts.quiet && changes.length > 1) {
        toast.success(`Updated ${changes.length} cells`);
      }
      return ok;
    },
    [cells, persist],
  );

  const undo = useCallback(async () => {
    const last = undoStack.at(-1);
    if (!last) return;
    setUndo((u) => u.slice(0, -1));
    setRedo((r) => [...r, last]);
    await apply(last.map((c) => ({ key: c.key, after: c.before })), { record: false, quiet: true });
    toast("Undone", { duration: 1200 });
  }, [undoStack, apply]);
  const redo = useCallback(async () => {
    const last = redoStack.at(-1);
    if (!last) return;
    setRedo((r) => r.slice(0, -1));
    setUndo((u) => [...u, last]);
    await apply(last.map((c) => ({ key: c.key, after: c.after })), { record: false, quiet: true });
    toast("Redone", { duration: 1200 });
  }, [redoStack, apply]);

  // ── Selection helpers ──
  const selected = useCallback(() => [...sel].map(splitKey), [sel]);
  const posOf = (personId: string, date: string): Pos => ({ r: rows.findIndex((p) => p.id === personId), c: days.indexOf(date) });
  const keyAt = (p: Pos) => (rows[p.r] && days[p.c] ? cellKey(rows[p.r].id, days[p.c]) : null);
  const rect = (a: Pos, b: Pos) => {
    const s = new Set<string>();
    for (let r = Math.min(a.r, b.r); r <= Math.max(a.r, b.r); r++)
      for (let c = Math.min(a.c, b.c); c <= Math.max(a.c, b.c); c++) { const k = keyAt({ r, c }); if (k) s.add(k); }
    return s;
  };

  const patchSelection = useCallback(
    (fn: (prev: Assignment | undefined, personId: string, date: string) => Assignment | null | undefined) =>
      apply(
        selected()
          .map(({ personId, date }) => {
            const k = cellKey(personId, date);
            const next = fn(cells.get(k), personId, date);
            return next === undefined ? null : { key: k, after: next };
          })
          .filter((x): x is { key: string; after: Assignment | null } => x !== null),
      ),
    [apply, selected, cells],
  );

  const base = (prev: Assignment | undefined, personId: string, date: string) =>
    prev ? { ...prev } : blankAssignment(workspace.id, personId, date);

  const setKind = (kind: Kind, leaveTypeId?: string | null) =>
    patchSelection((prev, p, d) => ({
      ...base(prev, p, d), kind,
      leave_type_id: leaveTypeId ?? (kind === "sick" ? data?.leaveTypes.find((l) => l.kind === "sick")?.id ?? null : kind === "off" ? null : prev?.leave_type_id ?? data?.leaveTypes.find((l) => l.kind === "leave")?.id ?? null),
      ...(kind !== "shift" ? { shift_template_id: null, segments: null, overtime_segments: null, key_id: null } : {}),
    }));
  const setTemplate = (id: string) =>
    patchSelection((prev, p, d) => ({ ...base(prev, p, d), kind: "shift", shift_template_id: id, segments: null, leave_type_id: null, partial_leave: null }));
  const setKey = (keyId: string | null) =>
    patchSelection((prev) => (prev?.kind === "shift" ? { ...prev, key_id: keyId } : undefined));
  const setLocation = (loc: "onsite" | "remote") =>
    patchSelection((prev) => (prev?.kind === "shift" ? { ...prev, location: loc } : undefined));
  const toggleTag = (tagId: string) => {
    const list = selected().map(({ personId, date }) => cells.get(cellKey(personId, date))).filter(Boolean) as Assignment[];
    const all = list.length > 0 && list.every((a) => a.tag_ids.includes(tagId));
    return patchSelection((prev) => (prev ? { ...prev, tag_ids: all ? prev.tag_ids.filter((t) => t !== tagId) : [...new Set([...prev.tag_ids, tagId])] } : undefined));
  };
  const clearSel = () => patchSelection(() => null);

  const copySel = () => {
    const s = selected();
    if (!s.length) return;
    const ps = s.map(({ personId, date }) => posOf(personId, date));
    const r0 = Math.min(...ps.map((p) => p.r)), c0 = Math.min(...ps.map((p) => p.c));
    clipboard.current = s.map(({ personId, date }, i) => ({ dr: ps[i].r - r0, dc: ps[i].c - c0, a: cells.get(cellKey(personId, date)) ?? null }));
    toast(`Copied ${s.length} cell${s.length > 1 ? "s" : ""}`, { duration: 1200 });
  };
  const pasteSel = () => {
    const clip = clipboard.current;
    if (!clip || !active) return;
    const out: { key: string; after: Assignment | null }[] = [];
    for (const item of clip) {
      const r = active.r + item.dr, c = active.c + item.dc;
      const k = keyAt({ r, c });
      if (!k) continue;
      out.push({ key: k, after: item.a ? { ...withoutHalfDay(item.a), id: undefined, person_id: rows[r].id, date: days[c] } : null });
    }
    apply(out);
  };

  const selectAll = () => {
    const s = new Set<string>();
    rows.forEach((p) => days.forEach((d) => s.add(cellKey(p.id, d))));
    setSel(s);
  };

  // ── Keyboard ──
  function onKeyDown(e: React.KeyboardEvent) {
    if (!editable || editor || !data) return;
    const mod = e.metaKey || e.ctrlKey;
    if (mod && e.key.toLowerCase() === "z") { e.preventDefault(); if (e.shiftKey) redo(); else undo(); return; }
    if (mod && e.key.toLowerCase() === "y") { e.preventDefault(); redo(); return; }
    if (mod && e.key.toLowerCase() === "c") { e.preventDefault(); copySel(); return; }
    if (mod && e.key.toLowerCase() === "v") { e.preventDefault(); pasteSel(); return; }
    if (mod && e.key.toLowerCase() === "a") { e.preventDefault(); selectAll(); return; }
    if (e.key === "Escape") { setSel(new Set()); setActive(null); return; }
    const arrows: Record<string, [number, number]> = { ArrowUp: [-1, 0], ArrowDown: [1, 0], ArrowLeft: [0, -1], ArrowRight: [0, 1] };
    if (arrows[e.key]) {
      e.preventDefault();
      const cur = active ?? { r: 0, c: 0 };
      const nxt = { r: Math.max(0, Math.min(rows.length - 1, cur.r + arrows[e.key][0])), c: Math.max(0, Math.min(6, cur.c + arrows[e.key][1])) };
      setActive(nxt);
      if (e.shiftKey && anchor) setSel(rect(anchor, nxt));
      else { setAnchor(nxt); const k = keyAt(nxt); setSel(new Set(k ? [k] : [])); }
      return;
    }
    if (!sel.size) return;
    if (e.key === "Enter") { e.preventDefault(); openEditorFor(active); return; }
    if (e.key === "Delete" || e.key === "Backspace") { e.preventDefault(); clearSel(); return; }
    const k = e.key.toLowerCase();
    if (k === "o") setKind("off");
    else if (k === "s") setKind("sick");
    else if (k === "l") setKind("leave");
    else if (k === "p") setKind("pending_leave");
    else if (k === "r") setLocation("remote");
    else if (k === "w") setLocation("onsite");
    else if (/^[1-9]$/.test(k)) {
      const t = data.templates.filter((x) => !x.archived)[Number(k) - 1];
      if (t) setTemplate(t.id);
    }
  }

  function openEditorFor(p: Pos | null) {
    if (!p) return;
    const person = rows[p.r];
    if (person && days[p.c]) setEditor({ personId: person.id, date: days[p.c] });
  }

  // ── Mouse selection ──
  function onCellDown(e: React.MouseEvent, r: number, c: number) {
    if (e.button !== 0 || !editable) return;
    const k = keyAt({ r, c })!;
    gridRef.current?.focus({ preventScroll: true });
    if (e.shiftKey && anchor) { setSel(rect(anchor, { r, c })); setActive({ r, c }); return; }
    if (e.metaKey || e.ctrlKey) {
      setSel((s) => { const n = new Set(s); if (n.has(k)) n.delete(k); else n.add(k); return n; });
      setAnchor({ r, c }); setActive({ r, c }); return;
    }
    dragging.current = true;
    setAnchor({ r, c }); setActive({ r, c }); setSel(new Set([k]));
  }
  function onCellEnter(r: number, c: number) {
    if (dragging.current && anchor) { setSel(rect(anchor, { r, c })); setActive({ r, c }); }
  }
  useEffect(() => {
    const up = () => { dragging.current = false; };
    window.addEventListener("mouseup", up);
    return () => window.removeEventListener("mouseup", up);
  }, []);
  // Clicking empty space outside the grid clears the selection. Not cleared by:
  // drags that started in the grid, right-clicks, any control (buttons, inputs, menus,
  // pickers, toolbar), anything inside a popover/menu/dialog portal, or while a dialog is open.
  const hasSel = sel.size > 0;
  useEffect(() => {
    if (!hasSel) return;
    const KEEP = "button,a,input,textarea,select,label,[role=button],[role=menuitem],[role=option],[role=combobox],[role=dialog],[role=menu],[role=listbox],[contenteditable=true],[data-radix-popper-content-wrapper],[data-sonner-toaster],[data-keep-selection]";
    const down = (e: PointerEvent) => {
      if (e.button !== 0 || dragging.current) return;
      const t = e.target as Element | null;
      if (!t || !t.isConnected || gridRef.current?.contains(t) || t.closest(KEEP)) return;
      if (document.querySelector("[role=dialog][data-state=open],[role=alertdialog][data-state=open],[role=menu][data-state=open]")) return;
      setSel(new Set()); setActive(null);
    };
    document.addEventListener("pointerdown", down);
    return () => document.removeEventListener("pointerdown", down);
  }, [hasSel]);

  function onCellContext(r: number, c: number) {
    if (!editable) {
      const p = rows[r], d = days[c];
      const ok = !!p && p.id === me.id && d > today && cells.has(cellKey(p.id, d)) && !!week && week.version > 0;
      swapTarget.current = ok ? d : null;
      if (ok) setMenu({ type: "swap", date: d });
      return;
    }
    const k = keyAt({ r, c })!;
    if (!sel.has(k)) { setSel(new Set([k])); setAnchor({ r, c }); }
    setActive({ r, c });
    setMenu({ type: "cell" });
  }

  // ── Editor save ──
  async function saveEditor(s: EditorSave) {
    if (!editor) return false;
    const targets = sel.has(cellKey(editor.personId, editor.date)) && sel.size > 1 ? selected() : [{ personId: editor.personId, date: editor.date }];
    const ok = await apply(targets.map(({ personId, date }) => ({
      key: cellKey(personId, date),
      after: s.assignment
        ? { ...(personId === editor.personId && date === editor.date ? s.assignment : withoutHalfDay(s.assignment)), id: undefined, person_id: personId, date } : null,
    })), { quiet: true });
    if (!ok) return false;
    // notes
    const sb = supabase();
    for (const { personId, date } of targets) {
      for (const vis of ["private", "public"] as const) {
        if (vis === "private" && !canPrivate) continue;
        const body = (vis === "private" ? s.privateNote : s.publicNote).trim();
        const k = cellKey(personId, date);
        const had = notes.get(k)?.[vis];
        if ((had ?? "") === body) continue;
        const res = body
          ? await sb.from("cell_notes").upsert({ workspace_id: workspace.id, person_id: personId, date, visibility: vis, body, author_id: me.id }, { onConflict: "person_id,date,visibility" })
          : await sb.from("cell_notes").delete().eq("person_id", personId).eq("date", date).eq("visibility", vis);
        if (res.error) { toast.error("Couldn't save the note", { description: res.error.message }); return false; }
        setNotes((m) => { const n = new Map(m); n.set(k, { ...n.get(k), [vis]: body || undefined }); return n; });
      }
    }
    toast.success(targets.length > 1 ? `Saved ${targets.length} cells` : "Saved");
    return true;
  }

  // ── Copy last week ──
  async function copyLastWeek(mode: "empty" | "all") {
    const sb = supabase();
    const prevDays = days.map((d) => iso(addDays(parseISO(d), -7)));
    const { data: prev, error } = await sb.from("assignments").select("*").eq("workspace_id", workspace.id).gte("date", prevDays[0]).lte("date", prevDays[6]);
    if (error) { toast.error("Couldn't read last week", { description: error.message }); return; }
    const ids = new Set(rows.map((p) => p.id));
    const out = ((prev ?? []) as Assignment[])
      .filter((a) => ids.has(a.person_id))
      .map((a) => {
        const date = iso(addDays(parseISO(a.date), 7));
        return { key: cellKey(a.person_id, date), after: { ...withoutHalfDay(a), id: undefined, date } };
      })
      .filter((x: { key: string }) => mode === "all" || !cells.has(x.key));
    setCopyOpen(false);
    if (!out.length) { toast("Nothing to copy", { description: "Last week has no cells for the people in view." }); return; }
    const ok = await apply(out, { quiet: true });
    if (ok) toast.success(`Copied ${out.length} cells from last week`, { action: { label: "Undo", onClick: () => undo() } });
  }

  async function openSmartAssign() {
    if (!data) return;
    setSmart({ plan: null, loading: true, prefs: 0 });
    const sb = supabase();
    const [p, sc, st, tk] = await Promise.all([
      sb.from("preferences").select("*").eq("week_start", weekStart).in("person_id", rows.map((r) => r.id)),
      sb.rpc("agent_scores", { p_ws: workspace.id, p_before: weekStart }),
      sb.from("preference_settings").select("*").eq("workspace_id", workspace.id).maybeSingle(),
      sb.from("task_templates").select("*").eq("workspace_id", workspace.id),
    ]);
    // Without the tasks the hours would look better covered than they are.
    const failed = p.error ?? sc.error ?? tk.error;
    if (failed) { toast.error("Couldn't load what Smart assign needs", { description: failed.message }); setSmart(null); return; }
    const prefs = new Map(((p.data ?? []) as Preference[]).map((x) => [x.person_id, x]));
    const scores = new Map(((sc.data ?? []) as { person_id: string; score: number }[]).map((x) => [x.person_id, Number(x.score)]));
    const plan = smartAssign({
      workspaceId: workspace.id, days, people: rows, cells, prefs, scores,
      settings: (st.data as PrefSettings) ?? DEFAULT_SETTINGS(workspace.id), data: effData ?? data, fixedOff,
      tasks: (tk.data ?? []) as TaskTemplate[],
    });
    setSmart({ plan, loading: false, prefs: prefs.size });
  }

  async function runSmartAssign() {
    const plan = smart?.plan;
    if (!plan) return;
    setSmart(null);
    if (!plan.changes.length) { toast("Nothing to fill", { description: "Every cell for the people in view already has something in it." }); return; }
    // Held until the reasons are in too, so a live refresh doesn't come in between.
    pendingWrites.current++;
    const ok = await apply(plan.changes, { quiet: true });
    const lost = ok ? await saveReasons(workspace.id, plan.changes) : null;
    pendingWrites.current--;
    if (ok && !lost) setReasons((m) => new Map([...m, ...plan.changes.map(({ key, after, why }) => [key, { ...why, kind: after.kind, shift_template_id: after.shift_template_id ?? null }] as const)]));
    if (lost) toast.error("The cells are filled, but the reasons couldn't be saved", { description: lost });
    if (ok) toast.success(`Smart assign filled ${plan.changes.length} cells`, {
      description: `${plan.stats.offFixed ? `${plan.stats.offFixed} fixed days off placed. ` : ""}${plan.stats.shiftP1} got their 1st-choice shift, ${plan.stats.shiftP2} their 2nd. ${plan.stats.offP1} got their 1st-choice day off, ${plan.stats.offP2} their 2nd.`,
      action: { label: "Undo", onClick: () => undo() },
      duration: 8000,
    });
  }

  const changes = useWeekChanges(week && week.version > 0 && shownKey === snapKey ? week.id : null, me.id);
  // New to me first; once confirmed, the button still shows everything that changed.
  const marked = changes.unseen.length ? changes.unseen : changes.all;
  const was = useMemo(() => {
    const m = new Map<string, string>();
    if (showChanges && maps) for (const c of marked) m.set(cellKey(c.person_id, c.date), wasText(c, maps));
    return m;
  }, [showChanges, maps, marked]);
  const myUnseen = changes.unseen.filter((c) => c.person_id === me.id).length;
  async function gotIt() {
    const err = await changes.ack();
    if (err) { toast.error("Couldn't save that", { description: err.message }); return; }
    setShowChanges(false);
  }

  async function publish(notify: boolean) {
    setPublishing(true);
    const { data: v, error } = await supabase().rpc("publish_week", { p_workspace: workspace.id, p_week_start: weekStart, p_notify: notify });
    setPublishing(false);
    setPublishOpen(false);
    if (error) { toast.error("Couldn't publish", { description: error.message }); return; }
    loadWeek();
    setWeek((w) => ({ ...(w ?? ({} as Week)), status: "published", version: v as number, has_unpublished_changes: false, published_at: new Date().toISOString() }));
    toast.success(`Week published · v${v}`, { description: "Agents can now see this schedule." });
  }

  // ── Bulk row/day actions ──
  const rowKeys = (personId: string) => days.map((d) => cellKey(personId, d));
  const dayKeys = (date: string) => rows.map((p) => cellKey(p.id, date));
  const fillEmptyOff = (keys: string[]) =>
    apply(keys.filter((k) => !cells.has(k)).map((k) => { const { personId, date } = splitKey(k); return { key: k, after: blankAssignment(workspace.id, personId, date) }; }));

  // ── Clear week: the draft for the people in view. Keeps leave, sick days and fixed days off. ──
  const clearable = () => rows.flatMap((p) => days.map((d) => cellKey(p.id, d))).filter((k) => {
    const a = cells.get(k);
    if (!a) return false;
    if (a.kind === "leave" || a.kind === "pending_leave" || a.kind === "sick") return false;
    if (a.kind === "off" && fixedOff.has(k)) return false;
    return true;
  });
  async function clearWeek() {
    const keys = clearable();
    setClearOpen(false);
    if (!keys.length) { toast("Nothing to clear"); return; }
    const ok = await apply(keys.map((k) => ({ key: k, after: null })), { quiet: true });
    if (ok) toast.success(`Cleared ${keys.length} cells`, { action: { label: "Undo", onClick: () => undo() } });
  }

  // ── Swap two people's cells on one day (a draft edit, undoable) ──
  function swapCells(aId: string, bId: string, date: string) {
    const ka = cellKey(aId, date), kb = cellKey(bId, date);
    const a = cells.get(ka), b = cells.get(kb);
    const move = (x: Assignment | undefined, personId: string) => (x ? { ...x, id: undefined, person_id: personId, date } : null);
    apply([{ key: ka, after: move(b, aId) }, { key: kb, after: move(a, bId) }], { quiet: true }).then((ok) => {
      const an = data?.people.find((p) => p.id === aId)?.display_name, bn = data?.people.find((p) => p.id === bId)?.display_name;
      if (ok) toast.success(`Swapped ${an} and ${bn} on ${format(parseISO(date), "EEE d MMM")}`, { action: { label: "Undo", onClick: () => undo() } });
    });
  }

  if (!data || !maps) return <BoardSkeleton />;

  const selCount = sel.size;
  const status = !week || week.version === 0 ? "Draft" : week.has_unpublished_changes ? `Published v${week.version} · changes not published` : `Published v${week.version}`;
  const editorPerson = editor ? data.people.find((p) => p.id === editor.personId) : undefined;
  const activeTemplates = data.templates.filter((t) => !t.archived);

  return (
    <Tooltip.Provider delayDuration={250}>
      <div className="flex min-h-full flex-col px-6 pb-10 pt-5">
        {/* Header */}
        <div className="flex flex-wrap items-center gap-3">
          <h1 className="text-[24px] font-semibold tracking-tight">Schedule</h1>
          <ScheduleTabs current="week" />
          <span className="h-5 w-px bg-line-strong" />
          <span className="text-[15px] font-medium">
            {format(parseISO(days[0]), "d MMM")} – {format(parseISO(days[6]), "d MMM yyyy")}
          </span>
          <span
            className={cn(
              "rounded-md px-1.5 py-0.5 text-[11px] font-medium",
              !week || week.version === 0 ? "bg-surface-3 text-text-2" : week.has_unpublished_changes ? "bg-warn/15 text-warn" : "bg-ok/15 text-ok",
            )}
          >
            {status}
          </span>
          {canCounts && customStaffing && (
            <button
              onClick={() => editable && setStaffingOpen(true)}
              title="This week uses custom staffing or coverage numbers instead of the team defaults"
              className="press flex items-center gap-1 rounded-md bg-accent/12 px-1.5 py-0.5 text-[11px] font-medium text-accent"
            >
              <SlidersHorizontal size={11} /> Custom staffing
            </button>
          )}
          <div className="ml-auto flex items-center gap-2">
            {editable && (
              <>
                <Button size="sm" variant="ghost" onClick={undo} disabled={!undoStack.length} aria-label="Undo" title="Undo (Ctrl+Z)"><Undo2 size={15} /></Button>
                <Button size="sm" variant="ghost" onClick={redo} disabled={!redoStack.length} aria-label="Redo" title="Redo (Ctrl+Shift+Z)"><Redo2 size={15} /></Button>
                <Button size="sm" onClick={openSmartAssign}><Grid2x2Plus size={14} /> Smart assign</Button>
              </>
            )}
            {canPublish && (
              <Button
                size="sm"
                variant="primary"
                loading={publishing && !publishOpen}
                disabled={!!week && week.version > 0 && !week.has_unpublished_changes}
                onClick={() => setPublishOpen(true)}
              >
                {week && week.version > 0 && !week.has_unpublished_changes ? <><Check size={14} /> Published</> : <><Send size={13} /> {week && week.version > 0 ? "Publish update" : "Publish week"}</>}
              </Button>
            )}
            {(editable || canCounts) && (
              <Dropdown.Root>
                <Dropdown.Trigger asChild>
                  <Button size="sm" variant="secondary" aria-label="More actions" title="More actions"><MoreHorizontal size={15} /></Button>
                </Dropdown.Trigger>
                <Dropdown.Portal>
                  <Dropdown.Content align="end" sideOffset={6} className="menu-panel anim-pop min-w-[220px]">
                    {editable && (
                      <>
                        <Dropdown.Item className="menu-item" onSelect={() => setCopyOpen(true)}><Copy size={14} /> Copy last week…</Dropdown.Item>
                        <Dropdown.Item className="menu-item" onSelect={() => setClearOpen(true)}><Eraser size={14} /> Clear week…</Dropdown.Item>
                        <Dropdown.Item className="menu-item" onSelect={() => setRecurring({ person: null })}><Repeat size={14} /> Recurring shifts…</Dropdown.Item>
                        <div className="menu-sep" />
                        <Dropdown.Item className="menu-item" onSelect={() => setStaffingOpen(true)}>
                          <SlidersHorizontal size={14} /> Staffing for this week…
                          {customStaffing && <span className="ml-auto rounded bg-accent/15 px-1 text-[10px] font-semibold text-accent">Custom</span>}
                        </Dropdown.Item>
                      </>
                    )}
                    {editable && changes.all.length > 0 && (
                      <Dropdown.Item className="menu-item" onSelect={() => setSeenOpen(true)}><UserCheck size={14} /> Who has seen the changes…</Dropdown.Item>
                    )}
                    {canCounts && (
                      <Dropdown.Item className="menu-item" onSelect={() => {
                        setShowCounts((v) => !v);
                        if (!showCounts) setTimeout(() => document.getElementById("shift-counts")?.scrollIntoView({ behavior: "smooth", block: "start" }), 60);
                      }}>
                        <LayoutList size={14} /> {showCounts ? "Hide shift counts" : "Show shift counts"}
                      </Dropdown.Item>
                    )}
                  </Dropdown.Content>
                </Dropdown.Portal>
              </Dropdown.Root>
            )}
          </div>
        </div>

        {/* Toolbar */}
        <div className="mt-4 flex flex-wrap items-center gap-2">
          <Dropdown.Root>
            <Dropdown.Trigger asChild>
              <button className="press flex h-9 min-w-[150px] items-center gap-2 rounded-xl border border-line bg-surface px-3 text-[13px] hover:border-line-strong">
                <Users size={14} className="text-text-3" />
                {team === "all" ? "All teams" : data.teams.find((t) => t.id === team)?.name}
                <ChevronDown size={14} className="ml-auto text-text-3" />
              </button>
            </Dropdown.Trigger>
            <Dropdown.Portal>
              <Dropdown.Content align="start" sideOffset={6} className="menu-panel anim-pop">
                {[{ id: "all", name: "All teams", color: "transparent" }, ...data.teams.filter((t) => !t.archived)].map((t) => (
                  <Dropdown.Item key={t.id} className="menu-item" onSelect={() => setTeam(t.id)}>
                    <span className="size-2 rounded-full" style={{ background: t.color }} />
                    {t.name}
                    {team === t.id && <Check size={14} className="ml-auto text-accent" />}
                  </Dropdown.Item>
                ))}
              </Dropdown.Content>
            </Dropdown.Portal>
          </Dropdown.Root>
          <div className={cn("flex h-9 items-center overflow-hidden rounded-xl border border-line bg-surface", searchOpen || query ? "w-56" : "w-9")}>
            <button aria-label="Search people" onClick={() => setSearchOpen((v) => !v)} className="grid size-9 shrink-0 place-items-center text-text-3 hover:text-text">
              <Search size={14} />
            </button>
            <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Find a teammate…" className="h-full min-w-0 flex-1 bg-transparent pr-3 text-[13px] outline-none placeholder:text-text-3" onBlur={() => !query && setSearchOpen(false)} autoFocus={searchOpen} />
          </div>
          {me.workspace_id === workspace.id && (
            <Button size="sm" variant="secondary" aria-pressed={mine} onClick={() => setMine((v) => !v)}
              title={mine ? "Show everyone" : "Show only your own schedule"} className={cn(mine && "border-accent/50 text-accent")}>
              <User size={14} /> My schedule
            </Button>
          )}
          {editable && (
            <Button size="sm" variant="secondary" aria-pressed={showPrefs} onClick={togglePrefs}
              title={showPrefs ? "Hide preferences" : "Show each person's preferences for this week under their name"} className={cn(showPrefs && "border-accent/50 text-accent")}>
              <ListOrdered size={14} /> Preferences
            </Button>
          )}
          {changes.all.length > 0 && (
            <Button size="sm" variant="secondary" aria-pressed={showChanges} onClick={() => setShowChanges((v) => !v)}
              title={showChanges ? "Hide what changed" : "Mark what changed on this week, with the old shift under the new one"} className={cn(showChanges && "border-accent/50 text-accent")}>
              <History size={14} /> {showChanges ? "Hide changes" : "Show changes"}
              {changes.unseen.length > 0 && <span className="grid h-4 min-w-4 place-items-center rounded-full bg-warn/20 px-1 text-[10px] font-semibold tabular-nums text-warn">{changes.unseen.length}</span>}
            </Button>
          )}
          <div className="ml-auto flex items-center gap-1.5">
            <Button size="sm" variant="secondary" aria-label="Previous week" onClick={() => setWeekStart(iso(addDays(parseISO(weekStart), -7)))}><ChevronLeft size={15} /></Button>
            <Button size="sm" variant="secondary" onClick={() => setWeekStart(iso(weekStartOf(new Date())))}>Today</Button>
            <Button size="sm" variant="secondary" aria-label="Next week" onClick={() => setWeekStart(iso(addDays(parseISO(weekStart), 7)))}><ChevronRight size={15} /></Button>
            <DatePicker value={weekStart} onChange={(d) => setWeekStart(iso(weekStartOf(parseISO(d))))}>
              <button aria-label="Jump to a date" className="press grid h-8 w-9 place-items-center rounded-xl border border-line bg-surface-2 hover:border-line-strong data-[state=open]:border-accent/60">
                <CalendarDays size={14} />
              </button>
            </DatePicker>
          </div>
        </div>

        {/* Out of the way while someone is looking at what changed. */}
        {!editable && !(showChanges && changes.all.length > 0) && me.workspace_id === workspace.id && prefSettings && (
          <PreferencesPanel
            week={weekStart > iso(weekStartOf(new Date())) ? weekStart : iso(addDays(weekStartOf(new Date()), 7))}
            data={data}
            settings={prefSettings}
          />
        )}

        {!editable && (!week || week.version === 0) && !loading && (
          <div className="anim-rise mt-4 rounded-2xl border border-line bg-surface px-5 py-4 text-[13px] text-text-2">
            This week isn&apos;t published yet. You&apos;ll see your shifts here once your team lead publishes it.
          </div>
        )}

        {showChanges && !loading && changes.all.length > 0 && (
          <div className="anim-rise mt-4 flex flex-wrap items-center gap-3 rounded-2xl border border-warn/40 bg-warn/10 px-4 py-2.5 text-[13px]">
            <span className="min-w-0 flex-1">
              {changes.unseen.length > 0 ? (
                <>
                  <span className="font-medium">{changes.unseen.length === 1 ? "1 day changed" : `${changes.unseen.length} days changed`} since you last looked{me.workspace_id === workspace.id && !me.off_rosters ? (myUnseen ? `, ${myUnseen} of them yours` : ", none of them yours") : ""}.</span>{" "}
                </>
              ) : <span className="font-medium">Everything that changed since this week was first published. </span>}
              <span className="text-text-2">The old shift is under the new one.</span>
            </span>
            {editable && <Button size="sm" variant="ghost" onClick={() => setSeenOpen(true)}><UserCheck size={14} /> Who has seen it</Button>}
            {changes.unseen.length > 0
              ? <Button size="sm" variant="primary" onClick={gotIt}><Check size={14} /> Got it</Button>
              : <Button size="sm" variant="ghost" onClick={() => setShowChanges(false)}>Hide</Button>}
          </div>
        )}

        {/* Grid */}
        <CM.Root onOpenChange={(o) => !o && setMenu(null)}>
          <CM.Trigger asChild disabled={!editable && !(week && week.version > 0)}>
            <div
              ref={gridRef}
              tabIndex={0}
              onKeyDown={onKeyDown}
              onContextMenu={(e) => {
                // Agents: only their own swappable days open a menu; everywhere else, nothing.
                if (!editable && !swapTarget.current) e.preventDefault();
                swapTarget.current = null;
              }}
              role="grid"
              aria-label="Week schedule"
              className="mt-4 select-none overflow-hidden rounded-2xl border border-line bg-surface outline-none"
            >
              {/* Day headers */}
              <div className="sticky top-0 z-20 grid grid-cols-[220px_repeat(7,minmax(120px,1fr))_96px] border-b border-line bg-surface">
                <div className="flex items-end gap-1 px-4 py-3 text-[12px] text-text-3">
                  {rows.length} people
                  {editable && (
                    <button
                      onClick={togglePoints}
                      aria-pressed={showPoints}
                      aria-label={showPoints ? "Hide owed points" : "Show owed points"}
                      title={showPoints ? "Hide owed points" : "Show owed points (only planners see them)"}
                      className={cn("press hit ml-auto grid size-6 place-items-center rounded-md hover:bg-surface-2 hover:text-text", showPoints && "text-accent")}
                    >
                      {showPoints ? <Eye size={14} /> : <EyeOff size={14} />}
                    </button>
                  )}
                </div>
                {days.map((d) => {
                  const st = staffingFor(d, cells, rows, effData ?? data, teamIdsInView);
                  const thin = thinByDay.get(d) ?? [], thinCount = thin.reduce((n, x) => n + x.hours.length, 0);
                  const flags = keyFlags(d, cells, rows, maps.templates, data.keys);
                  const isToday = d === today;
                  return (
                    <div
                      key={d}
                      onContextMenu={() => editable && setMenu({ type: "day", date: d })}
                      className={cn("border-l border-line px-3 pb-2 pt-3", isToday && "bg-accent/[0.06]")}
                    >
                      <div className="flex items-center gap-1.5 text-[12px]">
                        <span className="text-text-3">{format(parseISO(d), "EEE")}</span>
                        <span className={cn("font-semibold", isToday && "grid size-5 place-items-center rounded-full bg-accent text-[11px] text-accent-ink")}>{format(parseISO(d), "d")}</span>
                        {editable && flags.length > 0 && (
                          <Tooltip.Root>
                            <Tooltip.Trigger asChild>
                              <span className="ml-auto flex items-center gap-0.5 rounded-md bg-bad/15 px-1 py-0.5 text-[10px] font-medium text-bad"><KeyRound size={10} />{flags.length}</span>
                            </Tooltip.Trigger>
                            <Tooltip.Portal>
                              <Tooltip.Content sideOffset={6} className="menu-panel anim-pop max-w-60 px-3 py-2 text-[12px]">
                                {flags.map((f) => <div key={f.text} className="flex items-center gap-1.5"><AlertTriangle size={11} className="text-bad" />{f.text}</div>)}
                              </Tooltip.Content>
                            </Tooltip.Portal>
                          </Tooltip.Root>
                        )}
                      </div>
                      {editable && (<Tooltip.Root>
                        <Tooltip.Trigger asChild>
                          <div
                            className={cn(
                              "mt-1.5 w-fit cursor-default whitespace-nowrap rounded-md px-1.5 py-0.5 text-[11px] font-medium",
                              st.underCount || thinCount ? "bg-bad/15 text-bad" : st.lines.length || thinByDay.has(d) ? "bg-ok/12 text-ok" : "bg-surface-2 text-text-3",
                            )}
                          >
                            {st.onShift} on{st.short ? ` · ${st.short} short` : ""}{thinCount ? ` · ${thinCount}h low` : ""}
                          </div>
                        </Tooltip.Trigger>
                        <Tooltip.Portal>
                          <Tooltip.Content sideOffset={6} className="menu-panel anim-pop w-56 px-3 py-2 text-[12px]">
                            {st.lines.length === 0 && !thinByDay.has(d) && <div className="text-text-3">No staffing rules for this day</div>}
                            {thin.map((x) => (
                              <div key={x.team.id} className="mb-1 border-b border-line pb-1 text-bad">
                                {teamIdsInView.length > 1 ? `${x.team.name}: fewer` : "Fewer"} than {x.min} people free
                                {x.hours.length ? <div className="text-text-2">{thinText(x.hours)}</div> : null}
                              </div>
                            ))}
                            {st.lines.map((l) => (
                              <div key={l.label} className="flex justify-between py-0.5">
                                <span className="text-text-2">{l.label}</span>
                                <span className={cn(l.under ? "text-bad" : l.over ? "text-warn" : "text-ok")}>{l.have}{l.min != null ? ` / ${l.min}` : ""}{l.max != null ? ` (max ${l.max})` : ""}</span>
                              </div>
                            ))}
                            <div className="mt-1 flex justify-between border-t border-line pt-1">
                              <span className="text-text-2">Off / leave</span>
                              <span className={cn(st.offLimit != null && st.off > st.offLimit ? "text-bad" : "text-text")}>{st.off}{st.offLimit != null ? ` / max ${st.offLimit}` : ""}</span>
                            </div>
                          </Tooltip.Content>
                        </Tooltip.Portal>
                      </Tooltip.Root>)}
                    </div>
                  );
                })}
                <div className="flex items-end border-l border-line px-3 pb-2 text-[11px] text-text-3">Week</div>
              </div>

              {loading ? (
                <div className="grid gap-2 p-4">{Array.from({ length: 8 }).map((_, i) => <Skeleton key={i} className="h-10" />)}</div>
              ) : rows.length === 0 ? (
                <div className="p-12 text-center text-[13px] text-text-3">No one matches. Try another team or clear the search.</div>
              ) : (
                groups.map((g) => (
                  <div key={g.team.id}>
                    <div className="grid h-8 grid-cols-[220px_repeat(7,minmax(120px,1fr))_96px] border-b border-line bg-surface-2/60 text-[11px] font-medium text-text-2">
                      <div className="flex items-center gap-2 px-4">
                        <span className="size-1.5 rounded-full" style={{ background: g.team.color }} />
                        {g.team.name} · {g.people.length}
                      </div>
                      {days.map((d) => {
                        if (!canCounts) return <div key={d} className={cn("border-l border-line", d === today && "bg-accent/[0.04]")} />;
                        const on = g.people.filter((p) => cells.get(cellKey(p.id, d))?.kind === "shift").length;
                        return (
                          <div key={d} className={cn("flex items-center border-l border-line px-3", d === today && "bg-accent/[0.04]")}>
                            <span className={cn("tabular-nums", on ? "text-text" : "text-text-3")}>{on}</span>
                            <span className="ml-1 text-text-3">on shift</span>
                          </div>
                        );
                      })}
                      <div className="border-l border-line" />
                    </div>
                    {g.people.map((p) => {
                      const r = rows.indexOf(p);
                      let mins = 0, ot = 0, remote = 0, worked = 0;
                      days.forEach((d) => {
                        const a = cells.get(cellKey(p.id, d));
                        if (a?.kind === "shift") { worked++; mins += workedMinutes(a, maps.templates); ot += overtimeMinutes(a); if (a.location === "remote") remote++; }
                      });
                      const pos = data.positions.find((x) => x.id === p.position_id);
                      return (
                        <div key={p.id} className="grid grid-cols-[220px_repeat(7,minmax(120px,1fr))_96px] border-b border-line last:border-b-0 hover:bg-surface-2/30">
                          <div
                            onContextMenu={() => editable && setMenu({ type: "person", personId: p.id })}
                            className="flex items-center gap-2.5 px-4"
                          >
                            <span className="grid size-7 shrink-0 place-items-center rounded-full text-[11px] font-semibold text-black/75" style={{ background: p.color }}>
                              {p.display_name.slice(0, 1)}
                            </span>
                            <span className="min-w-0">
                              <span className="block truncate text-[13px] font-medium">{p.display_name}</span>
                              {editable && showPrefs ? <PrefLine pref={weekPrefs?.get(p.id)} loading={!weekPrefs} templates={maps.templates} /> : <span className="block truncate text-[11px] text-text-3">{pos?.name ?? "—"}</span>}
                            </span>
                            {editable && showPoints && (() => {
                              const pt = points.get(p.id);
                              if (!pt) return null;
                              const fmt = (n: number) => (n > 0 ? "+" : "") + (+n.toFixed(1));
                              const moved = pt.after != null && Math.abs(pt.after - pt.now) >= 0.05;
                              return (
                                <span
                                  className="ml-auto shrink-0 rounded-md bg-surface-2 px-1.5 py-0.5 text-[11px] font-medium tabular-nums text-text-2"
                                  title={`Owed points: ${fmt(pt.now)} going into this week${pt.after != null ? `, ${fmt(pt.after)} if this draft is published` : " (no preferences this week)"}. Higher = served first.`}
                                >
                                  {fmt(pt.now)}{moved && <> → <span className={pt.after! > pt.now ? "text-warn" : "text-ok"}>{fmt(pt.after!)}</span></>}
                                </span>
                              );
                            })()}
                          </div>
                          {days.map((d, c) => {
                            const k = cellKey(p.id, d);
                            const a = cells.get(k);
                            const n = notes.get(k);
                            return (
                              <div
                                key={d}
                                role="gridcell"
                                aria-selected={sel.has(k)}
                                className={cn("relative border-l border-line", d === today && "bg-accent/[0.03]", editable && "cursor-cell")}
                                onMouseDown={(e) => onCellDown(e, r, c)}
                                onMouseEnter={() => onCellEnter(r, c)}
                                onDoubleClick={() => editable && setEditor({ personId: p.id, date: d })}
                                onContextMenu={() => onCellContext(r, c)}
                              >
                                <Cell
                                  a={a}
                                  selected={sel.has(k)}
                                  active={!!active && active.r === r && active.c === c}
                                  templates={maps.templates}
                                  tags={maps.tags}
                                  keys={maps.keys}
                                  leaveTypes={maps.leaveTypes}
                                  privateNote={n?.private}
                                  publicNote={n?.public}
                                  keyNotHeld={!!a?.key_id && !heldBy(data.holdings, a.key_id, p.id)}
                                  justChanged={flash.has(k)}
                                  was={was.get(k)}
                                />
                                {fixedOff.has(k) && (
                                  <span
                                    title={a?.kind === "shift" ? "Fixed day off, but a shift is placed here" : "Fixed day off"}
                                    className={cn("pointer-events-none absolute right-1 top-0.5 z-[2] flex items-center gap-0.5 rounded px-1 text-[10px] font-semibold leading-[14px]",
                                      a?.kind === "shift" ? "bg-bad text-white" : "bg-ok/20 text-ok")}
                                  >
                                    {a?.kind === "shift" ? <AlertTriangle size={9} /> : <CalendarCheck2 size={9} />} Fixed
                                  </span>
                                )}
                              </div>
                            );
                          })}
                          <div className="flex flex-col justify-center border-l border-line px-3 text-[11px]">
                            <span className="font-medium text-text">{hours(mins)} · {worked}d</span>
                            <span className="text-text-3">
                              {ot > 0 && <span className="text-warn">+{hours(ot)} OT </span>}
                              {remote > 0 && (prefSettings?.remote_warning && remote > prefSettings.remote_days_allowed
                                ? <span className="font-medium text-bad" title={`More than ${prefSettings.remote_days_allowed} remote days this week`}><AlertTriangle size={10} className="mr-0.5 inline" />{remote} WFH</span>
                                : <span>{remote} WFH</span>)}
                            </span>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                ))
              )}
            </div>
          </CM.Trigger>

          <CM.Portal>
            <CM.Content className="menu-panel anim-pop" collisionPadding={8}>
              {menu?.type === "cell" && (
                <CellMenu
                  count={selCount}
                  data={data}
                  templates={activeTemplates}
                  onEdit={() => openEditorFor(active)}
                  onTemplate={setTemplate}
                  onKind={setKind}
                  onKey={setKey}
                  onTag={toggleTag}
                  onLocation={setLocation}
                  onCopy={copySel}
                  onPaste={pasteSel}
                  canPaste={!!clipboard.current}
                  onClear={clearSel}
                  onNote={() => openEditorFor(active)}
                  why={selCount === 1 && active && (() => { const k = keyAt(active), w = k ? reasons.get(k) : null; return !!w && stillHolds(w, cells.get(k!)); })() ? () => openEditorFor(active) : undefined}
                />
              )}
              {menu?.type === "cell" && selCount === 1 && active && rows[active.r] && days[active.c] && (() => {
                const p = rows[active.r], d = days[active.c];
                const mates = rows.filter((x) => x.id !== p.id && x.team_id === p.team_id);
                if (!mates.length) return null;
                return (
                  <>
                    <div className="menu-sep" />
                    <CM.Sub>
                      <CM.SubTrigger className="menu-item"><ArrowLeftRight size={14} /> Swap with<ChevronRight size={14} className="ml-auto text-text-3" /></CM.SubTrigger>
                      <CM.Portal>
                        <CM.SubContent className="menu-panel anim-pop max-h-[60vh] overflow-y-auto" sideOffset={4} collisionPadding={8}>
                          <div className="menu-label">{p.display_name} · {format(parseISO(d), "EEE d MMM")}</div>
                          {mates.map((m) => (
                            <CM.Item key={m.id} className="menu-item" onSelect={() => swapCells(p.id, m.id, d)}>
                              <span className="size-2 rounded-full" style={{ background: m.color }} />{m.display_name}
                              <span className="ml-auto pl-3 text-[11px] text-text-3">{cellLabel(cells.get(cellKey(m.id, d)), data)}</span>
                            </CM.Item>
                          ))}
                        </CM.SubContent>
                      </CM.Portal>
                    </CM.Sub>
                  </>
                );
              })()}
              {menu?.type === "swap" && (() => {
                const mates = data.people.filter((x) => x.active && x.id !== me.id && x.team_id === me.team_id && x.workspace_id === workspace.id);
                return (
                  <>
                    <div className="menu-label">Your {format(parseISO(menu.date), "EEE d MMM")}: {cellLabel(cells.get(cellKey(me.id, menu.date)), data)}</div>
                    <CM.Sub>
                      <CM.SubTrigger className="menu-item"><ArrowLeftRight size={14} /> Swap with<ChevronRight size={14} className="ml-auto text-text-3" /></CM.SubTrigger>
                      <CM.Portal>
                        <CM.SubContent className="menu-panel anim-pop max-h-[60vh] overflow-y-auto" sideOffset={4} collisionPadding={8}>
                          {mates.length === 0 && <div className="menu-label">No teammates</div>}
                          {mates.map((m) => (
                            <CM.Item key={m.id} className="menu-item" onSelect={() => setSwapAsk({ partner: m.id, date: menu.date })}>
                              <span className="size-2 rounded-full" style={{ background: m.color }} />{m.display_name}
                              <span className="ml-auto pl-3 text-[11px] text-text-3">{cellLabel(cells.get(cellKey(m.id, menu.date)), data)}</span>
                            </CM.Item>
                          ))}
                        </CM.SubContent>
                      </CM.Portal>
                    </CM.Sub>
                  </>
                );
              })()}
              {menu?.type === "person" && (() => {
                const p = data.people.find((x) => x.id === menu.personId)!;
                const keys = rowKeys(p.id);
                return (
                  <>
                    <div className="menu-label">{p.full_name}</div>
                    <CM.Item className="menu-item" onSelect={() => { setSel(new Set(keys)); const r = rows.indexOf(p); setAnchor({ r, c: 0 }); setActive({ r, c: 0 }); }}>
                      <MousePointer2 size={14} /> Select week
                    </CM.Item>
                    <CM.Sub>
                      <CM.SubTrigger className="menu-item"><Clock3 size={14} /> Fill week with<ChevronRight size={14} className="ml-auto" /></CM.SubTrigger>
                      <CM.Portal>
                        <CM.SubContent className="menu-panel anim-pop" sideOffset={4}>
                          {activeTemplates.map((t) => (
                            <CM.Item key={t.id} className="menu-item" onSelect={() => apply(keys.map((k) => { const { personId, date } = splitKey(k); const prev = cells.get(k); return { key: k, after: prev && prev.kind !== "shift" ? prev : { ...base(prev, personId, date), kind: "shift" as Kind, shift_template_id: t.id, segments: null, partial_leave: null } }; }))}>
                              <span className="size-2 rounded-full" style={{ background: t.color }} />{t.code ? `${t.code} · ` : ""}{t.name}
                            </CM.Item>
                          ))}
                          <div className="menu-label">Keeps days off and leave as they are</div>
                        </CM.SubContent>
                      </CM.Portal>
                    </CM.Sub>
                    <CM.Item className="menu-item" onSelect={() => fillEmptyOff(keys)}><CalendarOff size={14} /> Mark empty days off</CM.Item>
                    <CM.Item className="menu-item" onSelect={() => setRecurring({ person: p.id })}><Repeat size={14} /> Make a recurring shift…</CM.Item>
                    {can(me, "people.manage") && <CM.Item className="menu-item" onSelect={() => router.push(`/settings?tab=users&edit=${p.id}`)}><Pencil size={14} /> Edit person</CM.Item>}
                    <div className="menu-sep" />
                    <CM.Item className="menu-item text-bad" onSelect={() => apply(keys.map((k) => ({ key: k, after: null })))}><Eraser size={14} /> Clear week</CM.Item>
                  </>
                );
              })()}
              {menu?.type === "day" && (() => {
                const keys = dayKeys(menu.date);
                return (
                  <>
                    <div className="menu-label">{format(parseISO(menu.date), "EEEE d MMM")}</div>
                    <CM.Item className="menu-item" onSelect={() => { setSel(new Set(keys)); const c = days.indexOf(menu.date); setAnchor({ r: 0, c }); setActive({ r: 0, c }); }}>
                      <MousePointer2 size={14} /> Select day
                    </CM.Item>
                    <CM.Item className="menu-item" onSelect={() => fillEmptyOff(keys)}><CalendarOff size={14} /> Mark empty cells off</CM.Item>
                    <CM.Item
                      className="menu-item"
                      disabled={menu.date === days[6]}
                      onSelect={() => {
                        const next = iso(addDays(parseISO(menu.date), 1));
                        apply(rows.map((p) => { const a = cells.get(cellKey(p.id, menu.date)); return { key: cellKey(p.id, next), after: a ? { ...a, id: undefined, date: next } : null }; }));
                      }}
                    >
                      <Copy size={14} /> Copy to next day
                    </CM.Item>
                    <div className="menu-sep" />
                    <CM.Item className="menu-item text-bad" onSelect={() => apply(keys.map((k) => ({ key: k, after: null })))}><Eraser size={14} /> Clear day</CM.Item>
                  </>
                );
              })()}
            </CM.Content>
          </CM.Portal>
        </CM.Root>

        {editable && (
          <p className="mt-3 text-[11px] text-text-3">
            Drag to select · Shift-click to extend · Ctrl-click to add · Double-click or Enter to edit · 1–9 shifts · O off · L leave · S sick · P pending · R remote · Ctrl+C / Ctrl+V · Ctrl+Z
          </p>
        )}

        {canCounts && showCounts && (
          <div id="shift-counts" className="scroll-mt-4">
            <ShiftCounts
              days={days}
              cells={cells}
              people={data.people.filter((p) => p.active && p.workspace_id === workspace.id)}
              teams={data.teams.filter((t) => !t.archived)}
              templates={maps.templates}
              today={today}
              initialTeam={team}
              onClose={() => setShowCounts(false)}
            />
          </div>
        )}

        <CellEditor
          open={!!editor}
          onOpenChange={(o) => !o && setEditor(null)}
          person={editorPerson}
          date={editor?.date ?? days[0]}
          current={editor ? cells.get(cellKey(editor.personId, editor.date)) : undefined}
          notes={{ private: (editor && notes.get(cellKey(editor.personId, editor.date))?.private) || "", public: (editor && notes.get(cellKey(editor.personId, editor.date))?.public) || "" }}
          data={data}
          canPrivate={canPrivate}
          onSave={saveEditor}
          workspaceId={workspace.id}
          count={editor && sel.has(cellKey(editor.personId, editor.date)) ? sel.size : 1}
          why={editor ? reasons.get(cellKey(editor.personId, editor.date)) : undefined}
        />

        {publishOpen && (
          <PublishDialog workspaceId={workspace.id} weekStart={weekStart} weekEnd={days[6]} people={data.people}
            onClose={() => setPublishOpen(false)} onPublish={publish} publishing={publishing} />
        )}
        {seenOpen && (
          <SeenDialog changes={changes.all} seen={changes.seen} people={data.people} templates={maps.templates} leaveTypes={maps.leaveTypes} onClose={() => setSeenOpen(false)} />
        )}

        <Modal
          open={!!smart}
          onOpenChange={(o) => !o && setSmart(null)}
          width={640}
          title="Smart assign"
          description={`Fills the empty cells for the ${rows.length} people in view, giving everyone a day off, covering the staffing minimums ${rows.some((p) => p.team_id && coversHours.has(p.team_id)) ? "and then every hour " : ""}first, then following their preferences. Fixed days off go in first, then the highest owed points go first. Cells that already have something stay as they are, and you can undo it.`}
          footer={
            <>
              <a href="/schedule?tab=smart" target="_blank" rel="noreferrer" className="mr-auto self-center text-[12px] font-medium text-text-2 underline-offset-2 hover:text-text hover:underline">How it decides</a>
              <Button variant="ghost" onClick={() => setSmart(null)}>Cancel</Button>
              <Button variant="primary" loading={smart?.loading} disabled={!smart?.plan?.changes.length} onClick={runSmartAssign}>
                <Grid2x2Plus size={14} /> {!smart?.plan ? "Fill cells" : smart.plan.changes.length ? `Fill ${smart.plan.changes.length} cell${smart.plan.changes.length === 1 ? "" : "s"}` : "No empty cells"}
              </Button>
            </>
          }
        >
          {smart?.plan && (
            <div className="grid max-h-[58vh] grid-cols-[minmax(0,1fr)] gap-3 overflow-y-auto text-[13px]">
              <div className="grid grid-cols-3 gap-2">
                {[
                  { k: "Submitted", v: `${smart.prefs} / ${rows.length}` },
                  { k: "1st-choice shift", v: smart.plan.stats.shiftP1 },
                  { k: "1st-choice day off", v: smart.plan.stats.offP1 },
                ].map((x) => (
                  <div key={x.k} className="rounded-xl bg-surface-2 px-3 py-2">
                    <div className="text-[11px] text-text-3">{x.k}</div>
                    <div className="text-[18px] font-semibold tabular-nums">{x.v}</div>
                  </div>
                ))}
              </div>
              {smart.plan.changes.some((c) => c.why.over) && (
                <div className="rounded-xl bg-warn/10 px-3 py-2 text-[12px] text-warn">
                  <p className="flex items-center gap-1.5 font-medium"><AlertTriangle size={12} /> Limits passed so no one is left out</p>
                  <ul className="mt-1 grid max-h-32 gap-0.5 overflow-y-auto">
                    {smart.plan.changes.filter((c) => c.why.over).map(({ key, after }) => (
                      <li key={key}>
                        {format(parseISO(after.date), "EEE d MMM")} · {data.people.find((p) => p.id === after.person_id)?.display_name}: {after.kind === "off" ? "off, over the day's limit of people off" : `${maps.templates.get(after.shift_template_id ?? "")?.name ?? "shift"}, with every shift at its maximum`}
                      </li>
                    ))}
                  </ul>
                </div>
              )}
              <SmartPreview key={smart.plan.changes.length} plan={smart.plan} days={days} cells={cells} templates={maps.templates} />
              {smart.plan.thin.length > 0 && (
                <div className="rounded-xl bg-warn/10 px-3 py-2 text-[12px] text-warn">
                  <p className="flex items-center gap-1.5 font-medium"><AlertTriangle size={12} /> {smart.plan.thin.reduce((n, x) => n + x.hours.length, 0)} hour{smart.plan.thin.reduce((n, x) => n + x.hours.length, 0) === 1 ? "" : "s"} still short of people free</p>
                  <ul className="mt-1 grid max-h-32 gap-0.5 overflow-y-auto">
                    {smart.plan.thin.map((x) => (
                      <li key={`${x.date}|${x.team_id}`}>
                        {format(parseISO(x.date), "EEE d MMM")} · {rows.some((p) => p.team_id !== x.team_id) ? `${data.teams.find((t) => t.id === x.team_id)?.name ?? "No team"} · ` : ""}{thinText(x.hours)}, {x.minFree} wanted.{" "}
                        {x.working < x.needed ? `${x.working} working, ${x.needed} needed for the shift minimums and every hour.` : "The shift numbers or the cells already filled that day don't allow more."}
                      </li>
                    ))}
                  </ul>
                </div>
              )}
              {smart.plan.short.length > 0 && (
                <div className="rounded-xl bg-warn/10 px-3 py-2 text-[12px] text-warn">
                  <p className="flex items-center gap-1.5 font-medium"><AlertTriangle size={12} /> {smart.plan.short.reduce((n, x) => n + x.min - x.have, 0)} short of this week&apos;s minimums</p>
                  <ul className="mt-1 grid max-h-32 gap-0.5 overflow-y-auto">
                    {smart.plan.short.map((x) => (
                      <li key={`${x.date}|${x.team_id}|${x.shift_template_id}`}>
                        {format(parseISO(x.date), "EEE d MMM")} · {rows.some((p) => p.team_id !== x.team_id) ? `${data.teams.find((t) => t.id === x.team_id)?.name ?? "No team"} · ` : ""}{maps.templates.get(x.shift_template_id)?.name}: {x.have} of {x.min}.{" "}
                        {x.available < x.needed ? `${x.available} available, ${x.needed} needed that day.` : "The cells already filled that day leave no one for it."}
                      </li>
                    ))}
                  </ul>
                </div>
              )}
              {smart.plan.noDayOff.length > 0 && <p className="flex items-center gap-1.5 rounded-xl bg-warn/10 px-3 py-2 text-[12px] text-warn"><AlertTriangle size={12} className="shrink-0" /> No free day left for a day off: {smart.plan.noDayOff.map((p) => p.display_name).join(", ")}.</p>}
              {smart.plan.unfilled.length > 0 && <p className="flex items-start gap-1.5 rounded-xl bg-warn/10 px-3 py-2 text-[12px] text-warn"><AlertTriangle size={12} className="mt-0.5 shrink-0" /> Left empty, because no shift has room: {smart.plan.unfilled.map((u) => `${u.person.display_name} (${format(parseISO(u.date), "EEE")})`).join(", ")}.</p>}
              {smart.plan.stats.offFixed > 0 && <p className="flex items-center gap-1.5 rounded-xl bg-ok/10 px-3 py-2 text-[12px] text-ok"><CalendarCheck2 size={12} /> {smart.plan.stats.offFixed} fixed days off will be placed. Those people get one more day off this week.</p>}
              {customStaffing && <p className="flex items-center gap-1.5 rounded-xl bg-accent/10 px-3 py-2 text-[12px] text-accent"><SlidersHorizontal size={12} /> Using this week&apos;s custom staffing and coverage, not the team defaults.</p>}
              {smart.prefs === 0 && <p className="rounded-xl bg-warn/10 px-3 py-2 text-[12px] text-warn">No one has submitted preferences for this week yet. Smart assign will still fill the gaps using staffing needs.</p>}
            </div>
          )}
        </Modal>

        {editable && (
          <StaffingDialog
            open={staffingOpen}
            onOpenChange={setStaffingOpen}
            weekStart={weekStart}
            days={days}
            data={data}
            overrides={overrides}
            cells={cells}
            fixedOff={fixedOff}
            daysOffPerPerson={Math.max(0, 7 - (prefSettings ?? DEFAULT_SETTINGS(workspace.id)).working_days_per_week)}
            initialTeam={team}
            onSaved={loadWeek}
          />
        )}

        <Modal
          open={copyOpen}
          onOpenChange={setCopyOpen}
          title="Copy last week"
          description={`Copies ${format(parseISO(iso(addDays(parseISO(days[0]), -7))), "d MMM")} – ${format(parseISO(iso(addDays(parseISO(days[6]), -7))), "d MMM")} into this week for the ${rows.length} people in view. You can undo it.`}
          footer={
            <>
              <Button variant="ghost" onClick={() => setCopyOpen(false)}>Cancel</Button>
              <Button onClick={() => copyLastWeek("empty")}>Fill empty cells only</Button>
              <Button variant="primary" onClick={() => copyLastWeek("all")}>Replace everything</Button>
            </>
          }
        />
        <Modal
          open={clearOpen}
          onOpenChange={setClearOpen}
          title="Clear this week?"
          description={`Removes ${clearable().length} draft cells for the ${rows.length} people in view, ${format(parseISO(days[0]), "d MMM")} – ${format(parseISO(days[6]), "d MMM")}. Leave, sick days and fixed days off stay. Nothing changes for agents until you publish, and you can undo it.`}
          footer={
            <>
              <Button variant="ghost" onClick={() => setClearOpen(false)}>Cancel</Button>
              <Button variant="danger" onClick={clearWeek}><Eraser size={14} /> Clear week</Button>
            </>
          }
        />

        {recurring && (
          <RecurringDialog
            open
            onOpenChange={(o) => !o && setRecurring(null)}
            workspaceId={workspace.id}
            data={data}
            people={rows}
            defaultStart={days[0] > today ? days[0] : today}
            startWith={recurring.person}
            onChanged={loadWeek}
          />
        )}

        {swapAsk && (
          <RequestDialog open onOpenChange={(o) => !o && setSwapAsk(null)} data={data} onDone={() => setSwapAsk(null)}
            initialPartner={swapAsk.partner} initialDate={swapAsk.date} />
        )}

        {editable && selCount > 1 && (
          <SelectionDock
            count={selCount}
            templates={activeTemplates}
            data={data}
            canPaste={!!clipboard.current && !!active}
            onTemplate={setTemplate}
            onKind={setKind}
            onLocation={setLocation}
            onCopy={copySel}
            onPaste={pasteSel}
            onClear={clearSel}
            onClose={() => { setSel(new Set()); setActive(null); }}
          />
        )}
      </div>
    </Tooltip.Provider>
  );
}

/** One line under a name: "Early → Late · Off Sun → Sat · WFH". */
function PrefLine({ pref, loading, templates }: { pref: Preference | undefined; loading: boolean; templates: Map<string, ShiftTemplate> }) {
  if (loading) return <span className="block text-[11px] text-text-3">…</span>;
  if (!pref) return <span className="block truncate text-[11px] italic text-text-3">No preferences</span>;
  const t = (id: string | null) => (id ? templates.get(id) : undefined);
  // Short form: the shift's code, else its times as "9a–6p" (split: "6a–3p/5p–8p").
  const hm = (v: string) => { const [h, m] = v.split(":").map(Number); return `${h % 12 || 12}${m ? `:${String(m).padStart(2, "0")}` : ""}${h < 12 ? "a" : "p"}`; };
  const sh = (id: string | null) => { const x = t(id); return x ? x.code || x.segments.map((g) => `${hm(g.start)}–${hm(g.end)}`).join("/") || x.name : undefined; };
  const shift = [sh(pref.shift_p1), sh(pref.shift_p2)].filter(Boolean).join(" → ");
  const off = [pref.dayoff_p1, pref.dayoff_p2].filter((d): d is number => d != null).map((d) => WEEKDAY_SHORT[d]).join(" → ");
  const line2 = [off && `Off ${off}`, pref.location_pref === "remote" ? "WFH" : null].filter(Boolean).join(" · ");
  const full = [
    `1st shift: ${t(pref.shift_p1)?.name ?? "none"}`, `2nd shift: ${t(pref.shift_p2)?.name ?? "none"}`,
    `1st day off: ${pref.dayoff_p1 != null ? WEEKDAY_SHORT[pref.dayoff_p1] : "none"}`, `2nd day off: ${pref.dayoff_p2 != null ? WEEKDAY_SHORT[pref.dayoff_p2] : "none"}`,
    pref.location_pref ? `Prefers ${pref.location_pref === "remote" ? "working from home" : "onsite"}` : null,
    pref.note ? `Note: ${pref.note}` : null,
  ].filter(Boolean).join("\n");
  if (!shift && !line2) return <span className="block truncate text-[11px] text-accent" title={full}>Submitted, no picks</span>;
  return (
    <span className="block text-[11px] leading-[1.25] text-accent" title={full}>
      {shift && <span className="block truncate">{shift}</span>}
      {line2 && <span className="block truncate">{line2}</span>}
    </span>
  );
}

/** Quick actions for a multi-cell selection, docked at the bottom of the screen. */
function SelectionDock({ count, templates, data, canPaste, onTemplate, onKind, onLocation, onCopy, onPaste, onClear, onClose }: {
  count: number;
  templates: NonNullable<ReturnType<typeof useWorkspaceData>["data"]>["templates"];
  data: NonNullable<ReturnType<typeof useWorkspaceData>["data"]>;
  canPaste: boolean;
  onTemplate: (id: string) => void; onKind: (k: Kind, lt?: string) => void; onLocation: (l: "onsite" | "remote") => void;
  onCopy: () => void; onPaste: () => void; onClear: () => void; onClose: () => void;
}) {
  const cats = data.categories.filter((c) => !c.archived);
  const loose = templates.filter((t) => !t.category_id || !cats.some((c) => c.id === t.category_id));
  const btn = "press flex h-8 items-center gap-1.5 rounded-lg px-2.5 text-[13px] font-medium text-text-2 hover:bg-surface-3 hover:text-text disabled:pointer-events-none disabled:opacity-40";
  const item = (t: (typeof templates)[number]) => (
    <Dropdown.Item key={t.id} className="menu-item" onSelect={() => onTemplate(t.id)}>
      <span className="size-2 rounded-full" style={{ background: t.color }} />{t.code ? `${t.code} · ` : ""}{t.name}
    </Dropdown.Item>
  );
  return (
    <div data-keep-selection className="anim-rise fixed inset-x-0 bottom-5 z-40 flex justify-center px-4 pointer-events-none">
      <div role="toolbar" aria-label="Selection actions" className="pointer-events-auto flex flex-wrap items-center gap-0.5 rounded-2xl border border-line-strong bg-surface p-1.5 shadow-[0_12px_40px_rgb(0_0_0/0.35)]">
        <span className="px-2.5 text-[13px] font-semibold tabular-nums">{count} selected</span>
        <span className="mx-1 h-5 w-px bg-line" />
        <Dropdown.Root>
          <Dropdown.Trigger asChild><button className={btn}><Clock3 size={14} /> Set shift <ChevronDown size={13} className="text-text-3" /></button></Dropdown.Trigger>
          <Dropdown.Portal>
            <Dropdown.Content side="top" align="start" sideOffset={8} collisionPadding={8} className="menu-panel anim-pop max-h-[50vh] overflow-y-auto">
              {cats.map((c) => {
                const list = templates.filter((t) => t.category_id === c.id);
                return list.length ? <div key={c.id}><div className="menu-label">{c.name}</div>{list.map(item)}</div> : null;
              })}
              {loose.length > 0 && <>{cats.length > 0 && <div className="menu-label">Other</div>}{loose.map(item)}</>}
            </Dropdown.Content>
          </Dropdown.Portal>
        </Dropdown.Root>
        <button className={btn} onClick={() => onKind("off")}><CalendarOff size={14} /> Day off</button>
        <Dropdown.Root>
          <Dropdown.Trigger asChild><button className={btn}>More <ChevronDown size={13} className="text-text-3" /></button></Dropdown.Trigger>
          <Dropdown.Portal>
            <Dropdown.Content side="top" align="start" sideOffset={8} collisionPadding={8} className="menu-panel anim-pop">
              <Dropdown.Item className="menu-item" onSelect={() => onKind("leave")}><Plane size={14} /> Leave</Dropdown.Item>
              <Dropdown.Item className="menu-item" onSelect={() => onKind("pending_leave")}><Hourglass size={14} /> Pending leave</Dropdown.Item>
              <Dropdown.Item className="menu-item" onSelect={() => onKind("sick")}><Thermometer size={14} /> Sick</Dropdown.Item>
              <div className="menu-sep" />
              <Dropdown.Item className="menu-item" onSelect={() => onLocation("remote")}><Home size={14} /> Work from home</Dropdown.Item>
              <Dropdown.Item className="menu-item" onSelect={() => onLocation("onsite")}><Building2 size={14} /> Onsite</Dropdown.Item>
            </Dropdown.Content>
          </Dropdown.Portal>
        </Dropdown.Root>
        <span className="mx-1 h-5 w-px bg-line" />
        <button className={btn} onClick={onCopy} title="Copy (Ctrl+C)"><Copy size={14} /> Copy</button>
        <button className={btn} onClick={onPaste} disabled={!canPaste} title="Paste at the first selected cell (Ctrl+V)"><ClipboardPaste size={14} /> Paste</button>
        <button className={cn(btn, "hover:text-bad")} onClick={onClear} title="Clear (Delete)"><Eraser size={14} /> Clear</button>
        <span className="mx-1 h-5 w-px bg-line" />
        <button className={cn(btn, "px-2")} onClick={onClose} aria-label="Deselect" title="Deselect (Esc)"><X size={14} /></button>
      </div>
    </div>
  );
}

function CellMenu({
  count, data, templates, onEdit, onTemplate, onKind, onKey, onTag, onLocation, onCopy, onPaste, canPaste, onClear, onNote, why,
}: {
  count: number;
  data: NonNullable<ReturnType<typeof useWorkspaceData>["data"]>;
  templates: NonNullable<ReturnType<typeof useWorkspaceData>["data"]>["templates"];
  onEdit: () => void; onTemplate: (id: string) => void; onKind: (k: Kind, lt?: string) => void; onKey: (id: string | null) => void;
  onTag: (id: string) => void; onLocation: (l: "onsite" | "remote") => void; onCopy: () => void; onPaste: () => void;
  canPaste: boolean; onClear: () => void; onNote: () => void; why?: () => void;
}) {
  const cats = data.categories.filter((c) => !c.archived);
  const sub = (label: React.ReactNode, icon: React.ReactNode, children: React.ReactNode) => (
    <CM.Sub>
      <CM.SubTrigger className="menu-item">{icon}{label}<ChevronRight size={14} className="ml-auto text-text-3" /></CM.SubTrigger>
      <CM.Portal>
        <CM.SubContent className="menu-panel anim-pop" sideOffset={4} collisionPadding={8}>{children}</CM.SubContent>
      </CM.Portal>
    </CM.Sub>
  );
  return (
    <>
      <div className="menu-label">{count > 1 ? `${count} cells` : "Cell"}</div>
      <CM.Item className="menu-item" onSelect={onEdit}><Pencil size={14} /> {count > 1 ? "Edit selected…" : "Edit…"}<span className="kbd">Enter</span></CM.Item>
      {why && <CM.Item className="menu-item" onSelect={why}><CircleHelp size={14} /> Why this?</CM.Item>}
      <div className="menu-sep" />
      {cats.map((c) => {
        const items = templates.filter((t) => t.category_id === c.id);
        if (!items.length) return null;
        return (
          <div key={c.id}>
            {sub(c.name, <span className="size-2 rounded-full" style={{ background: c.color }} />,
              items.map((t) => (
                <CM.Item key={t.id} className="menu-item" onSelect={() => onTemplate(t.id)}>
                  <span className="size-2 rounded-full" style={{ background: t.color }} />
                  {t.code ? `${t.code} · ${t.name}` : t.name}
                  {t.requires_key && <KeyRound size={11} className="text-text-3" />}
                  <span className="kbd">{templates.indexOf(t) < 9 ? templates.indexOf(t) + 1 : ""}</span>
                </CM.Item>
              )))}
          </div>
        );
      })}
      {templates.some((t) => !t.category_id) && sub("Other shifts", <Clock3 size={14} />, templates.filter((t) => !t.category_id).map((t) => (
        <CM.Item key={t.id} className="menu-item" onSelect={() => onTemplate(t.id)}>{t.name}</CM.Item>
      )))}
      <CM.Item className="menu-item" onSelect={onEdit}><Clock3 size={14} /> Custom or split shift…</CM.Item>
      <div className="menu-sep" />
      <CM.Item className="menu-item" onSelect={() => onKind("off")}><CalendarOff size={14} /> Day off<span className="kbd">O</span></CM.Item>
      {sub("Leave", <Plane size={14} />, data.leaveTypes.filter((l) => !l.archived && l.kind !== "sick").map((l) => (
        <CM.Item key={l.id} className="menu-item" onSelect={() => onKind("leave", l.id)}><span className="size-2 rounded-full" style={{ background: l.color }} />{l.name}</CM.Item>
      )))}
      <CM.Item className="menu-item" onSelect={() => onKind("sick")}><Thermometer size={14} /> Sick leave<span className="kbd">S</span></CM.Item>
      {sub("Pending leave", <Hourglass size={14} />, data.leaveTypes.filter((l) => !l.archived && l.kind !== "sick").map((l) => (
        <CM.Item key={l.id} className="menu-item" onSelect={() => onKind("pending_leave", l.id)}><span className="size-2 rounded-full" style={{ background: l.color }} />{l.name}</CM.Item>
      )))}
      <div className="menu-sep" />
      {sub("Key", <KeyRound size={14} />, (
        <>
          {data.keys.filter((k) => !k.archived).map((k) => (
            <CM.Item key={k.id} className="menu-item" onSelect={() => onKey(k.id)}><KeyIcon size={13} color={k.color} />{k.name}</CM.Item>
          ))}
          <div className="menu-sep" />
          <CM.Item className="menu-item" onSelect={() => onKey(null)}>Remove key</CM.Item>
        </>
      ))}
      {sub("Tags", <TagIcon size={14} />, data.tags.filter((t) => !t.archived).map((t) => (
        <CM.Item key={t.id} className="menu-item" onSelect={(e) => { e.preventDefault(); onTag(t.id); }}>
          <span className="size-2 rounded-full" style={{ background: t.color }} />{t.name}
        </CM.Item>
      )))}
      {sub("Location", <Building2 size={14} />, (
        <>
          <CM.Item className="menu-item" onSelect={() => onLocation("onsite")}><Building2 size={13} /> On site<span className="kbd">W</span></CM.Item>
          <CM.Item className="menu-item" onSelect={() => onLocation("remote")}><Home size={13} /> Remote<span className="kbd">R</span></CM.Item>
        </>
      ))}
      <CM.Item className="menu-item" onSelect={onNote}><StickyNote size={14} /> Add note…</CM.Item>
      <div className="menu-sep" />
      <CM.Item className="menu-item" onSelect={onCopy}><Copy size={14} /> Copy<span className="kbd">Ctrl C</span></CM.Item>
      <CM.Item className="menu-item" disabled={!canPaste} onSelect={onPaste}><ClipboardPaste size={14} /> Paste<span className="kbd">Ctrl V</span></CM.Item>
      <CM.Item className="menu-item text-bad" onSelect={onClear}><Eraser size={14} /> Clear<span className="kbd">Del</span></CM.Item>
    </>
  );
}

/** Everyone's week as planned, in the order they were served. Pick a day to see why it was filled that way. */
function SmartPreview({ plan, days, cells, templates }: { plan: SmartResult; days: string[]; cells: Map<string, Assignment>; templates: Map<string, ShiftTemplate> }) {
  const [picked, setPicked] = useState<string | null>(null);
  const planned = new Map(plan.changes.map((c) => [c.key, c]));
  const chosen = picked ? planned.get(picked) : undefined;
  const label = (a: Assignment | undefined) => {
    const start = a?.kind === "shift" ? (a.segments ?? templates.get(a.shift_template_id ?? "")?.segments)?.[0]?.start : null;
    return !a ? "" : start ? fmtTime(start) : a.kind === "shift" ? "Shift" : a.kind === "off" ? "Off" : a.kind === "sick" ? "Sick" : "Leave";
  };
  const cols = "grid min-w-[540px] grid-cols-[minmax(130px,1fr)_repeat(7,54px)] items-center gap-1 pr-3";
  return (
    <div>
      <div className="mb-1 text-[11px] font-medium text-text-3">In the order they&apos;re served, with owed points. Pick a day to see why.</div>
      <div className="max-h-64 overflow-auto rounded-xl border border-line">
        <div className={cn(cols, "sticky top-0 z-[2] border-b border-line bg-surface py-1.5 text-center text-[11px] text-text-3")}>
          <span className="sticky left-0 h-full bg-surface" />{days.map((d) => <span key={d}>{format(parseISO(d), "EEE d")}</span>)}
        </div>
        {plan.order.map(({ person, score }, i) => (
          <div key={person.id} className={cn(cols, "border-b border-line py-1 last:border-b-0")}>
            <span className="sticky left-0 z-[1] flex h-full min-w-0 items-center gap-2 bg-surface pl-3">
              <span className="w-4 text-[11px] tabular-nums text-text-3">{i + 1}</span>
              <span className="truncate">{person.display_name}</span>
              <span className="ml-auto pr-1 text-[11px] tabular-nums text-text-3">{score > 0 ? "+" : ""}{+score.toFixed(1)}</span>
            </span>
            {days.map((d) => {
              const k = cellKey(person.id, d), c = planned.get(k);
              if (!c) return <span key={d} title="Already filled, so it stays as it is" className="text-center text-[11px] text-text-3 opacity-60">{label(cells.get(k))}</span>;
              return (
                <button key={d} onClick={() => setPicked(k)} aria-pressed={picked === k} aria-label={`Why ${label(c.after)} for ${person.display_name} on ${format(parseISO(d), "EEEE")}`}
                  className={cn("press h-6 rounded-md text-[11px] font-medium tabular-nums", picked === k ? "bg-text text-bg" : c.why.over ? "bg-warn/15 text-warn hover:bg-warn/25" : c.after.kind === "off" ? "bg-surface-2 text-text-3 hover:bg-surface-3" : "bg-surface-3 hover:bg-surface-2")}>
                  {label(c.after)}
                </button>
              );
            })}
          </div>
        ))}
      </div>
      {chosen && (
        <div aria-live="polite" className="mt-2 rounded-xl bg-surface-2 px-3 py-2.5">
          <p className="mb-1.5 text-[12px] font-medium">
            {plan.order.find((o) => o.person.id === chosen.after.person_id)?.person.display_name} · {format(parseISO(chosen.after.date), "EEE d MMM")} · {chosen.after.kind === "off" ? "Day off" : templates.get(chosen.after.shift_template_id ?? "")?.name}
          </p>
          <WhyLines why={chosen.why} />
        </div>
      )}
    </div>
  );
}

function BoardSkeleton() {
  return (
    <div className="px-6 pt-5">
      <Skeleton className="h-8 w-72" />
      <Skeleton className="mt-5 h-9 w-96" />
      <div className="mt-4 grid gap-2">{Array.from({ length: 10 }).map((_, i) => <Skeleton key={i} className="h-11" />)}</div>
    </div>
  );
}

