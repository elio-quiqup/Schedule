"use client";
// Everyone in the organization, across workspaces (the workspace data only holds the open one).
// Counts, the owner and the workspace managers are read from here.
import { supabase } from "./supabase/client";
import { invalidate, useCached } from "./cache";
import type { Person } from "./types";

const KEY = "org-people";
export function useOrgPeople() {
  return useCached<Person[]>(KEY, async () => {
    const { data, error } = await supabase().from("people").select("*").order("sort");
    if (error) throw new Error(error.message);
    return (data ?? []) as Person[];
  });
}
/** After adding or changing someone. */
export const peopleChanged = () => invalidate(KEY, { broadcast: true });
