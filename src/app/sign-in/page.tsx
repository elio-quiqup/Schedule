import { Suspense } from "react";
import { Logo } from "@/components/logo";
import { GoogleButton } from "./google-button";

type SP = Promise<Record<string, string | string[] | undefined>>;

export default function SignInPage({ searchParams }: { searchParams: SP }) {
  return (
    <Suspense fallback={<main className="min-h-screen" />}>
      <SignIn searchParams={searchParams} />
    </Suspense>
  );
}

async function SignIn({ searchParams }: { searchParams: SP }) {
  const sp = await searchParams;
  const error = typeof sp.error === "string" ? sp.error : null;
  const next = typeof sp.next === "string" ? sp.next : "/schedule";
  const personas = process.env.ENABLE_TEST_PERSONAS === "true";
  return (
    <main className="grid min-h-screen place-items-center px-6">
      <div className="w-full max-w-[360px]">
        <Logo />
        <h1 className="mt-10 text-[28px] font-semibold tracking-tight">Shifts, keys and attendance for Quiqup CS</h1>
        <p className="mt-1.5 text-[14px] text-text-2">Sign in with your Quiqup Google account.</p>
        {error && (
          <p role="alert" className="anim-shake mt-5 rounded-xl border border-bad/30 bg-bad/10 px-3.5 py-2.5 text-[13px] text-bad">
            {error}
          </p>
        )}
        <div className="mt-7">
          <GoogleButton next={next} />
        </div>
        <p className="mt-3 text-[12px] text-text-3">Only @quiqup.com accounts can sign in.</p>

        {personas && (
          <section className="mt-12 rounded-2xl border border-dashed border-line-strong p-4">
            <div className="flex items-center justify-between">
              <span className="text-[12px] font-medium text-text-2">Test personas</span>
              <span className="rounded-full bg-warn/15 px-2 py-0.5 text-[10px] font-medium text-warn">Test org only</span>
            </div>
            <div className="mt-3 grid gap-2">
              {[
                { id: "lead", name: "Elio Nohra", meta: "Team lead · Owner" },
                { id: "agent", name: "Ahmad Maaz", meta: "Support agent" },
              ].map((p) => (
                <form key={p.id} action="/auth/dev" method="post">
                  <input type="hidden" name="persona" value={p.id} />
                  <button className="press flex h-11 w-full items-center justify-between rounded-xl bg-surface-2 px-3.5 text-left text-[13px] hover:bg-surface-3">
                    <span className="font-medium">{p.name}</span>
                    <span className="text-text-3">{p.meta}</span>
                  </button>
                </form>
              ))}
            </div>
          </section>
        )}
      </div>
    </main>
  );
}
