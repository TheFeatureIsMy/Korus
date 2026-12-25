import type { HTMLAttributes } from "react";

import { cn } from "~/lib/utils";
import "./reactbits.css";

export interface ShinyTextProps extends HTMLAttributes<HTMLSpanElement> {
  readonly active?: boolean;
}

/**
 * React Bits ShinyText — subtle light sweep across active/working status text.
 * Stops animating immediately when active=false or under prefers-reduced-motion.
 */
export function ShinyText({ active = true, className, ...props }: ShinyTextProps) {
  return (
    <span
      data-shiny={active ? "true" : undefined}
      className={cn(active && "rb-shiny-text", className)}
      {...props}
    />
  );
}
