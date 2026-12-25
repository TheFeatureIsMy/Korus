import { useEffect, useRef } from "react";

interface GlobalSpark {
  x: number;
  y: number;
  angle: number;
  maxDist: number;
  born: number;
  color: string;
}

const SPARK_DURATION_MS = 280;
const INTERACTIVE_SELECTOR =
  'button, [role="tab"], [role="switch"], [role="radio"], [role="option"], [data-slot="button"], .rb-tilted-card';

/**
 * Global viewport ClickSpark overlay — renders an on-demand 280ms radial
 * micro-spark at click coordinates on interactive controls, with zero idle rAF.
 */
export function GlobalClickSpark() {
  const canvasRef = useRef<HTMLCanvasElement>(null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- attaches a single window click listener to paint short-lived canvas sparks
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    let sparks: GlobalSpark[] = [];
    let rafId = 0;
    let active = false;

    const activateCanvas = () => {
      if (active) return;
      active = true;
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      canvas.style.display = "block";
      canvas.width = Math.round(window.innerWidth * dpr);
      canvas.height = Math.round(window.innerHeight * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    };

    const deactivateCanvas = () => {
      if (!active) return;
      active = false;
      canvas.width = 0;
      canvas.height = 0;
      canvas.style.display = "none";
    };

    const resize = () => {
      if (!active) return;
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      canvas.width = Math.round(window.innerWidth * dpr);
      canvas.height = Math.round(window.innerHeight * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    };

    const draw = (now: number) => {
      ctx.clearRect(0, 0, window.innerWidth, window.innerHeight);
      sparks = sparks.filter((spark) => now - spark.born < SPARK_DURATION_MS);
      for (const spark of sparks) {
        const progress = (now - spark.born) / SPARK_DURATION_MS;
        const eased = 1 - Math.pow(1 - progress, 3);
        const r1 = eased * spark.maxDist;
        const r2 = r1 + (1 - progress) * 6;
        ctx.strokeStyle = spark.color;
        ctx.globalAlpha = 1 - progress;
        ctx.lineWidth = 1.6;
        ctx.lineCap = "round";
        ctx.beginPath();
        ctx.moveTo(spark.x + Math.cos(spark.angle) * r1, spark.y + Math.sin(spark.angle) * r1);
        ctx.lineTo(spark.x + Math.cos(spark.angle) * r2, spark.y + Math.sin(spark.angle) * r2);
        ctx.stroke();
      }
      ctx.globalAlpha = 1;
      if (sparks.length > 0) {
        rafId = window.requestAnimationFrame(draw);
      } else {
        rafId = 0;
        deactivateCanvas();
      }
    };

    const onClick = (event: MouseEvent) => {
      if (event.detail === 0) return;
      if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
      const target = event.target;
      if (!(target instanceof Element)) return;
      if (target.closest('[data-click-spark="local"]')) return;
      if (!target.closest(INTERACTIVE_SELECTOR)) return;

      activateCanvas();
      const styles = getComputedStyle(document.documentElement);
      const color = styles.getPropertyValue("--primary").trim() || "#2563eb";
      const born = performance.now();
      const count = 8;
      for (let i = 0; i < count; i++) {
        const angle = (Math.PI * 2 * i) / count + (Math.random() - 0.5) * 0.25;
        sparks.push({
          x: event.clientX,
          y: event.clientY,
          angle,
          maxDist: 14 + Math.random() * 6,
          born,
          color,
        });
      }
      if (rafId === 0) {
        rafId = window.requestAnimationFrame(draw);
      }
    };

    canvas.style.display = "none";
    window.addEventListener("resize", resize);
    document.addEventListener("click", onClick, true);
    return () => {
      window.removeEventListener("resize", resize);
      document.removeEventListener("click", onClick, true);
      if (rafId !== 0) window.cancelAnimationFrame(rafId);
      deactivateCanvas();
    };
  }, []);

  return (
    <canvas
      ref={canvasRef}
      aria-hidden="true"
      className="pointer-events-none fixed inset-0 z-[150] h-dvh w-dvw"
    />
  );
}
