import { NextResponse } from "next/server";
import { serverSupabase } from "@/lib/supabase/server";
import { safeNext } from "@/lib/safe-next";

export async function GET(request: Request) {
  const url = new URL(request.url);
  const code = url.searchParams.get("code");
  // Only a page on this site; anything else goes to the schedule.
  const next = safeNext(url.searchParams.get("next"), url.origin);
  if (code) {
    const sb = await serverSupabase();
    const { error } = await sb.auth.exchangeCodeForSession(code);
    // Link the account to its person (also picks up someone added in People after their first sign-in).
    if (!error) await sb.rpc("link_my_account");
    if (!error) return NextResponse.redirect(new URL(next, url.origin));
    console.error("sign-in: code exchange failed", error.status, error.code);
    return NextResponse.redirect(new URL("/sign-in?error=failed", url.origin));
  }
  // Only a fixed code goes to the page, never the provider's text.
  const desc = url.searchParams.get("error_description") || "";
  const why = /company accounts/i.test(desc) ? "domain" : url.searchParams.get("error") === "access_denied" ? "cancelled" : "failed";
  return NextResponse.redirect(new URL(`/sign-in?error=${why}`, url.origin));
}
