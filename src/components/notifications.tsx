"use client";
// Notifications: the opt-in and the bell.
//
// Today: each person can opt in (we ask the browser for permission and store their
// choice in user_settings). Nothing is sent yet.
//
// Extension point: when notifications ship, feed `items` into <NotificationBell>
// (e.g. from a `notifications` table over realtime) and send browser notifications
// only to people with notifications_enabled = true and permission 'granted'.
import { useCallback, useEffect, useState } from "react";
import * as Popover from "@radix-ui/react-popover";
import { Bell, BellOff } from "lucide-react";
import { toast } from "sonner";
import { supabase } from "@/lib/supabase/client";
import { cn } from "@/lib/cn";

type Perm = "granted" | "denied" | "default" | "unsupported";
export type NotifyState = { enabled: boolean; permission: Perm; loading: boolean };

const browserPerm = (): Perm =>
  typeof window === "undefined" || !("Notification" in window) ? "unsupported" : (Notification.permission as Perm);

export function useNotificationPref(personId: string) {
  const [state, setState] = useState<NotifyState>({ enabled: false, permission: "default", loading: true });

  useEffect(() => {
    let live = true;
    supabase().from("user_settings").select("notifications_enabled").eq("person_id", personId).maybeSingle()
      .then(({ data }: { data: { notifications_enabled: boolean } | null }) => {
        if (!live) return;
        const permission = browserPerm();
        // If they revoked permission in the browser, treat them as off.
        setState({ enabled: !!data?.notifications_enabled && permission === "granted", permission, loading: false });
      });
    return () => { live = false; };
  }, [personId]);

  const save = useCallback(async (enabled: boolean, permission: Perm) => {
    setState({ enabled, permission, loading: false });
    const { error } = await supabase().from("user_settings").upsert(
      { person_id: personId, notifications_enabled: enabled, notifications_permission: permission, updated_at: new Date().toISOString() },
      { onConflict: "person_id" },
    );
    if (error) toast.error("Couldn't save your notification choice", { description: error.message });
  }, [personId]);

  const toggle = useCallback(async () => {
    if (state.enabled) { await save(false, browserPerm()); toast("Notifications turned off"); return; }
    const current = browserPerm();
    if (current === "unsupported") { toast.error("This browser doesn't support notifications"); return; }
    if (current === "denied") {
      await save(false, "denied");
      toast.error("Notifications are blocked for this site", { description: "Allow them in your browser's site settings, then try again." });
      return;
    }
    const result = current === "granted" ? "granted" : ((await Notification.requestPermission()) as Perm);
    if (result === "granted") { await save(true, "granted"); toast.success("Notifications enabled", { description: "We'll let you know once there's something to send." }); }
    else { await save(false, result); toast("Notifications not enabled", { description: result === "denied" ? "You blocked them in the browser." : undefined }); }
  }, [state.enabled, save]);

  return { ...state, toggle };
}

export type NotificationItem = { id: string; title: string; body?: string; at: string; read?: boolean; href?: string };

/** Bell in the top bar. Placeholder until notifications ship: pass `items` to light it up. */
export function NotificationBell({ items = [], enabled }: { items?: NotificationItem[]; enabled: boolean }) {
  const unread = items.filter((i) => !i.read).length;
  return (
    <Popover.Root>
      <Popover.Trigger asChild>
        <button aria-label="Notifications" className="press relative grid size-9 place-items-center rounded-lg text-text-2 hover:bg-surface-2 hover:text-text data-[state=open]:bg-surface-2">
          <Bell size={16} />
          {unread > 0 && <span className="absolute right-2 top-2 size-2 rounded-full bg-accent ring-2 ring-bg" />}
        </button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content align="end" sideOffset={6} collisionPadding={8} className="menu-panel anim-pop w-[320px] p-0">
          <div className="flex items-center border-b border-line px-3.5 py-2.5 text-[13px] font-semibold">Notifications</div>
          {items.length === 0 ? (
            <div className="grid place-items-center gap-2 px-6 py-8 text-center">
              {enabled ? <Bell size={18} className="text-text-3" /> : <BellOff size={18} className="text-text-3" />}
              <p className="text-[13px] text-text-2">Nothing here yet.</p>
              <p className="text-[12px] text-text-3">
                {enabled ? "You're opted in. Updates like schedule changes will show up here." : "Turn on notifications from your profile menu to get updates here."}
              </p>
            </div>
          ) : (
            <ul className="max-h-80 overflow-y-auto py-1">
              {items.map((n) => (
                <li key={n.id} className={cn("px-3.5 py-2 text-[13px]", !n.read && "bg-accent/5")}>
                  <div className="font-medium">{n.title}</div>
                  {n.body && <div className="text-[12px] text-text-2">{n.body}</div>}
                </li>
              ))}
            </ul>
          )}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
