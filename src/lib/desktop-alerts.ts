"use client";
// Desktop notifications in this browser (Web Push). The choice is per person and per browser:
//   - the browser asks for permission once; the server keeps this browser's address
//   - signing out disconnects the browser, so the next person on a shared computer never sees
//     someone else's alerts; signing back in reconnects it without asking again
import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import { supabase } from "@/lib/supabase/client";

export type Perm = "granted" | "denied" | "default" | "unsupported";
const offKey = (personId: string) => `quiqshift:desktop-off:${personId}`;

const supported = () => typeof window !== "undefined" && "Notification" in window && "serviceWorker" in navigator && "PushManager" in window;
const browserPerm = (): Perm => (supported() ? (Notification.permission as Perm) : "unsupported");

const toBytes = (b64url: string) => {
  const s = atob(b64url.replace(/-/g, "+").replace(/_/g, "/").padEnd(Math.ceil(b64url.length / 4) * 4, "="));
  return Uint8Array.from(s, (c) => c.charCodeAt(0));
};

async function current(): Promise<PushSubscription | null> {
  if (!supported()) return null;
  const reg = await navigator.serviceWorker.getRegistration("/");
  return (await reg?.pushManager.getSubscription()) ?? null;
}

async function connect(welcome: boolean) {
  const sb = supabase();
  const { data: key, error: kErr } = await sb.rpc("push_public_key");
  if (kErr || !key) throw new Error(kErr?.message ?? "Desktop notifications aren't set up yet.");
  await navigator.serviceWorker.register("/sw.js", { scope: "/", updateViaCache: "none" });
  const reg = await navigator.serviceWorker.ready;
  const sub = (await reg.pushManager.getSubscription()) ?? (await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: toBytes(key as string) }).catch((e) => {
    // Brave ships with this off, and its own error says nothing useful.
    if ("brave" in navigator) throw new Error("Brave blocks them by default. In Brave's settings, search for \"push messaging\", turn on \"Use Google services for push messaging\", restart Brave and try again.");
    throw e;
  }));
  const j = sub.toJSON();
  const { error } = await sb.rpc("push_subscribe", { p_endpoint: sub.endpoint, p_p256dh: j.keys?.p256dh, p_auth: j.keys?.auth, p_welcome: welcome });
  if (error) { await sub.unsubscribe(); throw new Error(error.message); }
}

/** Before signing out: this browser stops getting this person's alerts. */
export async function disconnectBrowser() {
  try {
    const sub = await current();
    if (!sub) return;
    // Both, so one failing still stops the alerts.
    await Promise.allSettled([supabase().rpc("push_disconnect", { p_endpoint: sub.endpoint }), sub.unsubscribe()]);
  } catch { /* signing out matters more */ }
}

export function useDesktopAlerts(personId: string) {
  const [state, setState] = useState<{ enabled: boolean; permission: Perm; loading: boolean }>({ enabled: false, permission: "default", loading: true });

  useEffect(() => {
    let live = true;
    (async () => {
      const permission = browserPerm();
      let enabled = false;
      try {
        const { data } = await supabase().from("user_settings").select("notifications_enabled").eq("person_id", personId).maybeSingle();
        const wanted = !!data?.notifications_enabled && permission === "granted" && localStorage.getItem(offKey(personId)) !== "1";
        if (wanted) { await connect(false); enabled = true; }
        else await disconnectBrowser(); // a leftover from someone else on this computer
      } catch { /* shown as off; they can turn it on again */ }
      if (live) setState({ enabled, permission, loading: false });
    })();
    return () => { live = false; };
  }, [personId]);

  const toggle = useCallback(async () => {
    const fail = (e: unknown) => toast.error("Couldn't turn on desktop notifications", { description: e instanceof Error ? e.message : undefined });
    if (state.enabled) {
      setState((s) => ({ ...s, loading: true }));
      localStorage.setItem(offKey(personId), "1");
      const sub = await current();
      if (sub) {
        await supabase().rpc("push_unsubscribe", { p_endpoint: sub.endpoint });
        await sub.unsubscribe().catch(() => {});
      }
      setState({ enabled: false, permission: browserPerm(), loading: false });
      toast("Desktop notifications are off in this browser", { description: "The bell still shows everything." });
      return;
    }
    if (browserPerm() === "unsupported") { toast.error("This browser doesn't support desktop notifications"); return; }
    const permission = browserPerm() === "default" ? ((await Notification.requestPermission()) as Perm) : browserPerm();
    if (permission !== "granted") {
      setState({ enabled: false, permission, loading: false });
      if (permission === "denied") toast.error("Notifications are blocked for this site", { description: "Allow them in your browser's site settings, then try again." });
      return;
    }
    setState((s) => ({ ...s, permission, loading: true }));
    try {
      localStorage.removeItem(offKey(personId));
      await connect(true);
      setState({ enabled: true, permission, loading: false });
      toast.success("Desktop notifications are on", { description: "You should see a test one within a minute." });
    } catch (e) {
      setState({ enabled: false, permission, loading: false });
      fail(e);
    }
  }, [state.enabled, personId]);

  return { ...state, toggle };
}
