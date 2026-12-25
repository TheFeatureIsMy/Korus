import { GaugeIcon, ZapIcon } from "lucide-react";
import { useRef, useState, type KeyboardEvent, type PointerEvent } from "react";

import { cn } from "~/lib/utils";

export interface ReasoningSliderOption {
  readonly id: string;
  readonly label: string;
  readonly description?: string | undefined;
}

const MAX_OVERFLOW_PX = 28;

const COLOR_STOPS: ReadonlyArray<readonly [number, number, number]> = [
  [124, 139, 158], // 0.00 Low: cool steel
  [56, 189, 248], // 0.33 Medium: ice cyan
  [245, 158, 11], // 0.66 High: warm amber
  [192, 132, 252], // 1.00 Max / Ultra: violet-rose
];

/**
 * Smoothly interpolates Codex-inspired reasoning accent colors from cool steel (low)
 * through ice cyan and amber gold to violet-rose (max).
 */
export function resolveReasoningAccentColor(ratio: number): string {
  const t = Math.min(1, Math.max(0, ratio));
  const scaled = t * (COLOR_STOPS.length - 1);
  const index = Math.min(COLOR_STOPS.length - 2, Math.floor(scaled));
  const frac = scaled - index;
  const from = COLOR_STOPS[index]!;
  const to = COLOR_STOPS[index + 1]!;
  const r = Math.round(from[0] + (to[0] - from[0]) * frac);
  const g = Math.round(from[1] + (to[1] - from[1]) * frac);
  const b = Math.round(from[2] + (to[2] - from[2]) * frac);
  return `rgb(${r}, ${g}, ${b})`;
}

/** React Bits sigmoid decay for elastic over-drag past track boundaries. */
function decayOverflow(value: number, max: number): number {
  if (max === 0) return 0;
  const entry = value / max;
  return 2 * (1 / (1 + Math.exp(-entry)) - 0.5) * max;
}

function effortRank(option: ReasoningSliderOption): number | null {
  const key = `${option.id} ${option.label}`.toLowerCase().replace(/[\s_-]+/g, "");
  if (key.includes("none") || key.includes("off") || key.includes("disabled")) return 0;
  if (key.includes("minimal") || key.includes("min")) return 1;
  if (key.includes("low")) return 2;
  if (key.includes("medium") || key.includes("med") || key.includes("normal")) return 3;
  if (
    key.includes("extrahigh") ||
    key.includes("xhigh") ||
    key.includes("max") ||
    key.includes("ultra")
  ) {
    return 5;
  }
  if (key.includes("high")) return 4;
  return null;
}

function normalizeAscendingOptions(
  options: ReadonlyArray<ReasoningSliderOption>,
): ReadonlyArray<ReasoningSliderOption> {
  if (options.length < 2) return options;
  const firstRank = effortRank(options[0]!);
  const lastRank = effortRank(options[options.length - 1]!);
  if (firstRank !== null && lastRank !== null && firstRank > lastRank) {
    return [...options].toReversed();
  }
  return options;
}

function resolveSliderState(options: ReadonlyArray<ReasoningSliderOption>, value: string) {
  const orderedOptions = normalizeAscendingOptions(options);
  const foundIndex = orderedOptions.findIndex((option) => option.id === value);
  const activeIndex = foundIndex >= 0 ? foundIndex : 0;
  const activeOption = orderedOptions[activeIndex] ?? orderedOptions[0]!;
  const maxIndex = Math.max(1, orderedOptions.length - 1);
  return { orderedOptions, activeIndex, activeOption, maxIndex };
}

export function ElasticReasoningSlider({
  label,
  options,
  value,
  disabled = false,
  tabIndex = 0,
  onChange,
}: {
  readonly label: string;
  readonly options: ReadonlyArray<ReasoningSliderOption>;
  readonly value: string;
  readonly disabled?: boolean;
  readonly tabIndex?: number;
  readonly onChange: (id: string) => void;
}) {
  const trackRef = useRef<HTMLDivElement>(null);
  const [dragging, setDragging] = useState(false);
  const [hovered, setHovered] = useState(false);
  const [dragRatio, setDragRatio] = useState<number | null>(null);
  const [overflowPx, setOverflowPx] = useState(0);
  const [trackWidthPx, setTrackWidthPx] = useState(160);
  const [edgeRegion, setEdgeRegion] = useState<"left" | "middle" | "right">("middle");

  if (options.length < 2) {
    return null;
  }

  const { orderedOptions, activeIndex, activeOption, maxIndex } = resolveSliderState(
    options,
    value,
  );
  const committedRatio = activeIndex / maxIndex;
  const displayRatio = dragRatio ?? committedRatio;
  const accentColor = resolveReasoningAccentColor(displayRatio);
  const prevColor = resolveReasoningAccentColor(Math.max(0, displayRatio - 0.25));
  const isActive = dragging || hovered;

  const commitFromClientX = (clientX: number) => {
    const track = trackRef.current;
    if (!track || disabled) return;
    const rect = track.getBoundingClientRect();
    if (rect.width <= 0) return;
    setTrackWidthPx(rect.width);

    const rawRatio = (clientX - rect.left) / rect.width;
    const clampedRatio = Math.min(1, Math.max(0, rawRatio));
    setDragRatio(clampedRatio);

    if (clientX < rect.left) {
      setEdgeRegion("left");
      setOverflowPx(decayOverflow(rect.left - clientX, MAX_OVERFLOW_PX));
    } else if (clientX > rect.right) {
      setEdgeRegion("right");
      setOverflowPx(decayOverflow(clientX - rect.right, MAX_OVERFLOW_PX));
    } else {
      setEdgeRegion("middle");
      setOverflowPx(0);
    }

    const nextIndex = Math.round(clampedRatio * maxIndex);
    const nextOption = orderedOptions[nextIndex];
    if (nextOption && nextOption.id !== value) {
      onChange(nextOption.id);
    }
  };

  const resetDrag = () => {
    setDragging(false);
    setDragRatio(null);
    setOverflowPx(0);
    setEdgeRegion("middle");
  };

  const handlePointerDown = (event: PointerEvent<HTMLDivElement>) => {
    if (disabled || event.button !== 0) return;
    event.preventDefault();
    event.stopPropagation();
    event.currentTarget.setPointerCapture(event.pointerId);
    setDragging(true);
    commitFromClientX(event.clientX);
  };

  const handlePointerMove = (event: PointerEvent<HTMLDivElement>) => {
    if (!dragging || disabled) return;
    event.preventDefault();
    commitFromClientX(event.clientX);
  };

  const handlePointerUp = (event: PointerEvent<HTMLDivElement>) => {
    if (!dragging) return;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
    resetDrag();
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (disabled) return;
    let nextIndex: number | null = null;
    if (event.key === "ArrowLeft") {
      nextIndex = Math.max(0, activeIndex - 1);
    } else if (event.key === "ArrowRight") {
      nextIndex = Math.min(maxIndex, activeIndex + 1);
    } else if (event.key === "Home") {
      nextIndex = 0;
    } else if (event.key === "End") {
      nextIndex = maxIndex;
    }
    if (nextIndex === null) return;
    event.preventDefault();
    event.stopPropagation();
    const nextOption = orderedOptions[nextIndex];
    if (nextOption && nextOption.id !== value) {
      onChange(nextOption.id);
    }
  };

  const scaleX = overflowPx > 0 ? 1 + overflowPx / trackWidthPx : 1;
  const scaleY = overflowPx > 0 ? Math.max(0.74, 1 - (overflowPx / MAX_OVERFLOW_PX) * 0.24) : 1;
  const leftNudge = edgeRegion === "left" ? -Math.min(6, overflowPx * 0.28) : 0;
  const rightNudge = edgeRegion === "right" ? Math.min(6, overflowPx * 0.28) : 0;
  const transformOrigin =
    edgeRegion === "left" ? "right center" : edgeRegion === "right" ? "left center" : "center";

  return (
    <div
      className={cn(
        "mb-1.5 rounded-lg border border-border/60 bg-muted/30 px-2.5 py-2 select-none",
        disabled && "opacity-60",
      )}
    >
      <div className="mb-1.5 flex items-center justify-between gap-2 text-2xs">
        <span className="font-medium text-muted-foreground">{label}</span>
        <span
          key={activeOption.id}
          className="reasoning-shiny-text font-semibold"
          style={{ color: accentColor }}
        >
          {activeOption.label}
        </span>
      </div>

      <div className="flex items-center gap-2">
        <GaugeIcon
          aria-hidden="true"
          className={cn(
            "size-3 shrink-0 transition-transform duration-150",
            edgeRegion === "left" ? "text-foreground" : "text-muted-foreground/75",
          )}
          style={{
            transform: `translateX(${leftNudge}px) scale(${edgeRegion === "left" ? 1.15 : 1})`,
          }}
        />

        <div
          ref={trackRef}
          role="slider"
          aria-label={label}
          aria-valuemin={0}
          aria-valuemax={maxIndex}
          aria-valuenow={activeIndex}
          aria-valuetext={activeOption.label}
          aria-disabled={disabled}
          tabIndex={disabled ? -1 : tabIndex}
          onPointerEnter={() => setHovered(true)}
          onPointerLeave={() => setHovered(false)}
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={handlePointerUp}
          onPointerCancel={resetDrag}
          onLostPointerCapture={resetDrag}
          onKeyDown={handleKeyDown}
          className={cn(
            "relative flex h-5 flex-1 touch-none items-center rounded-full outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
            disabled ? "cursor-not-allowed" : "cursor-ew-resize",
          )}
        >
          <div
            className={cn(
              "relative w-full overflow-hidden rounded-full bg-foreground/12 transition-[height,transform] motion-reduce:transition-none",
              dragging ? "duration-0" : "duration-300 elastic-spring-transition",
              isActive ? "h-2.5" : "h-1.5",
            )}
            style={{
              transformOrigin,
              transform: `scaleX(${scaleX}) scaleY(${scaleY})`,
            }}
          >
            <div
              className="h-full rounded-full transition-[width,background] duration-150 ease-out motion-reduce:transition-none"
              style={{
                width: `${Math.max(8, displayRatio * 100)}%`,
                background: `linear-gradient(90deg, ${prevColor}, ${accentColor})`,
              }}
            />
          </div>

          <div
            aria-hidden="true"
            className="pointer-events-none absolute top-1/2 size-3 -translate-x-1/2 -translate-y-1/2 rounded-full border border-background shadow-xs transition-[left,transform,background-color] duration-100 motion-reduce:transition-none"
            style={{
              left: `calc(6px + (100% - 12px) * ${displayRatio})`,
              backgroundColor: accentColor,
              transform: `scale(${dragging ? 1.18 : hovered ? 1.08 : 0.96})`,
            }}
          />
        </div>

        <ZapIcon
          aria-hidden="true"
          className="size-3 shrink-0 transition-transform duration-150"
          style={{
            color: accentColor,
            transform: `translateX(${rightNudge}px) scale(${edgeRegion === "right" ? 1.18 : 1})`,
          }}
        />
      </div>
    </div>
  );
}
