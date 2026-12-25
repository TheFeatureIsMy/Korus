"use client";

import React, {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from "react";
import { animate, useReducedMotion, type AnimationPlaybackControls } from "motion/react";
import { HugeiconsIcon } from "@hugeicons/react";
import { ArrowDown01Icon, Tick02Icon } from "@hugeicons/core-free-icons";
import { useGT } from "gt-react";
export type ThoughtLineGlyph = "dot" | "none" | ReactNode;

export interface ThoughtLineProps {
  label?: string;
  doneLabel?: string;
  renderLabel?: (text: string, working: boolean) => ReactNode;
  glyph?: ThoughtLineGlyph;
  steps?: string[];
  collapsible?: boolean;
  collapseOnSettle?: boolean;
  color?: string;
  glyphColor?: string;
  fontSize?: number;
  breathPeriod?: number;
  breathDepth?: number;
  shimmer?: boolean;
  shimmerDuration?: number;
  settleDuration?: number;
  settleBlur?: number;
  working?: boolean;
  settleAfter?: number;
  elapsed?: number;
  showTimer?: boolean;
  onSettle?: (seconds: number) => void;
  className?: string;
  style?: CSSProperties;
}

import { observeResize } from "~/lib/observeResize";
import { observeVisibleAnimation } from "../../lib/visibleAnimation";

const EASE_OUT: [number, number, number, number] = [0.23, 1, 0.32, 1];
const EASE_IN_OUT: [number, number, number, number] = [0.77, 0, 0.175, 1];
const GLYPH_DONE = 0.55;
const EMPTY_STEPS: string[] = [];

const fmt = (ds: number) =>
  ds < 600
    ? `${(ds / 10).toFixed(1)}s`
    : `${Math.floor(ds / 600)}m ${((ds % 600) / 10).toFixed(1)}s`;

const ThoughtLine: React.FC<ThoughtLineProps> = ({
  label,
  doneLabel = "",
  renderLabel,
  glyph = "dot",
  steps = EMPTY_STEPS,
  collapsible = true,
  collapseOnSettle = true,
  color = "currentColor",
  glyphColor = "",
  fontSize = 16,
  breathPeriod = 1.6,
  breathDepth = 0.45,
  shimmer = true,
  shimmerDuration = 1.8,
  settleDuration = 350,
  settleBlur = 2,
  working = true,
  settleAfter = 0,
  elapsed,
  showTimer = true,
  onSettle,
  className = "",
  style,
}) => {
  const gt = useGT();
  const resolvedLabel = label ?? gt`Thinking...`;
  const reduce = useReducedMotion();
  const [autoSettled, setAutoSettled] = useState(false);
  const [prevWorkingProp, setPrevWorkingProp] = useState(working);
  if (working !== prevWorkingProp) {
    setPrevWorkingProp(working);
    if (working) setAutoSettled(false);
  }
  const isWorking = working && !autoSettled;
  const [open, setOpen] = useState(true);
  const [prevActiveState, setPrevActiveState] = useState(isWorking);
  if (isWorking !== prevActiveState) {
    setPrevActiveState(isWorking);
    if (isWorking) setOpen(true);
    else if (collapseOnSettle) setOpen(false);
  }
  const doneText = doneLabel || (showTimer ? gt`Thought for` : gt`Done thinking`);
  const hasTrace = steps.length > 0;
  const depth = reduce ? Math.min(breathDepth, 0.2) : breathDepth;
  const period = reduce ? breathPeriod * 1.5 : breathPeriod;
  const trough = 1 - depth;
  const sheen = shimmer && !reduce;

  const glyphRef = useRef<HTMLSpanElement>(null);
  const breathRef = useRef<HTMLSpanElement>(null);
  const timerRef = useRef<HTMLSpanElement>(null);
  const stackRef = useRef<HTMLSpanElement>(null);
  const workRef = useRef<HTMLSpanElement>(null);
  const doneRef = useRef<HTMLSpanElement>(null);
  const announceRef = useRef<HTMLSpanElement>(null);
  const dsRef = useRef(0);
  const prevWorking = useRef(isWorking);
  const latest = useRef<{ onSettle?: ((seconds: number) => void) | undefined }>({});

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keep latest onSettle callback fresh without restarting settle effect
  useLayoutEffect(() => {
    latest.current = { onSettle };
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- drive imperative Motion WAAPI animations on glyph and label nodes
  useEffect(() => {
    const glyphEl = glyphRef.current;
    const breathEl = breathRef.current;
    if (!breathEl) return undefined;
    const s = settleDuration / 1000;
    const loop = (el: HTMLElement, delay: number) =>
      animate(
        el,
        { opacity: [trough, 1, trough] },
        { duration: period, ease: EASE_IN_OUT, repeat: Infinity, delay },
      );
    let cancelled = false;
    const running: AnimationPlaybackControls[] = [];
    if (isWorking) {
      if (depth > 0) {
        if (sheen)
          running.push(animate(breathEl, { opacity: 1 }, { duration: 0.2, ease: EASE_OUT }));
        if (glyphEl) {
          const lead = animate(glyphEl, { opacity: trough }, { duration: 0.2, ease: EASE_OUT });
          running.push(lead);
          lead.then(() => {
            if (cancelled) return;
            running.push(loop(glyphEl, 0));
            if (!sheen) running.push(loop(breathEl, 0.14));
          });
        } else if (!sheen) {
          running.push(loop(breathEl, 0.14));
        }
      } else {
        if (glyphEl)
          running.push(animate(glyphEl, { opacity: 1 }, { duration: 0.2, ease: EASE_OUT }));
        running.push(animate(breathEl, { opacity: 1 }, { duration: 0.2, ease: EASE_OUT }));
      }
    } else {
      if (glyphEl)
        running.push(animate(glyphEl, { opacity: GLYPH_DONE }, { duration: s, ease: EASE_OUT }));
      running.push(animate(breathEl, { opacity: 1 }, { duration: s, ease: EASE_OUT }));
    }
    return () => {
      cancelled = true;
      running.forEach((a) => a.stop());
    };
  }, [isWorking, period, depth, trough, settleDuration, sheen]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- write elapsed tenths directly to DOM timer span without re-rendering
  useLayoutEffect(() => {
    const paint = (ds: number) => {
      dsRef.current = ds;
      if (timerRef.current) timerRef.current.textContent = fmt(ds);
    };
    if (elapsed != null) {
      paint(Math.round(elapsed * 10));
      return undefined;
    }
    if (!isWorking) return undefined;
    const startedAt = performance.now();
    paint(0);
    const id = setInterval(() => {
      const ds = Math.floor((performance.now() - startedAt) / 100);
      paint(ds);
      if (settleAfter > 0 && ds >= Math.round(settleAfter * 10)) setAutoSettled(true);
    }, 100);
    return () => clearInterval(id);
  }, [isWorking, elapsed, settleAfter]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- measure working vs done label widths and translate DOM timer cleanly
  useLayoutEffect(() => {
    const t = timerRef.current;
    const stack = stackRef.current;
    if (!t || !stack) return undefined;
    const place = (glide: boolean) => {
      const active = isWorking ? workRef.current : doneRef.current;
      if (!active) return;
      const shift = active.offsetWidth - stack.offsetWidth;
      if (!glide) t.style.transition = "none";
      t.style.transform = `translateX(${shift}px)`;
      if (!glide) {
        void t.offsetWidth;
        t.style.transition = "";
      }
    };
    place(prevWorking.current !== isWorking);
    prevWorking.current = isWorking;
    const targets = [workRef.current, doneRef.current].filter(
      (el): el is HTMLSpanElement => el !== null,
    );
    return targets.length > 0 ? observeResize(targets, () => place(false)) : undefined;
  }, [isWorking]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- announce settled duration to screen readers and notify onSettle callback
  useEffect(() => {
    if (isWorking) {
      if (announceRef.current) announceRef.current.textContent = resolvedLabel;
      return;
    }
    if (announceRef.current) {
      announceRef.current.textContent = showTimer ? `${doneText} ${fmt(dsRef.current)}` : doneText;
    }
    latest.current.onSettle?.(dsRef.current / 10);
  }, [isWorking, resolvedLabel, doneText, showTimer]);

  const toggle = hasTrace && collapsible;
  const seenStepCounts = new Map<string, number>();
  const head = (
    <>
      {glyph !== "none" ? (
        <span ref={glyphRef} className="rb-tl-glyph inline-flex flex-none" aria-hidden="true">
          {glyph === "dot" ? (
            <span className="rb-tl-glyph-dot m-auto rounded-full bg-current" />
          ) : (
            glyph
          )}
        </span>
      ) : null}
      <span ref={stackRef} className="inline-grid min-w-0 max-w-full" aria-hidden="true">
        <span
          ref={workRef}
          className="rb-tl-layer min-w-0 max-w-full opacity-0"
          data-active={isWorking ? "" : undefined}
        >
          <span
            ref={breathRef}
            className="rb-tl-breath block max-w-full truncate"
            data-shimmer={sheen ? "" : undefined}
          >
            {renderLabel ? renderLabel(resolvedLabel, true) : resolvedLabel}
          </span>
        </span>
        <span
          ref={doneRef}
          className="rb-tl-layer rb-tl-layer-done min-w-0 max-w-full opacity-0"
          data-active={isWorking ? undefined : ""}
        >
          {renderLabel ? renderLabel(doneText, false) : doneText}
        </span>
      </span>
      {showTimer ? (
        <span
          ref={timerRef}
          className="rb-tl-timer tabular-nums"
          data-done={isWorking ? undefined : ""}
          aria-hidden="true"
        >
          0.0s
        </span>
      ) : null}
      {collapsible ? (
        <span
          className="rb-tl-chevron inline-flex opacity-0"
          data-on={hasTrace ? "" : undefined}
          aria-hidden="true"
        >
          <HugeiconsIcon icon={ArrowDown01Icon} size="1em" strokeWidth={2.2} />
        </span>
      ) : null}
      <span ref={announceRef} className="sr-only" role="status">
        {resolvedLabel}
      </span>
    </>
  );

  return (
    <div
      ref={isWorking ? observeVisibleAnimation : undefined}
      className={`rb-tl-root inline-flex max-w-full min-w-0 flex-col items-start font-medium${className ? ` ${className}` : ""}`}
      data-working={isWorking ? "" : undefined}
      data-open={open && hasTrace ? "" : undefined}
      style={
        {
          "--tl-font": `${fontSize}px`,
          "--tl-color": color,
          "--tl-glyph": glyphColor || color,
          "--tl-settle": `${settleDuration}ms`,
          "--tl-blur": `${settleBlur}px`,
          "--tl-shimmer": `${shimmerDuration}s`,
          ...style,
        } as CSSProperties
      }
    >
      {collapsible ? (
        <button
          type="button"
          className={`rb-tl-trigger relative m-0 max-w-full min-w-0 border-0 bg-transparent p-0 text-left whitespace-nowrap text-inherit outline-none ${
            toggle ? "cursor-pointer" : "cursor-default"
          }`}
          data-toggle={toggle ? "" : undefined}
          aria-expanded={toggle ? open : undefined}
          tabIndex={toggle ? 0 : -1}
          onClick={() => {
            if (toggle) setOpen((v) => !v);
          }}
        >
          {head}
        </button>
      ) : (
        <div className="rb-tl-trigger relative m-0 max-w-full min-w-0 border-0 bg-transparent p-0 text-left whitespace-nowrap text-inherit outline-none">
          {head}
        </div>
      )}
      {hasTrace ? (
        <div
          className="rb-tl-collapse grid w-0 min-w-full"
          data-open={open ? "" : undefined}
          aria-hidden={!open}
        >
          <div className="min-h-0 overflow-x-visible overflow-y-clip">
            <div className="rb-tl-steps flex w-max flex-col font-normal whitespace-nowrap">
              {steps.map((text, i) => {
                const done = !isWorking || i < steps.length - 1;
                const occ = (seenStepCounts.get(text) ?? 0) + 1;
                seenStepCounts.set(text, occ);
                return (
                  <div
                    key={`${text}::${occ}`}
                    className="group/step rb-tl-step flex translate-y-0 items-center opacity-100 starting:-translate-y-1 starting:opacity-0"
                    data-done={done ? "" : undefined}
                  >
                    <span
                      className="rb-tl-step-icon inline-grid flex-none place-items-center opacity-55"
                      aria-hidden="true"
                    >
                      {done ? (
                        <HugeiconsIcon icon={Tick02Icon} size="1em" strokeWidth={2.5} />
                      ) : (
                        <i className="rb-tl-step-pulse block rounded-full bg-current" />
                      )}
                    </span>
                    <span className="rb-tl-step-text">{text}</span>
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
};

export default ThoughtLine;
