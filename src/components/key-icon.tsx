import { KeyRound } from "lucide-react";
import { cn } from "@/lib/cn";

/** A key in its own colour. A black key on the dark theme, or a white one on the light theme, is shifted until it can be seen
 *  (see .key-color in globals.css). */
export function KeyIcon({ size, color, className }: { size: number; color?: string | null; className?: string }) {
  return <KeyRound size={size} className={cn(color && "key-color", className)} style={color ? ({ "--key": color } as React.CSSProperties) : undefined} />;
}
