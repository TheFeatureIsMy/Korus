import type { SidebarWeatherBackdropMode } from "@t3tools/contracts/settings";
import { useEffect, useRef, useState } from "react";

import { resolvePrimaryEnvironmentHttpUrl } from "../environments/primary";
import { observeResize } from "~/lib/observeResize";
import { createFullscreenShader, syncGlCanvasSize } from "~/lib/webglShader";

type ActiveWeatherScene = "sunny" | "rain" | "snow" | "moon";

const WEATHER_MODE_INDEX: Readonly<Record<ActiveWeatherScene, number>> = {
  sunny: 0,
  rain: 1,
  snow: 2,
  moon: 3,
};

const WEATHER_CACHE_KEY = "xcode.sidebarWeatherCache.v1";
const WEATHER_CACHE_TTL_MS = 30 * 60 * 1000;

const WEATHER_FRAGMENT_SHADER = `
  precision highp float;
  varying vec2 vUv;
  uniform vec2 uRes;
  uniform float uTime;
  uniform float uMode;

  float hash21(vec2 p) {
    p = fract(p * vec2(123.34, 456.21));
    p += dot(p, p + 45.32);
    return fract(p.x * p.y);
  }

  vec2 hash22(vec2 p) {
    vec3 p3 = fract(vec3(p.xyx) * vec3(0.1031, 0.1030, 0.0973));
    p3 += dot(p3, p3.yzx + 33.33);
    return fract((p3.xx + p3.yz) * p3.zy);
  }

  float noise(vec2 p) {
    vec2 i = floor(p);
    vec2 f = fract(p);
    f = f * f * (3.0 - 2.0 * f);
    float a = hash21(i);
    float b = hash21(i + vec2(1.0, 0.0));
    float c = hash21(i + vec2(0.0, 1.0));
    float d = hash21(i + vec2(1.0, 1.0));
    return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
  }

  float fbm(vec2 p) {
    float v = 0.0;
    float a = 0.5;
    mat2 rot = mat2(0.80, -0.60, 0.60, 0.80);
    for (int i = 0; i < 5; i++) {
      v += a * noise(p);
      p = rot * p * 2.04 + vec2(1.7, 9.2);
      a *= 0.5;
    }
    return v;
  }

  vec3 rainDrops(vec2 uv, float scale, float speed, float t) {
    vec2 st = uv * scale;
    st.y += t * speed * 0.18;
    vec2 gv = fract(st) - 0.5;
    vec2 id = floor(st);
    float rnd = hash21(id);
    float dropTime = t * speed + rnd * 6.2831;

    float w = gv.y * 0.28 + sin(uv.y * 12.0 + rnd * 10.0) * 0.04;
    float x = (rnd - 0.5) * 0.65 + w * 0.35;
    float y = -sin(dropTime + sin(dropTime + sin(dropTime) * 0.5)) * 0.35;

    vec2 dropPos = (gv - vec2(x, y)) * vec2(1.0, 0.72);
    float d = length(dropPos);
    float mainDrop = smoothstep(0.095, 0.045, d);

    vec2 trailPos = gv - vec2(x, gv.y);
    float trailMask = smoothstep(0.38, -0.35, gv.y) * smoothstep(y - 0.02, y + 0.18, gv.y);
    float trailBeads = smoothstep(
      0.032,
      0.01,
      length(vec2(trailPos.x, fract(gv.y * 7.0) - 0.5) * vec2(1.0, 0.5))
    );
    float trail = trailMask * trailBeads * 0.65;

    vec2 normal = normalize(dropPos + vec2(0.0001));
    float spec = pow(max(0.0, dot(normal, normalize(vec2(0.5, 0.7)))), 10.0) * mainDrop;
    float mask = max(mainDrop, trail);
    return vec3(dropPos.x * mainDrop, mask, spec);
  }

  void main() {
    float aspect = uRes.x / max(1.0, uRes.y);
    vec2 p = vec2((vUv.x - 0.5) * aspect, vUv.y - 0.5);
    vec3 col = vec3(0.043, 0.047, 0.063);

    if (uMode < 0.5) {
      vec2 sunPos = vec2(0.42 * aspect, 0.28);
      float dSun = length(p - sunPos);
      vec3 skyTop = vec3(0.06, 0.25, 0.48);
      vec3 skyBot = vec3(0.14, 0.38, 0.58);
      col = mix(skyBot, skyTop, smoothstep(0.0, 1.0, vUv.y));

      float sunGlow = exp(-dSun * 2.1) * 0.85 + exp(-dSun * 6.5) * 0.65;
      float sunCore = smoothstep(0.09, 0.045, dSun);
      col += vec3(1.0, 0.86, 0.58) * sunGlow * 0.72;
      col += vec3(1.0, 0.96, 0.88) * sunCore;

      vec2 dir = p - sunPos;
      float angle = atan(dir.y, dir.x);
      float rays = sin(angle * 7.0 + uTime * 0.22) * 0.5 + 0.5;
      rays *= sin(angle * 13.0 - uTime * 0.15) * 0.5 + 0.5;
      col += vec3(1.0, 0.88, 0.65) * rays * exp(-dSun * 1.4) * 0.28;

      float c = fbm(vec2(p.x * 1.9 + uTime * 0.032, p.y * 3.4 - uTime * 0.01));
      float cloudDensity = smoothstep(0.46, 0.78, c);
      float rim = smoothstep(0.42, 0.65, c) * exp(-dSun * 1.3);
      vec3 cloudCol = mix(
        vec3(0.75, 0.85, 0.95),
        vec3(1.0, 0.94, 0.82),
        clamp(rim * 1.6, 0.0, 1.0)
      );
      col = mix(col, cloudCol, cloudDensity * 0.58);
    } else if (uMode < 1.5) {
      vec3 stormSky = mix(vec3(0.07, 0.09, 0.13), vec3(0.04, 0.055, 0.085), vUv.y);
      float cloud = fbm(vec2(p.x * 1.8 + uTime * 0.06, p.y * 3.2));
      float flashWave = pow(max(0.0, sin(uTime * 0.55) * sin(uTime * 1.9 + 1.2)), 14.0);
      col = mix(stormSky, vec3(0.17, 0.22, 0.29), smoothstep(0.38, 0.82, cloud));
      col += vec3(0.55, 0.72, 0.95) * flashWave * smoothstep(0.45, 0.8, cloud) * 0.42;

      vec2 rainUv = p * mat2(0.96, 0.28, -0.28, 0.96);
      float r1 = smoothstep(
        0.78,
        0.99,
        noise(vec2(rainUv.x * 58.0, rainUv.y * 4.5 + uTime * 13.0))
      );
      float r2 = smoothstep(
        0.83,
        0.99,
        noise(vec2(rainUv.x * 92.0 + 4.2, rainUv.y * 5.2 + uTime * 17.5))
      );
      col += vec3(0.58, 0.74, 0.92) * (r1 * 0.22 + r2 * 0.14);

      vec3 d1 = rainDrops(vec2(vUv.x * aspect, vUv.y), 4.2, 1.15, uTime);
      vec3 d2 = rainDrops(vec2(vUv.x * aspect, vUv.y) + vec2(3.7, 1.3), 7.5, 0.85, uTime);
      float mask = clamp(d1.y + d2.y * 0.7, 0.0, 1.0);
      float spec = clamp(d1.z + d2.z * 0.8, 0.0, 1.0);
      vec3 refracted = col * 1.35 + vec3(0.12, 0.18, 0.26);
      col = mix(col, refracted, mask * 0.65);
      col += vec3(0.75, 0.88, 1.0) * spec * 0.8;
    } else if (uMode < 2.5) {
      vec3 winterTop = vec3(0.055, 0.085, 0.145);
      vec3 winterBot = vec3(0.11, 0.16, 0.24);
      col = mix(winterBot, winterTop, vUv.y);
      float mist = fbm(vec2(p.x * 1.7 + uTime * 0.025, p.y * 2.9));
      col = mix(col, vec3(0.22, 0.29, 0.39), smoothstep(0.42, 0.86, mist) * 0.45);

      for (int i = 0; i < 6; i++) {
        float fi = float(i);
        float scale = 5.0 + fi * 3.4;
        float speed = 0.22 + (6.0 - fi) * 0.065;
        vec2 st = p * scale;
        st.x += sin(uTime * 0.45 + fi * 1.7 + st.y * 0.5) * 0.35 + uTime * (0.09 + fi * 0.02);
        st.y += uTime * speed;
        vec2 id = floor(st);
        vec2 gv = fract(st) - 0.5;
        vec2 rnd = hash22(id + fi * 19.3);
        vec2 off = (rnd - 0.5) * 0.68;
        float d = length(gv - off);
        float radius = mix(0.11, 0.045, fi / 5.0);
        float blur = mix(0.085, 0.025, fi / 5.0);
        float flake = smoothstep(radius, radius - blur, d) * step(0.32, rnd.x);
        float alphaFlake = mix(0.68, 0.25, fi / 5.0);
        col += vec3(0.86, 0.93, 1.0) * flake * alphaFlake;
      }
    } else {
      col = mix(vec3(0.045, 0.055, 0.11), vec3(0.015, 0.02, 0.055), vUv.y);

      vec2 starGrid = p * 28.0;
      vec2 sId = floor(starGrid);
      vec2 sGv = fract(starGrid) - 0.5;
      vec2 sRnd = hash22(sId);
      float sDist = length(sGv - (sRnd - 0.5) * 0.65);
      float twinkle = 0.55 + 0.45 * sin(uTime * (1.8 + sRnd.x * 3.0) + sRnd.y * 20.0);
      float star = smoothstep(0.075, 0.01, sDist) * step(0.86, sRnd.x) * twinkle;
      col += vec3(0.85, 0.9, 1.0) * star;

      vec2 moonCenter = vec2(0.34 * aspect, 0.21);
      vec2 mp = p - moonCenter;
      float dMoon = length(mp);
      float moonDisc = smoothstep(0.115, 0.108, dMoon);
      float shadowCut = smoothstep(0.095, 0.115, length(mp - vec2(-0.048, 0.028)));
      float maria = fbm(mp * 22.0);
      float crescent = moonDisc * shadowCut;

      float moonHalo = exp(-dMoon * 4.5) * 0.34 + exp(-dMoon * 12.0) * 0.24;
      col += vec3(0.65, 0.76, 0.98) * moonHalo;
      vec3 moonSurface = mix(
        vec3(0.88, 0.92, 0.99),
        vec3(0.72, 0.78, 0.88),
        smoothstep(0.35, 0.75, maria)
      );
      col = mix(col, moonSurface, crescent);

      float nc = fbm(vec2(p.x * 1.6 + uTime * 0.022, p.y * 3.1 - uTime * 0.006));
      float nCloud = smoothstep(0.47, 0.79, nc);
      float silverRim = smoothstep(0.43, 0.64, nc) * exp(-dMoon * 1.9);
      vec3 cloudCol = mix(
        vec3(0.07, 0.09, 0.15),
        vec3(0.58, 0.68, 0.88),
        clamp(silverRim * 1.35, 0.0, 1.0)
      );
      col = mix(col, cloudCol, nCloud * 0.74);
    }

    float bottomFade = smoothstep(0.0, 0.42, vUv.y);
    gl_FragColor = vec4(col * bottomFade, bottomFade);
  }
`;

function clockFallbackScene(): ActiveWeatherScene {
  const hour = new Date().getHours();
  return hour >= 20 || hour < 6 ? "moon" : "sunny";
}

function readCachedWeatherScene(): ActiveWeatherScene | null {
  try {
    const raw = window.localStorage.getItem(WEATHER_CACHE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { scene?: string; fetchedAt?: number };
    if (
      typeof parsed.fetchedAt !== "number" ||
      Date.now() - parsed.fetchedAt > WEATHER_CACHE_TTL_MS
    ) {
      return null;
    }
    if (
      parsed.scene === "sunny" ||
      parsed.scene === "rain" ||
      parsed.scene === "snow" ||
      parsed.scene === "moon"
    ) {
      return parsed.scene;
    }
    return null;
  } catch {
    return null;
  }
}

let inFlightWeatherScenePromise: Promise<ActiveWeatherScene | null> | null = null;

function requestWeatherSceneOnce(): Promise<ActiveWeatherScene | null> {
  if (inFlightWeatherScenePromise !== null) {
    return inFlightWeatherScenePromise;
  }
  inFlightWeatherScenePromise = (async () => {
    try {
      const res = await fetch(resolvePrimaryEnvironmentHttpUrl("/api/weather"), {
        signal: AbortSignal.timeout(4500),
      });
      if (!res.ok) return null;
      const data = (await res.json()) as { scene?: unknown };
      if (
        data.scene === "sunny" ||
        data.scene === "rain" ||
        data.scene === "snow" ||
        data.scene === "moon"
      ) {
        return data.scene;
      }
      return null;
    } catch {
      return null;
    } finally {
      inFlightWeatherScenePromise = null;
    }
  })();
  return inFlightWeatherScenePromise;
}

export function SidebarWeatherBackdrop({
  mode,
}: {
  readonly mode: Exclude<SidebarWeatherBackdropMode, "off">;
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [autoScene, setAutoScene] = useState<ActiveWeatherScene>(
    () => readCachedWeatherScene() ?? clockFallbackScene(),
  );
  const resolvedScene: ActiveWeatherScene = mode === "auto" ? autoScene : mode;
  const sceneRef = useRef<ActiveWeatherScene>("sunny");
  const wakeRef = useRef<(() => void) | null>(null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Fetches live weather via local server proxy in background when auto mode is enabled
  useEffect(() => {
    if (mode !== "auto" || readCachedWeatherScene() !== null) return;

    let cancelled = false;
    void requestWeatherSceneOnce().then((nextScene) => {
      if (!nextScene || cancelled) return;
      setAutoScene(nextScene);
      try {
        window.localStorage.setItem(
          WEATHER_CACHE_KEY,
          JSON.stringify({ scene: nextScene, fetchedAt: Date.now() }),
        );
      } catch {
        // Ignore localStorage quota or private mode restrictions.
      }
    });

    return () => {
      cancelled = true;
    };
  }, [mode]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Initializes and drives external WebGL weather canvas
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const shader = createFullscreenShader(canvas, WEATHER_FRAGMENT_SHADER);
    if (!shader) return;

    const { gl, program, dispose } = shader;
    const uResLoc = gl.getUniformLocation(program, "uRes");
    const uTimeLoc = gl.getUniformLocation(program, "uTime");
    const uModeLoc = gl.getUniformLocation(program, "uMode");
    const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");

    let rafId = 0;
    let timerId = 0;
    let disposed = false;
    let cachedWidth = 0;
    let cachedHeight = 0;

    const syncSize = () => {
      const [width, height] = syncGlCanvasSize(canvas, gl, 1);
      cachedWidth = width;
      cachedHeight = height;
    };

    const drawFrame = (now: number) => {
      if (disposed) return;
      rafId = 0;

      const isPaused = document.hidden || !document.hasFocus();
      if (isPaused) return;

      if (cachedWidth === 0 || cachedHeight === 0) {
        syncSize();
      }
      gl.uniform2f(uResLoc, cachedWidth, cachedHeight);
      gl.uniform1f(uTimeLoc, reducedMotion.matches ? 4.2 : now * 0.001);
      gl.uniform1f(uModeLoc, WEATHER_MODE_INDEX[sceneRef.current]);
      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);

      if (!reducedMotion.matches && timerId === 0) {
        timerId = window.setTimeout(() => {
          timerId = 0;
          if (!disposed && !document.hidden && document.hasFocus() && rafId === 0) {
            rafId = window.requestAnimationFrame(drawFrame);
          }
        }, 66);
      }
    };

    const startLoop = () => {
      if (disposed || rafId !== 0) return;
      if (timerId !== 0) {
        window.clearTimeout(timerId);
        timerId = 0;
      }
      rafId = window.requestAnimationFrame(drawFrame);
    };

    const handleResize = () => {
      syncSize();
      startLoop();
    };

    const handleVisibilityOrFocus = () => {
      if (document.hidden || !document.hasFocus()) {
        if (timerId !== 0) {
          window.clearTimeout(timerId);
          timerId = 0;
        }
        if (rafId !== 0) {
          window.cancelAnimationFrame(rafId);
          rafId = 0;
        }
      } else {
        startLoop();
      }
    };

    syncSize();
    wakeRef.current = startLoop;
    const stopResize = observeResize(canvas, handleResize);
    document.addEventListener("visibilitychange", handleVisibilityOrFocus);
    window.addEventListener("blur", handleVisibilityOrFocus);
    window.addEventListener("focus", handleVisibilityOrFocus);
    startLoop();

    return () => {
      disposed = true;
      wakeRef.current = null;
      stopResize();
      document.removeEventListener("visibilitychange", handleVisibilityOrFocus);
      window.removeEventListener("blur", handleVisibilityOrFocus);
      window.removeEventListener("focus", handleVisibilityOrFocus);
      if (timerId !== 0) window.clearTimeout(timerId);
      if (rafId !== 0) window.cancelAnimationFrame(rafId);
      dispose();
    };
  }, []);

  // Re-trigger one frame when reduced-motion static scene changes.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Updates WebGL weather uniform on scene switch
  useEffect(() => {
    sceneRef.current = resolvedScene;
    wakeRef.current?.();
  }, [resolvedScene]);

  return (
    <div
      aria-hidden="true"
      data-sidebar-weather-scene={resolvedScene}
      className="sidebar-weather-backdrop pointer-events-none absolute inset-x-0 top-0 z-0 h-19 select-none overflow-hidden"
    >
      <canvas ref={canvasRef} className="block h-full w-full" />
    </div>
  );
}
