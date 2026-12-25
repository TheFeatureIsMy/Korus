import { useEffect, useState } from "react";

import { cn } from "~/lib/utils";
import "./reactbits.css";

const DIGITS = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9] as const;

function defaultFormatCounter(n: number): string {
  return Math.round(n).toLocaleString();
}

export interface CounterProps {
  readonly value: number;
  readonly format?: (value: number) => string;
  readonly prefix?: string;
  readonly suffix?: string;
  readonly className?: string;
}

/**
 * React Bits Counter — mechanical odometer digit reels that roll vertically to
 * the target digits on mount or value updates. Static under prefers-reduced-motion.
 */
export function Counter({
  value,
  format = defaultFormatCounter,
  prefix,
  suffix,
  className,
}: CounterProps) {
  const [settled, setSettled] = useState(false);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- triggers one-shot odometer roll after first paint
  useEffect(() => {
    const id = requestAnimationFrame(() => setSettled(true));
    return () => cancelAnimationFrame(id);
  }, []);

  const formatted = format(Number.isFinite(value) ? value : 0);
  const seen = new Map<string, number>();
  const tokens = Array.from(formatted).map((char) => {
    const count = (seen.get(char) ?? 0) + 1;
    seen.set(char, count);
    return {
      id: `${char}-${count}`,
      char,
      digit: char >= "0" && char <= "9" ? Number(char) : null,
    };
  });

  return (
    <span className={cn("rb-counter inline-flex items-baseline tabular-nums", className)}>
      {prefix ? <span>{prefix}</span> : null}
      {tokens.map((token) => {
        if (token.digit !== null) {
          return (
            <span key={token.id} className="rb-counter-digit" aria-hidden="true">
              <span
                className="rb-counter-reel"
                style={{
                  transform: settled ? `translateY(-${token.digit * 1.2}em)` : "translateY(0)",
                }}
              >
                {DIGITS.map((d) => (
                  <span key={d}>{d}</span>
                ))}
              </span>
            </span>
          );
        }
        return (
          <span key={token.id} aria-hidden="true">
            {token.char}
          </span>
        );
      })}
      <span className="sr-only">
        {prefix ?? ""}
        {formatted}
        {suffix ?? ""}
      </span>
      {suffix ? <span>{suffix}</span> : null}
    </span>
  );
}
