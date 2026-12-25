import { useEffect, useRef, type HTMLAttributes, type MouseEvent } from "react";

import { cn } from "~/lib/utils";

interface Spark {
  readonly x: number;
  readonly y: number;
  readonly angle: number;
  readonly maxRadius: number;
  readonly born: number;
}

export interface ClickSparkProps extends HTMLAttributes<HTMLDivElement> {
  readonly sparkCount?: number;
  readonly sparkRadius?: number;
  readonly durationMs?: number;
  readonly disabled?: boolean;
}

/**
 * React Bits ClickSpark — subtle, zero-idle-cost micro-spark burst on click
 * while keeping the wrapped button rock-solid in place.
 */
export function ClickSpark({
  children,
  className,
  sparkCount = 6,
  sparkRadius = 15,
  durationMs = 260,
  disabled = false,
  onClick,
  ...props
}: ClickSparkProps) {
  const hostRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const sparksRef = useRef<Spark[]>([]);
  const rafRef = useRef<number>(0);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- cancel pending requestAnimationFrame handle on unmount
  useEffect(() => {
    return () => {
      if (rafRef.current !== 0) {
        cancelAnimationFrame(rafRef.current);
        rafRef.current = 0;
      }
    };
  }, []);

  const handleClick = (event: MouseEvent<HTMLDivElement>) => {
    onClick?.(event);
    if (disabled || event.detail === 0) return;
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const host = hostRef.current;
    const canvas = canvasRef.current;
    if (!host || !canvas) return;
    const rect = host.getBoundingClientRect();
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const pad = sparkRadius + 6;
    const width = Math.ceil(rect.width + pad * 2);
    const height = Math.ceil(rect.height + pad * 2);
    const pixelWidth = Math.round(width * dpr);
    const pixelHeight = Math.round(height * dpr);
    if (canvas.width !== pixelWidth || canvas.height !== pixelHeight) {
      canvas.width = pixelWidth;
      canvas.height = pixelHeight;
      canvas.style.width = `${width}px`;
      canvas.style.height = `${height}px`;
    }
    const cx = event.clientX - rect.left + pad;
    const cy = event.clientY - rect.top + pad;
    const now = performance.now();
    for (let i = 0; i < sparkCount; i += 1) {
      const angle = (Math.PI * 2 * i) / sparkCount + (Math.random() - 0.5) * 0.25;
      sparksRef.current.push({
        x: cx,
        y: cy,
        angle,
        maxRadius: sparkRadius * (0.8 + Math.random() * 0.35),
        born: now,
      });
    }

    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    const color = getComputedStyle(host).getPropertyValue("--primary").trim() || "currentColor";

    const draw = (ts: number) => {
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, width, height);
      sparksRef.current = sparksRef.current.filter((s) => ts - s.born < durationMs);
      for (const s of sparksRef.current) {
        const p = (ts - s.born) / durationMs;
        const ease = 1 - (1 - p) ** 3;
        const r1 = ease * s.maxRadius;
        const r2 = r1 + (1 - p) * 5;
        ctx.strokeStyle = color;
        ctx.globalAlpha = Math.max(0, 0.85 * (1 - p));
        ctx.lineWidth = 1.5;
        ctx.lineCap = "round";
        ctx.beginPath();
        ctx.moveTo(s.x + Math.cos(s.angle) * r1, s.y + Math.sin(s.angle) * r1);
        ctx.lineTo(s.x + Math.cos(s.angle) * r2, s.y + Math.sin(s.angle) * r2);
        ctx.stroke();
      }
      if (sparksRef.current.length > 0) {
        rafRef.current = requestAnimationFrame(draw);
      } else {
        rafRef.current = 0;
        ctx.clearRect(0, 0, width, height);
      }
    };

    if (rafRef.current === 0) {
      rafRef.current = requestAnimationFrame(draw);
    }
  };

  return (
    <div
      ref={hostRef}
      data-click-spark="local"
      onClick={handleClick}
      className={cn("relative inline-flex", className)}
      {...props}
    >
      <canvas
        ref={canvasRef}
        aria-hidden="true"
        className="pointer-events-none absolute top-1/2 left-1/2 z-50 -translate-x-1/2 -translate-y-1/2"
      />
      {children}
    </div>
  );
}
