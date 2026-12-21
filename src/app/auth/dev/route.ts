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
  const fail = (msg: string) => NextResponse.redirect(new URL(`/sign-in?error=${encodeURIComponent(msg)}`, url.origin), 303);
  if (!email) return fail("Unknown persona");

  const sb = await serverSupabase();
  const serviceKey = process.env.SUPABASE_SECRET_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY;

  if (serviceKey) {
    // Hosted: mint a one-time link server-side and redeem it straight away. No password needed.
    const admin = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, serviceKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
    const { data, error } = await admin.auth.admin.generateLink({ type: "magiclink", email });
    if (error || !data.properties?.hashed_token) return fail(error?.message ?? "Could not sign in");
    const { error: vErr } = await sb.auth.verifyOtp({ type: "magiclink", token_hash: data.properties.hashed_token });
    if (vErr) return fail(vErr.message);
  } else {
    // Local: password from .env.local.
    const { error } = await sb.auth.signInWithPassword({ email, password: process.env.TEST_PERSONA_PASSWORD ?? "" });
    if (error) return fail(error.message);
  }
  // A persona whose person was taken by a real Google account: the agent persona moves to another agent
  // who hasn't signed in yet; the lead persona is retired.
  const { data: linked } = await sb.rpc("link_my_account");
  if (!linked) {
    await sb.auth.signOut();
    return fail(String(form.get("persona")) === "lead"
      ? "The test lead now signs in with Google. Use Continue with Google."
      : "Every agent has signed in with their own account, so there's no one left for the test agent.");
  }
  return NextResponse.redirect(new URL("/schedule", url.origin), 303);
}
