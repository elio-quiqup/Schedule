"use client";
// Reusable pagination. Pair it with server-side paging:
//   const { from, to } = pageRange(page, pageSize);
//   sb.from("x").select("*", { count: "exact" }).range(from, to)
// and reset to page 1 whenever a filter or sort changes.
import { ChevronLeft, ChevronRight } from "lucide-react";
import { cn } from "@/lib/cn";
import { Select } from "./pickers";

export const DEFAULT_PAGE_SIZE = 25;
export const PAGE_SIZES = [10, 25, 50, 100];

export function pageRange(page: number, pageSize: number) {
  const from = (page - 1) * pageSize;
  return { from, to: from + pageSize - 1 };
}

// 1 … 4 5 [6] 7 8 … 20
function pageList(page: number, pages: number): (number | "…")[] {
  if (pages <= 7) return Array.from({ length: pages }, (_, i) => i + 1);
  const out: (number | "…")[] = [1];
  const lo = Math.max(2, page - 1), hi = Math.min(pages - 1, page + 1);
  if (lo > 2) out.push("…");
  for (let i = lo; i <= hi; i++) out.push(i);
  if (hi < pages - 1) out.push("…");
  out.push(pages);
  return out;
}

export function Pagination({
  page, pageSize, total, onPage, onPageSize, label = "items", className,
}: {
  page: number; pageSize: number; total: number;
  onPage: (p: number) => void; onPageSize?: (n: number) => void;
  label?: string; className?: string;
}) {
  const pages = Math.max(1, Math.ceil(total / pageSize));
  if (total <= pageSize && !onPageSize) return null;
  const first = total === 0 ? 0 : (page - 1) * pageSize + 1;
  const last = Math.min(total, page * pageSize);
  const btn = "press grid h-8 min-w-8 place-items-center rounded-lg px-2 text-[12px] tabular-nums disabled:pointer-events-none disabled:opacity-40";

  return (
    <nav aria-label="Pagination" className={cn("mt-3 flex flex-wrap items-center gap-2 border-t border-line pt-3", className)}>
      <span className="text-[12px] tabular-nums text-text-3">
        {first}–{last} of {total.toLocaleString()} {label}
      </span>
      {onPageSize && (
        <Select
          size="sm" ariaLabel="Rows per page" className="w-[112px]"
          value={String(pageSize)}
          onChange={(v) => onPageSize(Number(v))}
          options={PAGE_SIZES.map((n) => ({ value: String(n), label: `${n} / page` }))}
        />
      )}
      {pages > 1 && (
        <div className="ml-auto flex items-center gap-0.5">
          <button aria-label="Previous page" className={cn(btn, "text-text-2 hover:bg-surface-3")} disabled={page <= 1} onClick={() => onPage(page - 1)}>
            <ChevronLeft size={14} />
          </button>
          {pageList(page, pages).map((p, i) => p === "…" ? (
            <span key={`gap${i}`} className="px-1 text-[12px] text-text-3">…</span>
          ) : (
            <button
              key={p}
              aria-current={p === page ? "page" : undefined}
              onClick={() => onPage(p)}
              className={cn(btn, p === page ? "bg-surface-3 font-semibold text-text" : "text-text-2 hover:bg-surface-3")}
            >
              {p}
            </button>
          ))}
          <button aria-label="Next page" className={cn(btn, "text-text-2 hover:bg-surface-3")} disabled={page >= pages} onClick={() => onPage(page + 1)}>
            <ChevronRight size={14} />
          </button>
        </div>
      )}
    </nav>
  );
}
