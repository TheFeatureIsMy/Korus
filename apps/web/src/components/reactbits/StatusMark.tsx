"use client";

import React, {
  useEffect,
  useLayoutEffect,
  useRef,
  type CSSProperties,
  type ReactNode,
} from "react";
import { animate, useMotionValue, useReducedMotion } from "motion/react";
import { useGT } from "gt-react";

export type StatusMarkStatus = "pending" | "running" | "done" | "failed" | "cancelled";

export interface StatusMarkProps {
  status?: StatusMarkStatus;
  progress?: number;
  label?: ReactNode;
  color?: string;
  doneColor?: string;
  errorColor?: string;
  size?: number;
  strokeWidth?: number;
  dashes?: number;
  fontSize?: number;
  spinDuration?: number;
  arcLength?: number;
  drawDuration?: number;
  fillOpacity?: number;
  strike?: boolean;
  strikeDelay?: number;
  className?: string;
  style?: CSSProperties;
}

const UI = { type: "spring" as const, duration: 0.3, bounce: 0 };
const MORPH = { duration: 0.3, ease: [0.77, 0, 0.175, 1] as [number, number, number, number] };
const CHECK = "M7.5 12.25 10.5 15.25 16.75 8.75";
const CROSS = "M8.5 8.5 15.5 15.5M15.5 8.5 8.5 15.5";
const IDLE_DASH = 0.3;

const clamp01 = (v: number) => Math.min(1, Math.max(0, v));

function writeRingDash(ring: SVGCircleElement | null, C: number, P: number, m: number, a: number) {
  const dash = IDLE_DASH * P + (a * C - IDLE_DASH * P) * m;
  const gap = (1 - IDLE_DASH) * P + ((1 - a) * C - (1 - IDLE_DASH) * P) * m;
  ring?.setAttribute("stroke-dasharray", `${Math.max(0, dash)} ${Math.max(0, gap)}`);
}

const StatusMark: React.FC<StatusMarkProps> = ({
  status = "pending",
  progress,
  label,
  color = "currentColor",
  doneColor = "#22c55e",
  errorColor = "#ef4444",
  size = 20,
  strokeWidth = 2,
  dashes = 8,
  fontSize = 14,
  spinDuration = 1100,
  arcLength = 0.68,
  drawDuration = 240,
  fillOpacity = 0.06,
  strike = true,
  strikeDelay = 60,
  className = "",
  style,
}) => {
  const gt = useGT();
  const reduce = useReducedMotion();
  const r = 10 - strokeWidth / 2;
  const C = 2 * Math.PI * r;
  const P = C / Math.max(1, dashes);
  const determinate =
    status === "running" && typeof progress === "number" && Number.isFinite(progress);
  const indeterminate = status === "running" && !determinate;
  const solid = status === "running" || status === "done" || status === "failed";
  const targetArc = indeterminate ? arcLength : determinate ? clamp01(progress as number) : 1;

  const mode = useMotionValue(solid ? 1 : 0);
  const arc = useMotionValue(targetArc);
  const travel = useMotionValue(0);
  const ringRef = useRef<SVGCircleElement>(null);
  const geo = useRef({ C, P });
  const gen = useRef(0);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- synchronize imperative SVG dasharray and dashoffset attributes when ring geometry changes
  useLayoutEffect(() => {
    geo.current = { C, P };
    writeRingDash(ringRef.current, C, P, mode.get(), arc.get());
    ringRef.current?.setAttribute("stroke-dashoffset", String(travel.get()));
  }, [C, P, mode, arc, travel]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- subscribe to MotionValue updates and write directly to SVG DOM attributes outside React render
  useEffect(() => {
    const write = () =>
      writeRingDash(ringRef.current, geo.current.C, geo.current.P, mode.get(), arc.get());
    const offs = [
      mode.on("change", write),
      arc.on("change", write),
      travel.on("change", (v: number) =>
        ringRef.current?.setAttribute("stroke-dashoffset", String(v)),
      ),
    ];
    return () => {
      offs.forEach((off) => off());
      mode.stop();
      arc.stop();
      travel.stop();
    };
  }, [mode, arc, travel]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- drive imperative MotionValue animations on status/progress changes
  useEffect(() => {
    const g = ++gen.current;
    if (reduce) {
      mode.jump(solid ? 1 : 0);
      arc.jump(targetArc);
      travel.jump(0);
      return;
    }
    if (mode.get() === 0) arc.jump(targetArc);
    animate(mode, solid ? 1 : 0, MORPH);
    animate(arc, targetArc, UI);
    if (indeterminate) {
      const t0 = travel.get();
      animate(travel, [t0, t0 - C], {
        duration: spinDuration / 1000,
        ease: "linear",
        repeat: Infinity,
      });
      return;
    }
    const unit = determinate ? C : P;
    const to = Math.floor(travel.get() / unit) * unit;
    animate(travel, to, UI).then(() => {
      if (gen.current === g) travel.jump(0);
    });
  }, [solid, indeterminate, determinate, targetArc, reduce, C, P, spinDuration, mode, arc, travel]);

  const statusText: Record<StatusMarkStatus, string> = {
    pending: gt`Pending`,
    running: gt`In progress`,
    done: gt`Completed`,
    failed: gt`Failed`,
    cancelled: gt`Cancelled`,
  };
  const spoken =
    statusText[status] + (determinate ? `, ${Math.round(clamp01(progress as number) * 100)}%` : "");
  const hasLabel = label !== undefined && label !== null;

  return (
    <span
      className={`rb-sm-root relative inline-flex items-center align-middle leading-none${className ? ` ${className}` : ""}`}
      data-status={status}
      data-indeterminate={indeterminate ? "" : undefined}
      data-strike={strike ? "" : undefined}
      style={
        {
          "--sm-size": `${size}px`,
          "--sm-stroke": strokeWidth,
          "--sm-color": color,
          "--sm-done": doneColor,
          "--sm-error": errorColor,
          "--sm-fill": fillOpacity,
          "--sm-font": `${fontSize}px`,
          "--sm-draw": `${drawDuration}ms`,
          "--sm-strike-delay": `${120 + strikeDelay}ms`,
          "--sm-check-delay": "120ms",
          ...style,
        } as CSSProperties
      }
    >
      <svg
        className="rb-sm-svg shrink-0 overflow-visible"
        viewBox="0 0 24 24"
        width={size}
        height={size}
        role={hasLabel ? undefined : "img"}
        aria-label={hasLabel ? undefined : spoken}
        aria-hidden={hasLabel || undefined}
      >
        <circle className="rb-sm-disc" cx="12" cy="12" r={r} transform="rotate(-90 12 12)" />
        <circle
          ref={ringRef}
          className="rb-sm-ring"
          fill="none"
          cx="12"
          cy="12"
          r={r}
          transform="rotate(-90 12 12)"
        />
        <path className="rb-sm-check" fill="none" d={CHECK} pathLength="1" />
        <path className="rb-sm-cross" fill="none" d={CROSS} pathLength="1" />
      </svg>
      {hasLabel ? <span className="sr-only">{spoken}: </span> : null}
      {hasLabel ? (
        <span className="rb-sm-label relative">
          {label}
          <span
            className="rb-sm-strike pointer-events-none absolute inset-x-0 top-1/2 origin-left scale-x-0 bg-current"
            aria-hidden="true"
          />
        </span>
      ) : null}
    </span>
  );
};

export default StatusMark;
