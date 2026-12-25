import { useRef, type HTMLAttributes, type MouseEvent } from "react";

import { cn } from "~/lib/utils";

export interface SpotlightCardProps extends HTMLAttributes<HTMLDivElement> {
  readonly spotlightColor?: string;
  readonly spotlightEnabled?: boolean;
}

/**
 * React Bits SpotlightCard adapted for Korus surfaces.
 * Updates pointer coordinates via CSS variables to avoid per-frame React re-renders,
 * and clips the spotlight sheen on an inner inset layer so floating sibling actions
 * outside the card bounds are never clipped.
 */
export function SpotlightCard({
  children,
  className,
  spotlightColor = "color-mix(in srgb, var(--foreground) 8%, transparent)",
  spotlightEnabled = true,
  onMouseMove,
  onMouseEnter,
  onMouseLeave,
  ...props
}: SpotlightCardProps) {
  const cardRef = useRef<HTMLDivElement>(null);

  const handleMouseMove = (event: MouseEvent<HTMLDivElement>) => {
    onMouseMove?.(event);
    if (!spotlightEnabled || !cardRef.current) return;
    const rect = cardRef.current.getBoundingClientRect();
    cardRef.current.style.setProperty("--spotlight-x", `${event.clientX - rect.left}px`);
    cardRef.current.style.setProperty("--spotlight-y", `${event.clientY - rect.top}px`);
  };

  const handleMouseEnter = (event: MouseEvent<HTMLDivElement>) => {
    onMouseEnter?.(event);
    if (!spotlightEnabled || !cardRef.current) return;
    cardRef.current.style.setProperty("--spotlight-opacity", "1");
  };

  const handleMouseLeave = (event: MouseEvent<HTMLDivElement>) => {
    onMouseLeave?.(event);
    if (!cardRef.current) return;
    cardRef.current.style.setProperty("--spotlight-opacity", "0");
  };

  return (
    <div
      ref={cardRef}
      onMouseMove={handleMouseMove}
      onMouseEnter={handleMouseEnter}
      onMouseLeave={handleMouseLeave}
      className={cn("relative", className)}
      {...props}
    >
      {spotlightEnabled ? (
        <span
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 overflow-hidden rounded-[inherit] transition-opacity duration-300"
          style={{
            opacity: "var(--spotlight-opacity, 0)",
            background: `radial-gradient(240px circle at var(--spotlight-x, 50%) var(--spotlight-y, 50%), ${spotlightColor}, transparent 65%)`,
          }}
        />
      ) : null}
      {children}
    </div>
  );
}
