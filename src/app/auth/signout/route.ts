import { NextResponse } from "next/server";
import { serverSupabase } from "@/lib/supabase/server";

export async function POST(request: Request) {
  const sb = await serverSupabase();
  await sb.auth.signOut();
  return NextResponse.redirect(new URL("/sign-in", request.url), 303);
}
