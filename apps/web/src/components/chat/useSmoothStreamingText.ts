import { useEffect, useRef, useState } from "react";

const DEFAULT_REVEAL_FRAME_MS = 14;
const HIGH_REFRESH_TIMER_THRESHOLD_MS = 18;

const COMPLETED_REVEAL_CACHE_LIMIT = 400;
const IN_FLIGHT_REVEAL_CACHE_LIMIT = 200;
const FRESH_MESSAGE_WINDOW_MS = 8000;
const completedRevealIds = new Set<string>();
const inFlightRevealLengths = new Map<string, number>();

const CLEAN_REVEAL_BOUNDARY_RE = /[\s.,;:!?，。；：！？、\])]/;

function rememberCompletedReveal(id: string | undefined) {
  if (!id) return;
  inFlightRevealLengths.delete(id);
  if (completedRevealIds.has(id)) {
    completedRevealIds.delete(id);
  } else if (completedRevealIds.size >= COMPLETED_REVEAL_CACHE_LIMIT) {
    const oldest = completedRevealIds.values().next().value;
    if (oldest !== undefined) completedRevealIds.delete(oldest);
  }
  completedRevealIds.add(id);
}

function rememberInFlightReveal(id: string | undefined, length: number) {
  if (!id || length <= 0) return;
  if (inFlightRevealLengths.has(id)) {
    inFlightRevealLengths.delete(id);
  } else if (inFlightRevealLengths.size >= IN_FLIGHT_REVEAL_CACHE_LIMIT) {
    const oldest = inFlightRevealLengths.keys().next().value;
    if (oldest !== undefined) inFlightRevealLengths.delete(oldest);
  }
  inFlightRevealLengths.set(id, length);
}

function isFreshTimestamp(createdAt: string | undefined): boolean {
  if (!createdAt) return false;
  const parsed = Date.parse(createdAt);
  if (Number.isNaN(parsed)) return false;
  const age = Date.now() - parsed;
  return age >= -2000 && age <= FRESH_MESSAGE_WINDOW_MS;
}

export function commonPrefixLength(previous: string, next: string): number {
  const limit = Math.min(previous.length, next.length);
  let i = 0;
  while (i < limit && previous.charCodeAt(i) === next.charCodeAt(i)) {
    i += 1;
  }
  if (i > 0) {
    const code = previous.charCodeAt(i - 1);
    if (code >= 0xd800 && code <= 0xdbff) {
      i -= 1;
    }
  }
  return i;
}

export function nextSmoothRevealLength(
  current: number,
  target: number,
  text: string,
  settling = false,
): number {
  if (current >= target) return target;
  const backlog = target - current;
  const step = settling
    ? backlog <= 10
      ? backlog
      : Math.max(20, Math.ceil(backlog / 5))
    : backlog <= 3
      ? backlog
      : Math.max(4, Math.ceil(backlog / 9));
  let next = Math.min(target, current + step);
  if (next < target && step >= 6) {
    // Snap slightly forward onto whitespace or punctuation so half-words and markdown markers flicker less.
    const snapLimit = Math.min(target, next + 4);
    for (let pos = next; pos < snapLimit; pos += 1) {
      const ch = text[pos];
      if (ch !== undefined && CLEAN_REVEAL_BOUNDARY_RE.test(ch)) {
        next = pos + 1;
        break;
      }
    }
  }
  if (next < target && next > 0) {
    const code = text.charCodeAt(next - 1);
    if (code >= 0xd800 && code <= 0xdbff) {
      next += 1;
    }
  }
  return Math.min(target, next);
}

export interface SmoothStreamingRevealOptions {
  readonly id?: string | undefined;
  readonly createdAt?: string | undefined;
  readonly frameIntervalMs?: number | undefined;
}

export interface SmoothStreamingRevealResult {
  readonly text: string;
  readonly isRevealing: boolean;
  readonly skip: () => void;
}

function computeInitialRevealLength(
  target: number,
  isStreaming: boolean,
  prefersReducedMotion: boolean,
  options?: SmoothStreamingRevealOptions,
): number {
  if (prefersReducedMotion || target === 0) return target;
  if (options?.id && completedRevealIds.has(options.id)) return target;
  if (options?.id) {
    const inFlight = inFlightRevealLengths.get(options.id);
    if (inFlight !== undefined) return Math.min(inFlight, target);
  }
  if (isStreaming || isFreshTimestamp(options?.createdAt)) return 0;
  return target;
}

export function useSmoothStreamingReveal(
  text: string,
  isStreaming: boolean,
  options?: SmoothStreamingRevealOptions,
): SmoothStreamingRevealResult {
  const prefersReducedMotion =
    typeof window !== "undefined" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  const target = text.length;
  const revealId = options?.id;
  const createdAt = options?.createdAt;
  const frameIntervalMs = Math.max(12, options?.frameIntervalMs ?? DEFAULT_REVEAL_FRAME_MS);

  const [prevText, setPrevText] = useState(text);
  const [revealedLength, setRevealedLength] = useState(() =>
    computeInitialRevealLength(target, isStreaming, prefersReducedMotion, {
      id: revealId,
      createdAt,
    }),
  );
  const [skipped, setSkipped] = useState(false);

  if (prevText !== text) {
    const prefix = commonPrefixLength(prevText, text);
    setPrevText(text);
    if (prefersReducedMotion || target === 0) {
      setRevealedLength(target);
    } else if (prefix < revealedLength) {
      setRevealedLength(prefix);
      if (isStreaming) {
        setSkipped(false);
      }
    }
  }

  const clamped = Math.min(revealedLength, target);
  const finished = prefersReducedMotion || skipped || clamped >= target;
  const lastFrameAtRef = useRef(0);
  const latestRef = useRef({
    text,
    target,
    isStreaming,
    frameIntervalMs,
    revealId,
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps latest stream values readable inside the persistent reveal scheduler without tearing down rAF every frame
  useEffect(() => {
    latestRef.current = {
      text,
      target,
      isStreaming,
      frameIntervalMs,
      revealId,
    };
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- runs a single requestAnimationFrame/timer reveal loop until catch-up finishes
  useEffect(() => {
    if (finished) return;
    let frameId = 0;
    let timerId = 0;
    let cancelled = false;

    const scheduleNext = () => {
      if (cancelled) return;
      const interval = latestRef.current.frameIntervalMs;
      const elapsed = lastFrameAtRef.current > 0 ? performance.now() - lastFrameAtRef.current : interval;
      const remaining = Math.max(0, interval - elapsed);
      if (interval >= HIGH_REFRESH_TIMER_THRESHOLD_MS && remaining > 6) {
        timerId = window.setTimeout(() => {
          timerId = 0;
          if (!cancelled) frameId = window.requestAnimationFrame(step);
        }, remaining - 2);
      } else {
        frameId = window.requestAnimationFrame(step);
      }
    };

    const step = (now: number) => {
      frameId = 0;
      if (cancelled) return;
      const currentSnapshot = latestRef.current;
      if (
        lastFrameAtRef.current > 0 &&
        now - lastFrameAtRef.current < currentSnapshot.frameIntervalMs - 2
      ) {
        scheduleNext();
        return;
      }
      lastFrameAtRef.current = now;
      setRevealedLength((current) => {
        const snap = latestRef.current;
        const clampedCurrent = Math.min(current, snap.target);
        if (clampedCurrent >= snap.target) {
          return snap.target;
        }
        const next = nextSmoothRevealLength(
          clampedCurrent,
          snap.target,
          snap.text,
          !snap.isStreaming,
        );
        rememberInFlightReveal(snap.revealId, next);
        return next;
      });
      scheduleNext();
    };

    scheduleNext();
    return () => {
      cancelled = true;
      if (timerId !== 0) window.clearTimeout(timerId);
      if (frameId !== 0) window.cancelAnimationFrame(frameId);
    };
  }, [finished]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- records completed reveal id in module cache so virtualized remounts do not replay
  useEffect(() => {
    if (!isStreaming && finished) {
      rememberCompletedReveal(revealId);
    }
  }, [finished, isStreaming, revealId]);

  if (finished) {
    return {
      text,
      isRevealing: false,
      skip: () => setSkipped(true),
    };
  }

  return {
    text: text.slice(0, clamped),
    isRevealing: true,
    skip: () => setSkipped(true),
  };
}

export function useSmoothStreamingText(text: string, isStreaming: boolean): string {
  return useSmoothStreamingReveal(text, isStreaming).text;
}
