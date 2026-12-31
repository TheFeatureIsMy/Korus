import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { useStableCallback } from "~/hooks/useStableCallback";
import { observeResize } from "~/lib/observeResize";
import { cn } from "~/lib/utils";
import { observeVisibleAnimation } from "../../lib/visibleAnimation";
import {
  acquireThinkingEcgSession,
  buildEcgPathD,
  defaultEcgActivity,
  ECG_BASE_Y,
  ECG_DEFAULT_WIDTH,
  ECG_HEIGHT,
  ECG_LEFT_INSET,
  trimThinkingEcgSamples,
  type EcgActivity,
  type EcgSample,
} from "@t3tools/shared/thinkingEcg";

export interface ThinkingEcgProps {
  readonly state: "thinking" | "done" | "failed";
  readonly activity?: EcgActivity | undefined;
  readonly seedKey?: string | undefined;
  readonly sessionKey?: string | undefined;
  readonly className?: string | undefined;
}

const defaultActivity = defaultEcgActivity;

export function ThinkingEcg({ state, activity, seedKey, sessionKey, className }: ThinkingEcgProps) {
  const reactId = useId();
  const seed = seedKey ?? `ecg-${reactId}`;
  const effectiveSessionKey = sessionKey ?? seed;
  const rootRef = useRef<HTMLSpanElement | null>(null);
  const stageSvgRef = useRef<SVGSVGElement | null>(null);
  const overlaySvgRef = useRef<SVGSVGElement | null>(null);
  const pathRef = useRef<SVGPathElement | null>(null);
  const guideRef = useRef<SVGLineElement | null>(null);
  const penRef = useRef<SVGGElement | null>(null);

  const session = acquireThinkingEcgSession(
    effectiveSessionKey,
    seed,
    activity ?? defaultActivity(state),
  );

  const [initial] = useState(() => ({
    d: buildEcgPathD(session.samples, session.engine.simTime, session.engine.penX()),
    penTransform: `translate(${session.engine.penX().toFixed(2)} ${(ECG_BASE_Y - session.engine.currentV).toFixed(2)})`,
  }));
  const activityRef = useRef<EcgActivity>(activity ?? defaultActivity(state));

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Mirrors latest props into the ref read by the external rAF loop without re-rendering per frame.
  useEffect(() => {
    activityRef.current = activity ?? defaultActivity(state);
  }, [activity, state]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Syncs SVG viewBox and ResizeObserver to measured DOM width without resetting the shared live engine.
  useLayoutEffect(() => {
    const rootEl = rootRef.current;
    if (!rootEl) return;

    const syncViewport = (widthPx: number) => {
      const w = Math.max(48, widthPx);
      const { engine, samples } = session;
      engine.setViewportWidth(w);

      const viewBox = `0 0 ${w} ${ECG_HEIGHT}`;
      stageSvgRef.current?.setAttribute("viewBox", viewBox);
      overlaySvgRef.current?.setAttribute("viewBox", viewBox);
      const guide = guideRef.current;
      if (guide) guide.setAttribute("x2", w.toFixed(2));

      const pathEl = pathRef.current;
      const penEl = penRef.current;
      if (!pathEl || !penEl) return;
      const penX = engine.penX();
      pathEl.setAttribute("d", buildEcgPathD(samples, engine.simTime, penX));
      penEl.setAttribute(
        "transform",
        `translate(${penX.toFixed(2)} ${(ECG_BASE_Y - engine.currentV).toFixed(2)})`,
      );
    };

    syncViewport(rootEl.clientWidth || ECG_DEFAULT_WIDTH);
    return observeResize(rootEl, (entries) => {
      const nextWidth = entries[0]?.contentRect.width ?? rootEl.clientWidth;
      if (nextWidth > 24) syncViewport(nextWidth);
    });
  }, [session]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Drives SVG path/transform directly from the shared session engine via rAF + visibility observer; must stop rAF when leaving thinking or unmounting.
  useEffect(() => {
    if (state !== "thinking") return;
    const rootEl = rootRef.current;
    const pathEl = pathRef.current;
    const penEl = penRef.current;
    if (!rootEl || !pathEl || !penEl) return;

    const { engine, samples } = session;
    const scratch: EcgSample[] = [];
    const reduceMotionQuery = window.matchMedia("(prefers-reduced-motion: reduce)");
    const forcedColorsQuery = window.matchMedia("(forced-colors: active)");
    let rafId = 0;
    let running = false;
    let lastNow = 0;
    let lastMode = "";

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
      trimThinkingEcgSamples(samples, engine);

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
  }, [state, session]);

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
          x1={ECG_LEFT_INSET}
          y1={ECG_BASE_Y}
          x2={ECG_DEFAULT_WIDTH}
          y2={ECG_BASE_Y}
          stroke="currentColor"
          strokeWidth={1}
          className="thinking-ecg-guide"
          strokeOpacity={0.12}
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
