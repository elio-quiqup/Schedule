"use client";
import { useCallback, useEffect, useMemo, useState } from "react";
import * as CM from "@radix-ui/react-context-menu";
import * as Dropdown from "@radix-ui/react-dropdown-menu";
import { addDays, format, formatDistanceToNow, parseISO } from "date-fns";
import { toast } from "sonner";
import { KeyRound, UserPlus, LogOut, Hand, History, AlertTriangle, CheckCircle2, Settings2, X, ArrowRightLeft, ChevronLeft, ChevronRight, Minus } from "lucide-react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useApp } from "./app-context";
import { Button, Card, Empty, Skeleton } from "./ui";
import { supabase } from "@/lib/supabase/client";
import { useWorkspaceData } from "@/lib/use-workspace-data";
import { can, type Assignment, type KeyLog } from "@/lib/types";
import { iso, weekDays, weekStartOf } from "@/lib/time";
import { alpha, cellKey, keyFlags } from "./schedule/logic";
import { cn } from "@/lib/cn";
import { DEFAULT_PAGE_SIZE, Pagination, pageRange } from "./pagination";
import { Select } from "./pickers";

const ACTION_TEXT: Record<string, string> = {
  claimed: "claimed",
  released: "gave back",
  assigned: "was given",
  unassigned: "was removed from",
  taken: "took",
  shift_assigned: "carries on shift",
  shift_unassigned: "no longer carries on shift",
};

export function KeysPage() {
  const { me, workspace } = useApp();
  const manage = can(me, "keys.manage");
  const { data, reload } = useWorkspaceData(workspace.id);
  const router = useRouter();
  const [logs, setLogs] = useState<KeyLog[] | null>(null);
  const [week, setWeek] = useState<Map<string, Assignment>>(new Map());
  const [busy, setBusy] = useState<string | null>(null);
  const [filterKey, setFilterKey] = useState<string>("all");
  const [wk, setWk] = useState(() => iso(weekStartOf(new Date())));
  const days = useMemo(() => weekDays(wk), [wk]);

  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(DEFAULT_PAGE_SIZE);
  const [total, setTotal] = useState(0);
  // Top-bar search links here with ?key=<id> to show that key's log.
  const keyParam = useSearchParams().get("key");
  useEffect(() => { if (keyParam) { setFilterKey(keyParam); setPage(1); } }, [keyParam]);
  const keyIdList = useMemo(() => (data?.keys ?? []).map((k) => k.id).join(","), [data?.keys]);

  // Server-side paging: the key filter is applied in the query, so counts and pages stay right.
  const loadLogs = useCallback(async () => {
    const ids = keyIdList ? keyIdList.split(",") : [];
    if (!ids.length) { setLogs([]); setTotal(0); return; }
    const { from, to } = pageRange(page, pageSize);
    const { data: rows, count } = await supabase().from("key_logs").select("*", { count: "exact" })
      .in("key_id", filterKey === "all" ? ids : [filterKey])
      .order("at", { ascending: false }).order("id", { ascending: false })
      .range(from, to);
    setLogs((rows ?? []) as KeyLog[]);
    setTotal(count ?? 0);
  }, [keyIdList, filterKey, page, pageSize]);
  useEffect(() => { loadLogs(); }, [loadLogs]);

  // Someone else moved a key: refresh holders and the log.
  useEffect(() => {
    const sb = supabase();
    const ch = sb.channel(`keys-${workspace.id}`)
      .on("postgres_changes", { event: "*", schema: "public", table: "key_holdings" }, () => { reload(); loadLogs(); })
      .subscribe();
    return () => { sb.removeChannel(ch); };
  }, [workspace.id, reload, loadLogs]);

  useEffect(() => {
    if (!can(me, "schedule.edit")) return;
    supabase().from("assignments").select("*").eq("workspace_id", workspace.id).gte("date", days[0]).lte("date", days[6])
      .then(({ data: rows }: { data: Assignment[] | null }) => setWeek(new Map((rows ?? []).map((a) => [cellKey(a.person_id, a.date), a]))));
  }, [workspace.id, days, me]);

  if (!data) return <div className="p-6"><Skeleton className="h-8 w-48" /><Skeleton className="mt-6 h-40" /></div>;

  const person = (id: string | null) => data.people.find((p) => p.id === id);
  const keys = data.keys.filter((k) => !k.archived);

  const holderOf = (keyId: string) => data.holdings.find((h) => h.key_id === keyId) ?? null;

  // Every change of hands goes through key_move(): one transaction, first one wins.
  // `to` = new holder (null = hand back). We pass the holder we can see; if the key
  // moved in the meantime the server refuses and tells us who has it now.
  async function move(keyId: string, to: string | null) {
    const seen = holderOf(keyId)?.person_id ?? null;
    setBusy(keyId);
    const { data: res, error } = await supabase().rpc("key_move", { p_key: keyId, p_to: to, p_expected: seen });
    setBusy(null);
    reload(); loadLogs();
    if (error) { toast.error("Couldn't update the key", { description: error.message }); return; }
    const r = res as { ok: boolean; action?: string; holder_id?: string | null; holder_name?: string | null; since?: string | null };
    if (!r.ok) {
      const when = r.since ? formatDistanceToNow(parseISO(r.since), { addSuffix: true }) : "a moment ago";
      toast.warning(
        r.holder_id === me.id ? `You already hold this key (since ${when})`
          : r.holder_id ? `${r.holder_name ?? "Someone"} took it ${when}`
          : "It was handed back a moment ago",
        { description: "Your view has been refreshed. Try again if you still need it." },
      );
      return;
    }
    const name = to ? person(to)?.display_name : null;
    const msg: Record<string, string> = {
      claimed: "You now hold this key",
      taken: to === me.id ? "You took the key" : `Key moved to ${name}`,
      assigned: `Key given to ${name}`,
      released: "Key given back",
      unassigned: "Key removed",
    };
    if (r.action && msg[r.action]) toast.success(msg[r.action]);
  }

  const people = data.people.filter((p) => p.active && p.workspace_id === workspace.id);
  const templates = new Map(data.templates.map((t) => [t.id, t]));
  const flagsByDay = days.map((d) => ({
    d,
    flags: keyFlags(d, week, people, templates, data.keys),
    needed: people.some((p) => { const a = week.get(cellKey(p.id, d)); return a?.kind === "shift" && !!a.shift_template_id && !!templates.get(a.shift_template_id)?.requires_key; }),
  }));

  return (
    <div className="px-6 pb-12 pt-5">
      <div className="flex items-center gap-3">
        <h1 className="text-[24px] font-semibold tracking-tight">Keys</h1>
        <span className="text-[13px] text-text-3">Who holds which office key, and who carries one on each shift.</span>
        {can(me, "settings.manage") && (
          <Link href="/settings?tab=keys" className="ml-auto"><Button size="sm"><Settings2 size={14} /> Manage keys</Button></Link>
        )}
      </div>

      {keys.length === 0 ? (
        <div className="mt-6"><Empty title="No keys yet">Create keys in Settings → Keys, then people can claim them here.</Empty></div>
      ) : (
        <div className="mt-6 grid gap-3 md:grid-cols-2">
          {keys.map((k, i) => {
            const holding = holderOf(k.id);
            const holder = holding ? person(holding.person_id) : undefined;
            const mine = holding?.person_id === me.id;
            const primary = mine
              ? <Button size="sm" variant="ghost" loading={busy === k.id} onClick={() => move(k.id, null)}><LogOut size={13} /> Give back</Button>
              : holding
                ? <Button size="sm" loading={busy === k.id} onClick={() => move(k.id, me.id)} title={`${holder?.display_name ?? "Someone"} has it now. Taking it moves it to you and logs the hand-over.`}><ArrowRightLeft size={13} /> Take key</Button>
                : <Button size="sm" loading={busy === k.id} onClick={() => move(k.id, me.id)}><Hand size={13} /> I have this key</Button>;
            return (
              <CM.Root key={k.id}>
                <CM.Trigger asChild>
                  <section className="anim-rise rounded-2xl border border-line bg-surface p-4" style={{ animationDelay: `${i * 40}ms` }}>
                    <div className="flex items-start gap-3">
                      <span className="grid size-10 place-items-center rounded-xl" style={{ background: alpha(k.color, 0.18) }}>
                        <KeyRound size={18} style={{ color: k.color }} />
                      </span>
                      <div className="min-w-0 flex-1">
                        <div className="text-[15px] font-semibold">{k.name}</div>
                        <div className="text-[12px] text-text-3">{k.description || "No description"}</div>
                      </div>
                      {primary}
                    </div>
                    <div className="mt-4 flex flex-wrap items-center gap-1.5">
                      {!holding ? (
                        <span className="text-[12px] text-text-3">Nobody holds this key.</span>
                      ) : (
                        <span className="group flex h-7 items-center gap-1.5 rounded-full bg-surface-2 pl-1 pr-2 text-[12px]" title={`Since ${format(parseISO(holding.since), "d MMM yyyy, HH:mm")}`}>
                          <span className="grid size-5 place-items-center rounded-full text-[10px] font-semibold text-black/75" style={{ background: holder?.color }}>{holder?.display_name[0]}</span>
                          {holder?.display_name ?? "Someone"}{mine && <span className="text-text-3">(you)</span>}
                          <span className="text-text-3">· {formatDistanceToNow(parseISO(holding.since), { addSuffix: true })}</span>
                          {manage && !mine && (
                            <button aria-label={`Remove ${holder?.display_name}`} onClick={() => move(k.id, null)} className="text-text-3 opacity-0 transition-opacity group-hover:opacity-100 hover:text-bad">
                              <X size={12} />
                            </button>
                          )}
                        </span>
                      )}
                      {manage && (
                        <Dropdown.Root>
                          <Dropdown.Trigger asChild>
                            <button className="press flex h-7 items-center gap-1 rounded-full border border-dashed border-line-strong px-2.5 text-[12px] text-text-2 hover:text-text"><UserPlus size={12} /> {holding ? "Move to…" : "Give key"}</button>
                          </Dropdown.Trigger>
                          <Dropdown.Portal>
                            <Dropdown.Content className="menu-panel anim-pop max-h-72 overflow-y-auto" sideOffset={6}>
                              {people.filter((p) => p.id !== holding?.person_id).map((p) => (
                                <Dropdown.Item key={p.id} className="menu-item" onSelect={() => move(k.id, p.id)}>{p.full_name}</Dropdown.Item>
                              ))}
                            </Dropdown.Content>
                          </Dropdown.Portal>
                        </Dropdown.Root>
                      )}
                    </div>
                  </section>
                </CM.Trigger>
                <CM.Portal>
                  <CM.Content className="menu-panel anim-pop">
                    <div className="menu-label">{k.name}</div>
                    {mine
                      ? <CM.Item className="menu-item" onSelect={() => move(k.id, null)}><LogOut size={14} /> Give back</CM.Item>
                      : holding
                        ? <CM.Item className="menu-item" onSelect={() => move(k.id, me.id)}><ArrowRightLeft size={14} /> Take key from {holder?.display_name ?? "holder"}</CM.Item>
                        : <CM.Item className="menu-item" onSelect={() => move(k.id, me.id)}><Hand size={14} /> I have this key</CM.Item>}
                    <CM.Item className="menu-item" onSelect={() => { setFilterKey(k.id); setPage(1); }}><History size={14} /> Show this key&apos;s log</CM.Item>
                    {can(me, "settings.manage") && <CM.Item className="menu-item" onSelect={() => router.push("/settings?tab=keys")}><Settings2 size={14} /> Edit key</CM.Item>}
                  </CM.Content>
                </CM.Portal>
              </CM.Root>
            );
          })}
        </div>
      )}

      {can(me, "schedule.edit") && (
        <Card
          className="mt-6"
          title={`Key cover · ${format(parseISO(days[0]), "d MMM")} – ${format(parseISO(days[6]), "d MMM")}`}
          description="Shifts that need a key, and whether someone on them carries one. Set which shifts need keys in Settings → Shifts."
          actions={<>
            <Button size="sm" variant="secondary" aria-label="Previous week" onClick={() => setWk(iso(addDays(parseISO(wk), -7)))}><ChevronLeft size={14} /></Button>
            <Button size="sm" variant="secondary" aria-label="Next week" onClick={() => setWk(iso(addDays(parseISO(wk), 7)))}><ChevronRight size={14} /></Button>
          </>}
        >
          <div className="grid grid-cols-7 gap-2">
            {flagsByDay.map(({ d, flags, needed }) => (
              <div key={d} className={cn("rounded-xl p-3", flags.length ? "bg-bad/10" : needed ? "bg-ok/8" : "bg-surface-2")}>
                <div className="text-[12px] text-text-3">{format(parseISO(d), "EEE d")}</div>
                {!needed ? (
                  <div className="mt-1 flex items-center gap-1 text-[12px] text-text-3"><Minus size={13} /> No key shifts</div>
                ) : flags.length === 0 ? (
                  <div className="mt-1 flex items-center gap-1 text-[12px] text-ok"><CheckCircle2 size={13} /> Covered</div>
                ) : flags.map((f) => (
                  <div key={f.text} className="mt-1 flex items-start gap-1 text-[11.5px] text-bad"><AlertTriangle size={12} className="mt-0.5 shrink-0" />{f.text}</div>
                ))}
              </div>
            ))}
          </div>
        </Card>
      )}

      <Card
        className="mt-6"
        title="Key log"
        description="Every claim, hand-back and shift assignment."
        actions={
          <Select size="sm" ariaLabel="Filter by key" value={filterKey} onChange={(v) => { setFilterKey(v); setPage(1); }} options={[{ value: "all", label: "All keys" }, ...data.keys.map((k) => ({ value: k.id, label: k.name, color: k.color }))]} className="w-36" />
        }
      >
        {logs === null ? (
          <Skeleton className="h-24" />
        ) : logs.length === 0 ? (
          <p className="text-[13px] text-text-3">Nothing logged yet.</p>
        ) : (
          <ul className="divide-y divide-line">
            {logs.map((l) => {
              const k = data.keys.find((x) => x.id === l.key_id);
              const who = person(l.person_id);
              const actor = person(l.actor_id);
              return (
                <li key={l.id} className="flex items-center gap-3 py-2.5 text-[13px]">
                  <KeyRound size={14} style={{ color: k?.color }} />
                  <span className="min-w-0 flex-1">
                    <span className="font-medium">{who?.display_name ?? "Someone"}</span>{" "}
                    <span className="text-text-2">{ACTION_TEXT[l.action] ?? l.action}</span>{" "}
                    <span className="font-medium">{k?.name}</span>
                    {l.shift_date && <span className="text-text-2"> · {format(parseISO(l.shift_date), "EEE d MMM")}</span>}
                    {l.action === "taken" && <span className="text-text-2"> from <span className="font-medium text-text">{person(l.from_person_id ?? null)?.display_name ?? "someone"}</span></span>}
                    {actor && actor.id !== who?.id && <span className="text-text-3"> · by {actor.display_name}</span>}
                  </span>
                  <span className="text-[12px] text-text-3" title={format(parseISO(l.at), "d MMM yyyy, HH:mm")}>{formatDistanceToNow(parseISO(l.at), { addSuffix: true })}</span>
                </li>
              );
            })}
          </ul>
        )}
        {total > 0 && (
          <Pagination
            page={page} pageSize={pageSize} total={total} label="entries"
            onPage={setPage} onPageSize={(n) => { setPageSize(n); setPage(1); }}
          />
        )}
      </Card>
    </div>
  );
}

