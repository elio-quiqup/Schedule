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
    console.error("sign-in: code exchange failed", error.status, error.code);
    return NextResponse.redirect(new URL("/sign-in?error=failed", url.origin));
  }
  // Only a fixed code goes to the page, never the provider's text.
  const desc = url.searchParams.get("error_description") || "";
  const why = /company accounts/i.test(desc) ? "domain" : url.searchParams.get("error") === "access_denied" ? "cancelled" : "failed";
  return NextResponse.redirect(new URL(`/sign-in?error=${why}`, url.origin));
}
