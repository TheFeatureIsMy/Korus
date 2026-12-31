import type { ContextWindowSnapshot } from "@t3tools/client-runtime/state/context-window";
import { T, useGT, useLocale, useMessages } from "gt-react";
import { Minimize2Icon } from "lucide-react";
import { memo } from "react";

import { useFormattingLocale } from "../../i18n/I18nProvider";
import { formatContextWindowTokens } from "../../lib/contextWindow";
import { cn } from "../../lib/utils";
import {
  Menu,
  MenuCheckboxItem,
  MenuItem,
  MenuPopup,
  MenuSeparator,
  MenuTrigger,
} from "../ui/menu";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { ComposerControl } from "./ComposerControl";
import { useComposerMenuProps } from "./composerEventScope";
import { formatContextWindowCompactionMessage } from "./compaction.logic";

const RING_RADIUS = 5.5;
const RING_CIRCUMFERENCE = 2 * Math.PI * RING_RADIUS;

export interface ComposerContextMeterProps {
  readonly contextWindow?: ContextWindowSnapshot | null | undefined;
  readonly compactDisabled?: boolean;
  readonly onCompactContext?: (() => void) | undefined;
  readonly keepFullHistory?: boolean;
  readonly onToggleKeepFullHistory?: ((keep: boolean) => void) | undefined;
  readonly className?: string | undefined;
}

/**
 * Ambient context-window gauge in the composer footer.
 * Surfaces live token budget headroom without navigating into Thread Details,
 * and offers one-click manual compaction when enabled.
 */
export const ComposerContextMeter = memo(function ComposerContextMeter({
  contextWindow,
  compactDisabled = false,
  onCompactContext,
  keepFullHistory = false,
  onToggleKeepFullHistory,
  className,
}: ComposerContextMeterProps) {
  const gt = useGT();
  const m = useMessages();
  const locale = useLocale();
  const formattingLocale = useFormattingLocale();
  const composerFloatingLayerProps = useComposerMenuProps();

  const usedTokens = contextWindow?.usedTokens ?? 0;
  if (usedTokens <= 0 && !onCompactContext && !onToggleKeepFullHistory) {
    return null;
  }

  const maxTokens =
    contextWindow?.maxTokens != null && contextWindow.maxTokens > 0
      ? contextWindow.maxTokens
      : null;
  const rawRatio =
    maxTokens !== null
      ? Math.max(0, Math.min(1, usedTokens / maxTokens))
      : contextWindow?.usedPercentage != null
        ? Math.max(0, Math.min(1, contextWindow.usedPercentage / 100))
        : usedTokens <= 0
          ? 0
          : null;
  const usedPercent =
    maxTokens !== null && contextWindow?.usedPercentage != null
      ? Math.round(Math.max(0, Math.min(100, contextWindow.usedPercentage)))
      : rawRatio !== null
        ? Math.round(rawRatio * 100)
        : null;
  const threshold = contextWindow?.autoCompactThreshold ?? null;
  const usedLabel = formatContextWindowTokens(usedTokens, formattingLocale);
  const maxLabel =
    maxTokens !== null ? formatContextWindowTokens(maxTokens, formattingLocale) : null;
  const displayValue = usedPercent !== null ? `${usedPercent}%` : usedLabel;

  const tone =
    usedPercent === null
      ? "normal"
      : usedPercent >= 90
        ? "critical"
        : usedPercent >= 75
          ? "warning"
          : "normal";

  const toneTextClassName =
    tone === "critical"
      ? "text-destructive"
      : tone === "warning"
        ? "text-warning-foreground"
        : "text-muted-foreground";

  const strokeDashoffset =
    rawRatio !== null ? RING_CIRCUMFERENCE * (1 - rawRatio) : RING_CIRCUMFERENCE * 0.65;

  const ariaLabel =
    usedPercent !== null
      ? gt`Context window: ${{ used: usedPercent }}% used`
      : gt`Context window: ${{ usedTokens: usedLabel }} tokens used`;

  const triggerPill = (
    <ComposerControl
      size="xs"
      data-composer-context-meter="true"
      aria-label={ariaLabel}
      className={cn("gap-1.5 px-1.5 font-mono text-2xs tabular-nums", toneTextClassName, className)}
    >
      <svg aria-hidden="true" className="size-3.5 shrink-0" viewBox="0 0 16 16" fill="none">
        <circle
          cx="8"
          cy="8"
          r={RING_RADIUS}
          stroke="currentColor"
          strokeWidth="1.75"
          className="opacity-20"
        />
        <circle
          cx="8"
          cy="8"
          r={RING_RADIUS}
          stroke="currentColor"
          strokeWidth="1.75"
          strokeLinecap="round"
          strokeDasharray={RING_CIRCUMFERENCE}
          strokeDashoffset={strokeDashoffset}
          transform="rotate(-90 8 8)"
          className="transition-[stroke-dashoffset] duration-300 ease-out"
        />
      </svg>
      <span>{displayValue}</span>
    </ComposerControl>
  );

  const tooltipContent = (
    <TooltipPopup side="top" className="max-w-xs">
      <div className="flex flex-col gap-0.5 text-xs">
        <span className="font-medium text-foreground">
          {usedPercent !== null
            ? gt`Context: ${{ used: usedPercent }}% used`
            : gt`Context: ${{ usedTokens: usedLabel }} tokens used`}
        </span>
        <span className="text-muted-foreground">
          {maxTokens !== null
            ? gt`${{ used: usedTokens.toLocaleString(locale) }} of ${{ max: maxTokens.toLocaleString(locale) }} tokens`
            : gt`${{ used: usedTokens.toLocaleString(locale) }} tokens`}
        </span>
        {threshold !== null && threshold > 0 ? (
          <span className="text-muted-foreground">
            {formatContextWindowCompactionMessage(threshold, m)}
          </span>
        ) : null}
      </div>
    </TooltipPopup>
  );

  if (!onCompactContext && !onToggleKeepFullHistory) {
    return (
      <Tooltip>
        <TooltipTrigger render={triggerPill} />
        {tooltipContent}
      </Tooltip>
    );
  }

  return (
    <Menu>
      <Tooltip>
        <TooltipTrigger render={<MenuTrigger render={triggerPill} />} />
        {tooltipContent}
      </Tooltip>
      <MenuPopup align="start" side="top" {...composerFloatingLayerProps}>
        <div className="flex flex-col gap-0.5 px-2.5 py-1.5 text-xs">
          <span className="font-medium text-foreground">
            {usedPercent !== null
              ? gt`Context window · ${{ used: usedPercent }}%`
              : gt`Context window`}
          </span>
          <span className="text-2xs text-muted-foreground tabular-nums">
            {maxLabel
              ? gt`${{ used: usedLabel }} of ${{ max: maxLabel }} tokens`
              : gt`${{ used: usedLabel }} tokens`}
          </span>
          {threshold !== null && threshold > 0 ? (
            <span className="text-2xs text-muted-foreground">
              {formatContextWindowCompactionMessage(threshold, m)}
            </span>
          ) : null}
        </div>
        <MenuSeparator />
        {onCompactContext ? (
          <MenuItem disabled={compactDisabled} onClick={onCompactContext}>
            <Minimize2Icon className="size-3.5" aria-hidden="true" />
            <T>Compact context</T>
          </MenuItem>
        ) : null}
        {onToggleKeepFullHistory ? (
          <MenuCheckboxItem
            checked={keepFullHistory}
            onCheckedChange={(checked) => onToggleKeepFullHistory(checked)}
          >
            {gt`Keep full history`}
          </MenuCheckboxItem>
        ) : null}
      </MenuPopup>
    </Menu>
  );
});
