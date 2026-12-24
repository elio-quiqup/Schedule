"use client";
import { AlertTriangle, ExternalLink } from "lucide-react";
import type { Why } from "@/lib/preferences";
import { STEPS, isStep } from "@/lib/smart-map";
import { cn } from "@/lib/cn";

/** Why Smart assign filled a cell, with a link to the step on the map. Opens a new tab, so nothing on screen is lost. */
export function WhyLines({ why, className }: { why: Why; className?: string }) {
  return (
    <div className={cn("grid gap-1.5 text-[12px] leading-relaxed", className)}>
      {why.lines.map((l, i) => <p key={i} className={i === why.lines.length - 1 ? "text-text-3" : "text-text-2"}>{l}</p>)}
      {why.over && <p className="flex items-center gap-1.5 font-medium text-warn"><AlertTriangle size={12} className="shrink-0" /> A limit was passed here.</p>}
      {isStep(why.rule) && (
        <a href={`/schedule?tab=smart&step=${why.rule}`} target="_blank" rel="noreferrer" className="flex w-fit items-center gap-1 font-medium text-text underline-offset-2 hover:underline">
          Step: {STEPS[why.rule].title} <ExternalLink size={11} />
        </a>
      )}
    </div>
  );
}
