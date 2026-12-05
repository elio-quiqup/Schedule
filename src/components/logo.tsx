export function LogoMark({ size = 22 }: { size?: number }) {
  // Three bars of a week rhythm: short, long, medium.
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden>
      <rect x="3" y="9" width="4.5" height="11" rx="2.25" fill="var(--accent)" opacity="0.55" />
      <rect x="9.75" y="4" width="4.5" height="16" rx="2.25" fill="var(--accent)" />
      <rect x="16.5" y="12" width="4.5" height="8" rx="2.25" fill="var(--accent)" opacity="0.8" />
    </svg>
  );
}

export function Logo() {
  return (
    <span className="flex items-center gap-2 text-[15px] font-semibold tracking-tight">
      <LogoMark />
      Cadence
    </span>
  );
}
