import {
  PROVIDER_DISPLAY_NAMES,
  type GatewayAccountSeat,
  type GatewayRoutingStrategy,
  type ServerProvider,
} from "@t3tools/contracts";
import { resolveProviderInstanceDisplayName } from "@t3tools/client-runtime/state/provider-instance-display";
import { exhaustedUsageWindow } from "@t3tools/shared/usageLimits";
import { msg, type Msg } from "gt-react";
import { CheckIcon, CopyIcon } from "lucide-react";

import { Button } from "../ui/button";

export const ROUTING_STRATEGIES: ReadonlyArray<{
  readonly value: GatewayRoutingStrategy;
  readonly label: string | Msg;
  readonly description: string | Msg;
}> = [
  {
    value: "round-robin",
    label: msg("Smart balance"),
    description: msg("Balances requests evenly across every active account in the pool."),
  },
  {
    value: "weighted-round-robin",
    label: msg("Prefer high quota"),
    description: msg("Prefers higher-quota accounts while rotating away from constrained seats."),
  },
  {
    value: "fill-first",
    label: msg("Fill first"),
    description: msg("Uses one subscription until saturated, then spills over cleanly."),
  },
];

export function nativeSeatFromProvider(
  provider: ServerProvider,
  shared: boolean,
  reported: GatewayAccountSeat | undefined,
  nowMs: number,
): GatewayAccountSeat {
  const exhausted = exhaustedUsageWindow(provider, nowMs) !== undefined;
  const status: GatewayAccountSeat["status"] = !provider.enabled
    ? "disabled"
    : provider.auth.status !== "authenticated"
      ? "unknown"
      : exhausted
        ? "cooling"
        : "healthy";
  return {
    id: `native:${provider.instanceId}`,
    label: resolveProviderInstanceDisplayName(provider),
    provider: PROVIDER_DISPLAY_NAMES[provider.driver] ?? provider.driver,
    email: provider.auth.email?.trim() || null,
    status: reported?.status ?? status,
    detail: reported?.detail ?? null,
    shared,
    ...(reported?.proxyReady === undefined ? {} : { proxyReady: reported.proxyReady }),
    latencyMs: reported?.latencyMs ?? null,
  };
}

export const PRESET_DESCRIPTIONS: Readonly<Record<string, string | Msg>> = {
  claude: msg("Writes ~/.claude/settings.json"),
  codex: msg("Writes ~/.codex/config.toml"),
  cursor: msg("OpenAI-compatible base URL"),
  zed: msg("assistant.openai.api_url"),
};

export function EndpointRow({
  label,
  url,
  id,
  copiedId,
  onCopy,
}: {
  readonly id: string;
  readonly label: string;
  readonly url: string;
  readonly copiedId: string | null;
  readonly onCopy: () => void;
}) {
  const isCopied = copiedId === id;
  return (
    <div className="flex items-center justify-between gap-2 rounded-xl border border-border/70 bg-muted/25 px-3 py-2">
      <div className="min-w-0 space-y-0.5">
        <div className="text-2xs font-medium text-muted-foreground">{label}</div>
        <code className="block truncate font-mono text-xs text-foreground">{url}</code>
      </div>
      <Button size="icon-xs" variant="ghost" aria-label={label} onClick={onCopy}>
        {isCopied ? <CheckIcon className="size-3 text-success" /> : <CopyIcon className="size-3" />}
      </Button>
    </div>
  );
}
