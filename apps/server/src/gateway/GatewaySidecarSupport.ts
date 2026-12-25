import type {
  GatewayAccountSeat,
  GatewayAccountStatus,
  GatewayClientPreset,
  GatewayConfig,
  GatewayOAuthProvider,
} from "@t3tools/contracts";
import type * as Path from "effect/Path";

export const CODEX_BLOCK_START = "# >>> xcode-gateway >>>";
export const CODEX_BLOCK_END = "# <<< xcode-gateway <<<";

export function binaryFileName(platform: string): string {
  return platform === "win32" ? "cli-proxy-api.exe" : "cli-proxy-api";
}

export function buildCliproxyYaml(input: {
  readonly host: string;
  readonly port: number;
  readonly managementKey: string;
  readonly apiKey: string;
  readonly authDir: string;
  readonly routingStrategy: GatewayConfig["routingStrategy"];
}): string {
  const yamlString = (value: string) => JSON.stringify(value);
  return [
    "config-version: 8",
    "server:",
    `  host: ${yamlString(input.host)}`,
    `  port: ${input.port}`,
    "management:",
    "  allow-remote: false",
    `  secret-key: ${yamlString(input.managementKey)}`,
    "  disable-control-panel: false",
    "access:",
    "  api-keys:",
    `    - ${yamlString(input.apiKey)}`,
    "routing:",
    `  strategy: ${yamlString(input.routingStrategy)}`,
    "oauth:",
    `  auth-dir: ${yamlString(input.authDir)}`,
    "",
  ].join("\n");
}

export function stripCodexManagedBlock(content: string): string {
  const escapedStart = CODEX_BLOCK_START.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const escapedEnd = CODEX_BLOCK_END.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return content
    .replace(new RegExp(`\\n?${escapedStart}[\\s\\S]*?${escapedEnd}\\n?`, "g"), "\n")
    .trimStart();
}

export function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

export function asNonEmptyString(value: unknown): string | null {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : null;
}

export function normalizeProviderLabel(raw: string): string {
  const lower = raw.toLowerCase();
  if (lower.includes("claude") || lower.includes("anthropic")) return "Claude";
  if (lower.includes("codex") || lower.includes("openai")) return "Codex";
  if (lower.includes("antigravity") || lower.includes("gemini")) return "Antigravity";
  if (lower.includes("xai") || lower.includes("grok")) return "Grok (xAI)";
  if (lower.includes("kimi")) return "Kimi";
  if (lower.includes("copilot")) return "GitHub Copilot";
  return raw;
}

export function defaultUpstreamForProvider(provider: string): {
  readonly upstreamUrl: string;
  readonly authHeaderName: string;
  readonly bearerPrefix: boolean;
} {
  const lower = provider.toLowerCase();
  if (lower.includes("claude") || lower.includes("anthropic")) {
    return {
      upstreamUrl: "https://api.anthropic.com",
      authHeaderName: "x-api-key",
      bearerPrefix: false,
    };
  }
  if (lower.includes("xai") || lower.includes("grok")) {
    return {
      upstreamUrl: "https://api.x.ai",
      authHeaderName: "authorization",
      bearerPrefix: true,
    };
  }
  if (lower.includes("kimi")) {
    return {
      upstreamUrl: "https://api.moonshot.cn",
      authHeaderName: "authorization",
      bearerPrefix: true,
    };
  }
  if (lower.includes("antigravity") || lower.includes("google") || lower.includes("gemini")) {
    return {
      upstreamUrl: "https://generativelanguage.googleapis.com",
      authHeaderName: "authorization",
      bearerPrefix: true,
    };
  }
  return {
    upstreamUrl: "https://api.openai.com",
    authHeaderName: "authorization",
    bearerPrefix: true,
  };
}

export function extractTokenFromCredentialRecord(record: Record<string, unknown>): string | null {
  const direct =
    asNonEmptyString(record.access_token) ??
    asNonEmptyString(record.accessToken) ??
    asNonEmptyString(record.api_key) ??
    asNonEmptyString(record.apiKey) ??
    asNonEmptyString(record.token) ??
    asNonEmptyString(record.OPENAI_API_KEY);
  if (direct) return direct;
  const tokensObj = asRecord(record.tokens);
  if (tokensObj) {
    return (
      asNonEmptyString(tokensObj.access_token) ??
      asNonEmptyString(tokensObj.id_token) ??
      asNonEmptyString(tokensObj.token)
    );
  }
  const claudeOauth = asRecord(record.claudeAiOauth);
  if (claudeOauth) {
    return asNonEmptyString(claudeOauth.accessToken);
  }
  return null;
}

export function localCredentialCandidatePaths(
  homeDir: string,
  provider: GatewayOAuthProvider,
  pathApi: Path.Path,
): ReadonlyArray<string> {
  switch (provider) {
    case "claude":
      return [
        pathApi.join(homeDir, ".claude", ".credentials.json"),
        pathApi.join(homeDir, ".claude", "credentials.json"),
      ];
    case "codex":
    case "codex-device":
      return [pathApi.join(homeDir, ".codex", "auth.json")];
    case "antigravity":
      return [
        pathApi.join(homeDir, ".gemini", "oauth_creds.json"),
        pathApi.join(homeDir, ".gemini", "antigravity", "oauth_creds.json"),
      ];
    case "kimi":
    case "kimi-ai":
      return [pathApi.join(homeDir, ".kimi", "credentials.json")];
    case "copilot":
      return [
        pathApi.join(homeDir, ".config", "github-copilot", "hosts.json"),
        pathApi.join(homeDir, ".config", "github-copilot", "apps.json"),
      ];
    default:
      return [];
  }
}

export function oauthProviderForDriver(driver: string): GatewayOAuthProvider | null {
  switch (driver) {
    case "claudeAgent":
    case "claude":
      return "claude";
    case "codex":
      return "codex";
    case "grok":
      return "xai";
    case "antigravity":
      return "antigravity";
    case "kimi":
      return "kimi";
    default:
      return null;
  }
}

export function expandHomePath(value: string, homeDir: string | null): string {
  if (!homeDir) return value;
  if (value === "~") return homeDir;
  if (value.startsWith("~/")) return `${homeDir}/${value.slice(2)}`;
  return value;
}

export function configHomeFromInstance(
  instance: { readonly config?: unknown } | undefined,
  homeDir: string | null,
): string | null {
  const config = asRecord(instance?.config);
  const homePath = asNonEmptyString(config?.homePath);
  return homePath ? expandHomePath(homePath, homeDir) : null;
}

export function isolatedCredentialPaths(
  provider: GatewayOAuthProvider,
  configHome: string,
  pathApi: Path.Path,
): ReadonlyArray<string> {
  switch (provider) {
    case "claude":
      return [
        pathApi.join(configHome, ".credentials.json"),
        pathApi.join(configHome, "credentials.json"),
      ];
    case "codex":
    case "codex-device":
      return [pathApi.join(configHome, "auth.json")];
    case "antigravity":
      return [pathApi.join(configHome, "oauth_creds.json")];
    case "kimi":
    case "kimi-ai":
      return [pathApi.join(configHome, "credentials.json")];
    default:
      return [];
  }
}

export function sharedCredentialPaths(
  driver: string,
  configHome: string | null,
  homeDir: string | null,
  pathApi: Path.Path,
): ReadonlyArray<string> {
  const provider = oauthProviderForDriver(driver);
  if (!provider) return [];
  const isolated = configHome ? isolatedCredentialPaths(provider, configHome, pathApi) : [];
  const defaults = homeDir ? localCredentialCandidatePaths(homeDir, provider, pathApi) : [];
  const seen = new Set<string>();
  const paths: string[] = [];
  for (const candidate of [...isolated, ...defaults]) {
    if (seen.has(candidate)) continue;
    seen.add(candidate);
    paths.push(candidate);
  }
  return paths;
}

export function parseAccountSeatFromRecord(
  record: Record<string, unknown>,
  fallbackId: string,
): GatewayAccountSeat {
  const id =
    asNonEmptyString(record.id) ??
    asNonEmptyString(record.name) ??
    asNonEmptyString(record.file) ??
    fallbackId;
  const rawProvider =
    asNonEmptyString(record.provider) ??
    asNonEmptyString(record.type) ??
    asNonEmptyString(record.vendor) ??
    id.split(/[-_.]/)[0] ??
    "OAuth";
  const provider = normalizeProviderLabel(rawProvider);
  const email =
    asNonEmptyString(record.email) ??
    asNonEmptyString(record.account) ??
    asNonEmptyString(record.username) ??
    null;
  const label = asNonEmptyString(record.label) ?? email ?? `${provider} · ${id.replace(/\.json$/i, "")}`;
  const rawStatus = (asNonEmptyString(record.status) ?? "").toLowerCase();
  let status: GatewayAccountStatus = "healthy";
  if (record.disabled === true || rawStatus === "disabled") {
    status = "disabled";
  } else if (
    record.cooling === true ||
    rawStatus.includes("cool") ||
    rawStatus.includes("limit") ||
    rawStatus.includes("rate")
  ) {
    status = "cooling";
  } else if (rawStatus === "unknown") {
    status = "unknown";
  }
  const detail =
    asNonEmptyString(record.status_message) ??
    asNonEmptyString(record.detail) ??
    asNonEmptyString(record.plan) ??
    null;
  return { id, label, provider, email, status, detail, shared: true };
}

export function buildClientPresets(
  baseUrl: string,
  apiKey: string,
  bindings: {
    readonly claude: { readonly bound: boolean; readonly configPath: string | null };
    readonly codex: { readonly bound: boolean; readonly configPath: string | null };
  },
): ReadonlyArray<GatewayClientPreset> {
  const openaiBaseUrl = `${baseUrl}/v1`;
  return [
    {
      id: "claude",
      name: "Claude Code CLI",
      description: "Writes ~/.claude/settings.json",
      baseUrl,
      envVars: {
        ANTHROPIC_BASE_URL: baseUrl,
        ANTHROPIC_AUTH_TOKEN: apiKey,
      },
      autoBindSupported: bindings.claude.configPath !== null,
      bound: bindings.claude.bound,
      configPath: bindings.claude.configPath,
    },
    {
      id: "codex",
      name: "Codex CLI",
      description: "Writes ~/.codex/config.toml",
      baseUrl: openaiBaseUrl,
      envVars: {
        OPENAI_BASE_URL: openaiBaseUrl,
        OPENAI_API_KEY: apiKey,
      },
      autoBindSupported: bindings.codex.configPath !== null,
      bound: bindings.codex.bound,
      configPath: bindings.codex.configPath,
    },
    {
      id: "cursor",
      name: "Cursor",
      description: "OpenAI-compatible base URL",
      baseUrl: openaiBaseUrl,
      envVars: {
        OPENAI_BASE_URL: openaiBaseUrl,
        OPENAI_API_KEY: apiKey,
      },
      autoBindSupported: false,
      bound: false,
      configPath: null,
    },
    {
      id: "zed",
      name: "Zed",
      description: "assistant.openai.api_url",
      baseUrl: openaiBaseUrl,
      envVars: {
        "assistant.openai.api_url": openaiBaseUrl,
        "assistant.openai.api_key": apiKey,
      },
      autoBindSupported: false,
      bound: false,
      configPath: null,
    },
  ];
}

export function oauthFlagForProvider(provider: GatewayOAuthProvider): string {
  switch (provider) {
    case "claude":
      return "-claude-login";
    case "codex":
      return "-codex-login";
    case "codex-device":
      return "-codex-device-login";
    case "xai":
      return "-xai-login";
    case "antigravity":
      return "-antigravity-login";
    case "copilot":
      return "-copilot-login";
    case "kimi":
      return "-kimi-login";
    case "kimi-ai":
      return "-kimi-ai-login";
    case "devin":
      return "-devin-login";
    case "meta":
      return "-meta-login";
  }
}
