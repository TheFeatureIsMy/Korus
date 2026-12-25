import { useEffect, useState } from "react";
import { APP_BASE_NAME } from "../branding";

let bootSplashDismissed = false;

const SPLASH_HOLD_MS = 420;
const SPLASH_FADE_MS = 300;

function readDocumentDarkMode(): boolean {
  if (typeof document === "undefined") return true;
  return document.documentElement.classList.contains("dark");
}

function shouldSkipBootSplash(): boolean {
  if (import.meta.env.MODE === "test") return true;
  if (typeof window === "undefined") return true;
  return window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;
}

export function BootSplashOverlay() {
  const [visible, setVisible] = useState(() => !bootSplashDismissed && !shouldSkipBootSplash());
  const [fading, setFading] = useState(false);
  const [isDark, setIsDark] = useState(readDocumentDarkMode);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- track dark class changes and run a single startup fade-out sequence per load
  useEffect(() => {
    if (!visible) return;
    const observer = new MutationObserver(() => {
      setIsDark(readDocumentDarkMode());
    });
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["class"],
    });

    const fadeTimer = window.setTimeout(() => {
      setFading(true);
    }, SPLASH_HOLD_MS);

    const removeTimer = window.setTimeout(() => {
      bootSplashDismissed = true;
      setVisible(false);
    }, SPLASH_HOLD_MS + SPLASH_FADE_MS);

    return () => {
      observer.disconnect();
      window.clearTimeout(fadeTimer);
      window.clearTimeout(removeTimer);
    };
  }, [visible]);

  if (!visible) return null;

  return (
    <div
      aria-hidden="true"
      data-testid="boot-splash-overlay"
      className={[
        "fixed inset-0 z-[9999] flex items-center justify-center overflow-hidden bg-background text-foreground transition-opacity duration-300 ease-out will-change-[opacity] select-none",
        fading ? "pointer-events-none opacity-0" : "opacity-100",
      ].join(" ")}
    >
      <div
        className="pointer-events-none absolute -inset-1/4 origin-[85%_10%] will-change-[transform,opacity]"
        style={{
          background: isDark
            ? "radial-gradient(ellipse 68% 58% at 86% 10%, rgba(147, 197, 253, 0.24), transparent 68%), conic-gradient(from 206deg at 86% 10%, transparent 0deg, rgba(147, 197, 253, 0.18) 14deg, transparent 28deg, rgba(196, 181, 253, 0.15) 44deg, transparent 62deg)"
            : "radial-gradient(ellipse 68% 58% at 86% 10%, rgba(37, 99, 235, 0.2), transparent 68%), conic-gradient(from 206deg at 86% 10%, transparent 0deg, rgba(37, 99, 235, 0.16) 14deg, transparent 28deg, rgba(99, 102, 241, 0.14) 44deg, transparent 62deg)",
          animation: "boot-shell-rays-a 6s ease-in-out infinite alternate",
        }}
      />

      <div className="relative z-10 flex flex-col items-center justify-center gap-3.5">
        <img src="/apple-touch-icon.png" alt={APP_BASE_NAME} className="size-19 object-contain" />
        <span className="text-lg font-semibold tracking-tight text-foreground">
          {APP_BASE_NAME}
        </span>
        <span className="relative h-[2.5px] w-28 overflow-hidden rounded-full bg-foreground/12">
          <span
            className="absolute inset-y-0 left-0 w-1/2 rounded-full bg-foreground/70"
            style={{ animation: "boot-shell-sweep 1.25s cubic-bezier(0.4, 0, 0.2, 1) infinite" }}
          />
        </span>
      </div>
    </div>
  );
}
