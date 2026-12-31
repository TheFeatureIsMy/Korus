import {
  acquireThinkingEcgSession,
  buildEcgPathD,
  defaultEcgActivity,
  ECG_BASE_Y,
  ECG_DEFAULT_WIDTH,
  ECG_HEIGHT,
  trimThinkingEcgSamples,
  type EcgActivity,
  type EcgSample,
  type ThinkingEcgEngine,
  type ThinkingEcgSession,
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
}

function buildFrame(engine: ThinkingEcgEngine, samples: ReadonlyArray<EcgSample>): EcgFrame {
  return {
    d: buildEcgPathD(samples, engine.simTime, engine.penX()),
    penX: engine.penX(),
    penY: ECG_BASE_Y - engine.currentV,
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
  readonly sessionKey: string;
  readonly strokeColor: string;
  readonly animate: boolean;
}) {
  const { mode, width, activity, seed, sessionKey, strokeColor, animate, failed } = props;
  const [session, setSession] = useState<ThinkingEcgSession>(() =>
    acquireThinkingEcgSession(sessionKey, seed, activity, width),
  );
  const [frame, setFrame] = useState(() => buildFrame(session.engine, session.samples));
  const activityRef = useRef(activity);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps latest activity in a ref so streaming updates never restart the rAF loop
  useEffect(() => {
    activityRef.current = activity;
  }, [activity]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- switches to the shared session when sessionKey changes and syncs width without resetting the live trace
  useEffect(() => {
    const next = acquireThinkingEcgSession(sessionKey, seed, activityRef.current, width);
    if (next !== session) {
      setSession(next);
      setFrame(buildFrame(next.engine, next.samples));
      return;
    }
    session.engine.setViewportWidth(width);
    setFrame(buildFrame(session.engine, session.samples));
  }, [seed, session, sessionKey, width]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- drives the requestAnimationFrame timer loop advancing the simulation into frame state
  useEffect(() => {
    if (!animate) return;
    const engine = session.engine;
    const samples = session.samples;
    let rafId = 0;
    let lastNow = 0;
    const scratch: EcgSample[] = [];

    const frame = (now: number) => {
      const dt = lastNow === 0 ? 1 / 60 : Math.min(0.05, Math.max(0.001, (now - lastNow) / 1000));
      lastNow = now;
      engine.updateActivity(activityRef.current);
      scratch.length = 0;
      engine.advance(dt, scratch);
      for (let i = 0; i < scratch.length; i += 1) samples.push(scratch[i]!);
      trimThinkingEcgSamples(samples, engine);

      setFrame(buildFrame(engine, samples));
      rafId = requestAnimationFrame(frame);
    };

    rafId = requestAnimationFrame(frame);
    return () => cancelAnimationFrame(rafId);
  }, [animate, session]);

  const showLiveMotion = mode === "live" && animate;

  return (
    <Svg width="100%" height={ECG_HEIGHT} viewBox={`0 0 ${width} ${ECG_HEIGHT}`}>
      <Line
        x1={0}
        y1={ECG_BASE_Y}
        x2={width}
        y2={ECG_BASE_Y}
        stroke={strokeColor}
        strokeWidth={1}
        strokeOpacity={0.12}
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
  readonly sessionKey?: string | undefined;
  readonly style?: StyleProp<ViewStyle>;
}) {
  const { state, activity, seedKey, sessionKey, style } = props;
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
        mode={mode}
        width={width}
        failed={state === "failed"}
        activity={resolvedActivity}
        seed={seed}
        sessionKey={sessionKey ?? seed}
        strokeColor={strokeColor}
        animate={mode === "live" && appActive && screenFocused && !reducedMotion}
      />
    </View>
  );
}
