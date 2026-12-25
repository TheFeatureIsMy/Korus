import { useLayoutEffect, useRef, type HTMLAttributes } from "react";

import { cn } from "~/lib/utils";
import "./reactbits.css";

export interface AnimatedListProps extends HTMLAttributes<HTMLDivElement> {
  /** Index or selector key of the currently highlighted item inside the list. */
  readonly activeKey?: string | number | null | undefined;
  /** CSS selector matching selectable rows inside this container. Defaults to `[data-selected="true"], [aria-selected="true"], [data-highlighted]`. */
  readonly activeSelector?: string | undefined;
}

const DEFAULT_ACTIVE_SELECTOR =
  '[data-selected="true"], [aria-selected="true"], [data-highlighted="true"]';

/**
 * React Bits AnimatedList — renders a sliding highlight pill behind the active
 * row in command menus, model lists, and sidebar sections using transform-only
 * geometry tracking so keyboard/pointer navigation feels silky at 120fps.
 */
export function AnimatedList({
  activeKey,
  activeSelector = DEFAULT_ACTIVE_SELECTOR,
  children,
  className,
  ...props
}: AnimatedListProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const indicatorRef = useRef<HTMLDivElement>(null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- syncs sliding highlight pill DOM geometry with the active list item after render
  useLayoutEffect(() => {
    const container = containerRef.current;
    const indicator = indicatorRef.current;
    if (!container || !indicator) return;

    const activeRow = container.querySelector<HTMLElement>(activeSelector);
    if (!activeRow) {
      indicator.style.opacity = "0";
      return;
    }

    const containerRect = container.getBoundingClientRect();
    const rowRect = activeRow.getBoundingClientRect();
    const top = rowRect.top - containerRect.top + container.scrollTop;
    const left = rowRect.left - containerRect.left;

    indicator.style.width = `${rowRect.width}px`;
    indicator.style.height = `${rowRect.height}px`;
    indicator.style.transform = `translate3d(${left}px, ${top}px, 0)`;
    indicator.style.opacity = "1";
  });

  return (
    <div
      ref={containerRef}
      data-active-key={activeKey ?? undefined}
      className={cn("relative isolate", className)}
      {...props}
    >
      <div
        ref={indicatorRef}
        aria-hidden="true"
        className="rb-anim-list-highlight pointer-events-none absolute top-0 left-0 z-0 rounded-lg bg-accent/85 opacity-0"
      />
      <div className="relative z-10">{children}</div>
    </div>
  );
}
