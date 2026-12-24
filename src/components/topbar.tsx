"use client";
// Top bar: search centred; notifications bell and profile menu on the right.
// Three columns (equal sides) keep the search in the middle; it shrinks on narrow screens.
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { useRouter } from "next/navigation";
import * as Dialog from "@radix-ui/react-dialog";
import * as Dropdown from "@radix-ui/react-dropdown-menu";
import {
  Search, CalendarDays, Home, KeyRound, Users, Settings, ListOrdered, Clock3, BarChart3, CornerDownLeft, Pencil, ClipboardList,
  Sun, Moon, Bell, BellOff, LogOut, Check, Menu,
} from "lucide-react";
import { useApp } from "./app-context";
import { NotificationBell } from "./notifications";
import { disconnectBrowser, useDesktopAlerts } from "@/lib/desktop-alerts";
import { supabase } from "@/lib/supabase/client";
import { cn } from "@/lib/cn";
import { can, SETTINGS_PERMS, type OfficeKey, type Person, type ShiftTemplate, type Team } from "@/lib/types";
import { fmtSeg } from "@/lib/time";

const noSubscribe = () => () => {};
/** Apple keyboards say ⌘ K; the server renders "Ctrl K" and the browser corrects it. */
const useIsMac = () => useSyncExternalStore(noSubscribe, () => /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent), () => false);

export function TopBar({ onMenu, menuOpen = false }: { onMenu?: () => void; menuOpen?: boolean } = {}) {
  const { me } = useApp();
  const notify = useDesktopAlerts(me.id);
  const [searchOpen, setSearchOpen] = useState(false);
  const isMac = useIsMac();

  // Ctrl/⌘ K or "/" opens search from anywhere.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const typing = (e.target as HTMLElement)?.closest?.("input,textarea,[contenteditable=true]");
      if ((e.key === "k" && (e.metaKey || e.ctrlKey)) || (e.key === "/" && !typing)) { e.preventDefault(); setSearchOpen(true); }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  return (
    <header className="grid h-14 shrink-0 grid-cols-[1fr_minmax(120px,440px)_1fr] items-center gap-3 border-b border-line bg-bg px-4 sm:px-6">
      {onMenu ? (
        <button onClick={onMenu} aria-label="Open menu" aria-controls="app-menu" aria-expanded={menuOpen}
          className="press grid size-9 place-items-center rounded-lg text-text-2 hover:bg-surface-2 hover:text-text">
          <Menu size={18} />
        </button>
      ) : <div aria-hidden />}
      <button
        onClick={() => setSearchOpen(true)}
        aria-label="Search people, keys, shifts"
        className="press flex h-9 w-full min-w-0 items-center gap-2 rounded-xl border border-line bg-surface px-3 text-left text-[13px] text-text-3 hover:border-line-strong"
      >
        <Search size={14} className="shrink-0" />
        <span className="min-w-0 flex-1 truncate">Search people, keys, shifts…</span>
        <kbd className="hidden shrink-0 rounded-md border border-line bg-surface-2 px-1.5 py-0.5 font-mono text-[11px] md:inline">{isMac ? "⌘K" : "Ctrl K"}</kbd>
      </button>
      <div className="flex items-center justify-end gap-1">
        <NotificationBell personId={me.id} desktop={notify} />
        <ProfileMenu notify={notify} />
      </div>
      <SearchPalette open={searchOpen} onOpenChange={setSearchOpen} />
    </header>
  );
}

// ── Profile ──
function applyTheme(t: "dark" | "light") {
  document.documentElement.dataset.theme = t;
  localStorage.setItem("theme", t);
}
function ProfileMenu({ notify }: { notify: ReturnType<typeof useDesktopAlerts> }) {
  const { me } = useApp();
  const [theme, setThemeState] = useState<"dark" | "light">("dark");
  useEffect(() => { setThemeState((document.documentElement.dataset.theme as "light") || "dark"); }, []);
  const setTheme = (t: "dark" | "light") => {
    setThemeState(t);
    applyTheme(t);
  };
  const notifyLabel = notify.permission === "denied" ? "Blocked in browser" : notify.permission === "unsupported" ? "Not supported" : notify.enabled ? "On" : "Off";

  return (
    <Dropdown.Root>
      <Dropdown.Trigger asChild>
        <button aria-label="Profile and settings" className="press ml-1 grid size-9 place-items-center rounded-full hover:ring-2 hover:ring-line-strong data-[state=open]:ring-2 data-[state=open]:ring-accent/50">
          <span className="grid size-8 place-items-center rounded-full text-[12px] font-semibold text-black/80" style={{ background: me.color }}>
            {me.display_name.slice(0, 1)}
          </span>
        </button>
      </Dropdown.Trigger>
      <Dropdown.Portal>
        <Dropdown.Content align="end" sideOffset={6} className="menu-panel anim-pop w-[260px]">
          <div className="flex items-center gap-2.5 px-2.5 pb-2 pt-1.5">
            <span className="grid size-9 shrink-0 place-items-center rounded-full text-[13px] font-semibold text-black/80" style={{ background: me.color }}>{me.display_name.slice(0, 1)}</span>
            <span className="min-w-0">
              <span className="block truncate text-[13px] font-medium">{me.full_name}</span>
              <span className="block truncate text-[11px] text-text-3">{me.role_name ?? "No role"}{me.email ? ` · ${me.email}` : ""}</span>
            </span>
          </div>
          <div className="menu-sep" />
          <div className="menu-label">Appearance</div>
          <div className="mx-1.5 mb-1 grid grid-cols-2 gap-1 rounded-lg bg-surface-3/60 p-0.5" role="radiogroup" aria-label="Theme">
            {([["dark", "Dark", Moon], ["light", "Light", Sun]] as const).map(([v, label, Icon]) => (
              <button
                key={v} role="radio" aria-checked={theme === v} onClick={() => setTheme(v)}
                className={cn("press flex h-7 items-center justify-center gap-1.5 rounded-md text-[12px]", theme === v ? "bg-surface text-text shadow-sm" : "text-text-2 hover:text-text")}
              >
                <Icon size={13} /> {label}
              </button>
            ))}
          </div>
          <div className="menu-sep" />
          <Dropdown.Item className="menu-item" disabled={notify.loading} onSelect={(e) => { e.preventDefault(); notify.toggle(); }}>
            {notify.enabled ? <Bell size={14} /> : <BellOff size={14} />}
            Desktop notifications
            <span className={cn("ml-auto text-[11px]", notify.enabled ? "text-ok" : "text-text-3")}>{notify.enabled ? <Check size={13} /> : notifyLabel}</span>
          </Dropdown.Item>
          <div className="menu-sep" />
          <form action="/auth/signout" method="post" onSubmit={async (e) => {
            e.preventDefault();
            const form = e.currentTarget;
            await Promise.race([disconnectBrowser(), new Promise((r) => setTimeout(r, 1500))]);
            form.submit(); // skips this handler
          }}>
            <Dropdown.Item asChild className="menu-item w-full">
              <button type="submit"><LogOut size={14} /> Sign out</button>
            </Dropdown.Item>
          </form>
        </Dropdown.Content>
      </Dropdown.Portal>
    </Dropdown.Root>
  );
}

// ── Search ──
// Scope: pages, people (teammates), office keys, and, for planners, shift templates.
type Result = {
  id: string; group: "Pages" | "People" | "Keys" | "Shifts";
  label: string; sub?: string; color?: string; icon?: React.ComponentType<{ size?: number; className?: string }>;
  href: string; alt?: { label: string; href: string }; keywords?: string;
};

function SearchPalette({ open, onOpenChange }: { open: boolean; onOpenChange: (v: boolean) => void }) {
  const { me, workspace } = useApp();
  const router = useRouter();
  const [q, setQ] = useState("");
  const [idx, setIdx] = useState(0);
  const [src, setSrc] = useState<{ people: Person[]; teams: Team[]; keys: OfficeKey[]; templates: ShiftTemplate[] } | null>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const planner = can(me, "settings.manage");

  // Load the searchable lists the first time search opens (and when the workspace changes).
  useEffect(() => {
    if (!open) return;
    let live = true;
    const sb = supabase();
    Promise.all([
      sb.from("people").select("*").eq("active", true).eq("off_rosters", false).eq("workspace_id", workspace.id).order("display_name"),
      sb.from("teams").select("*").eq("workspace_id", workspace.id),
      sb.from("office_keys").select("*").eq("workspace_id", workspace.id).eq("archived", false).order("sort"),
      planner ? sb.from("shift_templates").select("*").eq("workspace_id", workspace.id).eq("archived", false).order("sort") : Promise.resolve({ data: [] }),
    ]).then(([p, t, k, s]) => {
      if (live) setSrc({ people: (p.data ?? []) as Person[], teams: (t.data ?? []) as Team[], keys: (k.data ?? []) as OfficeKey[], templates: (s.data ?? []) as ShiftTemplate[] });
    });
    return () => { live = false; };
  }, [open, workspace.id, planner]);

  const pages: Result[] = useMemo(() => [
    { id: "p-home", group: "Pages", label: "Home", icon: Home, href: "/home" },
    { id: "p-schedule", group: "Pages", label: "Schedule", icon: CalendarDays, href: "/schedule" },
    { id: "p-prefs", group: "Pages", label: "Preferences", icon: ListOrdered, href: "/preferences" },
    { id: "p-att", group: "Pages", label: "Team status", icon: Clock3, href: "/team-status", keywords: "attendance check in out presence maqsam freshchat" },
    { id: "p-tasks", group: "Pages", label: "Tasks", icon: ClipboardList, href: "/tasks", keywords: "tasks to do assign board templates" },
    { id: "p-people", group: "Pages", label: "People", icon: Users, href: "/people", keywords: "directory email team" },
    { id: "p-keys", group: "Pages", label: "Keys", icon: KeyRound, href: "/keys" },
    ...(can(me, "attendance.manage") || can(me, "tasks.manage") ? [{ id: "p-reports", group: "Pages" as const, label: "Reports", icon: BarChart3, href: "/reports" }] : []),
    ...(SETTINGS_PERMS.some((p) => can(me, p)) ? [{ id: "p-settings", group: "Pages" as const, label: "Settings", icon: Settings, href: "/settings", keywords: "users roles owner" }] : []),
  ], [me]);

  const results = useMemo(() => {
    const term = q.trim().toLowerCase();
    const hit = (...xs: (string | null | undefined)[]) => !term || xs.some((x) => x?.toLowerCase().includes(term));
    const teamName = (id: string | null) => src?.teams.find((t) => t.id === id)?.name;
    const out: Result[] = [];
    out.push(...pages.filter((p) => term && hit(p.label, p.keywords)));
    for (const p of src?.people ?? []) if (hit(p.full_name, p.display_name, teamName(p.team_id))) out.push({
      id: p.id, group: "People", label: p.full_name, sub: [p.display_name !== p.full_name && p.display_name, teamName(p.team_id)].filter(Boolean).join(" · "),
      color: p.color, href: `/schedule?q=${encodeURIComponent(p.display_name)}`,
      alt: can(me, "people.manage") ? { label: "Edit", href: `/settings?tab=users&edit=${p.id}` } : undefined,
    });
    for (const k of src?.keys ?? []) if (hit(k.name, k.description)) out.push({
      id: k.id, group: "Keys", label: k.name, sub: k.description ?? undefined, color: k.color, icon: KeyRound, href: `/keys?key=${k.id}`,
    });
    for (const t of src?.templates ?? []) if (hit(t.name, t.code, t.segments.map(fmtSeg).join(" "))) out.push({
      id: t.id, group: "Shifts", label: t.segments.map(fmtSeg).join(" + "), sub: [t.code, t.name].filter(Boolean).join(" · "), color: t.color, icon: Clock3, href: "/settings?tab=shifts",
    });
    // With no search term, show pages then a short list of people so it's never empty.
    if (!term) return [...pages, ...out.filter((r) => r.group !== "Pages").slice(0, 8)];
    // Within each group: names that start with the term, then words that start with it, then the rest.
    const rank = (r: Result) => {
      const l = r.label.toLowerCase(), sub = (r.sub ?? "").toLowerCase();
      if (l.startsWith(term) || sub.startsWith(term)) return 0;
      if (`${l} ${sub}`.split(/[\s·+–-]+/).some((w) => w.startsWith(term))) return 1;
      return 2;
    };
    const order = ["Pages", "People", "Keys", "Shifts"];
    return out
      .map((r, i) => ({ r, i, k: rank(r) }))
      .sort((a, b) => order.indexOf(a.r.group) - order.indexOf(b.r.group) || a.k - b.k || a.i - b.i)
      .map((x) => x.r)
      .slice(0, 40);
  }, [q, src, pages, me]);

  useEffect(() => { setIdx(0); }, [q, open]);
  useEffect(() => {
    listRef.current?.querySelector<HTMLElement>(`[data-idx="${idx}"]`)?.scrollIntoView({ block: "nearest" });
  }, [idx]);

  const go = (href: string) => { onOpenChange(false); setQ(""); router.push(href); };
  const onKey = (e: React.KeyboardEvent) => {
    if (e.key === "ArrowDown") { e.preventDefault(); setIdx((i) => Math.min(results.length - 1, i + 1)); }
    else if (e.key === "ArrowUp") { e.preventDefault(); setIdx((i) => Math.max(0, i - 1)); }
    else if (e.key === "Enter" && results[idx]) { e.preventDefault(); go(results[idx].href); }
  };

  let lastGroup = "";
  return (
    <Dialog.Root open={open} onOpenChange={(o) => { onOpenChange(o); if (!o) setQ(""); }}>
      <Dialog.Portal>
        {/* No animation: search is opened from the keyboard many times a day. */}
        <Dialog.Overlay className="fixed inset-0 z-40 bg-black/50" />
        <Dialog.Content
          aria-describedby={undefined}
          className="fixed left-1/2 top-[12vh] z-50 w-[560px] max-w-[calc(100vw-32px)] -translate-x-1/2 overflow-hidden rounded-2xl border border-line bg-surface shadow-2xl outline-none"
        >
          <Dialog.Title className="sr-only">Search</Dialog.Title>
          <div className="flex items-center gap-2.5 border-b border-line px-4">
            <Search size={16} className="text-text-3" />
            <input
              autoFocus value={q} onChange={(e) => setQ(e.target.value)} onKeyDown={onKey}
              placeholder="Search people, keys, shifts and pages…"
              className="h-12 flex-1 bg-transparent text-[15px] outline-none focus-visible:outline-none placeholder:text-text-3"
              role="combobox" aria-expanded aria-controls="search-results" aria-activedescendant={results[idx] ? `sr-${results[idx].id}` : undefined}
            />
          </div>
          <div ref={listRef} id="search-results" role="listbox" className="max-h-[min(420px,60vh)] overflow-y-auto p-1.5">
            {src === null && q ? <p className="px-3 py-6 text-center text-[13px] text-text-3">Loading…</p>
              : results.length === 0 ? <p className="px-3 py-6 text-center text-[13px] text-text-3">No matches for “{q}”.</p>
              : results.map((r, i) => {
                const header = r.group !== lastGroup ? (lastGroup = r.group) : null;
                const Icon = r.icon;
                return (
                  <div key={r.group + r.id}>
                    {header && <div className="px-2.5 pb-1 pt-2 text-[11px] font-medium text-text-3">{header}</div>}
                    <div
                      id={`sr-${r.id}`} role="option" aria-selected={i === idx} data-idx={i}
                      onMouseMove={() => setIdx(i)} onClick={() => go(r.href)}
                      className={cn("flex h-10 cursor-pointer items-center gap-2.5 rounded-lg px-2.5 text-[13px]", i === idx && "bg-surface-3")}
                    >
                      {Icon ? <Icon size={15} className="shrink-0 text-text-3" />
                        : <span className="grid size-6 shrink-0 place-items-center rounded-full text-[10px] font-semibold text-black/75" style={{ background: r.color }}>{r.label[0]}</span>}
                      {Icon && r.color && <span className="-ml-1.5 size-1.5 shrink-0 rounded-full" style={{ background: r.color }} />}
                      <span className="min-w-0 flex-1 truncate">
                        {r.label}{r.sub && <span className="ml-2 text-[12px] text-text-3">{r.sub}</span>}
                      </span>
                      {r.alt && (
                        <button
                          onClick={(e) => { e.stopPropagation(); go(r.alt!.href); }}
                          className="press hit hit-y flex h-6 items-center gap-1 rounded-md px-1.5 text-[11px] text-text-3 hover:bg-surface-2 hover:text-text"
                        >
                          <Pencil size={11} /> {r.alt.label}
                        </button>
                      )}
                      {i === idx && <CornerDownLeft size={13} className="text-text-3" />}
                    </div>
                  </div>
                );
              })}
          </div>
          <div className="flex items-center gap-3 border-t border-line px-4 py-2 text-[11px] text-text-3">
            <span>↑↓ to move</span><span>Enter to open</span><span>Esc to close</span>
            <span className="ml-auto">People open in the schedule · keys open their log</span>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
