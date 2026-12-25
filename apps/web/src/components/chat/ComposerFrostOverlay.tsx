import { useEffect, useRef, useState } from "react";

import { createFullscreenShader, syncGlCanvasSize } from "~/lib/webglShader";
import { observeResize } from "~/lib/observeResize";

const FROST_FRAGMENT_SHADER = `
  precision highp float;
  varying vec2 vUv;
  uniform vec2 uRes;
  uniform float uTime;
  uniform float uFreeze;
  uniform float uLight;

  vec2 hash22(vec2 p) {
    vec3 p3 = fract(vec3(p.xyx) * vec3(0.1031, 0.1030, 0.0973));
    p3 += dot(p3, p3.yzx + 33.33);
    return fract((p3.xx + p3.yz) * p3.zy);
  }

  float hash21(vec2 p) {
    p = fract(p * vec2(127.1, 311.7));
    p += dot(p, p + 34.23);
    return fract(p.x * p.y);
  }

  float noise(vec2 p) {
    vec2 i = floor(p);
    vec2 f = fract(p);
    f = f * f * (3.0 - 2.0 * f);
    return mix(
      mix(hash21(i), hash21(i + vec2(1.0, 0.0)), f.x),
      mix(hash21(i + vec2(0.0, 1.0)), hash21(i + vec2(1.0, 1.0)), f.x),
      f.y
    );
  }

  float fbm(vec2 p) {
    float v = 0.0;
    float a = 0.5;
    mat2 rot = mat2(0.80, -0.60, 0.60, 0.80);
    for (int i = 0; i < 4; i++) {
      v += a * noise(p);
      p = rot * p * 2.07 + vec2(3.1, 7.4);
      a *= 0.5;
    }
    return v;
  }

  vec2 voronoi(vec2 x) {
    vec2 n = floor(x);
    vec2 f = fract(x);
    float d1 = 8.0;
    float d2 = 8.0;
    for (int j = -1; j <= 1; j++) {
      for (int i = -1; i <= 1; i++) {
        vec2 g = vec2(float(i), float(j));
        vec2 o = hash22(n + g);
        vec2 r = g + o - f;
        float d = dot(r, r);
        if (d < d1) {
          d2 = d1;
          d1 = d;
        } else if (d < d2) {
          d2 = d;
        }
      }
    }
    return vec2(sqrt(d1), sqrt(d2) - sqrt(d1));
  }

  // Crystal height: Voronoi ridges for the grain, fbm for the fern-like growth between them.
  float crystal(vec2 p, vec2 warp) {
    vec2 wp = p + (warp - 0.5) * 0.16;
    vec2 v1 = voronoi(wp * 6.5);
    vec2 v2 = voronoi(wp * 16.0 + warp * 0.8);
    float ridges = smoothstep(0.20, 0.0, v1.y) * 0.6 + smoothstep(0.14, 0.0, v2.y) * 0.4;
    float fern = fbm(wp * 11.0 + vec2(2.0, -1.0));
    return clamp(ridges * 0.7 + fern * 0.3, 0.0, 1.0);
  }

  float sdRoundBox(vec2 p, vec2 b, float r) {
    vec2 q = abs(p) - b + r;
    return length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - r;
  }

  void main() {
    if (uFreeze <= 0.002) {
      gl_FragColor = vec4(0.0);
      return;
    }

    float aspect = uRes.x / max(1.0, uRes.y);
    vec2 p = vec2((vUv.x - 0.5) * aspect, vUv.y - 0.5);
    vec2 halfSize = vec2(0.5 * aspect, 0.5);

    // 0 at the border, growing toward the centre.
    float edge = -sdRoundBox(p, halfSize, 0.08);
    float edgeNear = 1.0 - smoothstep(0.0, 0.30, edge);

    vec2 warp = vec2(
      fbm(p * 3.1 + vec2(0.0, uTime * 0.008)),
      fbm(p * 3.1 + vec2(5.2, 1.3) - uTime * 0.006)
    );
    float iceH = crystal(p, warp);
    if (iceH <= 0.002) {
      gl_FragColor = vec4(0.0);
      return;
    }

    // The freeze front creeps inward from the border; the centre stays clear so text reads.
    float reach = mix(-0.04, 0.34, pow(uFreeze, 0.75));
    float front = smoothstep(reach, reach - 0.20, edge);

    float rimNoise = 0.55 + 0.45 * fbm(p * 9.0);
    float rim = smoothstep(0.085, 0.0, edge) * rimNoise;
    float creep = front * (iceH * 0.55 + smoothstep(0.55, 0.95, fbm(p * 17.0)) * 0.2);
    float bevel = smoothstep(0.030, 0.0, abs(edge - 0.020)) * rimNoise;

    // Freezing fog drifts across the surface, thicker near the edges and the bottom.
    vec2 fogUv = p + vec2(uTime * 0.010, -uTime * 0.006);
    float fogA = fbm(fogUv * 2.0);
    float fogB = fbm(fogUv * 4.2 + vec2(7.7, 3.1));
    float fog = smoothstep(0.42, 0.88, fogA * 0.62 + fogB * 0.38);
    float fogMask =
      fog * (0.18 + 0.82 * edgeNear) * (0.55 + 0.45 * smoothstep(0.1, -0.4, p.y));

    float glintCell = hash21(floor(vUv * uRes * 0.5));
    float glint = step(0.992, glintCell) * smoothstep(0.1, 0.6, front + rim) *
      (0.35 + 0.65 * sin(uTime * 1.8 + glintCell * 30.0));

    float eps = 0.003;
    float hx = crystal(p + vec2(eps, 0.0), warp);
    float hy = crystal(p + vec2(0.0, eps), warp);
    vec3 normal = normalize(vec3((iceH - hx) * 16.0, (iceH - hy) * 16.0, 1.0));

    vec3 lightDir = normalize(vec3(0.45 * cos(uTime * 0.35), 0.72, 0.65));
    float spec = pow(max(0.0, dot(normal, lightDir)), 24.0);

    vec3 deepIce = mix(vec3(0.46, 0.73, 0.96), vec3(0.16, 0.42, 0.70), uLight);
    vec3 brightCrystal = mix(vec3(0.90, 0.97, 1.0), vec3(0.62, 0.84, 0.98), uLight);
    vec3 fogCol = mix(vec3(0.72, 0.87, 1.0), vec3(0.40, 0.64, 0.86), uLight);
    vec3 col = mix(deepIce, brightCrystal, clamp(iceH * 1.1 + rim * 0.4, 0.0, 1.0));
    col = mix(col, fogCol, fogMask * 0.8);
    col += vec3(1.0) * (spec * 0.5 + bevel * mix(0.35, 0.15, uLight) + glint * 0.8);

    float alpha = clamp(
      (mix(0.045, 0.07, uLight) +
        rim * mix(0.34, 0.46, uLight) +
        creep * mix(0.42, 0.50, uLight) +
        fogMask * mix(0.22, 0.30, uLight) +
        glint * 0.25) *
        uFreeze,
      0.0,
      0.68
    );
    gl_FragColor = vec4(col * alpha, alpha);
  }
`;

function ComposerFrostCanvas({
  frozen,
  theme,
  onSettledThawed,
}: {
  readonly frozen: boolean;
  readonly theme: "light" | "dark";
  readonly onSettledThawed: () => void;
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const fallbackRef = useRef<HTMLDivElement>(null);
  const targetFreezeRef = useRef(frozen ? 1 : 0);
  const currentFreezeRef = useRef(0);
  const didRenderRef = useRef(false);
  const wakeRenderRef = useRef<(() => void) | null>(null);
  const settledThawedRef = useRef(onSettledThawed);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keep latest thaw completion callback fresh without restarting WebGL context
  useEffect(() => {
    settledThawedRef.current = onSettledThawed;
  }, [onSettledThawed]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Initializes and drives external WebGL frost canvas overlay
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    // A theme switch recreates the context; keep the settled freeze instead of replaying it.
    if (didRenderRef.current) currentFreezeRef.current = targetFreezeRef.current;
    const shader = createFullscreenShader(canvas, FROST_FRAGMENT_SHADER);
    if (!shader) {
      fallbackRef.current?.removeAttribute("hidden");
      return;
    }

    const { gl, program, dispose } = shader;
    const uResLoc = gl.getUniformLocation(program, "uRes");
    const uTimeLoc = gl.getUniformLocation(program, "uTime");
    const uFreezeLoc = gl.getUniformLocation(program, "uFreeze");
    const uLightLoc = gl.getUniformLocation(program, "uLight");
    const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");

    let rafId = 0;
    let disposed = false;
    let lastTick = performance.now();

    const drawFrame = (now: number) => {
      if (disposed) return;
      rafId = 0;

      const dt = Math.min(0.05, Math.max(0.001, (now - lastTick) / 1000));
      lastTick = now;

      const target = targetFreezeRef.current;
      let curr = currentFreezeRef.current;
      if (reducedMotion.matches) {
        curr = target;
      } else {
        const speed = target > curr ? 0.95 : 1.45;
        if (Math.abs(target - curr) <= speed * dt) {
          curr = target;
        } else {
          curr += Math.sign(target - curr) * speed * dt;
        }
      }
      currentFreezeRef.current = curr;
      didRenderRef.current = true;

      const [width, height] = syncGlCanvasSize(canvas, gl, 2);
      gl.uniform2f(uResLoc, width, height);
      gl.uniform1f(uTimeLoc, now * 0.001);
      gl.uniform1f(uFreezeLoc, curr);
      gl.uniform1f(uLightLoc, theme === "light" ? 1 : 0);
      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT);
      if (curr > 0.002) {
        gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
      }

      // Stop RAF once freeze/melt settles so idle GPU stays at zero, and unmount once thawed.
      if (!reducedMotion.matches && Math.abs(curr - target) > 0.002) {
        rafId = window.requestAnimationFrame(drawFrame);
      } else if (target === 0 && curr <= 0.002) {
        settledThawedRef.current();
      }
    };

    const scheduleRender = () => {
      if (disposed || rafId !== 0) return;
      lastTick = performance.now();
      rafId = window.requestAnimationFrame(drawFrame);
    };

    wakeRenderRef.current = scheduleRender;
    const stopResize = observeResize(canvas, scheduleRender);
    scheduleRender();

    return () => {
      disposed = true;
      wakeRenderRef.current = null;
      stopResize();
      if (rafId !== 0) window.cancelAnimationFrame(rafId);
      dispose();
    };
  }, [theme]);

  // Wake the settled WebGL loop whenever `frozen` toggles between frost and thaw.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Syncs WebGL frost uniform target and wakes animation loop
  useEffect(() => {
    targetFreezeRef.current = frozen ? 1 : 0;
    wakeRenderRef.current?.();
  }, [frozen]);

  return (
    <div
      aria-hidden="true"
      data-composer-frost-frozen={frozen ? "true" : "false"}
      className="pointer-events-none absolute inset-0 z-10"
    >
      <div
        aria-hidden="true"
        className="absolute -inset-2 rounded-3xl opacity-0 blur-2xl transition-opacity duration-700"
        style={{
          opacity: frozen ? 0.55 : 0,
          background:
            theme === "light"
              ? "radial-gradient(120% 90% at 50% 100%, rgba(70, 130, 190, 0.34), transparent 65%)"
              : "radial-gradient(120% 90% at 50% 100%, rgba(125, 190, 240, 0.28), transparent 65%)",
        }}
      />
      <div className="absolute inset-0 overflow-hidden rounded-2xl">
        <div
          ref={fallbackRef}
          hidden
          className="absolute inset-0 h-full w-full rounded-2xl transition-opacity duration-500"
          style={{
            opacity: frozen ? 1 : 0,
            boxShadow:
              theme === "light"
                ? "inset 0 0 24px rgba(70, 130, 190, 0.28), inset 0 0 0 1px rgba(90, 150, 205, 0.55)"
                : "inset 0 0 24px rgba(147, 213, 255, 0.22), inset 0 0 0 1px rgba(186, 230, 253, 0.45)",
          }}
        />
        <canvas ref={canvasRef} className="block h-full w-full" />
      </div>
    </div>
  );
}

export function ComposerFrostOverlay({
  frozen,
  theme,
}: {
  readonly frozen: boolean;
  readonly theme: "light" | "dark";
}) {
  const [canvasMounted, setCanvasMounted] = useState(frozen);
  if (frozen && !canvasMounted) {
    setCanvasMounted(true);
  }
  if (!canvasMounted) return null;
  return (
    <ComposerFrostCanvas
      frozen={frozen}
      theme={theme}
      onSettledThawed={() => setCanvasMounted(false)}
    />
  );
}
