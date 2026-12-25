import {
  type UnifiedSettings,
  type UsageLimitHttpAdapter,
  UsageLimitSourceId,
} from "@t3tools/contracts";
import { msg, type Msg } from "gt-react";

export interface UsageLimitSourcePreset {
  readonly id:
    | "copilot"
    | "kimi"
    | "minimax-global"
    | "minimax-cn"
    | "openrouter-key"
    | "openrouter-credits"
    | "zai"
    | "generic";
  readonly adapter: UsageLimitHttpAdapter;
  readonly menuLabel: string | Msg;
  readonly defaultUrl: string;
  readonly defaultLabel?: string | Msg;
}

export const USAGE_LIMIT_SOURCE_PRESETS: ReadonlyArray<UsageLimitSourcePreset> = [
  {
    id: "copilot",
    adapter: "copilot",
    menuLabel: msg("GitHub Copilot"),
    defaultUrl: "https://api.github.com/copilot_internal/user",
    defaultLabel: msg("GitHub Copilot"),
  },
  {
    id: "kimi",
    adapter: "kimi",
    menuLabel: msg("Kimi Code"),
    defaultUrl: "https://api.kimi.com/coding/v1/usages",
    defaultLabel: msg("Kimi Code"),
  },
  {
    id: "minimax-global",
    adapter: "minimax",
    menuLabel: msg("MiniMax Coding Plan (Global)"),
    defaultUrl: "https://api.minimax.io/v1/token_plan/remains",
    defaultLabel: msg("MiniMax (Global)"),
  },
  {
    id: "minimax-cn",
    adapter: "minimax",
    menuLabel: msg("MiniMax Coding Plan (CN)"),
    defaultUrl: "https://api.minimaxi.com/v1/token_plan/remains",
    defaultLabel: msg("MiniMax (CN)"),
  },
  {
    id: "openrouter-key",
    adapter: "openrouter",
    menuLabel: msg("OpenRouter (API Key)"),
    defaultUrl: "https://openrouter.ai/api/v1/key",
    defaultLabel: msg("OpenRouter Key"),
  },
  {
    id: "openrouter-credits",
    adapter: "openrouter",
    menuLabel: msg("OpenRouter (Credits)"),
    defaultUrl: "https://openrouter.ai/api/v1/credits",
    defaultLabel: msg("OpenRouter Credits"),
  },
  {
    id: "zai",
    adapter: "zai",
    menuLabel: msg("Z.ai (GLM Coding Plan)"),
    defaultUrl: "https://api.z.ai/api/biz/subscription/list",
    defaultLabel: msg("Z.ai GLM"),
  },
  {
    id: "generic",
    adapter: "generic",
    menuLabel: msg("Custom HTTP endpoint"),
    defaultUrl: "",
  },
];

export const USAGE_LIMIT_ADAPTER_NAMES: Readonly<Record<UsageLimitHttpAdapter, string | Msg>> = {
  generic: msg("HTTP quota source"),
  copilot: msg("GitHub Copilot"),
  kimi: msg("Kimi Code"),
  minimax: msg("MiniMax Coding Plan"),
  openrouter: msg("OpenRouter"),
  zai: msg("Z.ai GLM"),
};

export function sourceIdFromUrl(
  url: string,
  sources: UnifiedSettings["usageLimitSources"],
  kind: "http" | "cliproxy" = "cliproxy",
  options?: { readonly adapter?: UsageLimitHttpAdapter; readonly label?: string },
): UsageLimitSourceId {
  const normalizedLabel = options?.label?.trim() || undefined;
  const saved = Object.entries(sources).find(([, source]) => {
    if (source.kind !== kind || source.url !== url) return false;
    if (kind !== "http") return true;
    const savedLabel = source.label?.trim() || undefined;
    return savedLabel === normalizedLabel;
  });
  if (saved) return UsageLimitSourceId.make(saved[0]);
  let host = url;
  try {
    host = new URL(url).host;
  } catch {}
  const slug = host
    .toLowerCase()
    .replace(/[^a-z0-9.-]+/g, "-")
    .replace(/^-+|-+$/g, "");
  // Settings merge by ID, so adding a different hub or labeled account must not overwrite an existing entry.
  const prefix =
    kind === "http" && options?.adapter && options.adapter !== "generic" ? options.adapter : kind;
  const base = `${prefix}-${slug || "source"}`;
  let id = base;
  for (let suffix = 2; id in sources; suffix += 1) {
    id = `${base}-${suffix}`;
  }
  return UsageLimitSourceId.make(id);
}
