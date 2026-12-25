import type { HTMLAttributes } from "react";

import { cn } from "~/lib/utils";
import "./reactbits.css";

export type GlassSurfaceProps = HTMLAttributes<HTMLDivElement>;

/**
 * React Bits GlassSurface — translucent liquid-glass backdrop reserved for
 * elevated floating layers (floating right panel, modal dialogs).
 */
export function GlassSurface({ className, ...props }: GlassSurfaceProps) {
  return <div className={cn("rb-glass-surface", className)} {...props} />;
}
