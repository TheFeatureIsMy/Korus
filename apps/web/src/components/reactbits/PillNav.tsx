import { useLayoutEffect, useRef, type ReactNode } from "react";

import { observeResize } from "~/lib/observeResize";
import { cn } from "~/lib/utils";
import "./reactbits.css";

export interface PillNavItem<T extends string> {
  readonly value: T;
  readonly label: ReactNode;
  readonly disabled?: boolean;
}

export interface PillNavProps<T extends string> {
  readonly items: readonly PillNavItem<T>[];
  readonly value: T;
  readonly onChange: (value: T) => void;
  readonly ariaLabel?: string;
  readonly className?: string;
  readonly size?: "sm" | "md";
}

/**
 * React Bits PillNav — segmented pill bar with a spring-animated sliding indicator.
 * Moves the indicator imperatively via transform/width so tab switches stay 60/120fps
 * without extra React re-renders.
 */
export function PillNav<T extends string>({
  items,
  value,
  onChange,
  ariaLabel,
  className,
  size = "sm",
}: PillNavProps<T>) {
  const navRef = useRef<HTMLDivElement>(null);
  const indicatorRef = useRef<HTMLSpanElement>(null);
  const buttonRefs = useRef<Record<string, HTMLButtonElement | null>>({});

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- measures active tab DOM geometry to glide the sliding pill indicator
  useLayoutEffect(() => {
    const sync = () => {
      const indicator = indicatorRef.current;
      const activeButton = buttonRefs.current[value];
      if (!indicator || !activeButton) return;
      indicator.style.width = `${activeButton.offsetWidth}px`;
      indicator.style.transform = `translateX(${activeButton.offsetLeft}px)`;
      indicator.style.opacity = "1";
    };
    sync();
    const nav = navRef.current;
    if (!nav) return;
    return observeResize(nav, sync);
  }, [value]);

  return (
    <div
      ref={navRef}
      role="tablist"
      aria-label={ariaLabel}
      className={cn(
        "relative inline-flex items-center gap-0.5 rounded-full border border-border/70 bg-muted/65 p-0.5",
        className,
      )}
    >
      <span
        ref={indicatorRef}
        aria-hidden="true"
        className="rb-pill-indicator pointer-events-none absolute top-0.5 bottom-0.5 left-0 rounded-full bg-background opacity-0 shadow-xs"
      />
      {items.map((item) => {
        const active = item.value === value;
        return (
          <button
            key={item.value}
            ref={(node) => {
              buttonRefs.current[item.value] = node;
            }}
            type="button"
            role="tab"
            aria-selected={active}
            disabled={item.disabled}
            onClick={() => onChange(item.value)}
            className={cn(
              "relative z-10 cursor-pointer rounded-full font-medium whitespace-nowrap transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset disabled:pointer-events-none disabled:opacity-50",
              size === "sm" ? "px-2.5 py-1 text-xs" : "px-3 py-1.5 text-sm",
              active ? "text-foreground" : "text-muted-foreground hover:text-foreground",
            )}
          >
            {item.label}
          </button>
        );
      })}
    </div>
  );
}
