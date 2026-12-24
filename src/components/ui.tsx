"use client";
import * as Dialog from "@radix-ui/react-dialog";
import * as SwitchP from "@radix-ui/react-switch";
import * as Popover from "@radix-ui/react-popover";
import { Check, Loader2, X } from "lucide-react";
import { forwardRef, useState } from "react";
import { createPortal } from "react-dom";
import { cn } from "@/lib/cn";

type BtnProps = React.ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: "primary" | "secondary" | "ghost" | "danger";
  size?: "sm" | "md";
  loading?: boolean;
};
export const Button = forwardRef<HTMLButtonElement, BtnProps>(function Button(
  { variant = "secondary", size = "md", loading, className, children, disabled, ...rest },
  ref,
) {
  return (
    <button
      ref={ref}
      disabled={disabled || loading}
      aria-busy={loading || undefined}
      className={cn(
        "press relative inline-flex shrink-0 items-center justify-center gap-1.5 rounded-xl font-medium whitespace-nowrap disabled:opacity-50",
        size === "sm" ? "h-8 px-3 text-[12px]" : "h-10 px-4 text-[13px]",
        variant === "primary" && "bg-text text-bg hover:opacity-90",
        variant === "secondary" && "border border-line bg-surface-2 hover:border-line-strong hover:bg-surface-3",
        variant === "ghost" && "text-text-2 hover:bg-surface-2 hover:text-text",
        variant === "danger" && "bg-bad/15 text-bad hover:bg-bad/25",
        className,
      )}
      {...rest}
    >
      {/* The spinner sits over the label, so the button keeps its width while saving. */}
      <span className={cn("inline-flex items-center justify-center gap-1.5", loading && "invisible")}>{children}</span>
      {loading && <span className="absolute inset-0 grid place-items-center"><Loader2 size={14} className="animate-spin" /></span>}
    </button>
  );
});

export const Input = forwardRef<HTMLInputElement, React.InputHTMLAttributes<HTMLInputElement>>(function Input(
  { className, ...rest },
  ref,
) {
  return (
    <input
      ref={ref}
      className={cn(
        "h-10 w-full rounded-xl border border-line bg-surface-2 px-3 text-[13px] outline-none transition-colors placeholder:text-text-3 focus:border-accent/60 focus:bg-surface disabled:cursor-not-allowed disabled:opacity-50",
        className,
      )}
      {...rest}
    />
  );
});

export function Textarea(props: React.TextareaHTMLAttributes<HTMLTextAreaElement>) {
  return (
    <textarea
      {...props}
      className={cn(
        "min-h-20 w-full resize-y rounded-xl border border-line bg-surface-2 px-3 py-2.5 text-[13px] outline-none placeholder:text-text-3 focus:border-accent/60",
        props.className,
      )}
    />
  );
}

export function Field({ label, hint, children, className }: { label: string; hint?: string; children: React.ReactNode; className?: string }) {
  return (
    <label className={cn("grid gap-1.5", className)}>
      <span className="text-[12px] font-medium text-text-2">{label}</span>
      {children}
      {hint && <span className="text-[11px] text-text-3">{hint}</span>}
    </label>
  );
}

export function Switch({ checked, onChange, label }: { checked: boolean; onChange: (v: boolean) => void; label?: string }) {
  return (
    <SwitchP.Root
      checked={checked}
      onCheckedChange={onChange}
      aria-label={label}
      className="group relative h-[22px] w-[38px] shrink-0 rounded-full bg-surface-3 transition-colors duration-200 data-[state=checked]:bg-accent"
    >
      <SwitchP.Thumb className="block size-[18px] translate-x-[2px] rounded-full bg-white shadow transition-[transform,background-color] group-data-[state=checked]:bg-accent-ink duration-200 [transition-timing-function:var(--ease-out)] data-[state=checked]:translate-x-[18px]" />
    </SwitchP.Root>
  );
}

export function Segmented<T extends string>({
  value, onChange, options, size = "md",
}: { value: T; onChange: (v: T) => void; options: { value: T; label: React.ReactNode }[]; size?: "sm" | "md" }) {
  return (
    <div role="radiogroup" className="inline-flex rounded-xl bg-surface-2 p-1">
      {options.map((o) => (
        <button
          key={o.value}
          role="radio"
          aria-checked={value === o.value}
          onClick={() => onChange(o.value)}
          className={cn(
            "press flex items-center gap-1.5 rounded-lg font-medium",
            size === "sm" ? "hit hit-y h-7 px-2.5 text-[12px]" : "h-8 px-3 text-[13px]",
            value === o.value ? "bg-surface-3 text-text shadow-[0_1px_2px_rgb(0_0_0/0.3)]" : "text-text-2 hover:text-text",
          )}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

export const SWATCHES = [
  "#e0a458", "#b8863b", "#7fb685", "#5f9a62", "#d1786b", "#b35e52", "#6f9fd8", "#4f7cb3",
  "#c58fd1", "#8f5fb0", "#77c0b8", "#e08aa6", "#9aa6e0", "#b5c46a", "#8a8a8a", "#e9e9e9",
];

export function ColorPicker({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  const [open, setOpen] = useState(false);
  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger asChild>
        <button
          aria-label="Pick colour"
          className="press size-7 shrink-0 rounded-full border-2 border-surface ring-1 ring-line-strong"
          style={{ background: value }}
        />
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content sideOffset={8} className="menu-panel anim-pop w-[212px] p-3">
          <div className="grid grid-cols-8 gap-1.5">
            {SWATCHES.map((c) => (
              <button
                key={c}
                aria-label={c}
                onClick={() => { onChange(c); setOpen(false); }}
                className="press hit grid size-5 place-items-center rounded-full"
                style={{ background: c }}
              >
                {c === value && <Check size={11} className="text-black/70" />}
              </button>
            ))}
          </div>
          <label className="mt-3 flex items-center gap-2 text-[12px] text-text-2">
            Custom
            <input type="color" value={value} onChange={(e) => onChange(e.target.value)} className="h-6 w-10 cursor-pointer rounded bg-transparent" />
            <span className="ml-auto font-mono text-[11px] text-text-3">{value}</span>
          </label>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}

export function Sheet({
  open, onOpenChange, title, subtitle, children, footer, width = 420,
}: {
  open: boolean; onOpenChange: (v: boolean) => void; title: React.ReactNode; subtitle?: React.ReactNode;
  children: React.ReactNode; footer?: React.ReactNode; width?: number;
}) {
  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="anim-overlay fixed inset-0 z-40 bg-black/50" />
        <Dialog.Content
          style={{ width }}
          className="anim-sheet fixed inset-y-2 right-2 z-50 flex max-w-[calc(100vw-16px)] flex-col rounded-2xl border border-line bg-surface shadow-2xl outline-none"
        >
          <div className="flex items-start justify-between gap-3 px-5 pb-3 pt-4">
            <div className="min-w-0">
              <Dialog.Title className="truncate text-[15px] font-semibold">{title}</Dialog.Title>
              {subtitle && <Dialog.Description className="mt-0.5 text-[12px] text-text-3">{subtitle}</Dialog.Description>}
            </div>
            <Dialog.Close aria-label="Close" className="press grid size-8 place-items-center rounded-lg text-text-3 hover:bg-surface-2 hover:text-text">
              <X size={16} />
            </Dialog.Close>
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto px-5 pb-5">{children}</div>
          {footer && <div className="flex items-center gap-2 border-t border-line px-5 py-3">{footer}</div>}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

export function Modal({
  open, onOpenChange, title, description, children, footer, width = 440,
}: {
  open: boolean; onOpenChange: (v: boolean) => void; title: string; description?: string; children?: React.ReactNode; footer?: React.ReactNode; width?: number;
}) {
  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="anim-overlay fixed inset-0 z-40 bg-black/50" />
        <Dialog.Content style={{ width }} className="anim-pop fixed left-1/2 top-1/2 z-50 max-w-[calc(100vw-32px)] -translate-x-1/2 -translate-y-1/2 rounded-2xl border border-line bg-surface p-5 shadow-2xl outline-none [transform-origin:center]">
          <Dialog.Title className="text-[15px] font-semibold">{title}</Dialog.Title>
          {description && <Dialog.Description className="mt-1 text-[13px] text-text-2">{description}</Dialog.Description>}
          {children && <div className="mt-4">{children}</div>}
          {footer && <div className="mt-5 flex justify-end gap-2">{footer}</div>}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

export function Card({ title, description, actions, children, className }: { title?: string; description?: string; actions?: React.ReactNode; children: React.ReactNode; className?: string }) {
  return (
    <section className={cn("rounded-2xl border border-line bg-surface", className)}>
      {(title || actions) && (
        <header className="flex items-start justify-between gap-4 border-b border-line px-5 py-4">
          <div>
            {title && <h2 className="text-[15px] font-semibold">{title}</h2>}
            {description && <p className="mt-0.5 text-[12px] text-text-3">{description}</p>}
          </div>
          {actions && <div className="flex items-center gap-2">{actions}</div>}
        </header>
      )}
      <div className="p-5">{children}</div>
    </section>
  );
}

export function Dot({ color, size = 8 }: { color: string; size?: number }) {
  return <span className="inline-block shrink-0 rounded-full" style={{ background: color, width: size, height: size }} />;
}

export function Empty({ title, children }: { title: string; children?: React.ReactNode }) {
  return (
    <div className="grid place-items-center rounded-2xl border border-dashed border-line-strong px-6 py-12 text-center">
      <p className="text-[15px] font-medium">{title}</p>
      {children && <div className="mt-1 text-[13px] text-text-3">{children}</div>}
    </div>
  );
}

export function Skeleton({ className }: { className?: string }) {
  // Fades in only after 200ms, so a quick load never flashes a placeholder.
  return <div className={cn("skeleton animate-pulse rounded-lg bg-surface-2", className)} />;
}

/** A column name with a short definition on hover or keyboard focus. Drawn in a portal, so a scrolling table
 *  doesn't clip it. Inside a button (a sortable header) pass inButton: the button takes the focus instead. */
export function HeadHint({ children, hint, inButton }: { children: React.ReactNode; hint: string; inButton?: boolean }) {
  const [at, setAt] = useState<{ x: number; y: number; right: boolean } | null>(null);
  const show = (el: HTMLElement) => {
    const r = el.getBoundingClientRect();
    const right = r.left > window.innerWidth - 280;
    setAt({ x: right ? window.innerWidth - r.right : r.left, y: r.bottom + 6, right });
  };
  const target = (e: React.SyntheticEvent<HTMLElement>) => (inButton ? (e.currentTarget.closest("button") ?? e.currentTarget) : e.currentTarget) as HTMLElement;
  return (
    <span tabIndex={inButton ? undefined : 0} aria-label={inButton ? undefined : `${typeof children === "string" ? children : ""}: ${hint}`}
      onMouseEnter={(e) => show(target(e))} onMouseLeave={() => setAt(null)}
      onFocus={(e) => show(target(e))} onBlur={() => setAt(null)}
      className="relative cursor-help underline decoration-dotted decoration-text-3/60 underline-offset-[3px] outline-none focus-visible:text-text">
      {children}
      {inButton && <span className="sr-only">: {hint}</span>}
      {at && typeof document !== "undefined" && createPortal(
        <span role="tooltip" style={{ top: at.y, ...(at.right ? { right: at.x } : { left: at.x }) }}
          className="pointer-events-none fixed z-50 w-64 rounded-lg border border-line bg-surface-2 px-2.5 py-1.5 text-left text-[12px] font-normal normal-case leading-snug text-text-2 shadow-lg">
          {hint}
        </span>, document.body)}
    </span>
  );
}
