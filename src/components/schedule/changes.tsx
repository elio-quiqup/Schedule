"use client";
// What changed on a published week: loading it, the publish window, and who has seen it.
import { useCallback, useEffect, useMemo, useState } from "react";
import { format, parseISO } from "date-fns";
import { Check, Send } from "lucide-react";
import { Button, Modal, Skeleton, Switch } from "@/components/ui";
import { supabase } from "@/lib/supabase/client";
import { onTableChange } from "@/lib/supabase/live";
import { invalidate, useCached } from "@/lib/cache";
import { netChanges, wasText, workText, type ChangeRow } from "@/lib/schedule-changes";
import type { LeaveType, Person, ShiftTemplate } from "@/lib/types";

type Seen = { person_id: string; last_change_id: number; seen_at: string };

/** Changes on one week. unseen = since I last pressed "Got it", without my own edits. */
export function useWeekChanges(weekId: string | null, meId: string) {
  const key = weekId ? `changes:${weekId}` : null;
  const { data } = useCached<{ rows: ChangeRow[]; seen: Seen[] }>(key, async () => {
    const sb = supabase();
    const [rows, seen] = await Promise.all([
      sb.from("schedule_changes").select("id, person_id, date, before, after, note_changed, actor_id, at").eq("week_id", weekId!).order("id"),
      sb.from("schedule_seen").select("person_id, last_change_id, seen_at").eq("week_id", weekId!),
    ]);
    if (rows.error) throw new Error(rows.error.message);
    return { rows: (rows.data ?? []) as ChangeRow[], seen: (seen.data ?? []) as Seen[] };
  });

  useEffect(() => {
    if (!weekId || !key) return;
    return onTableChange("schedule_changes", `week_id=eq.${weekId}`, () => invalidate(key));
  }, [weekId, key]);

  const all = useMemo(() => netChanges(data?.rows ?? []), [data]);
  const unseen = useMemo(() => netChanges(data?.rows ?? [], data?.seen.find((s) => s.person_id === meId)?.last_change_id ?? 0, meId), [data, meId]);
  const ack = useCallback(async () => {
    const last = data?.rows.at(-1)?.id;
    if (!weekId || !key || !last) return null;
    const { error } = await supabase().rpc("schedule_ack", { p_week: weekId, p_upto: last });
    invalidate(key);
    return error;
  }, [weekId, key, data]);
  return { all, unseen, seen: data?.seen ?? [], ack };
}

const day = (d: string) => format(parseISO(d), "EEE d MMM");
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

type Preview = { first: boolean; past: boolean; people?: number; changes: { person_id: string; date: string; text: string; past: boolean }[] };

/** Shown before publishing: exactly who will be told what. */
export function PublishDialog({ workspaceId, weekStart, weekEnd, people, onClose, onPublish, publishing }: {
  workspaceId: string; weekStart: string; weekEnd: string; people: Person[]; onClose: () => void; onPublish: (notify: boolean) => void; publishing: boolean;
}) {
  const [preview, setPreview] = useState<Preview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [tell, setTell] = useState(true);
  useEffect(() => {
    let live = true;
    supabase().rpc("publish_preview", { p_workspace: workspaceId, p_week_start: weekStart }).then(({ data, error: e }: { data: unknown; error: { message: string } | null }) => {
      if (!live) return;
      if (e) setError(e.message); else setPreview(data as Preview);
    });
    return () => { live = false; };
  }, [workspaceId, weekStart]);

  const range = `${format(parseISO(weekStart), "d MMM")} – ${format(parseISO(weekEnd), "d MMM")}`;
  const byPerson = new Map<string, Preview["changes"]>();
  for (const c of preview?.changes ?? []) byPerson.set(c.person_id, [...(byPerson.get(c.person_id) ?? []), c]);
  const upcoming = (preview?.changes ?? []).filter((c) => !c.past);
  const told = preview?.first ? (preview.past ? 0 : preview.people ?? 0) : new Set(upcoming.map((c) => c.person_id)).size;
  const summary = !preview ? undefined
    : preview.first ? `${plural(preview.people ?? 0, "person is", "people are")} on this week. Publishing makes it visible to them.`
    : preview.changes.length === 0 ? "Nothing changed since the last publish."
    : `${plural(byPerson.size, "person", "people")}, ${plural(preview.changes.length, "change")} since the last publish.`;

  return (
    <Modal
      open onOpenChange={(o) => !o && onClose()}
      title={preview?.first === false ? `Publish update · ${range}` : `Publish week · ${range}`}
      description={summary}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>Cancel</Button>
          <Button variant="primary" loading={publishing} disabled={!preview} onClick={() => onPublish(tell)}><Send size={13} /> {preview?.first === false ? "Publish update" : "Publish week"}</Button>
        </>
      }
    >
      {error ? <p className="text-[13px] text-bad">{error}</p> : !preview ? <Skeleton className="h-16" /> : (
        <div className="grid gap-3 text-[13px]">
          {byPerson.size > 0 && (
            <ul className="max-h-[40vh] divide-y divide-line overflow-y-auto rounded-xl border border-line">
              {[...byPerson].map(([id, list]) => (
                <li key={id} className="px-3 py-2">
                  <div className="font-medium">{people.find((p) => p.id === id)?.display_name ?? "Someone no longer here"}</div>
                  {list.map((c) => <div key={c.date} className="text-[12px] text-text-2">{c.text}{c.past && <span className="text-text-3"> · already past</span>}</div>)}
                </li>
              ))}
            </ul>
          )}
          {told > 0 ? (
            <label className="flex items-center gap-3">
              <Switch checked={tell} onChange={setTell} label="Notify" />
              <span>{preview.first ? `Notify ${plural(told, "person", "people")} that it's out` : `Notify the ${plural(told, "person", "people")} whose schedule changed`}</span>
            </label>
          ) : <p className="text-text-3">Nobody gets a notification{(preview.first ? preview.past : preview.changes.length > 0) ? ", because it's all in the past" : ""}.</p>}
        </div>
      )}
    </Modal>
  );
}

/** For planners: each person whose days changed, and whether they've pressed "Got it" since. */
export function SeenDialog({ changes, seen, people, templates, leaveTypes, onClose }: {
  changes: ReturnType<typeof netChanges>; seen: Seen[]; people: Person[];
  templates: Map<string, ShiftTemplate>; leaveTypes: Map<string, LeaveType>; onClose: () => void;
}) {
  const ids = [...new Set(changes.map((c) => c.person_id))];
  const rows = ids.map((id) => {
    const mine = changes.filter((c) => c.person_id === id).sort((a, b) => (a.date < b.date ? -1 : 1));
    const s = seen.find((x) => x.person_id === id);
    return { id, mine, seenAt: s && s.last_change_id >= Math.max(...mine.map((c) => c.lastId)) ? s.seen_at : null };
  }).sort((a, b) => Number(!!a.seenAt) - Number(!!b.seenAt));
  const maps = { templates, leaveTypes };
  return (
    <Modal open onOpenChange={(o) => !o && onClose()} title="Who has seen their changes"
      description={`${rows.filter((r) => r.seenAt).length} of ${rows.length} confirmed with “Got it”.`}
      footer={<Button variant="ghost" onClick={onClose}>Close</Button>}>
      <ul className="max-h-[50vh] divide-y divide-line overflow-y-auto rounded-xl border border-line text-[13px]">
        {rows.map((r) => (
          <li key={r.id} className="flex items-start gap-3 px-3 py-2">
            <span className="min-w-0 flex-1">
              <span className="font-medium">{people.find((p) => p.id === r.id)?.display_name ?? "Someone no longer here"}</span>
              {r.mine.map((c) => <span key={c.date} className="block text-[12px] text-text-2">{day(c.date)}: {workText(c.after, maps)} <span className="text-text-3">({wasText(c, maps).replace(/^./, (x) => x.toLowerCase())})</span></span>)}
            </span>
            {r.seenAt
              ? <span className="flex shrink-0 items-center gap-1 text-[12px] text-ok"><Check size={12} /> Seen {format(parseISO(r.seenAt), "d MMM, h:mm a")}</span>
              : <span className="shrink-0 text-[12px] text-warn">Not seen yet</span>}
          </li>
        ))}
      </ul>
    </Modal>
  );
}
