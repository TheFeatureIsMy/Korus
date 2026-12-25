"use client";

import React, {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from "react";
import { useGT } from "gt-react";
import { HugeiconsIcon } from "@hugeicons/react";
import {
  CommandLineIcon,
  File02Icon,
  PencilEdit01Icon,
  RefreshIcon,
  Search01Icon,
  Tick02Icon,
} from "@hugeicons/core-free-icons";

export type CallChipStatus = "idle" | "running" | "done" | "error";
export type CallChipIcon = "terminal" | "file" | "search" | "edit";

export interface CallChipProps {
  icon?: CallChipIcon | ReactNode;
  name?: string;
  argument?: string;
  status?: CallChipStatus;
  expectedMs?: number;
  size?: number;
  radius?: number;
  color?: string;
  surfaceColor?: string;
  progressColor?: string;
  progressOpacity?: number;
  doneColor?: string;
  errorColor?: string;
  washOpacity?: number;
  shake?: number;
  showTimer?: boolean;
  onRetry?: () => void;
  className?: string;
  style?: CSSProperties;
}

type Glyph = "tool" | "check" | "retry";

const HOLD_AT = 0.9;
const SHAKE = [0, -1, 1, -0.66, 0.66, -0.33, 0];
const ICONS: Record<CallChipIcon, typeof CommandLineIcon> = {
  terminal: CommandLineIcon,
  file: File02Icon,
  search: Search01Icon,
  edit: PencilEdit01Icon,
};

const fmt = (ms: number) => (ms < 10000 ? `${Math.round(ms)} ms` : `${(ms / 1000).toFixed(1)} s`);
const reduceMotion = () => window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;
const glyphOf = (s: CallChipStatus): Glyph =>
  s === "done" ? "check" : s === "error" ? "retry" : "tool";

const CallChip: React.FC<CallChipProps> = ({
  icon = "terminal",
  name = "bash",
  argument = "npm test",
  status = "running",
  expectedMs = 2500,
  size = 34,
  radius = 10,
  color = "currentColor",
  surfaceColor = "#27272a",
  progressColor = "currentColor",
  progressOpacity = 0.08,
  doneColor = "#22c55e",
  errorColor = "#ef4444",
  washOpacity = 0.14,
  shake = 6,
  showTimer = true,
  onRetry,
  className = "",
  style,
}) => {
  const gt = useGT();
  const rootRef = useRef<HTMLSpanElement>(null);
  const fillRef = useRef<HTMLSpanElement>(null);
  const timerRef = useRef<HTMLSpanElement>(null);
  const mountedRef = useRef(false);
  const fraction = useRef(0);
  const clock = useRef({ ms: 0 });
  const shakeAnim = useRef<Animation | null>(null);
  const curGlyph = glyphOf(status);
  const [mounted, setMounted] = useState(false);
  const [pressed, setPressed] = useState(false);
  const [announce, setAnnounce] = useState("");
  const [roll, setRoll] = useState<{ cur: Glyph; prev: Glyph | null }>({
    cur: curGlyph,
    prev: null,
  });
  if (curGlyph !== roll.cur) {
    setRoll({ cur: curGlyph, prev: roll.cur });
  }

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- synchronize progress bar fill and WAAPI error shake with DOM after paint
  useLayoutEffect(() => {
    const setFillFraction = (f: number, instant: boolean) => {
      const fill = fillRef.current;
      if (!fill) return;
      fraction.current = f;
      if (instant) fill.style.transition = "none";
      fill.style.transform = `scaleX(${f})`;
      if (instant) {
        void fill.getBoundingClientRect();
        fill.style.transition = "";
      }
    };
    const applyState = (s: CallChipStatus, animateTransition: boolean) => {
      if (s === "running") {
        shakeAnim.current?.cancel();
        setFillFraction(0, true);
        if (animateTransition) setFillFraction(HOLD_AT, false);
      } else if (s === "done") {
        setFillFraction(1, !animateTransition);
      } else if (s === "error") {
        const fill = fillRef.current;
        const live = fill ? new DOMMatrix(getComputedStyle(fill).transform).a : fraction.current;
        setFillFraction(Math.min(1, Math.max(0, live)), true);
        if (animateTransition && shake > 0 && !reduceMotion() && rootRef.current) {
          shakeAnim.current = rootRef.current.animate(
            SHAKE.map((k) => ({
              transform: `translateX(${k * shake}px)`,
              easing: "cubic-bezier(0.77, 0, 0.175, 1)",
            })),
            { duration: 450, composite: "add" },
          );
        }
      } else {
        setFillFraction(0, true);
      }
    };
    if (!mountedRef.current) {
      mountedRef.current = true;
      setMounted(true);
      applyState(status, status === "running");
      return;
    }
    applyState(status, true);
  }, [status, shake]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- cancel imperative WAAPI shake animation on unmount
  useEffect(() => {
    return () => {
      mountedRef.current = false;
      shakeAnim.current?.cancel();
    };
  }, []);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- drive imperative rAF/interval clock updates directly in DOM node
  useEffect(() => {
    if (!showTimer) return undefined;
    const write = (ms: number) => {
      clock.current.ms = ms;
      if (timerRef.current) timerRef.current.textContent = fmt(ms);
    };
    if (status !== "running") {
      if ((status === "idle" || !clock.current.ms) && timerRef.current)
        timerRef.current.textContent = "-";
      return undefined;
    }
    const startedAt = performance.now();
    write(0);
    if (reduceMotion()) {
      const id = setInterval(() => write(performance.now() - startedAt), 100);
      return () => {
        clearInterval(id);
        write(performance.now() - startedAt);
      };
    }
    let raf = 0;
    const tick = () => {
      raf = 0;
      if (document.hidden) return;
      write(performance.now() - startedAt);
      raf = requestAnimationFrame(tick);
    };
    const onVisibility = () => {
      if (document.hidden) {
        if (raf) {
          cancelAnimationFrame(raf);
          raf = 0;
        }
      } else if (!raf) {
        raf = requestAnimationFrame(tick);
      }
    };
    document.addEventListener("visibilitychange", onVisibility);
    if (!document.hidden) tick();
    return () => {
      document.removeEventListener("visibilitychange", onVisibility);
      if (raf) cancelAnimationFrame(raf);
      write(performance.now() - startedAt);
    };
  }, [status, showTimer]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- announce status transition to polite aria-live status element
  useEffect(() => {
    const statusWords: Record<CallChipStatus, string> = {
      running: gt`running`,
      done: gt`done`,
      error: gt`failed`,
      idle: gt`queued`,
    };
    const ms = showTimer && clock.current.ms ? Math.round(clock.current.ms) : 0;
    const timing = ms ? ` (${ms} ms)` : "";
    setAnnounce(`${name} ${argument}, ${statusWords[status] ?? status}${timing}`);
  }, [status, name, argument, showTimer, gt]);

  const font = Math.max(11, Math.round(size * 0.38));
  const glyphState = (g: Glyph) => (g === roll.cur ? "in" : g === roll.prev ? "out" : undefined);
  const toolIcon =
    typeof icon === "string" ? (ICONS[icon as CallChipIcon] ?? ICONS.terminal) : null;
  const iconSize = font + 2;

  return (
    <span
      ref={rootRef}
      role="status"
      aria-busy={status === "running" || undefined}
      data-status={status}
      data-mounted={mounted ? "" : undefined}
      data-pressed={pressed ? "" : undefined}
      className={`rb-cc-root relative box-border inline-flex items-center overflow-hidden leading-none whitespace-nowrap select-none data-[status=error]:cursor-pointer motion-reduce:data-[pressed]:scale-100${className ? ` ${className}` : ""}`}
      style={
        {
          "--cc-size": `${size}px`,
          "--cc-font": `${font}px`,
          "--cc-pad": `${Math.round(size * 0.35)}px`,
          "--cc-gap": `${Math.round(font * 0.55)}px`,
          "--cc-radius": `${radius}px`,
          "--cc-color": color,
          "--cc-surface": surfaceColor,
          "--cc-progress": progressColor,
          "--cc-progress-pct": `${progressOpacity * 100}%`,
          "--cc-done": doneColor,
          "--cc-error": errorColor,
          "--cc-wash-pct": `${washOpacity * 100}%`,
          "--cc-expected": `${expectedMs}ms`,
          ...style,
        } as CSSProperties
      }
    >
      <span
        ref={fillRef}
        className="rb-cc-wash pointer-events-none absolute inset-0 origin-left scale-x-0"
        aria-hidden="true"
      />
      <span className="rb-cc-icon-box relative flex-none overflow-hidden" aria-hidden="true">
        <span
          className="rb-cc-icon-slot absolute inset-0 grid place-items-center opacity-0"
          data-state={glyphState("tool")}
        >
          {toolIcon ? <HugeiconsIcon icon={toolIcon} size={iconSize} strokeWidth={1.8} /> : icon}
        </span>
        <span
          className="rb-cc-icon-slot absolute inset-0 grid place-items-center opacity-0"
          data-state={glyphState("check")}
        >
          <HugeiconsIcon icon={Tick02Icon} size={iconSize} strokeWidth={2.2} />
        </span>
        <span
          className="rb-cc-icon-slot absolute inset-0 grid place-items-center opacity-0"
          data-state={glyphState("retry")}
        >
          <HugeiconsIcon icon={RefreshIcon} size={iconSize} strokeWidth={2} />
        </span>
      </span>
      <span className="relative font-medium" aria-hidden="true">
        {name}
      </span>
      <span className="rb-cc-arg relative" aria-hidden="true">
        {argument}
      </span>
      {showTimer ? (
        <span
          ref={timerRef}
          className="rb-cc-timer relative text-right tabular-nums opacity-50"
          aria-hidden="true"
        >
          -
        </span>
      ) : null}
      {status === "error" && onRetry ? (
        <button
          type="button"
          className="rb-cc-hit absolute m-0 cursor-pointer touch-manipulation appearance-none border-0 bg-transparent p-0 outline-none"
          aria-label={`${gt`Retry`} ${name} ${argument}`}
          onClick={() => onRetry()}
          onPointerDown={() => setPressed(true)}
          onPointerUp={() => setPressed(false)}
          onPointerCancel={() => setPressed(false)}
        />
      ) : null}
      <span className="sr-only">{announce}</span>
    </span>
  );
};

export default CallChip;
