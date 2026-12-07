// Two people take the LAST free place on the same day at the same instant.
// Exactly one must win. Uses the two test personas (both in CS); needs the January window
// open and 2 of 3 places on Sun 3 Jan taken (see the setup in supabase/tests/README).
// Run: node supabase/tests/race-fixed-off.mjs   (reads .env.local)
import { readFileSync } from "node:fs";
import { createClient } from "@supabase/supabase-js";

const env = Object.fromEntries(readFileSync(new URL("../../.env.local", import.meta.url), "utf8")
  .split(/\r?\n/).filter((l) => l.includes("=") && !l.startsWith("#")).map((l) => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1).trim()]));
const url = env.NEXT_PUBLIC_SUPABASE_URL, key = env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY, pw = env.TEST_PERSONA_PASSWORD;

async function signIn(email) {
  const sb = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
  const { error } = await sb.auth.signInWithPassword({ email, password: pw });
  if (error) throw new Error(`${email}: ${error.message}`);
  return sb;
}

const lead = await signIn("lead@cadence.test");
const agent = await signIn("agent@cadence.test");
const ROUNDS = Number(process.argv[2] ?? 10);
let ok = true;
for (let i = 1; i <= ROUNDS; i++) {
  const [a, b] = await Promise.all([
    lead.rpc("fixed_off_submit", { p_date: "2027-01-03", p_replace: null }),
    agent.rpc("fixed_off_submit", { p_date: "2027-01-03", p_replace: null }),
  ]);
  const wins = [a, b].filter((r) => !r.error);
  const losses = [a, b].filter((r) => r.error).map((r) => r.error.message);
  console.log(`round ${i}: ${wins.length} won · refused: ${losses.join(" | ") || "none"}`);
  if (wins.length !== 1 || !losses.every((m) => m.startsWith("That week is full"))) ok = false;
  // free the place again for the next round (the winner releases it)
  const winner = !a.error ? lead : agent;
  const { error } = await winner.rpc("fixed_off_cancel", { p_id: wins[0]?.data });
  if (error) { console.log("release failed:", error.message); ok = false; break; }
}
console.log(ok ? `PASS: exactly one winner in each of ${ROUNDS} rounds` : "FAIL");
process.exit(ok ? 0 : 1);
