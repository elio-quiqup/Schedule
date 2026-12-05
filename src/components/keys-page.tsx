"use client";
import { useCallback, useEffect, useMemo, useState } from "react";
import * as CM from "@radix-ui/react-context-menu";
import * as Dropdown from "@radix-ui/react-dropdown-menu";
import { addDays, format, formatDistanceToNow, parseISO } from "date-fns";
import { toast } from "sonner";
import { KeyRound, UserPlus, LogOut, Hand, History, AlertTriangle, CheckCircle2, Settings2, X, ChevronLeft, ChevronRight, Minus } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useApp } from "./app-context";
import { Button, Card, Empty, Skeleton } from "./ui";
import { supabase } from "@/lib/supabase/client";
import { useWorkspaceData } from "@/lib/use-workspace-data";
import { can, type Assignment, type KeyLog } from "@/lib/types";
import { iso, weekDays, weekStartOf } from "@/lib/time";
import { alpha, cellKey, keyFlags } from "./schedule/logic";
import { cn } from "@/lib/cn";

const ACTION_TEXT: Record<string, string> = {
  claimed: "claimed",
  released: "gave back",
  assigned: "was given",
  unassigned: "was removed from",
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

  const loadLogs = useCallback(async () => {
    if (!data) return;
    const ids = data.keys.map((k) => k.id);
    if (!ids.length) { setLogs([]); return; }
    const { data: rows } = await supabase().from("key_logs").select("*").in("key_id", ids).order("at", { ascending: false }).limit(200);
    setLogs((rows ?? []) as KeyLog[]);
  }, [data]);
  useEffect(() => { loadLogs(); }, [loadLogs]);

  useEffect(() => {
    if (!can(me, "schedule.edit")) return;
    supabase().from("assignments").select("*").eq("workspace_id", workspace.id).gte("date", days[0]).lte("date", days[6])
      .then(({ data: rows }: { data: Assignment[] | null }) => setWeek(new Map((rows ?? []).map((a) => [cellKey(a.person_id, a.date), a]))));
  }, [workspace.id, days, me]);

  if (!data) return <div className="p-6"><Skeleton className="h-8 w-48" /><Skeleton className="mt-6 h-40" /></div>;

  const person = (id: string | null) => data.people.find((p) => p.id === id);
  const keys = data.keys.filter((k) => !k.archived);

  async function claim(keyId: string, personId: string, action: "claimed" | "assigned") {
    setBusy(keyId + personId);
    const sb = supabase();
    const { error } = await sb.from("key_holdings").insert({ key_id: keyId, person_id: personId });
    if (!error) await sb.from("key_logs").insert({ key_id: keyId, person_id: personId, actor_id: me.id, action });
    setBusy(null);
    if (error) { toast.error("Couldn't update the key", { description: error.message }); return; }
    toast.success(action === "claimed" ? "You now hold this key" : `Key given to ${person(personId)?.display_name}`);
    reload(); loadLogs();
  }
  async function release(holdingId: string, keyId: string, personId: string) {
    setBusy(holdingId);
    const sb = supabase();
    const { error } = await sb.from("key_holdings").update({ until: new Date().toISOString() }).eq("id", holdingId);
    if (!error) await sb.from("key_logs").insert({ key_id: keyId, person_id: personId, actor_id: me.id, action: personId === me.id ? "released" : "unassigned" });
    setBusy(null);
    if (error) { toast.error("Couldn't update the key", { description: error.message }); return; }
    toast.success(personId === me.id ? "Key given back" : "Key removed");
    reload(); loadLogs();
  }

  const people = data.people.filter((p) => p.active && p.workspace_id === workspace.id);
  const templates = new Map(data.templates.map((t) => [t.id, t]));
  const flagsByDay = days.map((d) => ({
    d,
    flags: keyFlags(d, week, people, templates, data.keys),
    needed: people.some((p) => { const a = week.get(cellKey(p.id, d)); return a?.kind === "shift" && !!a.shift_template_id && !!templates.get(a.shift_template_id)?.requires_key; }),
  }));
  const shownLogs = (logs ?? []).filter((l) => filterKey === "all" || l.key_id === filterKey);

  return (
    <div className="mx-auto max-w-[1100px] px-6 pb-12 pt-5">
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
            const holders = data.holdings.filter((h) => h.key_id === k.id);
            const mine = holders.find((h) => h.person_id === me.id);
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
                      {mine ? (
                        <Button size="sm" variant="ghost" loading={busy === mine.id} onClick={() => release(mine.id, k.id, me.id)}><LogOut size={13} /> Give back</Button>
                      ) : (
                        <Button size="sm" loading={busy === k.id + me.id} onClick={() => claim(k.id, me.id, "claimed")}><Hand size={13} /> I have this key</Button>
                      )}
                    </div>
                    <div className="mt-4 flex flex-wrap items-center gap-1.5">
                      {holders.length === 0 && <span className="text-[12px] text-text-3">Nobody has claimed this key.</span>}
                      {holders.map((h) => {
                        const p = person(h.person_id);
                        return (
                          <span key={h.id} className="group flex h-7 items-center gap-1.5 rounded-full bg-surface-2 pl-1 pr-2 text-[12px]" title={`Since ${format(parseISO(h.since), "d MMM yyyy")}`}>
                            <span className="grid size-5 place-items-center rounded-full text-[10px] font-semibold text-black/75" style={{ background: p?.color }}>{p?.display_name[0]}</span>
                            {p?.display_name}
                            {manage && h.person_id !== me.id && (
                              <button aria-label={`Remove ${p?.display_name}`} onClick={() => release(h.id, k.id, h.person_id)} className="text-text-3 opacity-0 transition-opacity group-hover:opacity-100 hover:text-bad">
                                <X size={12} />
                              </button>
                            )}
                          </span>
                        );
                      })}
                      {manage && (
                        <Dropdown.Root>
                          <Dropdown.Trigger asChild>
                            <button className="press flex h-7 items-center gap-1 rounded-full border border-dashed border-line-strong px-2.5 text-[12px] text-text-2 hover:text-text"><UserPlus size={12} /> Give key</button>
                          </Dropdown.Trigger>
                          <Dropdown.Portal>
                            <Dropdown.Content className="menu-panel anim-pop max-h-72 overflow-y-auto" sideOffset={6}>
                              {people.filter((p) => !holders.some((h) => h.person_id === p.id)).map((p) => (
                                <Dropdown.Item key={p.id} className="menu-item" onSelect={() => claim(k.id, p.id, "assigned")}>{p.full_name}</Dropdown.Item>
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
                      ? <CM.Item className="menu-item" onSelect={() => release(mine.id, k.id, me.id)}><LogOut size={14} /> Give back</CM.Item>
                      : <CM.Item className="menu-item" onSelect={() => claim(k.id, me.id, "claimed")}><Hand size={14} /> I have this key</CM.Item>}
                    <CM.Item className="menu-item" onSelect={() => setFilterKey(k.id)}><History size={14} /> Show this key&apos;s log</CM.Item>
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
          <select value={filterKey} onChange={(e) => setFilterKey(e.target.value)} className="h-8 rounded-lg border border-line bg-surface-2 px-2 text-[12px]">
            <option value="all">All keys</option>
            {data.keys.map((k) => <option key={k.id} value={k.id}>{k.name}</option>)}
          </select>
        }
      >
        {logs === null ? (
          <Skeleton className="h-24" />
        ) : shownLogs.length === 0 ? (
          <p className="text-[13px] text-text-3">Nothing logged yet.</p>
        ) : (
          <ul className="divide-y divide-line">
            {shownLogs.map((l) => {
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
                    {actor && actor.id !== who?.id && <span className="text-text-3"> · by {actor.display_name}</span>}
                  </span>
                  <span className="text-[12px] text-text-3" title={format(parseISO(l.at), "d MMM yyyy, HH:mm")}>{formatDistanceToNow(parseISO(l.at), { addSuffix: true })}</span>
                </li>
              );
            })}
          </ul>
        )}
      </Card>
    </div>
  );
}

