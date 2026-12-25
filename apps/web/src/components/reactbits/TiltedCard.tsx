import { useRef, type HTMLAttributes, type MouseEvent } from "react";

import { cn } from "~/lib/utils";
import "./reactbits.css";

export interface TiltedCardProps extends HTMLAttributes<HTMLDivElement> {
  readonly maxTiltDeg?: number;
  readonly borderGlow?: boolean;
  readonly disabled?: boolean;
}

/**
 * React Bits TiltedCard + BorderGlow — subtle 3D perspective tilt paired with a
 * cursor-following 1px hairline border glow. Updates DOM style variables directly
 * so pointer movement causes zero React re-renders.
 */
export function TiltedCard({
  children,
  className,
  maxTiltDeg = 4,
  borderGlow = true,
  disabled = false,
  onMouseMove,
  onMouseLeave,
  ...props
}: TiltedCardProps) {
  const cardRef = useRef<HTMLDivElement>(null);

  const handleMouseMove = (event: MouseEvent<HTMLDivElement>) => {
    onMouseMove?.(event);
    if (disabled || !cardRef.current) return;
    const rect = cardRef.current.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    const px = (event.clientX - rect.left) / rect.width;
    const py = (event.clientY - rect.top) / rect.height;
    const rx = (0.5 - py) * maxTiltDeg * 2;
    const ry = (px - 0.5) * maxTiltDeg * 2;
    cardRef.current.style.setProperty("--rb-tilt-rx", `${rx.toFixed(2)}deg`);
    cardRef.current.style.setProperty("--rb-tilt-ry", `${ry.toFixed(2)}deg`);
    cardRef.current.style.setProperty("--rb-glow-x", `${event.clientX - rect.left}px`);
    cardRef.current.style.setProperty("--rb-glow-y", `${event.clientY - rect.top}px`);
    cardRef.current.style.setProperty("--rb-glow-o", "0.75");
  };

  const handleMouseLeave = (event: MouseEvent<HTMLDivElement>) => {
    onMouseLeave?.(event);
    if (!cardRef.current) return;
    cardRef.current.style.setProperty("--rb-tilt-rx", "0deg");
    cardRef.current.style.setProperty("--rb-tilt-ry", "0deg");
    cardRef.current.style.setProperty("--rb-glow-o", "0");
  };

  return (
    <div
      ref={cardRef}
      data-border-glow={borderGlow ? "true" : undefined}
      onMouseMove={handleMouseMove}
      onMouseLeave={handleMouseLeave}
      className={cn("rb-tilted-card relative", className)}
      {...props}
    >
      {children}
    </div>
  );
}
