import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { useStableCallback } from "~/hooks/useStableCallback";
import { observeResize } from "~/lib/observeResize";
import { cn } from "~/lib/utils";
import { observeVisibleAnimation } from "../../lib/visibleAnimation";
import {
  buildEcgPathD,
  createPrimedEcgTrace,
  defaultEcgActivity,
  ECG_BASE_Y,
  ECG_DEFAULT_WIDTH,
  ECG_HEIGHT,
  ECG_SPEED_PX_PER_SEC,
  type EcgActivity,
  type EcgSample,
  type ThinkingEcgEngine,
} from "@t3tools/shared/thinkingEcg";

export interface ThinkingEcgProps {
  readonly state: "thinking" | "done" | "failed";
  readonly activity?: EcgActivity | undefined;
  readonly seedKey?: string | undefined;
  readonly className?: string | undefined;
}

const defaultActivity = defaultEcgActivity;

export function ThinkingEcg({ state, activity, seedKey, className }: ThinkingEcgProps) {
  const reactId = useId();
  const seed = seedKey ?? `ecg-${reactId}`;
  const rootRef = useRef<HTMLSpanElement | null>(null);
  const stageSvgRef = useRef<SVGSVGElement | null>(null);
  const overlaySvgRef = useRef<SVGSVGElement | null>(null);
  const pathRef = useRef<SVGPathElement | null>(null);
  const guideRef = useRef<SVGLineElement | null>(null);
  const penRef = useRef<SVGGElement | null>(null);

  // Initial trace is constant across re-renders so React never overwrites imperative d/transform updates.
  const [initial] = useState(() => {
    const primed = createPrimedEcgTrace(seed, activity ?? defaultActivity(state), {
      liveGrowth: state === "thinking",
    });
    return {
      engine: primed.engine,
      samples: primed.samples,
      d: buildEcgPathD(primed.samples, primed.simTime, primed.engine.penX()),
      penTransform: `translate(${primed.engine.penX().toFixed(2)} ${(ECG_BASE_Y - primed.currentV).toFixed(2)})`,
    };
  });

  const engineRef = useRef<ThinkingEcgEngine>(initial.engine);
  const samplesRef = useRef<EcgSample[]>(initial.samples);
  const activityRef = useRef<EcgActivity>(activity ?? defaultActivity(state));

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Mirrors latest props into the ref read by the external rAF loop without re-rendering per frame.
  useEffect(() => {
    activityRef.current = activity ?? defaultActivity(state);
  }, [activity, state]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Syncs SVG viewBox, primed trace, and ResizeObserver to the measured DOM width before paint.
  useLayoutEffect(() => {
    const rootEl = rootRef.current;
    if (!rootEl) return;

    const syncViewport = (widthPx: number, reprimeStatic: boolean) => {
      const w = Math.max(48, widthPx);
      let engine = engineRef.current;
      if (reprimeStatic && rootEl.dataset.state !== "thinking") {
        const primed = createPrimedEcgTrace(seed, activityRef.current, {
          widthPx: w,
          liveGrowth: false,
        });
        engineRef.current = primed.engine;
        samplesRef.current = primed.samples;
        engine = primed.engine;
      } else {
        engine.setViewportWidth(w);
      }

      const viewBox = `0 0 ${w} ${ECG_HEIGHT}`;
      stageSvgRef.current?.setAttribute("viewBox", viewBox);
      overlaySvgRef.current?.setAttribute("viewBox", viewBox);
      const guide = guideRef.current;
      if (guide) {
        guide.setAttribute("x2", w.toFixed(2));
        const aheadPx = engine.penTravelTargetPx() - engine.penOffsetPx;
        guide.setAttribute("stroke-opacity", aheadPx > 6 ? "0.2" : "0");
      }

      const pathEl = pathRef.current;
      const penEl = penRef.current;
      if (!pathEl || !penEl) return;
      const penX = engine.penX();
      pathEl.setAttribute("d", buildEcgPathD(samplesRef.current, engine.simTime, penX));
      penEl.setAttribute(
        "transform",
        `translate(${penX.toFixed(2)} ${(ECG_BASE_Y - engine.currentV).toFixed(2)})`,
      );
      if (guide) guide.setAttribute("x1", penX.toFixed(2));
    };

    syncViewport(rootEl.clientWidth || ECG_DEFAULT_WIDTH, true);
    return observeResize(rootEl, (entries) => {
      const nextWidth = entries[0]?.contentRect.width ?? rootEl.clientWidth;
      if (nextWidth > 24) syncViewport(nextWidth, true);
    });
  }, [seed]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Drives SVG path/transform directly from the simulation engine via rAF + visibility observer; must stop rAF when leaving thinking or unmounting.
  useEffect(() => {
    if (state !== "thinking") return;
    const rootEl = rootRef.current;
    const pathEl = pathRef.current;
    const penEl = penRef.current;
    if (!rootEl || !pathEl || !penEl) return;

    const engine = engineRef.current;
    let samples = samplesRef.current;
    const scratch: EcgSample[] = [];
    const reduceMotionQuery = window.matchMedia("(prefers-reduced-motion: reduce)");
    const forcedColorsQuery = window.matchMedia("(forced-colors: active)");
    let rafId = 0;
    let running = false;
    let lastNow = 0;
    let lastMode = "";
    let guideVisible = engine.penTravelTargetPx() - engine.penOffsetPx > 6;

    const canRun = () => {
      if (rootEl.style.getPropertyValue("--visible-animation-state").trim() !== "running") {
        return false;
      }
      if (document.visibilityState !== "visible") return false;
      if (reduceMotionQuery.matches || forcedColorsQuery.matches) return false;
      return true;
    };

    const draw = () => {
      const penX = engine.penX();
      pathEl.setAttribute("d", buildEcgPathD(samples, engine.simTime, penX));
      penEl.setAttribute(
        "transform",
        `translate(${penX.toFixed(2)} ${(ECG_BASE_Y - engine.currentV).toFixed(2)})`,
      );
      const guide = guideRef.current;
      if (guide) {
        const nextGuideVisible = engine.penTravelTargetPx() - engine.penOffsetPx > 6;
        if (nextGuideVisible !== guideVisible) {
          guideVisible = nextGuideVisible;
          guide.setAttribute("stroke-opacity", nextGuideVisible ? "0.2" : "0");
        }
        guide.setAttribute("x1", penX.toFixed(2));
      }
    };

    const frame = (now: number) => {
      if (!running) return;
      if (!canRun()) {
        running = false;
        return;
      }
      const dt = lastNow === 0 ? 1 / 60 : Math.min(0.05, Math.max(0.001, (now - lastNow) / 1000));
      lastNow = now;
      engine.updateActivity(activityRef.current);
      scratch.length = 0;
      engine.advance(dt, scratch);
      for (let i = 0; i < scratch.length; i += 1) samples.push(scratch[i]!);

      const minT = engine.simTime - engine.penOffsetPx / ECG_SPEED_PX_PER_SEC - 0.12;
      let cut = 0;
      while (cut < samples.length - 1 && samples[cut + 1]!.t < minT) cut += 1;
      if (cut > 60) {
        samples = samples.slice(cut);
        samplesRef.current = samples;
      }

      draw();
      const mode = engine.targets().mode;
      if (mode !== lastMode) {
        lastMode = mode;
        rootEl.dataset.ecgMode = mode;
      }
      rafId = window.requestAnimationFrame(frame);
    };

    const startLoop = () => {
      if (running || !canRun()) return;
      running = true;
      lastNow = 0;
      rafId = window.requestAnimationFrame(frame);
    };

    const stopLoop = () => {
      if (!running) return;
      running = false;
      window.cancelAnimationFrame(rafId);
    };

    const syncLoop = () => {
      if (canRun()) startLoop();
      else stopLoop();
    };

    const observer = new MutationObserver(syncLoop);
    observer.observe(rootEl, { attributes: true, attributeFilter: ["style"] });
    document.addEventListener("visibilitychange", syncLoop);
    reduceMotionQuery.addEventListener("change", syncLoop);
    forcedColorsQuery.addEventListener("change", syncLoop);
    syncLoop();

    return () => {
      stopLoop();
      observer.disconnect();
      document.removeEventListener("visibilitychange", syncLoop);
      reduceMotionQuery.removeEventListener("change", syncLoop);
      forcedColorsQuery.removeEventListener("change", syncLoop);
    };
  }, [state]);

  const attachRoot = useStableCallback((el: HTMLSpanElement | null) => {
    rootRef.current = el;
    if (!el) return;
    return observeVisibleAnimation(el);
  });

  return (
    <span
      ref={attachRoot}
      aria-hidden="true"
      data-slot="thinking-ecg"
      data-state={state}
      className={cn(
        "thinking-ecg relative block h-[24px] min-w-0 flex-1 self-center",
        state === "thinking"
          ? "text-primary"
          : state === "failed"
            ? "text-destructive/75"
            : "text-primary/50",
        className,
      )}
    >
      <svg
        ref={stageSvgRef}
        viewBox={`0 0 ${ECG_DEFAULT_WIDTH} ${ECG_HEIGHT}`}
        className="thinking-ecg-stage block h-full w-full overflow-hidden"
      >
        <path
          ref={pathRef}
          d={initial.d}
          fill="none"
          stroke="currentColor"
          strokeWidth={1.4}
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
      <svg
        ref={overlaySvgRef}
        viewBox={`0 0 ${ECG_DEFAULT_WIDTH} ${ECG_HEIGHT}`}
        className="pointer-events-none absolute inset-0 block h-full w-full overflow-hidden"
      >
        <line
          ref={guideRef}
          x1={initial.engine.penX()}
          y1={ECG_BASE_Y}
          x2={ECG_DEFAULT_WIDTH}
          y2={ECG_BASE_Y}
          stroke="currentColor"
          strokeWidth={1}
          strokeDasharray="2 4"
          className="thinking-ecg-guide"
          strokeOpacity={0.2}
        />
        <g
          ref={penRef}
          transform={initial.penTransform}
          style={state === "thinking" ? undefined : { display: "none" }}
        >
          <circle r={4.2} fill="currentColor" className="thinking-ecg-pen-halo" />
          <circle r={1.9} fill="currentColor" />
        </g>
      </svg>
    </span>
  );
}
