import type { ContextWindowSnapshot } from "@t3tools/client-runtime/state/context-window";
import { NonNegativeInt, PositiveInt } from "@t3tools/contracts";
import { describe, expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import { render } from "../../../test/render";
import { ComposerContextMeter } from "./ComposerContextMeter";

function makeContextWindow(
  overrides: {
    readonly usedTokens?: number;
    readonly maxTokens?: number | null;
    readonly usedPercentage?: number | null;
    readonly autoCompactThreshold?: number | null;
  } = {},
): ContextWindowSnapshot {
  const usedTokens = overrides.usedTokens ?? 64_000;
  const maxTokens = overrides.maxTokens === undefined ? 200_000 : overrides.maxTokens;
  const usedPercentage =
    overrides.usedPercentage !== undefined
      ? overrides.usedPercentage
      : maxTokens !== null
        ? (usedTokens / maxTokens) * 100
        : null;
  return {
    usedTokens: NonNegativeInt.make(usedTokens),
    totalProcessedTokens: null,
    maxTokens: maxTokens === null ? null : PositiveInt.make(maxTokens),
    inputTokens: null,
    cachedInputTokens: null,
    outputTokens: null,
    reasoningOutputTokens: null,
    lastUsedTokens: null,
    lastInputTokens: null,
    lastCachedInputTokens: null,
    lastOutputTokens: null,
    lastReasoningOutputTokens: null,
    toolUses: null,
    durationMs: null,
    compactsAutomatically: null,
    autoCompactThreshold:
      overrides.autoCompactThreshold === undefined || overrides.autoCompactThreshold === null
        ? null
        : PositiveInt.make(overrides.autoCompactThreshold),
    cost: null,
    remainingTokens: maxTokens === null ? null : Math.max(0, maxTokens - usedTokens),
    usedPercentage,
    remainingPercentage: usedPercentage === null ? null : Math.max(0, 100 - usedPercentage),
    updatedAt: "2026-12-16T00:00:00.000Z",
  };
}

describe("ComposerContextMeter", () => {
  it("stays hidden when context usage is absent or zero", async () => {
    await using screen = await render(<ComposerContextMeter contextWindow={null} />);
    expect(screen.container.querySelector("[data-composer-context-meter]")).toBeNull();

    await screen.rerender(
      <ComposerContextMeter contextWindow={makeContextWindow({ usedTokens: 0 })} />,
    );
    expect(screen.container.querySelector("[data-composer-context-meter]")).toBeNull();
  });

  it("renders usage percentage and severity classes accurately", async () => {
    await using screen = await render(
      <ComposerContextMeter contextWindow={makeContextWindow({ usedTokens: 64_000 })} />,
    );
    const meter = screen.container.querySelector("[data-composer-context-meter]");
    expect(meter?.textContent).toContain("32%");
    expect(meter?.className).toContain("text-muted-foreground");

    await screen.rerender(
      <ComposerContextMeter contextWindow={makeContextWindow({ usedTokens: 160_000 })} />,
    );
    expect(meter?.textContent).toContain("80%");
    expect(meter?.className).toContain("text-warning-foreground");

    await screen.rerender(
      <ComposerContextMeter contextWindow={makeContextWindow({ usedTokens: 184_000 })} />,
    );
    expect(meter?.textContent).toContain("92%");
    expect(meter?.className).toContain("text-destructive");
  });

  it("opens a compaction action menu and invokes onCompactContext", async () => {
    const onCompactContext = vi.fn();
    await using screen = await render(
      <ComposerContextMeter
        contextWindow={makeContextWindow({ usedTokens: 120_000, autoCompactThreshold: 170_000 })}
        onCompactContext={onCompactContext}
      />,
    );

    await screen.getByRole("button", { name: "Context window: 60% used" }).click();
    const compactItem = page.getByRole("menuitem", { name: "Compact context" });
    await expect.element(compactItem).toBeVisible();
    await compactItem.click();
    expect(onCompactContext).toHaveBeenCalledTimes(1);
  });

  it("offers keep full history inside the meter menu and reports the next state", async () => {
    const onToggleKeepFullHistory = vi.fn();
    await using screen = await render(
      <ComposerContextMeter
        contextWindow={makeContextWindow({ usedTokens: 120_000 })}
        keepFullHistory={false}
        onToggleKeepFullHistory={onToggleKeepFullHistory}
      />,
    );

    await screen.getByRole("button", { name: "Context window: 60% used" }).click();
    const toggleItem = page.getByRole("menuitemcheckbox", { name: "Keep full history" });
    await expect.element(toggleItem).toBeVisible();
    expect(toggleItem.element().getAttribute("aria-checked")).toBe("false");
    await toggleItem.click();
    expect(onToggleKeepFullHistory).toHaveBeenCalledWith(true);
  });

  it("shows checked state when keeping full history and toggles back off", async () => {
    const onToggleKeepFullHistory = vi.fn();
    await using screen = await render(
      <ComposerContextMeter
        contextWindow={makeContextWindow({ usedTokens: 120_000 })}
        keepFullHistory
        onToggleKeepFullHistory={onToggleKeepFullHistory}
      />,
    );

    await screen.getByRole("button", { name: "Context window: 60% used" }).click();
    const toggleItem = page.getByRole("menuitemcheckbox", { name: "Keep full history" });
    await expect.element(toggleItem).toBeVisible();
    expect(toggleItem.element().getAttribute("aria-checked")).toBe("true");
    await toggleItem.click();
    expect(onToggleKeepFullHistory).toHaveBeenCalledWith(false);
  });
});
