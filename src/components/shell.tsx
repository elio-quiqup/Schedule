"use client";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useMemo, useState } from "react";
import * as Dropdown from "@radix-ui/react-dropdown-menu";
import {
  CalendarDays, Home, KeyRound, Users, Settings, Clock, Plane, ListOrdered, ChevronsUpDown, Check, PanelLeft, BarChart3, ClipboardList,
} from "lucide-react";
import { AppContext } from "./app-context";
import { Logo, LogoMark } from "./logo";
import { TopBar } from "./topbar";
import { cn } from "@/lib/cn";
import { can, type Me, type Workspace } from "@/lib/types";

// Sidebar groups. A group with no page this person can see is hidden.
const NAV_GROUPS: { label?: string; items: { href: string; label: string; icon: typeof Home }[] }[] = [
  { items: [{ href: "/home", label: "Home", icon: Home }] },
  { label: "Work", items: [
    { href: "/schedule", label: "Schedule", icon: CalendarDays },
    { href: "/preferences", label: "Preferences", icon: ListOrdered },
    { href: "/team-status", label: "Team status", icon: Clock },
    { href: "/tasks", label: "Tasks", icon: ClipboardList },
  ] },
  { label: "Team", items: [
    { href: "/people", label: "People", icon: Users },
    { href: "/keys", label: "Keys", icon: KeyRound },
  ] },
  { label: "Insights", items: [{ href: "/reports", label: "Reports", icon: BarChart3 }] },
];
// Pages only some roles see.
const NAV_PERM: Record<string, string> = { "/people": "people.manage", "/reports": "attendance.manage" };
const SOON = [
  { label: "Leave", icon: Plane, phase: "Next" },
];

// A thin line between groups, with the group name when the sidebar is open.
function GroupHead({ label, collapsed }: { label: string; collapsed: boolean }) {
  return collapsed
    ? <div className="mx-2.5 my-2 border-t border-line" aria-hidden />
    : (
      <div className="mt-3 flex items-center gap-2 px-2.5 pb-1 pt-2">
        <span className="text-[11px] font-medium uppercase tracking-[0.06em] text-text-3">{label}</span>
        <span className="h-px flex-1 bg-line" aria-hidden />
      </div>
    );
}

export function Shell({ me, workspaces, children }: { me: Me; workspaces: Workspace[]; children: React.ReactNode }) {
  const path = usePathname();
  const [wsId, setWsId] = useState<string>(me.workspace_id ?? workspaces[0]?.id);
  const [collapsed, setCollapsed] = useState(false);

  useEffect(() => {
    const saved = localStorage.getItem("ws");
    if (saved && workspaces.some((w) => w.id === saved)) setWsId(saved);
    setCollapsed(localStorage.getItem("nav-collapsed") === "1");
  }, [workspaces]);

  const workspace = workspaces.find((w) => w.id === wsId) ?? workspaces[0];
  const ctx = useMemo(
    () => ({ me, workspaces, workspace, setWorkspaceId: (id: string) => { setWsId(id); localStorage.setItem("ws", id); } }),
    [me, workspaces, workspace],
  );

  function setNav(v: boolean) {
    setCollapsed(v);
    localStorage.setItem("nav-collapsed", v ? "1" : "0");
  }

  if (!workspace) return <div className="p-10 text-text-2">No workspace yet. Create one in Settings.</div>;

  return (
    <AppContext.Provider value={ctx}>
      <div className="flex h-screen overflow-hidden">
        <aside
          className={cn(
            "flex shrink-0 flex-col border-r border-line bg-surface transition-[width] duration-300 [transition-timing-function:var(--ease-out)]",
            collapsed ? "w-[64px]" : "w-[232px]",
          )}
        >
          <div className={cn("flex h-14 items-center px-4", collapsed ? "justify-center" : "justify-between")}>
            {collapsed ? (
              <button aria-label="Expand sidebar" onClick={() => setNav(false)} className="press grid size-9 place-items-center rounded-lg hover:bg-surface-2">
                <LogoMark />
              </button>
            ) : (
              <>
                <Logo />
                <button
                  aria-label="Collapse sidebar"
                  onClick={() => setNav(true)}
                  className="press grid size-7 place-items-center rounded-lg text-text-3 hover:bg-surface-2 hover:text-text"
                >
                  <PanelLeft size={16} />
                </button>
              </>
            )}
          </div>


          <nav className="flex min-h-0 flex-1 flex-col gap-0.5 overflow-y-auto px-3 pb-1">
            {NAV_GROUPS.map((g) => ({ ...g, items: g.items.filter((n) => !NAV_PERM[n.href] || can(me, NAV_PERM[n.href])) }))
              .filter((g) => g.items.length > 0)
              .map((g, gi) => (
              <div key={g.label ?? "main"} role="group" aria-label={g.label} className="flex flex-col gap-0.5">
                {gi > 0 && <GroupHead label={g.label!} collapsed={collapsed} />}
                {g.items.map(({ href, label, icon: Icon }) => {
              const active = path.startsWith(href);
              return (
                <Link
                  key={href}
                  href={href}
                  title={collapsed ? label : undefined}
                  className={cn(
                    "press relative flex h-9 items-center gap-2.5 rounded-lg px-2.5 text-[13px]",
                    active ? "bg-surface-3 font-medium text-text" : "text-text-2 hover:bg-surface-2 hover:text-text",
                    collapsed && "justify-center px-0",
                  )}
                >
                  <Icon size={16} />
                  {!collapsed && label}
                </Link>
              );
                })}
              </div>
            ))}
            <div role="group" aria-label="Coming next" className="flex flex-col gap-0.5">
            <GroupHead label="Coming next" collapsed={collapsed} />
            {SOON.map(({ label, icon: Icon, phase }) => (
              <div
                key={label}
                title={`${label} · ${phase}`}
                className={cn("flex h-9 items-center gap-2.5 rounded-lg px-2.5 text-[13px] text-text-3", collapsed && "justify-center px-0")}
              >
                <Icon size={16} />
                {!collapsed && (
                  <>
                    {label}
                    <span className="ml-auto rounded-full bg-surface-2 px-1.5 py-0.5 text-[10px]">{phase}</span>
                  </>
                )}
              </div>
            ))}
            </div>
            <div className="flex-1" />
            {["org.manage", "settings.manage"].some((p) => can(me, p)) && <div className="mx-2.5 my-1 border-t border-line" aria-hidden />}
            {["org.manage", "settings.manage"].some((p) => can(me, p)) && <Link
              href="/settings"
              title={collapsed ? "Settings" : undefined}
              className={cn(
                "press flex h-9 items-center gap-2.5 rounded-lg px-2.5 text-[13px]",
                path.startsWith("/settings") ? "bg-surface-3 font-medium" : "text-text-2 hover:bg-surface-2 hover:text-text",
                collapsed && "justify-center px-0",
              )}
            >
              <Settings size={16} />
              {!collapsed && "Settings"}
            </Link>}
          </nav>

          {/* Workspace / organization switcher lives at the bottom of the sidebar. */}
          <Dropdown.Root>
            <Dropdown.Trigger asChild>
              <button
                className={cn(
                  "press m-3 flex h-11 items-center gap-2 rounded-xl border border-line bg-surface-2 px-2.5 text-left hover:border-line-strong",
                  collapsed && "justify-center px-0",
                )}
              >
                <span className="grid size-6 shrink-0 place-items-center rounded-md bg-surface-3 text-[11px] font-semibold">
                  {workspace.name.slice(0, 2).toUpperCase()}
                </span>
                {!collapsed && (
                  <>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-[13px] font-medium">{workspace.name}</span>
                      <span className="block truncate text-[11px] text-text-3">{me.org_name}</span>
                    </span>
                    <ChevronsUpDown size={14} className="text-text-3" />
                  </>
                )}
              </button>
            </Dropdown.Trigger>
            <Dropdown.Portal>
              <Dropdown.Content side="top" sideOffset={6} align="start" className="menu-panel anim-pop">
                <div className="menu-label">{me.org_name} · workspaces</div>
                {workspaces.map((w) => (
                  <Dropdown.Item key={w.id} className="menu-item" onSelect={() => ctx.setWorkspaceId(w.id)}>
                    {w.name}
                    <span className="kbd">{w.timezone}</span>
                    {w.id === workspace.id && <Check size={14} className="text-accent" />}
                  </Dropdown.Item>
                ))}
              </Dropdown.Content>
            </Dropdown.Portal>
          </Dropdown.Root>
        </aside>

        <div className="flex min-w-0 flex-1 flex-col">
          {me.org_is_test && (
            <div className="flex h-7 shrink-0 items-center justify-center gap-2 bg-[color-mix(in_srgb,var(--warn)_14%,var(--bg))] text-[11px] font-medium text-warn">
              Test organization · changes here don&apos;t affect the real schedule
            </div>
          )}
          <TopBar />
          <main className="relative min-h-0 flex-1 overflow-auto">
            <div key={path}>
              {children}
            </div>
          </main>
        </div>
      </div>
    </AppContext.Provider>
  );
}
