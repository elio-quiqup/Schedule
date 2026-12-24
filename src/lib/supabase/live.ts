import { supabase } from "./client";

/**
 * Calls onChange when rows of a table change. Waits for the sign-in first: these tables are closed
 * to signed-out visitors, and a subscription made before the token is there is refused for good.
 * Each call gets its own channel name, because reusing one that is still closing breaks it.
 */
export function onTableChange(table: string, filter: string | undefined, onChange: () => void): () => void {
  const sb = supabase();
  let stopped = false;
  let ch: ReturnType<typeof sb.channel> | undefined;
  (async () => {
    const { data } = await sb.auth.getSession();
    if (stopped || !data.session) return;
    await sb.realtime.setAuth(data.session.access_token);
    if (stopped) return;
    ch = sb.channel(`live-${table}-${crypto.randomUUID()}`)
      .on("postgres_changes", { event: "*", schema: "public", table, ...(filter && { filter }) }, onChange)
      .subscribe((status: string) => { if (status === "SUBSCRIBED") onChange(); }); // catch anything missed while connecting
  })();
  return () => { stopped = true; if (ch) sb.removeChannel(ch); };
}
