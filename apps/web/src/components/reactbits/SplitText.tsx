import type { CSSProperties } from "react";

import { cn } from "~/lib/utils";
import "./reactbits.css";

export interface SplitTextProps {
  readonly text: string;
  readonly className?: string;
  readonly staggerMs?: number;
}

/**
 * React Bits SplitText — crisp one-shot staggered character entrance for hero
 * and page headings. Respects prefers-reduced-motion.
 */
export function SplitText({ text, className, staggerMs = 22 }: SplitTextProps) {
  const seen = new Map<string, number>();
  const chars = Array.from(text).map((char, order) => {
    const count = (seen.get(char) ?? 0) + 1;
    seen.set(char, count);
    return {
      id: `${char}-${count}`,
      char,
      order,
    };
  });

  return (
    <span className={cn("inline", className)} aria-label={text}>
      {chars.map((item) => (
        <span
          key={item.id}
          aria-hidden="true"
          className="rb-split-char"
          style={
            {
              "--rb-split-delay": `${Math.min(item.order, 24) * staggerMs}ms`,
            } as CSSProperties
          }
        >
          {item.char === " " ? "\u00A0" : item.char}
        </span>
      ))}
    </span>
  );
}
