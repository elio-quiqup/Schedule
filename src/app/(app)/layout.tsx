import { Suspense } from "react";
import { redirect } from "next/navigation";
import { io } from "next/cache";
import { serverSupabase } from "@/lib/supabase/server";
import { Shell } from "@/components/shell";
import type { Me, Workspace } from "@/lib/types";

export default function AppLayout({ children }: LayoutProps<"/">) {
  return (
    <Suspense fallback={<div className="h-screen bg-bg" />}>
      <Gate>{children}</Gate>
    </Suspense>
  );
}

async function Gate({ children }: { children: React.ReactNode }) {
  await io(); // per-request: auth reads cookies and the clock
  const sb = await serverSupabase();
  const { data: auth } = await sb.auth.getUser();
  if (!auth.user) redirect("/sign-in");

  const load = () => sb
    .from("people")
    .select("*, roles(name, permissions), organizations(name, is_test)")
    .eq("auth_user_id", auth.user!.id)
    .maybeSingle();
  let { data: person } = await load();
  // Not linked yet: someone may have been added in People since this account first signed in.
  if (!person && (await sb.rpc("link_my_account")).data) ({ data: person } = await load());

  if (!person) {
    return (
      <main className="grid min-h-screen place-items-center px-6">
        <div className="max-w-sm text-center">
          <h1 className="text-xl font-semibold">You&apos;re signed in, but not on a team yet</h1>
          <p className="mt-2 text-sm text-text-2">
            Ask your team lead to add {auth.user.email} in Settings → Users, then reload this page.
          </p>
          <form action="/auth/signout" method="post" className="mt-6">
            <button className="press h-10 rounded-xl bg-surface-2 px-4 text-sm hover:bg-surface-3">Sign out</button>
          </form>
        </div>
      </main>
    );
  }

  const { data: workspaces } = await sb.from("workspaces").select("*").order("sort");
  const { roles, organizations, ...rest } = person as typeof person & {
    roles: { name: string; permissions: string[] } | null;
    organizations: { name: string; is_test: boolean };
  };
  const me: Me = {
    ...rest,
    permissions: roles?.permissions ?? [],
    role_name: roles?.name ?? null,
    org_name: organizations.name,
    org_is_test: organizations.is_test,
  };
  return (
    <Shell me={me} workspaces={(workspaces ?? []) as Workspace[]}>
      {children}
    </Shell>
  );
}
