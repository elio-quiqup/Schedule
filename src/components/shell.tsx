"use client";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useMemo, useState } from "react";
import * as Dropdown from "@radix-ui/react-dropdown-menu";
import {
  CalendarDays, Home, KeyRound, Users, Settings, Clock, Plane, Sparkles, ChevronsUpDown, Check, Sun, Moon, LogOut, PanelLeft,
} from "lucide-react";
import { AppContext } from "./app-context";
import { Logo, LogoMark } from "./logo";
import { cn } from "@/lib/cn";
import { can, type Me, type Workspace } from "@/lib/types";

const NAV = [
  { href: "/home", label: "Home", icon: Home },
  { href: "/schedule", label: "Schedule", icon: CalendarDays },
  { href: "/preferences", label: "Preferences", icon: Sparkles },
  { href: "/keys", label: "Keys", icon: KeyRound },
  { href: "/people", label: "People", icon: Users },
];
const SOON = [
  { label: "Leave", icon: Plane, phase: "Next" },
  { label: "Attendance", icon: Clock, phase: "Phase 3" },
];

export function Shell({ me, workspaces, children }: { me: Me; workspaces: Workspace[]; children: React.ReactNode }) {
  const path = usePathname();
  const [wsId, setWsId] = useState<string>(me.workspace_id ?? workspaces[0]?.id);
  const [collapsed, setCollapsed] = useState(false);
  const [theme, setTheme] = useState<"dark" | "light">("dark");

  useEffect(() => {
    const saved = localStorage.getItem("ws");
    if (saved && workspaces.some((w) => w.id === saved)) setWsId(saved);
    setTheme((document.documentElement.dataset.theme as "light") || "dark");
    setCollapsed(localStorage.getItem("nav-collapsed") === "1");
  }, [workspaces]);

  const workspace = workspaces.find((w) => w.id === wsId) ?? workspaces[0];
  const ctx = useMemo(
    () => ({ me, workspaces, workspace, setWorkspaceId: (id: string) => { setWsId(id); localStorage.setItem("ws", id); } }),
    [me, workspaces, workspace],
  );

  function toggleTheme() {
    const t = theme === "dark" ? "light" : "dark";
    setTheme(t);
    document.documentElement.dataset.theme = t;
    localStorage.setItem("theme", t);
  }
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

          <Dropdown.Root>
            <Dropdown.Trigger asChild>
              <button
                className={cn(
                  "press mx-3 mb-3 flex h-10 items-center gap-2 rounded-xl border border-line bg-surface-2 px-2.5 text-left hover:border-line-strong",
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
              <Dropdown.Content sideOffset={6} align="start" className="menu-panel anim-pop">
                <div className="menu-label">Workspaces</div>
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

          <nav className="flex flex-1 flex-col gap-0.5 px-3">
            {NAV.filter((n) => n.href !== "/people" || can(me, "people.manage")).map(({ href, label, icon: Icon }) => {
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
            {!collapsed && <div className="mb-1 mt-4 px-2.5 text-[11px] font-medium text-text-3">Coming next</div>}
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
            <div className="flex-1" />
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

          <Dropdown.Root>
            <Dropdown.Trigger asChild>
              <button className={cn("press m-3 flex items-center gap-2.5 rounded-xl p-2 text-left hover:bg-surface-2", collapsed && "justify-center")}>
                <span
                  className="grid size-8 shrink-0 place-items-center rounded-full text-[12px] font-semibold text-black/80"
                  style={{ background: me.color }}
                >
                  {me.display_name.slice(0, 1)}
                </span>
                {!collapsed && (
                  <span className="min-w-0">
                    <span className="block truncate text-[13px] font-medium">{me.full_name}</span>
                    <span className="block truncate text-[11px] text-text-3">{me.role_name ?? "No role"}</span>
                  </span>
                )}
              </button>
            </Dropdown.Trigger>
            <Dropdown.Portal>
              <Dropdown.Content side="top" align="start" sideOffset={6} className="menu-panel anim-pop">
                <Dropdown.Item className="menu-item" onSelect={(e) => { e.preventDefault(); toggleTheme(); }}>
                  {theme === "dark" ? <Sun size={14} /> : <Moon size={14} />}
                  {theme === "dark" ? "Light appearance" : "Dark appearance"}
                </Dropdown.Item>
                <div className="menu-sep" />
                <form action="/auth/signout" method="post">
                  <Dropdown.Item asChild className="menu-item w-full">
                    <button type="submit">
                      <LogOut size={14} />
                      Sign out
                    </button>
                  </Dropdown.Item>
                </form>
              </Dropdown.Content>
            </Dropdown.Portal>
          </Dropdown.Root>
        </aside>

        <main className="relative min-w-0 flex-1 overflow-auto">
          {me.org_is_test && (
            <div className="sticky top-0 z-30 flex h-7 items-center justify-center gap-2 bg-[color-mix(in_srgb,var(--warn)_14%,var(--bg))] text-[11px] font-medium text-warn">
              Test organization · changes here don&apos;t affect the real schedule
            </div>
          )}
          <div key={path} className="anim-rise">
            {children}
          </div>
        </main>
      </div>
    </AppContext.Provider>
  );
}
