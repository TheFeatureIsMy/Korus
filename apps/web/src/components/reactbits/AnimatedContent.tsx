import type { CSSProperties, HTMLAttributes } from "react";

import { cn } from "~/lib/utils";
import "./reactbits.css";

export interface AnimatedContentProps extends HTMLAttributes<HTMLDivElement> {
  readonly delayMs?: number;
  readonly distancePx?: number;
}

/**
 * React Bits AnimatedContent — one-shot spring reveal for page/tab switches
 * and staggered sections. Falls back to static render under prefers-reduced-motion.
 */
export function AnimatedContent({
  children,
  className,
  delayMs = 0,
  distancePx = 10,
  style,
  ...props
}: AnimatedContentProps) {
  const mergedStyle = {
    ...style,
    "--rb-anim-delay": `${delayMs}ms`,
    "--rb-anim-distance": `${distancePx}px`,
  } as CSSProperties;

  return (
    <div className={cn("rb-anim-content", className)} style={mergedStyle} {...props}>
      {children}
    </div>
  );
}
