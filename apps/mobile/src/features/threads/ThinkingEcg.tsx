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
import { useIsFocused } from "@react-navigation/native";
import { memo, useEffect, useId, useMemo, useRef, useState } from "react";
import { type StyleProp, StyleSheet, View, type ViewStyle } from "react-native";
import Svg, { Circle, G, Line, Path } from "react-native-svg";
import { useResolveClassNames } from "uniwind";
import { useAppActive, useReduceMotionEnabled } from "../../lib/appState";

interface EcgFrame {
  readonly d: string;
  readonly penX: number;
  readonly penY: number;
  readonly guideOpacity: number;
}

function buildFrame(engine: ThinkingEcgEngine, samples: ReadonlyArray<EcgSample>): EcgFrame {
  return {
    d: buildEcgPathD(samples, engine.simTime, engine.penX()),
    penX: engine.penX(),
    penY: ECG_BASE_Y - engine.currentV,
    guideOpacity: engine.penTravelTargetPx() - engine.penOffsetPx > 6 ? 0.2 : 0,
  };
}

function resolveColor(style: ReturnType<typeof useResolveClassNames>): string {
  return String(
    (StyleSheet.flatten(style) as Record<string, unknown> | undefined)?.color ?? "#0084d1",
  );
}

const ThinkingEcgStrip = memo(function ThinkingEcgStrip(props: {
  readonly mode: "live" | "static";
  readonly width: number;
  readonly failed: boolean;
  readonly activity: EcgActivity;
  readonly seed: string;
  readonly strokeColor: string;
  readonly animate: boolean;
}) {
  const { mode, width, activity, seed, strokeColor, animate, failed } = props;
  const [initial] = useState(() => {
    const primed = createPrimedEcgTrace(seed, activity, {
      widthPx: width,
      liveGrowth: mode === "live",
    });
    return {
      engine: primed.engine,
      samples: primed.samples,
      frame: buildFrame(primed.engine, primed.samples),
    };
  });
  const engineRef = useRef(initial.engine);
  const samplesRef = useRef(initial.samples);
  const activityRef = useRef(activity);
  const [frame, setFrame] = useState(initial.frame);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps latest activity in a ref so streaming updates never restart the rAF loop
  useEffect(() => {
    activityRef.current = activity;
  }, [activity]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- drives the requestAnimationFrame timer loop advancing the simulation into frame state
  useEffect(() => {
    if (!animate) return;
    const engine = engineRef.current;
    let rafId = 0;
    let lastNow = 0;
    const scratch: EcgSample[] = [];

    const frame = (now: number) => {
      const dt = lastNow === 0 ? 1 / 60 : Math.min(0.05, Math.max(0.001, (now - lastNow) / 1000));
      lastNow = now;
      engine.updateActivity(activityRef.current);
      scratch.length = 0;
      engine.advance(dt, scratch);
      const samples = samplesRef.current;
      for (let i = 0; i < scratch.length; i += 1) samples.push(scratch[i]!);

      const minT = engine.simTime - engine.penOffsetPx / ECG_SPEED_PX_PER_SEC - 0.12;
      let cut = 0;
      while (cut < samples.length - 1 && samples[cut + 1]!.t < minT) cut += 1;
      if (cut > 60) samplesRef.current = samples.slice(cut);

      setFrame(buildFrame(engine, samplesRef.current));
      rafId = requestAnimationFrame(frame);
    };

    rafId = requestAnimationFrame(frame);
    return () => cancelAnimationFrame(rafId);
  }, [animate]);

  const showLiveMotion = mode === "live" && animate;

  return (
    <Svg width="100%" height={ECG_HEIGHT} viewBox={`0 0 ${width} ${ECG_HEIGHT}`}>
      <Line
        x1={showLiveMotion ? frame.penX : 0}
        y1={ECG_BASE_Y}
        x2={width}
        y2={ECG_BASE_Y}
        stroke={strokeColor}
        strokeWidth={1}
        strokeDasharray="2 4"
        strokeOpacity={showLiveMotion ? frame.guideOpacity : 0}
      />
      <Path
        d={frame.d}
        fill="none"
        stroke={strokeColor}
        strokeOpacity={mode === "live" || failed ? 1 : 0.55}
        strokeWidth={1.4}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      {showLiveMotion ? (
        <G transform={`translate(${frame.penX.toFixed(2)} ${frame.penY.toFixed(2)})`}>
          <Circle r={4.2} fill={strokeColor} opacity={0.16} />
          <Circle r={1.9} fill={strokeColor} />
        </G>
      ) : null}
    </Svg>
  );
});

export function ThinkingEcg(props: {
  readonly state: "thinking" | "done" | "failed";
  readonly activity?: EcgActivity | undefined;
  readonly seedKey?: string | undefined;
  readonly style?: StyleProp<ViewStyle>;
}) {
  const { state, activity, seedKey, style } = props;
  const reactId = useId();
  const seed = seedKey ?? `ecg-${reactId}`;
  const reducedMotion = useReduceMotionEnabled();
  const appActive = useAppActive();
  const screenFocused = useIsFocused();
  const primaryColor = resolveColor(useResolveClassNames("text-primary"));
  const dangerColor = resolveColor(useResolveClassNames("text-danger-foreground"));
  const strokeColor = state === "failed" ? dangerColor : primaryColor;

  const [width, setWidth] = useState(ECG_DEFAULT_WIDTH);
  const mode = state === "thinking" && !reducedMotion ? "live" : "static";
  const resolvedActivity = useMemo(() => activity ?? defaultEcgActivity(state), [activity, state]);

  return (
    <View
      accessible={false}
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      pointerEvents="none"
      style={[{ height: ECG_HEIGHT, minWidth: 0, flex: 1 }, style]}
      onLayout={(event) => {
        const nextWidth = event.nativeEvent.layout.width;
        if (nextWidth > 24)
          setWidth((prev) => (Math.abs(prev - nextWidth) > 0.5 ? nextWidth : prev));
      }}
    >
      <ThinkingEcgStrip
        key={`${seed}:${mode}:${width}`}
        mode={mode}
        width={width}
        failed={state === "failed"}
        activity={resolvedActivity}
        seed={seed}
        strokeColor={strokeColor}
        animate={mode === "live" && appActive && screenFocused && !reducedMotion}
      />
    </View>
  );
}
