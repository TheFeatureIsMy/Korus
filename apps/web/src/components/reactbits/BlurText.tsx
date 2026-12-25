import type { CSSProperties, HTMLAttributes } from "react";

import { cn } from "~/lib/utils";
import "./reactbits.css";

export interface BlurTextProps extends HTMLAttributes<HTMLSpanElement> {
  readonly text: string;
  readonly delayMs?: number | undefined;
}

/**
 * React Bits BlurText — one-shot soft blur-to-crisp entrance for hero titles
 * and empty-state prompts. Degrades to an immediate static render under
 * prefers-reduced-motion.
 */
export function BlurText({ text, delayMs = 0, className, style, ...props }: BlurTextProps) {
  const mergedStyle = {
    ...style,
    "--rb-blur-delay": `${delayMs}ms`,
  } as CSSProperties;

  return (
    <span className={cn("rb-blur-text inline-block", className)} style={mergedStyle} {...props}>
      {text}
    </span>
  );
}
