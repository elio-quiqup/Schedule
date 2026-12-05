import { NextResponse } from "next/server";
import { serverSupabase } from "@/lib/supabase/server";

// Test personas: only when ENABLE_TEST_PERSONAS=true. They belong to the test org only.
const PERSONAS: Record<string, string> = { lead: "lead@cadence.test", agent: "agent@cadence.test" };

export async function POST(request: Request) {
  const url = new URL(request.url);
  if (process.env.ENABLE_TEST_PERSONAS !== "true") return new NextResponse("Not found", { status: 404 });
  const form = await request.formData();
  const email = PERSONAS[String(form.get("persona"))];
  if (!email) return NextResponse.redirect(new URL("/sign-in?error=Unknown%20persona", url.origin), 303);
  const sb = await serverSupabase();
  const { error } = await sb.auth.signInWithPassword({ email, password: process.env.TEST_PERSONA_PASSWORD! });
  if (error) return NextResponse.redirect(new URL(`/sign-in?error=${encodeURIComponent(error.message)}`, url.origin), 303);
  return NextResponse.redirect(new URL("/schedule", url.origin), 303);
}
