"use client";
// The bell: everything this person has been told, newest first, live.
// Rows are written by the database only (see the notifications migration). No email is ever sent.
import { useCallback, useEffect } from "react";
import { useRouter } from "next/navigation";
import * as Popover from "@radix-ui/react-popover";
import { ArrowLeftRight, Bell, Building2, CalendarCheck2, CalendarDays, ClipboardList, Clock3, Megaphone, TimerReset, UserRoundMinus, type LucideIcon, Coffee } from "lucide-react";
import { formatDistanceToNowStrict, parseISO } from "date-fns";
import { supabase } from "@/lib/supabase/client";
import { onTableChange } from "@/lib/supabase/live";
import { invalidate, setCached, useCached } from "@/lib/cache";
import type { useDesktopAlerts } from "@/lib/desktop-alerts";
import { cn } from "@/lib/cn";

type Notification = { id: string; kind: string; title: string; body: string | null; href: string | null; created_at: string; read_at: string | null };
const ICONS: Record<string, LucideIcon> = {
  schedule_published: CalendarDays, schedule_changed: CalendarDays, swap: ArrowLeftRight, correction: Clock3, task: ClipboardList, fixed_off: CalendarCheck2,
  announcement: Megaphone, overtime: TimerReset, half_day: UserRoundMinus, break: Coffee, ownership: Building2,
};
const SHOWN = 40;

function useNotifications(personId: string) {
  const key = `notif:${personId}`;
  const { data, error } = useCached<{ items: Notification[]; unread: number }>(key, async () => {
    const sb = supabase();
    const [list, count] = await Promise.all([
      sb.from("notifications").select("id, kind, title, body, href, created_at, read_at").eq("person_id", personId).order("created_at", { ascending: false }).limit(SHOWN),
      sb.from("notifications").select("id", { count: "exact", head: true }).eq("person_id", personId).is("read_at", null),
    ]);
    if (list.error) throw new Error(list.error.message);
    return { items: (list.data ?? []) as Notification[], unread: count.count ?? 0 };
  });

  useEffect(() => onTableChange("notifications", `person_id=eq.${personId}`, () => invalidate(key)), [personId, key]);

  // null = all of them
  const markRead = useCallback(async (ids: string[] | null) => {
    setCached<{ items: Notification[]; unread: number }>(key, (old) => {
      if (!old) return { items: [], unread: 0 };
      const now = new Date().toISOString();
      const hit = (n: Notification) => !n.read_at && (!ids || ids.includes(n.id));
      return { items: old.items.map((n) => (hit(n) ? { ...n, read_at: now } : n)), unread: ids ? Math.max(0, old.unread - old.items.filter(hit).length) : 0 };
    });
    await supabase().rpc("notifications_read", { p_ids: ids });
    invalidate(key);
  }, [key]);

  // Opened from a desktop alert: ?n=<id> marks that one read.
  useEffect(() => {
    const url = new URL(window.location.href);
    const n = url.searchParams.get("n");
    if (!n) return;
    url.searchParams.delete("n");
    window.history.replaceState(window.history.state, "", url);
    if (/^[0-9a-f-]{36}$/i.test(n)) supabase().rpc("notifications_read", { p_ids: [n] }).then(() => invalidate(key));
  }, [key]);

  return { items: data?.items, unread: data?.unread ?? 0, error, markRead };
}

/** Its own component so the time is worked out when the list opens, not when the item arrived. */
function Ago({ at }: { at: string }) {
  return <span className="mt-0.5 block text-[11px] text-text-3">{formatDistanceToNowStrict(parseISO(at), { addSuffix: true })}</span>;
}

export function NotificationBell({ personId, desktop }: { personId: string; desktop: ReturnType<typeof useDesktopAlerts> }) {
  const { items, unread, error, markRead } = useNotifications(personId);
  const router = useRouter();
  return (
    <Popover.Root>
      <Popover.Trigger asChild>
        <button aria-label={unread ? `Notifications, ${unread} unread` : "Notifications"} className="press relative grid size-9 place-items-center rounded-lg text-text-2 hover:bg-surface-2 hover:text-text data-[state=open]:bg-surface-2">
          <Bell size={16} />
          {unread > 0 && (
            <span className="absolute right-0.5 top-0.5 grid h-4 min-w-4 place-items-center rounded-full bg-bad px-1 text-[10px] font-semibold tabular-nums text-white ring-2 ring-bg">{unread > 9 ? "9+" : unread}</span>
          )}
        </button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content align="end" sideOffset={6} collisionPadding={8} className="menu-panel anim-pop w-[360px] p-0">
          <div className="flex h-11 items-center border-b border-line px-3.5 text-[13px] font-semibold">
            Notifications
            {unread > 0 && <button onClick={() => markRead(null)} className="press ml-auto rounded-md px-1.5 py-1 text-[12px] font-medium text-text-2 hover:bg-surface-3 hover:text-text">Mark all as read</button>}
          </div>
          {!items ? (
            <p className="px-3.5 py-8 text-center text-[13px] text-text-3">{error ? "Couldn't load your notifications." : "Loading…"}</p>
          ) : items.length === 0 ? (
            <p className="px-8 py-8 text-center text-[13px] text-text-3">Nothing yet. Announcements, schedule changes, swaps and tasks show up here.</p>
          ) : (
            <ul className="max-h-[420px] overflow-y-auto p-1">
              {items.map((n) => {
                const Icon = ICONS[n.kind] ?? Bell;
                return (
                  <li key={n.id}>
                    <Popover.Close asChild>
                      <button
                        onClick={() => { if (!n.read_at) markRead([n.id]); if (n.href) router.push(n.href); }}
                        className="flex w-full items-start gap-2.5 rounded-lg px-2.5 py-2 text-left hover:bg-surface-3"
                      >
                        <Icon size={15} className={cn("mt-0.5 shrink-0", n.read_at ? "text-text-3" : "text-text")} />
                        <span className="min-w-0 flex-1">
                          <span className={cn("block text-[13px] font-medium", n.read_at && "text-text-2")}>{n.title}</span>
                          {n.body && <span className="mt-0.5 block whitespace-pre-line break-words text-[12px] text-text-2">{n.body}</span>}
                          <Ago at={n.created_at} />
                        </span>
                        {!n.read_at && <span className="mt-1.5 size-2 shrink-0 rounded-full bg-bad"><span className="sr-only">Unread</span></span>}
                      </button>
                    </Popover.Close>
                  </li>
                );
              })}
            </ul>
          )}
          {!desktop.enabled && !desktop.loading && desktop.permission !== "unsupported" && (
            <div className="flex items-center gap-3 border-t border-line px-3.5 py-2.5 text-[12px] text-text-2">
              <span className="flex-1">{desktop.permission === "denied" ? "Desktop notifications are blocked in your browser's site settings." : "Get these on your desktop too, even when Quiqshift is closed."}</span>
              {desktop.permission !== "denied" && <button onClick={desktop.toggle} className="press shrink-0 rounded-lg bg-accent px-2.5 py-1.5 font-medium text-accent-ink">Turn on</button>}
            </div>
          )}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
