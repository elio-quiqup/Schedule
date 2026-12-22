import { Suspense } from "react";
import Link from "next/link";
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

const SIGN_IN_ERRORS: Record<string, string> = {
  failed: "Sign-in didn't go through. Try again, and if it keeps happening, tell your team lead.",
  cancelled: "Sign-in was cancelled.",
  domain: "Only @quiqup.com Google accounts can sign in.",
  "lead-retired": "The test lead now signs in with Google. Use Continue with Google.",
  "no-agent-left": "Every agent has signed in with their own account, so there's no one left for the test agent.",
};

const d = (ms: number) => ({ "--d": `${ms}ms` }) as React.CSSProperties;

async function SignIn({ searchParams }: { searchParams: SP }) {
  const sp = await searchParams;
  // The link only carries a code; the words come from here, so a crafted link can't show its own text.
  const error = typeof sp.error === "string" ? (SIGN_IN_ERRORS[sp.error] ?? SIGN_IN_ERRORS.failed) : null;
  const next = typeof sp.next === "string" ? sp.next : "/schedule";
  const personas = process.env.ENABLE_TEST_PERSONAS === "true";
  return (
    <main className="grid min-h-screen place-items-center px-6 py-16">
      <div className="w-full max-w-[360px]">
        <Link href="/" aria-label="Quiqshift home" className="inline-flex rounded-lg">
          <Logo animate />
        </Link>
        <h1 className="enter mt-10 text-[28px] font-semibold tracking-tight" style={d(120)}>Sign in</h1>
        <p className="enter mt-1.5 text-[15px] text-text-2" style={d(170)}>Use your Quiqup Google account.</p>
        {error && (
          <p role="alert" className="anim-shake mt-5 rounded-xl border border-bad/30 bg-bad/10 px-3.5 py-2.5 text-[13px] text-bad">
            {error}
          </p>
        )}
        <div className="enter mt-7" style={d(220)}>
          <GoogleButton next={next} />
        </div>
        {!error && <p className="enter mt-3 text-[12px] text-text-3" style={d(260)}>Only @quiqup.com accounts can sign in.</p>}

        {personas && (
          <section style={d(320)} className="enter mt-12 rounded-2xl border border-dashed border-line-strong p-4">
            <div className="flex items-center justify-between">
              <span className="text-[12px] font-medium text-text-2">Test personas</span>
              <span className="rounded-full bg-warn/15 px-2 py-0.5 text-[10px] font-medium text-warn">Test org only</span>
            </div>
            <div className="mt-3 grid gap-2">
              {[
                { id: "lead", name: "Test Lead", meta: "Team lead · no People or Settings" },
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
