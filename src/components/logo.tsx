// Quiqshift mark: two rounded bars, the second starting where the first leaves off, like one shift
// handing over to the next. One colour that follows the theme.
export function LogoMark({ size = 22, animate = false }: { size?: number; animate?: boolean }) {
  return (
    <svg width={size} height={size} viewBox="0 0 30 30" aria-hidden className={animate ? "logo-in" : undefined}>
      <rect className="logo-a" x="3" y="5" width="17" height="8.5" rx="4.25" fill="var(--text)" />
      <rect className="logo-b" x="10" y="16.5" width="17" height="8.5" rx="4.25" fill="var(--text)" />
    </svg>
  );
}

export function Logo({ animate = false }: { animate?: boolean }) {
  return (
    <span className="flex items-center gap-2 text-[15px] font-semibold tracking-tight">
      <LogoMark animate={animate} />
      Quiqshift
    </span>
  );
}
