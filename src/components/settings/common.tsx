"use client";
// Small pieces shared by the settings sections.
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { Check } from "lucide-react";
import { supabase } from "@/lib/supabase/client";
import type { WorkspaceData } from "@/lib/use-workspace-data";
import { cn } from "@/lib/cn";

export type P = { data: WorkspaceData; reload: () => void };

/** Why a change didn't go through, or null. A row you may not change is skipped without an error, so count them. */
export const notChanged = ({ data, error }: { data: unknown[] | null; error: { message: string } | null }) =>
  error ? error.message : data?.length ? null : "You don't have access to change this.";

export async function update(table: string, id: string, patch: Record<string, unknown>, quiet = true) {
  const refused = notChanged(await supabase().from(table).update(patch).eq("id", id).select("id"));
  if (refused) { toast.error("Couldn't save", { description: refused }); return false; }
  if (!quiet) toast.success("Saved");
  return true;
}
export async function insert(table: string, row: Record<string, unknown>) {
  const { data, error } = await supabase().from(table).insert(row).select().single();
  if (error) { toast.error("Couldn't add", { description: error.message }); return null; }
  return data;
}

/** Text input that saves when you leave it, with a quiet tick on success. */
export function InlineText({ value, onSave, placeholder, className }: { value: string; onSave: (v: string) => Promise<boolean>; placeholder?: string; className?: string }) {
  const [v, setV] = useState(value);
  const [ok, setOk] = useState(false);
  useEffect(() => setV(value), [value]);
  return (
    <span className={cn("relative block", className)}>
      <input
        value={v}
        placeholder={placeholder}
        onChange={(e) => setV(e.target.value)}
        onKeyDown={(e) => { if (e.key === "Enter") (e.target as HTMLInputElement).blur(); if (e.key === "Escape") { setV(value); (e.target as HTMLInputElement).blur(); } }}
        onBlur={async () => {
          if (v === value) return;
          if (await onSave(v)) { setOk(true); setTimeout(() => setOk(false), 1100); } else setV(value);
        }}
        className="h-9 w-full rounded-lg border border-transparent bg-transparent px-2 text-[13px] outline-none transition-colors placeholder:text-text-3 hover:border-line focus:border-accent/60 focus:bg-surface-2"
      />
      {ok && <Check size={13} className="anim-pop absolute right-2 top-2.5 text-ok" data-state="open" />}
    </span>
  );
}
