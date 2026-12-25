"use client";

import React, {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from "react";
import { HugeiconsIcon } from "@hugeicons/react";
import { Alert02Icon, Loading03Icon, RefreshIcon, Tick02Icon } from "@hugeicons/core-free-icons";
import { useGT } from "gt-react";
export type RefineFrameStatus = "queued" | "generating" | "refining" | "complete" | "error";

export interface RefineFrameProps {
  status?: RefineFrameStatus;
  children?: ReactNode;
  aspectRatio?: string;
  width?: number;
  radius?: number;
  background?: string;
  color?: string;
  stageDuration?: number;
  sweep?: boolean;
  showStatus?: boolean;
  hideAfter?: number;
  labels?: Partial<Record<RefineFrameStatus, string>>;
  retryLabel?: string;
  onRetry?: () => void;
  className?: string;
}

type Stage = { blur: number; sat: number; scale: number; opacity: number };
interface Sim {
  p: number;
  raf: number;
  last: number;
  key: string;
  w: number;
  h: number;
  levels: HTMLCanvasElement[];
  glint: CanvasGradient | null;
  sent: boolean;
}
interface Live {
  status: RefineFrameStatus;
  stageDuration: number;
  sweep: boolean;
  reduce: boolean;
}

const STAGES: Record<RefineFrameStatus, Stage> = {
  queued: { blur: 4, sat: 0.6, scale: 1.04, opacity: 0.55 },
  generating: { blur: 1.5, sat: 0.8, scale: 1.02, opacity: 0.85 },
  refining: { blur: 0.5, sat: 0.95, scale: 1.005, opacity: 1 },
  complete: { blur: 0, sat: 1, scale: 1, opacity: 1 },
  error: { blur: 2, sat: 0.5, scale: 1, opacity: 0.28 },
};
const TARGET: Partial<Record<RefineFrameStatus, number>> = {
  queued: 0,
  generating: 0.5,
  refining: 0.875,
  complete: 1,
};
const LEVELS = [48, 32, 20, 12, 8, 5, 3, 2, 1];
const EDGE = 28;
const STRIPS = 14;
const ACTIVE = new Set<string>(["queued", "generating", "refining"]);

const build = (s: Sim, canvas: HTMLCanvasElement, img: HTMLImageElement, dpr: number) => {
  const rect = canvas.getBoundingClientRect();
  const W = Math.max(1, Math.round(rect.width * dpr));
  const H = Math.max(1, Math.round(rect.height * dpr));
  const key = `${img.currentSrc}|${W}x${H}`;
  if (s.key === key) return;
  s.key = key;
  s.w = W;
  s.h = H;
  canvas.width = W;
  canvas.height = H;
  const iw = img.naturalWidth;
  const ih = img.naturalHeight;
  const cover = Math.max(W / iw, H / ih);
  const sw = W / cover;
  const sh = H / cover;
  const sx = (iw - sw) / 2;
  const sy = (ih - sh) / 2;
  const glint = canvas.getContext("2d")?.createLinearGradient(0, 0, W, 0) ?? null;
  if (glint) {
    const stops: [number, number][] = [
      [0, 0],
      [0.08, 0.1],
      [0.2, 0.7],
      [0.32, 1],
      [0.68, 1],
      [0.8, 0.7],
      [0.92, 0.1],
      [1, 0],
    ];
    for (const [at, a] of stops) {
      glint.addColorStop(at, `rgba(255, 255, 255, ${a})`);
    }
  }
  s.glint = glint;
  s.levels = LEVELS.map((block) => {
    const b = block === 1 ? 1 : Math.max(2, Math.round(block * dpr));
    const full = document.createElement("canvas");
    full.width = W;
    full.height = H;
    const fc = full.getContext("2d");
    if (!fc) return full;
    if (b === 1) {
      fc.imageSmoothingEnabled = true;
      fc.imageSmoothingQuality = "high";
      fc.drawImage(img, sx, sy, sw, sh, 0, 0, W, H);
      return full;
    }
    const small = document.createElement("canvas");
    small.width = Math.max(1, Math.round(W / b));
    small.height = Math.max(1, Math.round(H / b));
    const sc = small.getContext("2d");
    if (sc) {
      sc.imageSmoothingEnabled = true;
      sc.imageSmoothingQuality = "high";
      sc.drawImage(img, sx, sy, sw, sh, 0, 0, small.width, small.height);
    }
    fc.imageSmoothingEnabled = false;
    fc.drawImage(small, 0, 0, W, H);
    return full;
  });
};

const RefineFrame: React.FC<RefineFrameProps> = ({
  status = "generating",
  children,
  aspectRatio = "4 / 3",
  width = 320,
  radius = 16,
  background = "#27272a",
  color = "#f5f5f5",
  stageDuration = 400,
  sweep = true,
  showStatus = true,
  hideAfter = 1200,
  labels,
  retryLabel,
  onRetry,
  className = "",
}) => {
  const gt = useGT();
  const stage = STAGES[status] ?? STAGES.generating;
  const active = ACTIVE.has(status);
  const text: Record<RefineFrameStatus, string> = {
    queued: gt`Queued`,
    generating: gt`Generating`,
    refining: gt`Refining`,
    complete: gt`Ready`,
    error: gt`Failed`,
    ...labels,
  };
  const resolvedRetryLabel = retryLabel ?? gt`Retry`;
  const printRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const sim = useRef<Sim>({
    p: 0,
    raf: 0,
    last: 0,
    key: "",
    w: 0,
    h: 0,
    levels: [],
    glint: null,
    sent: false,
  });
  const live = useRef<Live>({ status, stageDuration, sweep, reduce: false });
  const [mosaic, setMosaic] = useState(false);
  const [resolved, setResolved] = useState(false);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- sync latest render settings into canvas rAF loop without restarting animation
  useLayoutEffect(() => {
    live.current.status = status;
    live.current.stageDuration = stageDuration;
    live.current.sweep = sweep;
  }, [status, stageDuration, sweep]);

  const [autoHiddenKey, setAutoHiddenKey] = useState<string | null>(null);
  const chipKey = `${status}:${hideAfter}`;
  const chip = showStatus && !(status === "complete" && hideAfter > 0 && autoHiddenKey === chipKey);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- synchronize imperative auto-hide timer for transient status badge
  useEffect(() => {
    clearTimeout(timer.current);
    if (showStatus && status === "complete" && hideAfter > 0) {
      const key = `${status}:${hideAfter}`;
      timer.current = setTimeout(() => setAutoHiddenKey(key), hideAfter);
    }
    return () => clearTimeout(timer.current);
  }, [status, showStatus, hideAfter]);

  const startLoop = () => {
    const step = (now: number) => {
      const s = sim.current;
      const c = live.current;
      const canvas = canvasRef.current;
      const img = printRef.current?.querySelector("img") as HTMLImageElement | null;
      if (!canvas || !img || !img.naturalWidth) {
        s.raf = 0;
        return;
      }
      const dt = Math.min(0.05, s.last ? (now - s.last) / 1000 : 0.016);
      s.last = now;
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      build(s, canvas, img, dpr);
      const n = s.levels.length - 1;
      const target = TARGET[c.status] ?? s.p;
      const rate = c.reduce ? 1e9 : 1 / (n * (c.stageDuration / 1000));
      const delta = rate * dt;
      if (target < s.p) s.p = target;
      else if (target - s.p <= delta) s.p = target;
      else s.p += delta;
      const ctx = canvas.getContext("2d");
      const baseLevel = s.levels[Math.min(n, Math.floor(s.p * n + 1e-6))];
      if (ctx && baseLevel) {
        const L = s.p * n;
        const i = Math.min(n, Math.floor(L + 1e-6));
        const frac = L - i;
        ctx.globalAlpha = 1;
        ctx.drawImage(baseLevel, 0, 0);
        const nextLevel = s.levels[i + 1];
        if (i < n && frac > 0 && nextLevel) {
          const edge = EDGE * dpr;
          const front = frac * (s.h + edge) - edge / 2;
          const top = Math.max(0, Math.floor(front - edge / 2));
          if (top > 0) ctx.drawImage(nextLevel, 0, 0, s.w, top, 0, 0, s.w, top);
          const sh = edge / STRIPS;
          for (let k = 0; k < STRIPS; k += 1) {
            const y = front - edge / 2 + k * sh;
            if (y + sh <= 0 || y >= s.h) continue;
            const t = 1 - (k + 0.5) / STRIPS;
            ctx.globalAlpha = t * t * (3 - 2 * t);
            const y0 = Math.max(0, y);
            const h0 = Math.min(s.h, y + sh) - y0;
            if (h0 > 0) ctx.drawImage(nextLevel, 0, y0, s.w, h0, 0, y0, s.w, h0);
          }
          ctx.globalAlpha = 1;
          if (c.sweep && !c.reduce && s.glint && front > 0 && front < s.h) {
            ctx.fillStyle = s.glint;
            ctx.globalAlpha = 0.12;
            ctx.fillRect(0, front - 2 * dpr, s.w, 4 * dpr);
            ctx.globalAlpha = 0.3;
            ctx.fillRect(0, front - dpr, s.w, 2 * dpr);
            ctx.globalAlpha = 1;
          }
        }
      }
      const done = s.p >= 1;
      if (done !== s.sent) {
        s.sent = done;
        setResolved(done);
      }
      const keep = (!c.reduce && ACTIVE.has(c.status)) || Math.abs(target - s.p) > 0.0005;
      s.raf = keep ? requestAnimationFrame(step) : 0;
      if (!keep) s.last = 0;
    };
    if (!sim.current.raf) sim.current.raf = requestAnimationFrame(step);
  };
  const startLoopRef = useRef(startLoop);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keep canvas loop starter ref updated without adding unstable function dependencies
  useLayoutEffect(() => {
    startLoopRef.current = startLoop;
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- subscribe to prefers-reduced-motion media query outside React
  useEffect(() => {
    const mq = window.matchMedia("(prefers-reduced-motion: reduce)");
    const sync = () => {
      live.current.reduce = mq.matches;
    };
    sync();
    mq.addEventListener("change", sync);
    return () => mq.removeEventListener("change", sync);
  }, []);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- inspect DOM img child load state and drive canvas mosaic refinement loop
  useEffect(() => {
    const img = printRef.current?.querySelector("img") as HTMLImageElement | null;
    if (!img) return undefined;
    let gone = false;
    const start = () => {
      if (gone) return;
      setMosaic(true);
      startLoopRef.current();
    };
    if (img.complete && img.naturalWidth) start();
    else img.addEventListener("load", start, { once: true });
    return () => {
      gone = true;
      img.removeEventListener("load", start);
    };
  }, []);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- wake canvas mosaic animation loop when status or dimensions change
  useEffect(() => {
    startLoopRef.current();
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- cancel pending requestAnimationFrame handle on unmount
  useEffect(() => {
    const s = sim.current;
    return () => cancelAnimationFrame(s.raf);
  }, []);

  const stageHidden = status !== "complete" && status !== "error" && mosaic;

  return (
    <div
      className={`rb-rf-root relative isolate overflow-hidden leading-none font-medium${className ? ` ${className}` : ""}`}
      role="img"
      aria-label={text[status] ?? status}
      aria-busy={active || undefined}
      data-status={status}
      data-active={active ? "" : undefined}
      data-sweep={sweep && active ? "" : undefined}
      data-mosaic={mosaic ? "" : undefined}
      data-resolved={mosaic && resolved ? "" : undefined}
      style={
        {
          "--rf-w": `${width}px`,
          "--rf-aspect": aspectRatio,
          "--rf-radius": `${radius}px`,
          "--rf-bg": background,
          "--rf-ink": color,
          "--rf-stage": `${stageDuration}ms`,
          "--rf-blur": `${mosaic ? 0 : stage.blur}px`,
          "--rf-sat": stage.sat,
          "--rf-scale": mosaic ? 1 : stage.scale,
          "--rf-opacity": stage.opacity,
        } as CSSProperties
      }
    >
      <div className="rb-rf-stage absolute inset-0" aria-hidden={stageHidden || undefined}>
        <div ref={printRef} className="rb-rf-content h-full w-full">
          {children}
        </div>
        <canvas
          ref={canvasRef}
          className="rb-rf-canvas pointer-events-none absolute inset-0 h-full w-full opacity-0"
        />
      </div>
      <div
        className="rb-rf-sweep pointer-events-none absolute inset-0 opacity-0"
        aria-hidden="true"
      />
      {chip ? (
        <div
          className="rb-rf-chip starting:translate-y-1 starting:opacity-0 pointer-events-none absolute bottom-2.5 left-2.5 inline-flex translate-y-0 items-center gap-1.5 pr-2.5 pl-2 opacity-100"
          aria-hidden="true"
        >
          <span
            className="rb-rf-chip-icon data-[kind=error]:text-destructive inline-flex"
            data-kind={active ? "spin" : status}
          >
            {status === "complete" ? (
              <HugeiconsIcon icon={Tick02Icon} size={13} strokeWidth={2.5} />
            ) : status === "error" ? (
              <HugeiconsIcon icon={Alert02Icon} size={13} strokeWidth={2.2} />
            ) : (
              <HugeiconsIcon icon={Loading03Icon} size={13} strokeWidth={2.2} />
            )}
          </span>
          <span key={status} className="rb-rf-chip-label">
            {text[status] ?? status}
          </span>
        </div>
      ) : null}
      {status === "error" && onRetry ? (
        <button
          type="button"
          className="rb-rf-retry starting:scale-95 starting:opacity-0 active:scale-95 motion-reduce:active:scale-100 absolute top-1/2 left-1/2 inline-flex h-8 -translate-x-1/2 -translate-y-1/2 cursor-pointer items-center gap-1.5 rounded-2xl border-0 pr-3.5 pl-3 font-medium opacity-100 outline-none"
          onClick={onRetry}
        >
          <HugeiconsIcon icon={RefreshIcon} size={14} strokeWidth={2.2} />
          <span>{resolvedRetryLabel}</span>
        </button>
      ) : null}
      <span className="sr-only" role="status">
        {text[status] ?? status}
      </span>
    </div>
  );
};

export default RefineFrame;
