import { NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
import { serverSupabase } from "@/lib/supabase/server";

// Test personas: only when ENABLE_TEST_PERSONAS=true. They belong to the test org only.
const PERSONAS: Record<string, string> = { lead: "lead@cadence.test", agent: "agent@cadence.test" };

export async function POST(request: Request) {
  const url = new URL(request.url);
  if (process.env.ENABLE_TEST_PERSONAS !== "true") return new NextResponse("Not found", { status: 404 });
  const form = await request.formData();
  const email = PERSONAS[String(form.get("persona"))];
  const fail = (code: string) => NextResponse.redirect(new URL(`/sign-in?error=${code}`, url.origin), 303);
  if (!email) return fail("failed");

  const sb = await serverSupabase();
  const serviceKey = process.env.SUPABASE_SECRET_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY;

  if (serviceKey) {
    // Hosted: mint a one-time link server-side and redeem it straight away. No password needed.
    const admin = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, serviceKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
    const { data, error } = await admin.auth.admin.generateLink({ type: "magiclink", email });
    if (error || !data.properties?.hashed_token) { console.error("test persona link failed:", error?.code ?? "no token"); return fail("failed"); }
    const { error: vErr } = await sb.auth.verifyOtp({ type: "magiclink", token_hash: data.properties.hashed_token });
    if (vErr) { console.error("test persona link failed:", vErr.code ?? vErr.message); return fail("failed"); }
  } else {
    // Local: password from .env.local.
    const { error } = await sb.auth.signInWithPassword({ email, password: process.env.TEST_PERSONA_PASSWORD ?? "" });
    // Fails once the Email provider is off in Supabase: add the server key to .env.local to use the hosted path.
    if (error) { console.error("test persona sign-in failed:", error.code ?? error.message); return fail("failed"); }
  }
  // A persona whose person was taken by a real Google account: the agent persona moves to another agent
  // who hasn't signed in yet; the lead persona is retired.
  const { data: linked } = await sb.rpc("link_my_account");
  if (!linked) {
    await sb.auth.signOut();
    return fail(String(form.get("persona")) === "lead" ? "lead-retired" : "no-agent-left");
  }
  return NextResponse.redirect(new URL("/schedule", url.origin), 303);
}
