import { memo, useEffect, useMemo, useRef, useState, type ComponentProps } from "react";
import { View, type ViewRef } from "nitro-ui-renderer";
import {
  createPrimedEcgTrace,
  defaultEcgActivity,
  ECG_BASE_Y,
  ECG_DEFAULT_WIDTH,
  ECG_HEIGHT,
  ECG_LEFT_INSET,
  ECG_SPEED_PX_PER_SEC,
  type EcgActivity,
  type EcgSample,
} from "@t3tools/shared/thinkingEcg";
import { useAppForeground, useIsFocused } from "../../lib/screenState.ts";
import { useTheme } from "../../ui/theme.ts";

const MAX_SEGMENTS = 64;
const SEG_BASE_W = 4;
const SEG_H = 1.4;
const GUIDE_DASH_COUNT = 4;
const GUIDE_DASH_W = 2;
const GUIDE_DASH_STEP = 6;
const HALO_SIZE = 8.4;
const DOT_SIZE = 3.8;
const MAX_PTS = 8192;
const RAD_TO_DEG = 180 / Math.PI;

const ROOT_LAYOUT = { flex: 1, height: ECG_HEIGHT, overflow: "hidden" } as const;
const SEG_LAYOUT = {
  position: "absolute",
  left: 0,
  top: 0,
  width: SEG_BASE_W,
  height: SEG_H,
} as const;
const DASH_LAYOUT = {
  position: "absolute",
  left: 0,
  top: 0,
  width: GUIDE_DASH_W,
  height: 1,
} as const;
const HALO_LAYOUT = {
  position: "absolute",
  left: 0,
  top: 0,
  width: HALO_SIZE,
  height: HALO_SIZE,
} as const;
const DOT_LAYOUT = {
  position: "absolute",
  left: 0,
  top: 0,
  width: DOT_SIZE,
  height: DOT_SIZE,
} as const;

const SEGMENT_INDICES = Array.from({ length: MAX_SEGMENTS }, (_, i) => i);
const DASH_INDICES = Array.from({ length: GUIDE_DASH_COUNT }, (_, i) => i);

const xsBuf = new Float64Array(MAX_PTS);
const ysBuf = new Float64Array(MAX_PTS);
const keepBuf = new Uint8Array(MAX_PTS);
const stackBuf = new Int32Array(MAX_PTS * 2);
const keptBuf = new Int32Array(MAX_PTS);

// Vertical (not perpendicular) deviation: perpendicular error on steep QRS slopes hides multi-px vertical spikes.
function rdpCount(n: number, eps: number): number {
  if (n <= 0) return 0;
  if (n <= 2) {
    for (let i = 0; i < n; i += 1) keptBuf[i] = i;
    return n;
  }
  keepBuf.fill(0, 0, n);
  keepBuf[0] = 1;
  keepBuf[n - 1] = 1;
  const epsSq = eps * eps;
  let sp = 0;
  stackBuf[sp++] = 0;
  stackBuf[sp++] = n - 1;

  while (sp > 0) {
    const b = stackBuf[--sp]!;
    const a = stackBuf[--sp]!;
    if (b - a <= 1) continue;
    const ax = xsBuf[a]!;
    const ay = ysBuf[a]!;
    const dx = xsBuf[b]! - ax;
    const slope = dx !== 0 ? (ysBuf[b]! - ay) / dx : 0;
    let maxD2 = epsSq;
    let bestIdx = -1;
    for (let i = a + 1; i < b; i += 1) {
      const err = ysBuf[i]! - (ay + (xsBuf[i]! - ax) * slope);
      const d2 = err * err;
      if (d2 > maxD2) {
        maxD2 = d2;
        bestIdx = i;
      }
    }
    if (bestIdx > 0) {
      keepBuf[bestIdx] = 1;
      stackBuf[sp++] = a;
      stackBuf[sp++] = bestIdx;
      stackBuf[sp++] = bestIdx;
      stackBuf[sp++] = b;
    }
  }

  let count = 0;
  for (let i = 0; i < n; i += 1) {
    if (keepBuf[i] === 1) keptBuf[count++] = i;
  }
  return count;
}

function simplifyToCap(n: number, maxSegments: number, initialEps: number): number {
  if (n <= 2) return rdpCount(n, initialEps);
  const initialCount = rdpCount(n, initialEps);
  if (initialCount - 1 <= maxSegments) return initialCount;
  let lo = initialEps;
  let hi = initialEps * 2;
  while (hi < 1e5 && rdpCount(n, hi) - 1 > maxSegments) {
    lo = hi;
    hi *= 2;
  }
  for (let k = 0; k < 5; k += 1) {
    const mid = (lo + hi) * 0.5;
    if (rdpCount(n, mid) - 1 <= maxSegments) hi = mid;
    else lo = mid;
  }
  return rdpCount(n, hi);
}

function buildVisiblePoints(
  samples: ReadonlyArray<EcgSample>,
  simTime: number,
  rightX: number,
  currentV: number,
): number {
  const minT = simTime - (rightX - ECG_LEFT_INSET) / ECG_SPEED_PX_PER_SEC;
  const len = samples.length;
  let lo = 0;
  let hi = len;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (samples[mid]!.t < minT) lo = mid + 1;
    else hi = mid;
  }

  let n = 0;
  if (len > 0) {
    if (lo === 0) {
      const s0 = samples[0]!;
      const x0 = Math.max(ECG_LEFT_INSET, rightX - (simTime - s0.t) * ECG_SPEED_PX_PER_SEC);
      xsBuf[n] = x0;
      ysBuf[n] = ECG_BASE_Y - s0.v;
      n += 1;
    } else {
      const a = samples[lo - 1]!;
      const b = samples[lo]!;
      const span = b.t - a.t;
      const frac = span > 1e-9 ? (minT - a.t) / span : 0;
      xsBuf[n] = ECG_LEFT_INSET;
      ysBuf[n] = ECG_BASE_Y - (a.v + (b.v - a.v) * frac);
      n += 1;
    }
  }

  for (let i = lo; i < len && n < MAX_PTS - 1; i += 1) {
    const s = samples[i]!;
    const x = rightX - (simTime - s.t) * ECG_SPEED_PX_PER_SEC;
    if (x <= xsBuf[n - 1]!) continue;
    xsBuf[n] = Math.min(x, rightX);
    ysBuf[n] = ECG_BASE_Y - s.v;
    n += 1;
  }

  if (n === 0 || rightX - xsBuf[n - 1]! > 0.05) {
    if (n < MAX_PTS) {
      xsBuf[n] = rightX;
      ysBuf[n] = ECG_BASE_Y - currentV;
      n += 1;
    }
  } else {
    ysBuf[n - 1] = ECG_BASE_Y - currentV;
  }
  return n;
}

type LayoutProp = ComponentProps<typeof View>["layout"];

const NitroEcgCanvas = memo(function NitroEcgCanvas(props: {
  readonly mode: "live" | "static";
  readonly failed: boolean;
  readonly activity: EcgActivity;
  readonly seed: string;
  readonly strokeColor: string;
  readonly animate: boolean;
  readonly layout?: LayoutProp | undefined;
}) {
  const { mode, failed, activity, seed, strokeColor, animate, layout } = props;
  const rootRef = useRef<ViewRef | null>(null);
  const guideRefs = useRef<Array<ViewRef | null>>([]);
  const haloRef = useRef<ViewRef | null>(null);
  const dotRef = useRef<ViewRef | null>(null);
  const segRefs = useRef<Array<ViewRef | null>>([]);
  const activityRef = useRef(activity);
  const [strokeCache] = useState(() => ({
    lastOpacity: new Float64Array(MAX_SEGMENTS + GUIDE_DASH_COUNT + 2).fill(-1),
    lastScale: new Float64Array(MAX_SEGMENTS).fill(Number.NaN),
    lastDeg: new Float64Array(MAX_SEGMENTS).fill(Number.NaN),
  }));

  const [initial] = useState(() => {
    const primed = createPrimedEcgTrace(seed, activity, {
      widthPx: ECG_DEFAULT_WIDTH,
      liveGrowth: mode === "live",
    });
    return { engine: primed.engine, samples: primed.samples };
  });

  useEffect(() => {
    activityRef.current = activity;
  }, [activity]);

  const segStyle = useMemo(
    () => ({ background: strokeColor, cornerRadius: SEG_H * 0.5, opacity: 0 }),
    [strokeColor],
  );
  const dashStyle = useMemo(() => ({ background: strokeColor, opacity: 0 }), [strokeColor]);
  const haloStyle = useMemo(
    () => ({ background: strokeColor, cornerRadius: HALO_SIZE * 0.5, opacity: 0 }),
    [strokeColor],
  );
  const dotStyle = useMemo(
    () => ({ background: strokeColor, cornerRadius: DOT_SIZE * 0.5, opacity: 0 }),
    [strokeColor],
  );

  useEffect(() => {
    let engine = initial.engine;
    let samples = [...initial.samples];
    let appliedWidth = 0;
    let lastNow = 0;
    let rafId = 0;
    let cancelled = false;
    let idleFrames = 0;
    const scratch: EcgSample[] = [];
    const { lastOpacity, lastScale, lastDeg } = strokeCache;

    const setOpacity = (index: number, view: ViewRef | null, value: number) => {
      if (!view || lastOpacity[index] === value) return;
      lastOpacity[index] = value;
      view.opacity = value;
    };

    const draw = () => {
      const rightX = Math.min(engine.penX(), Math.max(ECG_LEFT_INSET + 1, appliedWidth - 1));
      const n = buildVisiblePoints(samples, engine.simTime, rightX, engine.currentV);
      const pointCount = simplifyToCap(n, MAX_SEGMENTS, mode === "live" ? 0.7 : 0.45);
      const segCount = Math.max(0, pointCount - 1);
      const segOpacity = mode === "live" || failed ? 1 : 0.55;
      const segs = segRefs.current;

      for (let s = 0; s < segCount; s += 1) {
        const view = segs[s];
        if (!view) continue;
        const x1 = xsBuf[keptBuf[s]!]!;
        const y1 = ysBuf[keptBuf[s]!]!;
        const x2 = xsBuf[keptBuf[s + 1]!]!;
        const y2 = ysBuf[keptBuf[s + 1]!]!;
        const dx = x2 - x1;
        const dy = y2 - y1;
        const chordLen = Math.sqrt(dx * dx + dy * dy);
        const sx = Math.max(chordLen / SEG_BASE_W, 0.0001);
        const deg = Math.abs(dy) < 0.005 ? 0 : Math.atan2(dy, dx) * RAD_TO_DEG;
        view.setTranslation((x1 + x2) * 0.5 - SEG_BASE_W * 0.5, (y1 + y2) * 0.5 - SEG_H * 0.5, 0);
        if (lastScale[s] !== sx) {
          lastScale[s] = sx;
          view.setScale(sx, 1, 1);
        }
        if (lastDeg[s] !== deg) {
          lastDeg[s] = deg;
          view.setRotation(deg);
        }
        setOpacity(s, view, segOpacity);
      }
      for (let s = segCount; s < MAX_SEGMENTS; s += 1) {
        setOpacity(s, segs[s] ?? null, 0);
      }

      const showLiveMotion = mode === "live" && animate;
      const aheadPx = engine.penTravelTargetPx() - engine.penOffsetPx;
      const showGuide = showLiveMotion && aheadPx > 6;
      for (let d = 0; d < GUIDE_DASH_COUNT; d += 1) {
        const dashView = guideRefs.current[d] ?? null;
        if (!showGuide || !dashView) {
          setOpacity(MAX_SEGMENTS + d, dashView, 0);
          continue;
        }
        const dashX = rightX + 4 + d * GUIDE_DASH_STEP;
        if (dashX + GUIDE_DASH_W > appliedWidth - 1) {
          setOpacity(MAX_SEGMENTS + d, dashView, 0);
          continue;
        }
        dashView.setTranslation(dashX, ECG_BASE_Y - 0.5, 0);
        setOpacity(MAX_SEGMENTS + d, dashView, 0.24);
      }

      const penY = ECG_BASE_Y - engine.currentV;
      const haloView = haloRef.current;
      const dotView = dotRef.current;
      if (showLiveMotion) {
        haloView?.setTranslation(rightX - HALO_SIZE * 0.5, penY - HALO_SIZE * 0.5, 0);
        dotView?.setTranslation(rightX - DOT_SIZE * 0.5, penY - DOT_SIZE * 0.5, 0);
        setOpacity(MAX_SEGMENTS + GUIDE_DASH_COUNT, haloView, 0.16);
        setOpacity(MAX_SEGMENTS + GUIDE_DASH_COUNT + 1, dotView, 1);
      } else {
        setOpacity(MAX_SEGMENTS + GUIDE_DASH_COUNT, haloView, 0);
        setOpacity(MAX_SEGMENTS + GUIDE_DASH_COUNT + 1, dotView, 0);
      }
    };

    const tick = (now: number) => {
      if (cancelled) return;
      const root = rootRef.current;
      const measuredW = root ? root.getFrame().width : 0;
      if (measuredW > 24 && Math.abs(measuredW - appliedWidth) > 0.5) {
        if (mode === "static") {
          const primed = createPrimedEcgTrace(seed, activityRef.current, {
            widthPx: measuredW,
            liveGrowth: false,
          });
          engine = primed.engine;
          samples = [...primed.samples];
        } else {
          engine.setViewportWidth(measuredW);
        }
        appliedWidth = measuredW;
        lastNow = 0;
      }

      if (appliedWidth > 0) {
        if (animate && mode === "live") {
          const dt =
            lastNow === 0 ? 1 / 60 : Math.min(0.05, Math.max(0.001, (now - lastNow) / 1000));
          lastNow = now;
          engine.updateActivity(activityRef.current);
          scratch.length = 0;
          engine.advance(dt, scratch);
          for (let i = 0; i < scratch.length; i += 1) samples.push(scratch[i]!);
          const minT = engine.simTime - engine.penOffsetPx / ECG_SPEED_PX_PER_SEC - 0.12;
          let cut = 0;
          while (cut < samples.length - 1 && samples[cut + 1]!.t < minT) cut += 1;
          if (cut > 60) samples = samples.slice(cut);
        } else {
          lastNow = 0;
        }
        draw();
      }

      if (animate || (appliedWidth <= 0 && idleFrames < 120)) {
        idleFrames += 1;
        rafId = requestAnimationFrame(tick);
      }
    };

    rafId = requestAnimationFrame(tick);
    return () => {
      cancelled = true;
      cancelAnimationFrame(rafId);
    };
  }, [animate, failed, initial, mode, seed, strokeCache]);

  const rootLayout = useMemo(() => ({ ...ROOT_LAYOUT, ...layout }), [layout]);

  return (
    <View ref={rootRef} layout={rootLayout} isUserInteractionEnabled={false}>
      {SEGMENT_INDICES.map((i) => (
        <View
          key={`s${i}`}
          layout={SEG_LAYOUT}
          style={segStyle}
          ref={(node) => {
            segRefs.current[i] = node;
          }}
        />
      ))}
      {DASH_INDICES.map((i) => (
        <View
          key={`d${i}`}
          layout={DASH_LAYOUT}
          style={dashStyle}
          ref={(node) => {
            guideRefs.current[i] = node;
          }}
        />
      ))}
      <View
        layout={HALO_LAYOUT}
        style={haloStyle}
        ref={(node) => {
          haloRef.current = node;
        }}
      />
      <View
        layout={DOT_LAYOUT}
        style={dotStyle}
        ref={(node) => {
          dotRef.current = node;
        }}
      />
    </View>
  );
});

export function ThinkingEcg(props: {
  readonly state: "thinking" | "done" | "failed";
  readonly activity?: EcgActivity | undefined;
  readonly seedKey?: string | undefined;
  readonly layout?: LayoutProp | undefined;
}) {
  const { state, activity, seedKey, layout } = props;
  const theme = useTheme();
  const appActive = useAppForeground();
  const screenFocused = useIsFocused();
  const seed = seedKey ?? "ecg-default";
  const mode = state === "thinking" ? "live" : "static";
  const strokeColor = state === "failed" ? theme.danger : theme.primary;
  const resolvedActivity = useMemo(() => activity ?? defaultEcgActivity(state), [activity, state]);

  return (
    <NitroEcgCanvas
      key={`${seed}:${mode}`}
      mode={mode}
      failed={state === "failed"}
      activity={resolvedActivity}
      seed={seed}
      strokeColor={strokeColor}
      animate={mode === "live" && appActive && screenFocused}
      layout={layout}
    />
  );
}
