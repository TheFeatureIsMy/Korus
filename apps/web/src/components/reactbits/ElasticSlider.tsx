import { useRef, useState, type KeyboardEvent, type PointerEvent } from "react";

import { cn } from "~/lib/utils";
import "./reactbits.css";

export interface ElasticSliderProps {
  readonly id?: string;
  readonly value: number;
  readonly min: number;
  readonly max: number;
  readonly step?: number;
  readonly onChange: (value: number) => void;
  readonly ariaLabel?: string;
  readonly className?: string;
  readonly disabled?: boolean;
}

function clamp(val: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, val));
}

/**
 * React Bits ElasticSlider — tactile range slider with smooth track expansion
 * and subtle elastic stretch when dragged past bounds.
 */
export function ElasticSlider({
  id,
  value,
  min,
  max,
  step = 1,
  onChange,
  ariaLabel,
  className,
  disabled = false,
}: ElasticSliderProps) {
  const trackRef = useRef<HTMLDivElement>(null);
  const innerRef = useRef<HTMLDivElement>(null);
  const [dragging, setDragging] = useState(false);

  const range = Math.max(1e-6, max - min);
  const ratio = clamp((value - min) / range, 0, 1);

  const commitFromClientX = (clientX: number) => {
    const track = trackRef.current;
    if (!track) return;
    const rect = track.getBoundingClientRect();
    if (rect.width <= 0) return;
    const raw = (clientX - rect.left) / rect.width;
    const clamped = clamp(raw, 0, 1);
    const snapped = clamp(Math.round((min + clamped * range) / step) * step, min, max);
    if (innerRef.current) {
      const over = raw < 0 ? Math.max(-0.07, raw) : raw > 1 ? Math.min(0.07, raw - 1) : 0;
      innerRef.current.style.transform =
        over === 0 ? "" : `scaleX(${(1 + Math.abs(over) * 0.45).toFixed(3)}) translateX(${(over * 16).toFixed(1)}px)`;
    }
    if (snapped !== value) onChange(snapped);
  };

  const handlePointerDown = (event: PointerEvent<HTMLDivElement>) => {
    if (disabled) return;
    setDragging(true);
    event.currentTarget.setPointerCapture(event.pointerId);
    commitFromClientX(event.clientX);
  };

  const handlePointerMove = (event: PointerEvent<HTMLDivElement>) => {
    if (!dragging || disabled) return;
    commitFromClientX(event.clientX);
  };

  const handlePointerUp = () => {
    setDragging(false);
    if (innerRef.current) innerRef.current.style.transform = "";
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (disabled) return;
    if (event.key === "ArrowRight" || event.key === "ArrowUp") {
      event.preventDefault();
      onChange(clamp(value + step, min, max));
    } else if (event.key === "ArrowLeft" || event.key === "ArrowDown") {
      event.preventDefault();
      onChange(clamp(value - step, min, max));
    }
  };

  return (
    <div
      id={id}
      ref={trackRef}
      role="slider"
      tabIndex={disabled ? -1 : 0}
      aria-label={ariaLabel}
      aria-valuemin={min}
      aria-valuemax={max}
      aria-valuenow={value}
      aria-disabled={disabled || undefined}
      data-dragging={dragging ? "true" : undefined}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUp}
      onPointerCancel={handlePointerUp}
      onKeyDown={handleKeyDown}
      className={cn(
        "rb-elastic-slider relative flex h-6 w-full cursor-pointer touch-none items-center select-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset",
        disabled && "pointer-events-none opacity-50",
        className,
      )}
    >
      <div
        ref={innerRef}
        className="rb-elastic-slider-track w-full overflow-hidden rounded-full border border-border/70 bg-muted"
      >
        <div
          className="h-full rounded-full bg-primary transition-[width] duration-75"
          style={{ width: `${(ratio * 100).toFixed(2)}%` }}
        />
      </div>
    </div>
  );
}
