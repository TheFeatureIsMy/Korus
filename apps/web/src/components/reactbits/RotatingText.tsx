import { useEffect, useState } from "react";

import { cn } from "~/lib/utils";
import "./reactbits.css";

export interface RotatingTextProps {
  readonly words: readonly string[];
  readonly intervalMs?: number;
  readonly className?: string;
}

/**
 * React Bits RotatingText — inline tinted pill that smoothly swaps verbs on an
 * interval with a spring vertical entrance. Stays static under prefers-reduced-motion.
 */
export function RotatingText({ words, intervalMs = 2600, className }: RotatingTextProps) {
  const [index, setIndex] = useState(0);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- advances the rotating word index on a timer when motion is permitted and page is visible
  useEffect(() => {
    if (words.length <= 1) return;
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    let id = 0;
    const start = () => {
      if (id !== 0 || document.hidden) return;
      id = window.setInterval(() => {
        setIndex((current) => (current + 1) % words.length);
      }, intervalMs);
    };
    const stop = () => {
      if (id === 0) return;
      window.clearInterval(id);
      id = 0;
    };
    const onVisibility = () => {
      if (document.hidden) stop();
      else start();
    };
    start();
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      stop();
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [words.length, intervalMs]);

  const activeWord = words[index % Math.max(words.length, 1)] ?? "";

  return (
    <span className={cn("rb-rot-wrap", className)}>
      {words.map((word) => (
        <span
          key={word}
          aria-hidden="true"
          className="invisible pointer-events-none col-start-1 row-start-1 select-none"
        >
          {word}
        </span>
      ))}
      <span key={`${activeWord}-${index}`} className="rb-rot-word col-start-1 row-start-1">
        {activeWord}
      </span>
    </span>
  );
}
