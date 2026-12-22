import Link from "next/link";
import { LogoMark } from "@/components/logo";

// Landing page for signed-out visitors (signed-in people are sent to the schedule by the proxy).
// Little to read: the mark, one line, a button, and a week of shifts that draws itself in once.

const WEEK: { day: string; bars: [number, number][] }[] = [
  // [start, length] in a 0–10 track; two shifts a day, the second picking up where the first leaves off.
  { day: "Mon", bars: [[0, 5], [4, 6]] },
  { day: "Tue", bars: [[1, 5], [5, 5]] },
  { day: "Wed", bars: [[0, 6], [5, 5]] },
  { day: "Thu", bars: [[0, 5], [4, 5]] },
  { day: "Fri", bars: [[1, 4], [4, 6]] },
  { day: "Sat", bars: [[2, 5]] },
  { day: "Sun", bars: [[3, 4]] },
];

export default function Landing() {
  let i = 0;
  return (
    <main className="grid min-h-screen place-items-center px-6 py-16">
      <div className="flex w-full max-w-[420px] flex-col items-center text-center">
        <LogoMark size={64} animate />
        <h1 className="enter mt-8 text-[32px] font-semibold tracking-tight" style={{ "--d": "140ms" } as React.CSSProperties}>
          Quiqshift
        </h1>
        <p className="enter mt-1.5 text-[15px] text-text-2" style={{ "--d": "200ms" } as React.CSSProperties}>
          Workforce management system
        </p>
        <Link
          href="/sign-in"
          className="enter press mt-8 flex h-12 w-full max-w-[280px] items-center justify-center rounded-xl bg-text text-[15px] font-medium text-bg hover:opacity-90"
          style={{ "--d": "260ms" } as React.CSSProperties}
        >
          Sign in
        </Link>

        <div aria-hidden className="mt-14 grid h-[132px] w-full grid-cols-7 gap-1.5">
          {WEEK.map((d) => (
            <div key={d.day} className="flex flex-col gap-1.5">
              <span className="enter text-[11px] text-text-3" style={{ "--d": "320ms" } as React.CSSProperties}>{d.day}</span>
              <div className="relative flex-1 rounded-lg bg-surface-2">
                {d.bars.map(([start, len], j) => (
                  <span
                    key={j}
                    className="bar-in absolute rounded-[5px] bg-text"
                    style={{
                      // First shift on the left lane, the next one on the right: a handover, like the logo.
                      left: j === 0 ? "4px" : "calc(50% + 1px)",
                      right: j === 0 ? "calc(50% + 1px)" : "4px",
                      top: `calc(${start * 10}% + 4px)`,
                      height: `calc(${len * 10}% - 8px)`,
                      opacity: j === 0 ? 0.9 : 0.4,
                      "--d": `${380 + i++ * 45}ms`,
                    } as React.CSSProperties}
                  />
                ))}
              </div>
            </div>
          ))}
        </div>
      </div>
    </main>
  );
}
