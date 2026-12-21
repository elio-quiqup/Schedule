import { NextResponse } from "next/server";
import { serverSupabase } from "@/lib/supabase/server";

export async function GET(request: Request) {
  const url = new URL(request.url);
  const code = url.searchParams.get("code");
  // Only paths on this site ("//host" or "/\\host" would leave it).
  const raw = url.searchParams.get("next") || "";
  const next = raw.startsWith("/") && !raw.startsWith("//") && !raw.startsWith("/\\") ? raw : "/schedule";
  if (code) {
    const sb = await serverSupabase();
    const { error } = await sb.auth.exchangeCodeForSession(code);
    // Link the account to its person (also picks up someone added in People after their first sign-in).
    if (!error) await sb.rpc("link_my_account");
    if (!error) return NextResponse.redirect(new URL(next, url.origin));
    return NextResponse.redirect(new URL(`/sign-in?error=${encodeURIComponent(error.message)}`, url.origin));
  }
  const err = url.searchParams.get("error_description") || "Sign-in was cancelled";
  return NextResponse.redirect(new URL(`/sign-in?error=${encodeURIComponent(err)}`, url.origin));
}
