"use client";
// Settings → Integrations.
//   Overview: one card per platform (Maqsam, Freshchat) with its status. Click one to set it up.
//   Platform page (?tab=integrations&provider=maqsam): connect, turn on or off, match agents, disconnect.
// Credentials are sent once to the server, tested there, and stored encrypted; this page only ever
// sees "Saved ••••1234".
import { useCallback, useEffect, useMemo, useState } from "react";
import Image from "next/image";
import { useRouter, useSearchParams } from "next/navigation";
import { toast } from "sonner";
import {
  AlertTriangle, ArrowLeft, ArrowRight, CheckCircle2, MessagesSquare, Phone, PlugZap, RefreshCw, Search, Unplug, type LucideIcon,
} from "lucide-react";
import { useApp } from "../app-context";
import { Button, Card, Field, Input, Modal, Segmented, Skeleton, Switch } from "../ui";
import { Select } from "../pickers";
import { supabase } from "@/lib/supabase/client";
import { invalidate } from "@/lib/cache";
import { cn } from "@/lib/cn";
import type { Person } from "@/lib/types";
import { useWorkspaceData } from "@/lib/use-workspace-data";
import {
  PROVIDERS, TONE_CLASS, ago, callIntegrations, type AgentMatch, type IntegrationRow, type Provider,
} from "@/lib/integrations";

// Each platform's tile: its logo (public/integrations/<id>.png, square, transparent) on white,
// or this icon if the logo is missing or fails to load. A platform without an entry gets its first letter.
const ICONS: Record<string, { logo?: string; icon: LucideIcon; tile: string }> = {
  maqsam: { logo: "/integrations/maqsam.png", icon: Phone, tile: "bg-[#14b8a6]/15 text-[#2dd4bf]" },
  freshchat: { logo: "/integrations/freshchat.png", icon: MessagesSquare, tile: "bg-[#3b82f6]/15 text-[#60a5fa]" },
};

function ProviderIcon({ provider, size = 44 }: { provider: Provider; size?: number }) {
  const i = ICONS[provider.id];
  const [broken, setBroken] = useState(false);
  if (i?.logo && !broken) {
    return (
      <span className="grid shrink-0 place-items-center rounded-xl bg-white ring-1 ring-black/5" style={{ width: size, height: size }}>
        <Image src={i.logo} alt={`${provider.name} logo`} width={Math.round(size * 0.66)} height={Math.round(size * 0.66)} onError={() => setBroken(true)} />
      </span>
    );
  }
  const Icon = i?.icon;
  return (
    <span className={cn("grid shrink-0 place-items-center rounded-xl", i?.tile ?? "bg-surface-3 text-text-2")} style={{ width: size, height: size }} aria-hidden>
      {Icon ? <Icon size={Math.round(size * 0.45)} strokeWidth={1.75} /> : <span className="text-[15px] font-semibold">{provider.name[0]}</span>}
    </span>
  );
}

function statusOf(row: IntegrationRow | null) {
  if (!row) return { text: "Not connected", cls: "bg-surface-3 text-text-3" };
  if (!row.enabled) return { text: "Off", cls: "bg-surface-3 text-text-2" };
  if (row.health === "auth_failed") return { text: "Needs attention", cls: "bg-bad/12 text-bad" };
  if (row.health === "rate_limited" || row.health === "error") return { text: "Having trouble", cls: "bg-warn/12 text-warn" };
  return { text: "Connected", cls: "bg-ok/12 text-ok" };
}

function StatusPill({ row }: { row: IntegrationRow | null }) {
  const s = statusOf(row);
  return <span className={cn("whitespace-nowrap rounded-md px-1.5 py-0.5 text-[11px] font-medium", s.cls)}>{s.text}</span>;
}

export function IntegrationsSection() {
  const { workspace } = useApp();
  const params = useSearchParams();
  const router = useRouter();
  const [rows, setRows] = useState<IntegrationRow[] | null>(null);
  const load = useCallback(async () => {
    const { data, error } = await supabase().from("integrations")
      .select("id, provider, enabled, config, key_hint, health, health_detail, last_sync_at, retry_after")
      .eq("workspace_id", workspace.id);
    if (error) toast.error("Couldn't load integrations", { description: error.message });
    setRows((data ?? []) as IntegrationRow[]);
  }, [workspace.id]);
  useEffect(() => { load(); }, [load]);
  const changed = () => { load(); invalidate(`presence:${workspace.id}`, { broadcast: true }); };

  const open = (id: string | null) =>
    router.replace(id ? `/settings?tab=integrations&provider=${id}` : "/settings?tab=integrations", { scroll: false });
  const current = PROVIDERS.find((p) => p.id === params.get("provider"));

  if (current) {
    return rows === null
      ? <div className="grid gap-4"><Skeleton className="h-6 w-28" /><Skeleton className="h-16 w-96" /><Skeleton className="h-72 rounded-2xl" /></div>
      : <ProviderPage provider={current} row={rows.find((r) => r.provider === current.id) ?? null} onBack={() => open(null)} onChanged={changed} />;
  }

  return (
    <div className="grid gap-6">
      <header>
        <h2 className="text-[18px] font-semibold tracking-tight">Integrations</h2>
        <p className="mt-1 max-w-[620px] text-[13px] text-text-3">
          Connect the platforms your team works in to show each agent&apos;s live status on Team status.
        </p>
      </header>
      <div className="grid gap-4 md:grid-cols-2 2xl:grid-cols-3">
        {rows === null
          ? PROVIDERS.map((p) => <Skeleton key={p.id} className="h-[196px] rounded-2xl" />)
          : PROVIDERS.map((p) => {
            const row = rows.find((r) => r.provider === p.id) ?? null;
            return (
              <button key={p.id} onClick={() => open(p.id)} aria-label={`${row ? "Manage" : "Set up"} ${p.name}`}
                className="press group flex flex-col rounded-2xl border border-line bg-surface p-5 text-left transition-colors hover:border-line-strong hover:bg-surface-2/40">
                <div className="flex items-start justify-between gap-3">
                  <ProviderIcon provider={p} />
                  <StatusPill row={row} />
                </div>
                <h3 className="mt-4 text-[15px] font-semibold">{p.name}</h3>
                <p className="text-[12px] text-text-3">{p.category}</p>
                <p className="mt-2 flex-1 text-[12.5px] leading-relaxed text-text-2">{p.what}</p>
                <div className="mt-5 flex items-center justify-between border-t border-line pt-3 text-[12px]">
                  <span className="text-text-3">{row ? (row.enabled ? `Updated ${ago(row.last_sync_at)}` : "Turned off") : "Not set up yet"}</span>
                  <span className="flex items-center gap-1 font-medium text-accent">
                    {row ? "Manage" : "Set up"} <ArrowRight size={13} className="transition-transform group-hover:translate-x-0.5" />
                  </span>
                </div>
              </button>
            );
          })}
      </div>
      <p className="text-[12px] text-text-3">
        Statuses refresh about every 30 seconds while someone has Team status open. Credentials are tested when you save, stored encrypted, and never shown again.
      </p>
    </div>
  );
}

function ProviderPage({ provider, row, onBack, onChanged }: { provider: Provider; row: IntegrationRow | null; onBack: () => void; onChanged: () => void }) {
  const { workspace } = useApp();
  const connected = !!row;
  const [values, setValues] = useState<Record<string, string>>({});
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [toggling, setToggling] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [confirmRemove, setConfirmRemove] = useState(false);

  // Non-secret fields start from what's saved; secret fields always start empty.
  useEffect(() => {
    setValues(Object.fromEntries(provider.fields.filter((f) => !f.secret).map((f) => [f.key, row?.config?.[f.key] ?? ""])));
  }, [provider, row?.config]);
  // A message about an earlier attempt doesn't apply once the connection changes.
  useEffect(() => { setProblem(null); }, [row?.id]);

  const secretTyped = provider.fields.some((f) => f.secret && values[f.key]?.trim());
  const configChanged = provider.fields.some((f) => !f.secret && (values[f.key] ?? "") !== (row?.config?.[f.key] ?? ""));

  async function save() {
    setSaving(true); setProblem(null);
    const config = Object.fromEntries(provider.fields.filter((f) => !f.secret).map((f) => [f.key, values[f.key] ?? ""]));
    const secret = secretTyped ? Object.fromEntries(provider.fields.filter((f) => f.secret).map((f) => [f.key, values[f.key] ?? ""])) : undefined;
    const r = await callIntegrations({ action: "save", workspace_id: workspace.id, provider: provider.id, config, secret });
    setSaving(false);
    if (!r.ok) { setProblem(`${r.error ?? "Couldn't connect."} Nothing was saved.`); return; }
    // Forget the typed credentials straight away.
    setValues((v) => Object.fromEntries(Object.entries(v).map(([k, x]) => [k, provider.fields.find((f) => f.key === k)?.secret ? "" : x])));
    toast.success(`${provider.name} connected`, { description: `Found ${r.agents} active agent${r.agents === 1 ? "" : "s"}.` });
    onChanged();
  }
  async function test() {
    setTesting(true); setProblem(null);
    const r = await callIntegrations({ action: "test", workspace_id: workspace.id, provider: provider.id });
    setTesting(false);
    if (r.ok) toast.success(`${provider.name} is working`, { description: `${r.agents} active agents, statuses updated.` });
    else setProblem(r.error ?? "The test failed.");
    onChanged();
  }
  async function toggle(on: boolean) {
    setToggling(true);
    const { error } = await supabase().rpc("integration_set_enabled", { p_ws: workspace.id, p_provider: provider.id, p_on: on });
    setToggling(false);
    if (error) { toast.error("Couldn't change it", { description: error.message }); return; }
    toast.success(on ? `${provider.name} turned on` : `${provider.name} turned off`, { description: on ? "Statuses show on Team status again." : "Its statuses no longer show anywhere." });
    onChanged();
  }
  async function remove() {
    const { error } = await supabase().rpc("integration_remove", { p_ws: workspace.id, p_provider: provider.id });
    setConfirmRemove(false);
    if (error) { toast.error("Couldn't disconnect", { description: error.message }); return; }
    toast.success(`${provider.name} disconnected`, { description: "Its credentials and matches were deleted." });
    onChanged();
  }

  const retryAt = row?.retry_after ? new Date(row.retry_after).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" }) : null;

  return (
    <div className="grid max-w-[960px] gap-5">
      <button onClick={onBack} className="press -ml-1 flex w-fit items-center gap-1.5 rounded-lg px-1 py-0.5 text-[12.5px] text-text-2 hover:text-text">
        <ArrowLeft size={14} /> Integrations
      </button>

      <header className="flex items-center gap-4">
        <ProviderIcon provider={provider} size={48} />
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            <h2 className="text-[18px] font-semibold tracking-tight">{provider.name}</h2>
            <StatusPill row={row} />
          </div>
          <p className="mt-0.5 text-[13px] text-text-3">{provider.category} · {provider.what}</p>
        </div>
        {row && (
          <label className="flex shrink-0 items-center gap-2.5 rounded-xl border border-line bg-surface px-3 py-2 text-[12.5px] text-text-2">
            Show on Team status
            <Switch checked={row.enabled} onChange={(v) => !toggling && toggle(v)} label={`Show ${provider.name} statuses`} />
          </label>
        )}
      </header>

      {row && (
        <div className={cn("flex flex-wrap items-center gap-x-3 gap-y-1 rounded-xl px-3.5 py-2.5 text-[12.5px]",
          row.health === "auth_failed" ? "bg-bad/10 text-bad" : row.health === "ok" || row.health === "unknown" ? "bg-surface-2 text-text-2" : "bg-warn/10 text-warn")}>
          {row.health === "ok" ? <CheckCircle2 size={14} className="text-ok" /> : row.health === "unknown" ? null : <AlertTriangle size={14} />}
          <span>
            {row.health === "auth_failed" ? `${row.health_detail ?? "The credentials were rejected."} Enter new ones below.`
              : row.health === "rate_limited" || row.health === "error" ? `${row.health_detail ?? "Last refresh failed."} Retrying ${retryAt ? `after ${retryAt}` : "soon"}.`
              : "Working."}
          </span>
          <span className="ml-auto text-text-3">Last updated {ago(row.last_sync_at)}{row.key_hint ? ` · Key ${row.key_hint}` : ""}</span>
        </div>
      )}

      <div className="grid items-start gap-5 lg:grid-cols-[minmax(0,1fr)_280px]">
        <Card title="Connection" description={connected ? "Change the address, or enter new credentials to replace the saved ones." : `Enter your ${provider.name} API details. They're tested before anything is saved.`}>
          <div className="grid gap-4">
            {provider.fields.map((f) => (
              <Field key={f.key} label={f.label} hint={f.secret ? (row?.key_hint ? "Saved. Leave blank to keep it." : undefined) : f.hint}>
                <Input
                  type={f.secret ? "password" : "text"} autoComplete={f.secret ? "new-password" : "off"} spellCheck={false}
                  value={values[f.key] ?? ""} placeholder={f.secret && row ? "••••••••" : f.placeholder}
                  onChange={(e) => setValues((v) => ({ ...v, [f.key]: e.target.value }))}
                />
              </Field>
            ))}
          </div>

          {problem && (
            <p role="alert" className="mt-4 flex items-start gap-2 rounded-xl bg-bad/10 px-3 py-2 text-[12.5px] text-bad">
              <AlertTriangle size={14} className="mt-0.5 shrink-0" />
              <span>{problem}</span>
            </p>
          )}

          <div className="mt-5 flex flex-wrap items-center gap-2 border-t border-line pt-4">
            <Button variant="primary" loading={saving} disabled={!connected ? !secretTyped : !secretTyped && !configChanged} onClick={save}>
              <PlugZap size={14} /> {connected ? "Test & save" : "Test & connect"}
            </Button>
            {row && <Button loading={testing} onClick={test}><RefreshCw size={14} /> Test now</Button>}
          </div>
        </Card>

        <aside className="rounded-2xl border border-line bg-surface-2/50 p-5">
          <h3 className="text-[13px] font-semibold">Where to find these</h3>
          <ol className="mt-3 grid gap-2.5">
            {provider.steps.map((s, i) => (
              <li key={i} className="flex gap-2.5 text-[12.5px] leading-relaxed text-text-2">
                <span className="grid size-5 shrink-0 place-items-center rounded-full bg-surface-3 text-[11px] font-medium text-text-2">{i + 1}</span>
                <span>{s}</span>
              </li>
            ))}
          </ol>
        </aside>
      </div>

      {row && <AgentMatcher integration={row} providerName={provider.name} onChanged={onChanged} />}

      {row && (
        <section className="flex flex-wrap items-center gap-4 rounded-2xl border border-bad/25 px-5 py-4">
          <div className="min-w-0 flex-1">
            <h3 className="text-[13px] font-semibold">Disconnect {provider.name}</h3>
            <p className="mt-0.5 text-[12px] text-text-3">Deletes the saved credentials, the agent list and every match. Its statuses disappear from Team status.</p>
          </div>
          <Button variant="danger" onClick={() => setConfirmRemove(true)}><Unplug size={14} /> Disconnect</Button>
        </section>
      )}

      <Modal open={confirmRemove} onOpenChange={setConfirmRemove} title={`Disconnect ${provider.name}?`}
        description="This deletes the saved credentials, the agent list and every match you made. Its statuses disappear from Team status. You can connect again later."
        footer={<><Button variant="ghost" onClick={() => setConfirmRemove(false)}>Cancel</Button><Button variant="danger" onClick={remove}>Disconnect</Button></>} />
    </div>
  );
}

// ── Matching platform agents to people ──
type View = "matched" | "unmatched" | "ignored" | "all";

function AgentMatcher({ integration, providerName, onChanged }: { integration: IntegrationRow; providerName: string; onChanged: () => void }) {
  const { workspace } = useApp();
  const { data } = useWorkspaceData(workspace.id);
  const [agents, setAgents] = useState<AgentMatch[] | null>(null);
  const [view, setView] = useState<View>("matched");
  const [q, setQ] = useState("");

  const load = useCallback(async () => {
    const { data: rows, error } = await supabase().rpc("integration_agent_list", { p_integration: integration.id });
    if (error) { toast.error("Couldn't load agents", { description: error.message }); return; }
    setAgents(rows as AgentMatch[]);
  }, [integration.id]);
  useEffect(() => { load(); }, [load, integration.last_sync_at]);

  const people = useMemo(() => (data?.people ?? []).filter((p) => p.active && p.workspace_id === workspace.id)
    .sort((a, b) => a.display_name.localeCompare(b.display_name)), [data, workspace.id]);
  const byId = useMemo(() => new Map(people.map((p) => [p.id, p])), [people]);
  const matched = (agents ?? []).filter((a) => a.person_id);
  const matchedPeople = new Set(matched.map((a) => a.person_id));
  const unmatchedPeople = people.filter((p) => !matchedPeople.has(p.id));

  // Exact full-name matches are offered as a one-click suggestion, never applied on their own.
  const suggest = (a: AgentMatch): Person | undefined => {
    if (a.how !== "none" || !a.name) return undefined;
    const n = a.name.trim().toLowerCase();
    return unmatchedPeople.find((p) => p.full_name.trim().toLowerCase() === n || p.display_name.trim().toLowerCase() === n);
  };

  async function link(a: AgentMatch, choice: string) {
    const person = choice === "auto" || choice === "ignore" ? null : choice;
    const { error } = await supabase().rpc("integration_link", { p_integration: integration.id, p_external: a.external_id, p_person: person, p_ignored: choice === "ignore" });
    if (error) { toast.error("Couldn't save the match", { description: error.message }); return; }
    await load();
    onChanged();
  }

  const needle = q.trim().toLowerCase();
  const shown = (agents ?? [])
    .filter((a) => view === "all" || (view === "matched" ? !!a.person_id : view === "ignored" ? a.how === "ignored" : !a.person_id && a.how !== "ignored"))
    .filter((a) => !needle || (a.name ?? "").toLowerCase().includes(needle) || (a.email ?? "").toLowerCase().includes(needle));
  const counts = {
    matched: matched.length,
    unmatched: (agents ?? []).filter((a) => !a.person_id && a.how !== "ignored").length,
    ignored: (agents ?? []).filter((a) => a.how === "ignored").length,
  };

  return (
    <Card title="Match agents" description={agents ? `${counts.matched} of your ${people.length} people matched · ${agents.length} ${providerName} agents` : "Loading…"}>
        <div className="grid gap-3">
          <p className="text-[12px] text-text-3">
            People are matched automatically when their email in Connect is the same as on {providerName}. Pick someone to link by hand,
            or mark an agent as not one of ours. Unmatched agents don&apos;t show anywhere.
          </p>
          {unmatchedPeople.length > 0 && agents && (
            <p className="rounded-xl bg-surface-2 px-3 py-2 text-[12px] text-text-2">
              <span className="font-medium">Not on {providerName} yet:</span> {unmatchedPeople.map((p) => p.display_name).join(", ")}
            </p>
          )}
          <div className="flex flex-wrap items-center gap-2">
            <Segmented size="sm" value={view} onChange={setView} options={[
              { value: "matched", label: <>Matched <span className="text-text-3">{counts.matched}</span></> },
              { value: "unmatched", label: <>Unmatched <span className="text-text-3">{counts.unmatched}</span></> },
              { value: "ignored", label: <>Not ours <span className="text-text-3">{counts.ignored}</span></> },
              { value: "all", label: "All" },
            ]} />
            <div className="relative ml-auto">
              <Search size={14} className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-text-3" />
              <input value={q} onChange={(e) => setQ(e.target.value)} placeholder={`Find a ${providerName} agent…`} aria-label="Find an agent"
                className="h-8 w-56 rounded-lg border border-line bg-surface-2 pl-8 pr-2 text-[13px] outline-none placeholder:text-text-3 focus:border-accent/60" />
            </div>
          </div>
          {agents === null ? <Skeleton className="h-32" /> : shown.length === 0 ? (
            <p className="rounded-xl border border-dashed border-line p-6 text-center text-[12.5px] text-text-3">
              {view === "matched" ? "No one is matched yet. Look in Unmatched." : "Nothing here."}
            </p>
          ) : (
            <div className="max-h-[420px] overflow-y-auto rounded-xl border border-line">
              {shown.map((a) => {
                const s = suggest(a);
                const value = a.how === "manual" ? a.person_id! : a.how === "ignored" ? "ignore" : "auto";
                return (
                  <div key={a.external_id} className="grid grid-cols-[1.4fr_0.9fr_1.4fr] items-center gap-3 border-b border-line px-3 py-2 text-[13px] last:border-b-0">
                    <span className="min-w-0">
                      <span className="block truncate font-medium">{a.name ?? "No name"}</span>
                      <span className="block truncate text-[11.5px] text-text-3">{a.email ?? "No email"}</span>
                    </span>
                    <span><span className={cn("whitespace-nowrap rounded-md px-1.5 py-0.5 text-[11px] font-medium", TONE_CLASS[a.status_tone].chip)}>{a.status_label}</span></span>
                    <span className="flex min-w-0 items-center gap-2">
                      <Select size="sm" ariaLabel={`Who is ${a.name ?? "this agent"}`} className="min-w-0 flex-1" value={value} onChange={(v) => link(a, v)}
                        options={[
                          { value: "auto", label: a.how === "email" && a.person_id ? `${byId.get(a.person_id)?.display_name ?? "Someone"} (same email)` : "No match" },
                          ...people.map((p) => ({ value: p.id, label: p.display_name, color: p.color })),
                          { value: "ignore", label: "Not one of ours" },
                        ]} />
                      {s && <Button size="sm" variant="ghost" onClick={() => link(a, s.id)} title="Same name in Connecce">Link {s.display_name}?</Button>}
                    </span>
                  </div>
                );
              })}
            </div>
          )}
        </div>
    </Card>
  );
}
