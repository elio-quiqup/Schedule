"use client";
// The strip under the top bar: announcements and requests that are up now and this person hasn't dealt with.
// It hides itself when the end time comes, when it is answered, or when a request is full.
import { useEffect, useState } from "react";
import Link from "next/link";
import { toast } from "sonner";
import { Megaphone, TimerReset, UserRoundMinus } from "lucide-react";
import { useApp } from "../app-context";
import { cn } from "@/lib/cn";
import { supabase } from "@/lib/supabase/client";
import { invalidate } from "@/lib/cache";
import { annRpc, inBanner, useMyAnnouncements, whenText, type AnnKind, type Mine } from "@/lib/announcements";

export const KIND_ICON: Record<AnnKind, typeof Megaphone> = { announcement: Megaphone, overtime: TimerReset, half_day: UserRoundMinus };
const SHOWN = 2;

/** Now, moving on exactly when something starts or ends. */
function useNowAt(times: (string | null | undefined)[], onTime: () => void) {
  const [now, setNow] = useState(() => Date.now());
  const next = Math.min(...times.filter(Boolean).map((t) => Date.parse(t!)).filter((t) => t > now));
  useEffect(() => {
    if (!Number.isFinite(next)) return;
    // At most an hour at a time: long timers drift, and the computer may sleep.
    const id = setTimeout(() => { setNow(Date.now()); if (Date.now() >= next) onTime(); }, Math.min(Math.max(next - Date.now() + 250, 250), 3_600_000));
    return () => clearTimeout(id);
  }, [next, now]); // eslint-disable-line react-hooks/exhaustive-deps
  return now;
}

export function AnnouncementBanner() {
  const { me } = useApp();
  const { data } = useMyAnnouncements(me.id);
  const items = data?.items ?? [];
  const now = useNowAt([data?.next_at, ...items.map((a) => a.ends_at)], () => invalidate("ann:"));
  const up = items.filter((a) => inBanner(a, now));
  const shown = up.slice(0, SHOWN);

  // "Seen" = it was on a screen someone is looking at.
  const unseen = shown.filter((a) => !a.seen_at).map((a) => a.id).join(",");
  useEffect(() => {
    if (!unseen) return;
    const mark = () => {
      if (document.visibilityState !== "visible") return;
      document.removeEventListener("visibilitychange", mark);
      supabase().rpc("announcement_seen", { p_ids: unseen.split(",") }).then(() => {});
    };
    document.addEventListener("visibilitychange", mark);
    mark();
    return () => document.removeEventListener("visibilitychange", mark);
  }, [unseen]);

  if (shown.length === 0) return null;
  return (
    <section aria-label="Announcements" className="shrink-0 divide-y divide-[color-mix(in_srgb,var(--accent-ink)_18%,transparent)] bg-accent text-accent-ink">
      {shown.map((a) => <Row key={a.id} a={a} />)}
      {up.length > SHOWN && (
        <Link href="/announcements" className="block px-4 py-1.5 text-center text-[12px] font-medium underline-offset-4 hover:underline sm:px-6">{up.length - SHOWN} more</Link>
      )}
    </section>
  );
}

function Row({ a }: { a: Mine }) {
  const { workspace } = useApp();
  const Icon = KIND_ICON[a.kind];
  const { busy, act } = useAnswer(a);
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-2 px-4 py-2.5 sm:px-6">
      <Icon size={16} className="shrink-0 max-sm:hidden" />
      <div className="min-w-0 flex-1 basis-56">
        <p className="break-words text-[13px] font-semibold">{a.title}</p>
        <p className="line-clamp-2 break-words text-[12px] opacity-75">
          {a.body && <>{a.body} · </>}
          {a.by && <>{a.by} · </>}{a.kind === "announcement" ? "until" : "answer by"} {whenText(a.ends_at, workspace.timezone)}
        </p>
      </div>
      <div className="flex shrink-0 gap-2">
        {a.kind === "announcement" ? <BarButton strong busy={busy === "got"} onClick={() => act("got")}>Got it</BarButton> : <>
          <BarButton busy={busy === "no"} onClick={() => act("no")}>Decline</BarButton>
          <BarButton strong busy={busy === "yes"} onClick={() => act("yes")}>Accept</BarButton>
        </>}
      </div>
    </div>
  );
}

function BarButton({ strong, busy, onClick, children }: { strong?: boolean; busy: boolean; onClick: () => void; children: React.ReactNode }) {
  return (
    <button onClick={onClick} disabled={busy} aria-busy={busy || undefined}
      className={cn("press h-8 rounded-lg px-3 text-[12px] font-medium disabled:opacity-50 max-sm:h-10 max-sm:px-4",
        strong ? "bg-accent-ink text-accent hover:opacity-90" : "border border-[color-mix(in_srgb,var(--accent-ink)_30%,transparent)] hover:bg-[color-mix(in_srgb,var(--accent-ink)_8%,transparent)]")}>
      {children}
    </button>
  );
}

/** Got it / Accept / Decline, from the banner or the page. */
export function useAnswer(a: Mine) {
  const [busy, setBusy] = useState<"got" | "yes" | "no" | null>(null);
  async function act(what: "got" | "yes" | "no") {
    setBusy(what);
    const { error, data } = what === "got" ? await annRpc("announcement_got_it", { p_id: a.id }) : await annRpc("announcement_answer", { p_id: a.id, p_accept: what === "yes" });
    setBusy(null);
    if (error) { toast.error(error); return; }
    if (what === "got") return;
    if (data === "pending") toast.success("Accepted, waiting for your lead", { description: "Raise the half day on Bayzat too. Your lead confirms it after checking there." });
    else if (data === "approved") toast.success("Accepted", { description: "The overtime is on your schedule." });
    else toast("Declined");
  }
  return { busy, act };
}
