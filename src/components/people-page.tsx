"use client";
// The directory: who is who, for everyone. People are managed in Settings → Users.
import { useMemo, useState } from "react";
import Link from "next/link";
import { Mail, Search } from "lucide-react";
import { useApp } from "./app-context";
import { Empty, Input, Skeleton } from "./ui";
import { Select } from "./pickers";
import { useWorkspaceData } from "@/lib/use-workspace-data";
import { can, type Person } from "@/lib/types";

export function PeoplePage() {
  const { me, workspace } = useApp();
  const { data, error } = useWorkspaceData(workspace.id);
  const [q, setQ] = useState("");
  const [team, setTeam] = useState("all");

  const groups = useMemo(() => {
    if (!data) return [];
    const term = q.trim().toLowerCase();
    const position = (p: Person) => data.positions.find((x) => x.id === p.position_id)?.name ?? null;
    const people = data.people.filter((p) => p.active && (!term || [p.full_name, p.display_name, p.email, position(p)].some((x) => x?.toLowerCase().includes(term))));
    const known = new Set(data.teams.map((t) => t.id));
    return [
      ...data.teams.map((t) => ({ id: t.id, name: t.name, color: t.color as string | null, people: people.filter((p) => p.team_id === t.id) })),
      { id: "none", name: "No team", color: null, people: people.filter((p) => !p.team_id || !known.has(p.team_id)) },
    ].filter((g) => g.people.length && (team === "all" || g.id === team))
      .map((g) => ({ ...g, people: g.people.map((p) => ({ ...p, position: position(p) })).sort((a, b) => a.full_name.localeCompare(b.full_name)) }));
  }, [data, q, team]);

  if (!data) return <div className="p-6">{error ? <Empty title="Couldn't load people">{error}</Empty> : <><Skeleton className="h-8 w-40" /><Skeleton className="mt-6 h-64" /></>}</div>;
  const count = groups.reduce((n, g) => n + g.people.length, 0);

  return (
    <div className="px-6 pb-12 pt-5">
      <div className="flex flex-wrap items-center gap-3">
        <h1 className="text-[24px] font-semibold tracking-tight">People</h1>
        <span className="text-[13px] tabular-nums text-text-3">{count} {count === 1 ? "person" : "people"}</span>
        <div className="ml-auto flex flex-wrap items-center gap-2">
          <Select ariaLabel="Team" value={team} onChange={setTeam} className="w-44" options={[{ value: "all", label: "All teams" }, ...data.teams.filter((t) => !t.archived).map((t) => ({ value: t.id, label: t.name, color: t.color }))]} />
          <div className="relative">
            <Search size={14} className="absolute left-3 top-3 text-text-3" />
            <Input aria-label="Search people" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Name, position or email" className="w-60 pl-8" />
          </div>
          {can(me, "people.manage") && (
            <Link href="/settings?tab=users" className="press inline-flex h-10 items-center rounded-xl border border-line bg-surface-2 px-4 text-[13px] font-medium hover:border-line-strong hover:bg-surface-3">Manage users</Link>
          )}
        </div>
      </div>

      {groups.length === 0 && <div className="mt-5"><Empty title="Nobody matches">Try another name or team.</Empty></div>}
      {groups.map((g) => (
        <section key={g.id} className="mt-6">
          <h2 className="mb-2 flex items-center gap-2 text-[13px] font-medium">
            {g.color && <span className="size-2 rounded-full" style={{ background: g.color }} />}{g.name}
            <span className="tabular-nums text-text-3">{g.people.length}</span>
          </h2>
          <ul className="grid grid-cols-[repeat(auto-fill,minmax(min(100%,280px),1fr))] gap-3">
            {g.people.map((p) => (
              <li key={p.id} className="flex min-w-0 items-center gap-3 rounded-2xl border border-line bg-surface px-4 py-3">
                <span aria-hidden className="grid size-9 shrink-0 place-items-center rounded-full text-[13px] font-semibold text-black/75" style={{ background: p.color }}>{p.display_name[0]}</span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-[13px] font-medium">{p.full_name}{p.id === me.id && <span className="font-normal text-text-3"> (you)</span>}</span>
                  <span className="block truncate text-[12px] text-text-2">{p.position ?? "No position"}</span>
                  {p.email && (
                    <a href={`mailto:${p.email}`} className="hit relative mt-0.5 flex w-fit max-w-full items-center gap-1.5 text-[12px] text-text-3 hover:text-text">
                      <Mail size={12} className="shrink-0" /><span className="truncate">{p.email}</span>
                    </a>
                  )}
                </span>
              </li>
            ))}
          </ul>
        </section>
      ))}
    </div>
  );
}
