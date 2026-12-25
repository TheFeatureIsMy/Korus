import * as NodeOS from "node:os";

import {
  HttpQuotaAccount,
  type ServerProviderUsageWindow,
  type UsageLimitHttpAdapter,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as HttpClientRequest from "effect/http/HttpClientRequest";

export type BuiltInUsageLimitHttpAdapter = Exclude<UsageLimitHttpAdapter, "generic">;

export function isBuiltInHttpAdapter(
  adapter: UsageLimitHttpAdapter | undefined,
): adapter is BuiltInUsageLimitHttpAdapter {
  return adapter !== undefined && adapter !== "generic";
}

export type LocalAdapterTokenResult =
  | { readonly kind: "found"; readonly token: string }
  | { readonly kind: "expired" }
  | { readonly kind: "missing" };

export interface LocalAdapterTokenDeps {
  readonly env?: NodeJS.ProcessEnv;
  readonly home?: string;
  readonly readText?: (filePath: string) => Effect.Effect<string | null>;
  readonly joinPath?: (...parts: ReadonlyArray<string>) => string;
  readonly nowMs: number;
}

export type QuotaParseResult =
  | { readonly ok: true; readonly accounts: ReadonlyArray<typeof HttpQuotaAccount.Type> }
  | { readonly ok: false; readonly error: string };

type QuotaWindow = typeof HttpQuotaAccount.Type.windows[number];

const decodeHttpQuotaAccount = Schema.decodeUnknownOption(HttpQuotaAccount);
const decodeUnknownJsonOption = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Unknown));

const KIMI_DEPLOYMENTS = [
  { origin: "https://api.kimi.com", slot: "kimi-code" },
  { origin: "https://api.kimi.ai", slot: "kimi-code-env-0e4f99c69cc27850" },
] as const;

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function asFiniteNumber(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim().length > 0) {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

function asTrimmedString(value: unknown): string | undefined {
  if (typeof value === "string") {
    const trimmed = value.trim();
    return trimmed.length > 0 ? trimmed : undefined;
  }
  if (typeof value === "number" && Number.isFinite(value)) {
    return String(value);
  }
  return undefined;
}

function clampPercent(value: number): number {
  const clamped = Math.max(0, Math.min(100, value));
  return Math.round(clamped * 10) / 10;
}

function toIsoDateTime(value: unknown): string | undefined {
  if (typeof value === "number" && Number.isFinite(value) && value > 0) {
    const ms = Math.abs(value) < 10_000_000_000 ? value * 1000 : value;
    const dt = DateTime.make(ms);
    return Option.isSome(dt) ? DateTime.formatIso(dt.value) : undefined;
  }
  const str = asTrimmedString(value);
  if (!str) return undefined;
  const numeric = Number(str);
  if (Number.isFinite(numeric) && numeric > 0) {
    const ms = Math.abs(numeric) < 10_000_000_000 ? numeric * 1000 : numeric;
    const dt = DateTime.make(ms);
    return Option.isSome(dt) ? DateTime.formatIso(dt.value) : undefined;
  }
  const parsed = Date.parse(str);
  if (!Number.isFinite(parsed)) return undefined;
  const dt = DateTime.make(parsed);
  return Option.isSome(dt) ? DateTime.formatIso(dt.value) : undefined;
}

function slugPart(value: string): string {
  const slug = value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "");
  return slug || "limit";
}

function uniqueId(base: string, seen: Set<string>): string {
  let id = base;
  let suffix = 2;
  while (seen.has(id)) {
    id = `${base}_${suffix}`;
    suffix += 1;
  }
  seen.add(id);
  return id;
}

function formatUsd(amount: number): string {
  if (Math.abs(amount) >= 0.01 || amount === 0) return `$${amount.toFixed(2)}`;
  return `$${amount.toFixed(4)}`;
}

function finalizeAccount(account: {
  id: string;
  label: string;
  windows: ReadonlyArray<QuotaWindow>;
}): QuotaParseResult {
  const decoded = decodeHttpQuotaAccount(account);
  if (Option.isNone(decoded)) {
    return { ok: false, error: "Invalid provider quota payload." };
  }
  return { ok: true, accounts: [decoded.value] };
}

type YamlNode = string | null | Map<string, YamlNode>;
interface YamlFrame {
  indent: number;
  map: Map<string, YamlNode>;
  openKey?: string | undefined;
}

function parseYamlQuoted(text: string): { value: string; next: number } | null {
  if (text[0] === '"') {
    for (let i = 1; i < text.length; i += 1) {
      if (text[i] === "\\") {
        i += 1;
      } else if (text[i] === '"') {
        const parsed = decodeUnknownJsonOption(text.slice(0, i + 1));
        if (Option.isSome(parsed) && typeof parsed.value === "string") {
          return { value: parsed.value, next: i + 1 };
        }
        return null;
      }
    }
    return null;
  }
  for (let i = 1; i < text.length; i += 1) {
    if (text[i] !== "'") continue;
    if (text[i + 1] === "'") {
      i += 1;
    } else {
      return { value: text.slice(1, i).replaceAll("''", "'"), next: i + 1 };
    }
  }
  return null;
}

function parseYamlScalar(raw: string): string | null | undefined {
  const trimmed = raw.trim();
  if (!trimmed || trimmed[0] === "#") return null;
  if (trimmed[0] === '"' || trimmed[0] === "'") {
    const quoted = parseYamlQuoted(trimmed);
    if (!quoted) return undefined;
    const trailing = trimmed.slice(quoted.next);
    if (trailing && !/^[\t ]+(?:#.*)?$|^[\t ]*$/.test(trailing)) return undefined;
    return quoted.value;
  }
  const plain = trimmed.replace(/[\t ]#.*$/, "").trimEnd();
  if (!plain || plain === "~" || plain === "null" || plain === "Null" || plain === "NULL") {
    return null;
  }
  if (/^[&*!%@`?,[\]{}|>'"#]/.test(plain) || /:\s|:$/.test(plain)) return undefined;
  return plain;
}

function splitYamlEntry(content: string): [string, string] | null {
  if (content[0] === '"' || content[0] === "'") {
    const quoted = parseYamlQuoted(content);
    if (!quoted || !quoted.value) return null;
    const rest = content.slice(quoted.next).trimStart();
    if (!/^:(?:[\t ]|$)/.test(rest)) return null;
    return [quoted.value, rest.slice(1)];
  }
  const colonAt = content.replace(/[\t ]#.*$/, "").search(/:(?:[\t ]|$)/);
  if (colonAt <= 0) return null;
  return [content.slice(0, colonAt).trim(), content.slice(colonAt + 1)];
}

function resolveYamlFrame(stack: YamlFrame[], indent: number): YamlFrame | null {
  let top = stack[stack.length - 1]!;
  if (top.openKey !== undefined && indent > top.indent) {
    const child = new Map<string, YamlNode>();
    top.map.set(top.openKey, child);
    top.openKey = undefined;
    top = { indent, map: child };
    stack.push(top);
    return top;
  }
  top.openKey = undefined;
  while (stack.length > 1 && indent < top.indent) {
    stack.pop();
    top = stack[stack.length - 1]!;
  }
  return indent === top.indent ? top : null;
}

function parseHostsYaml(raw: string): Map<string, YamlNode> | null {
  const root = new Map<string, YamlNode>();
  const stack: YamlFrame[] = [{ indent: 0, map: root }];
  for (const rawLine of raw.replace(/^\uFEFF/, "").split(/\r?\n/)) {
    const leading = /^[ \t]*/.exec(rawLine)![0];
    const content = rawLine.slice(leading.length);
    if (!content || content[0] === "#") continue;
    if (leading.includes("\t")) return null;
    if (leading.length === 0 && root.size === 0 && /^---(?:[\t ]+#.*)?$/.test(content)) continue;

    const frame = resolveYamlFrame(stack, leading.length);
    if (!frame) return null;
    const split = splitYamlEntry(content);
    if (!split) return null;
    const [key, rest] = split;
    if (frame.map.has(key)) return null;
    const trimmed = rest.trim();
    if (!trimmed || trimmed[0] === "#") {
      frame.map.set(key, null);
      frame.openKey = key;
    } else if (/^\{\s*\}(?:[\t ]+#.*)?$/.test(trimmed)) {
      frame.map.set(key, new Map());
    } else {
      const scalar = parseYamlScalar(trimmed);
      if (scalar === undefined) return null;
      frame.map.set(key, scalar);
    }
  }
  return root;
}

function validCliToken(value: YamlNode | undefined): string | undefined {
  return typeof value === "string" && /^[!-~]+$/.test(value) ? value : undefined;
}

/** Extracts the active github.com oauth_token from GitHub CLI's hosts.yml. */
export function parseGhHostsGithubToken(raw: string): string | undefined {
  const root = parseHostsYaml(raw);
  if (!root) return undefined;

  const githubHosts = [...root.entries()].filter(([host]) => host.toLowerCase() === "github.com");
  const githubHost = githubHosts.length === 1 ? githubHosts[0]![1] : undefined;
  if (!(githubHost instanceof Map)) return undefined;

  if (githubHost.has("users")) {
    const users = githubHost.get("users");
    const activeUser = githubHost.get("user");
    if (!(users instanceof Map) || typeof activeUser !== "string" || !activeUser) return undefined;
    const account = users.get(activeUser);
    return account instanceof Map ? validCliToken(account.get("oauth_token")) : undefined;
  }
  return validCliToken(githubHost.get("oauth_token"));
}

const defaultJoinPath = (...parts: ReadonlyArray<string>) =>
  parts
    .filter((part) => part.length > 0)
    .map((part, index) => (index === 0 ? part.replace(/\/+$/, "") : part.replace(/^\/+|\/+$/g, "")))
    .join("/");

const readJsonFile = (
  filePath: string,
  readText: (filePath: string) => Effect.Effect<string | null>,
): Effect.Effect<Record<string, unknown> | null> =>
  readText(filePath).pipe(
    Effect.map((raw) => {
      if (!raw) return null;
      const decoded = decodeUnknownJsonOption(raw);
      return Option.isSome(decoded) ? asRecord(decoded.value) : null;
    }),
  );

export const resolveLocalAdapterToken = Effect.fn(
  "providerQuotaAdapters.resolveLocalAdapterToken",
)(function* (adapter: BuiltInUsageLimitHttpAdapter, url: URL, deps: LocalAdapterTokenDeps) {
  const env = deps.env ?? process.env;
  const home = deps.home ?? NodeOS.homedir();
  const readText = deps.readText ?? (() => Effect.succeed(null));
  const join = deps.joinPath ?? defaultJoinPath;
  const nowMs = deps.nowMs;

  switch (adapter) {
    case "copilot": {
      for (const variable of ["COPILOT_TOKEN", "GITHUB_TOKEN", "GITHUB_PAT"]) {
        const value = env[variable]?.trim();
        if (value) return { kind: "found", token: value } as const;
      }
      const candidates = [
        ...(env.APPDATA ? [join(env.APPDATA, "GitHub CLI", "hosts.yml")] : []),
        join(home, ".config", "gh", "hosts.yml"),
      ];
      for (const filePath of candidates) {
        const raw = yield* readText(filePath);
        if (!raw) continue;
        const token = parseGhHostsGithubToken(raw);
        if (token) return { kind: "found", token } as const;
      }
      return { kind: "missing" } as const;
    }

    case "kimi": {
      for (const variable of ["KIMI_TOKEN", "KIMI_API_KEY"]) {
        const value = env[variable]?.trim();
        if (value) return { kind: "found", token: value } as const;
      }
      const homes = [env.KIMI_CODE_HOME || join(home, ".kimi-code"), join(home, ".kimi")];
      let sawExpired = false;
      const targetOrigin = url.origin.toLowerCase();
      for (const kimiHome of homes) {
        let best: { token: string; expiresAt: number } | undefined;
        for (const deployment of KIMI_DEPLOYMENTS) {
          if (targetOrigin.includes("kimi.") && deployment.origin !== targetOrigin) {
            continue;
          }
          const json = yield* readJsonFile(
            join(kimiHome, "credentials", `${deployment.slot}.json`),
            readText,
          );
          const token = asTrimmedString(json?.access_token);
          if (!token) continue;
          const expiresAtSec = asFiniteNumber(json?.expires_at);
          if (expiresAtSec !== null && expiresAtSec * 1000 <= nowMs) {
            sawExpired = true;
            continue;
          }
          const expiresAt = expiresAtSec ?? Number.POSITIVE_INFINITY;
          if (!best || expiresAt > best.expiresAt) {
            best = { token, expiresAt };
          }
        }
        if (best) return { kind: "found", token: best.token } as const;
      }
      return sawExpired ? ({ kind: "expired" } as const) : ({ kind: "missing" } as const);
    }

    case "minimax": {
      const envKey = env.MINIMAX_API_KEY?.trim();
      if (envKey) return { kind: "found", token: envKey } as const;
      let sawExpired = false;
      const credentials = yield* readJsonFile(join(home, ".mmx", "credentials.json"), readText);
      const credToken = asTrimmedString(credentials?.access_token);
      if (credToken) {
        const expiresAt = asTrimmedString(credentials?.expires_at);
        if (expiresAt && Date.parse(expiresAt) <= nowMs) {
          sawExpired = true;
        } else {
          return { kind: "found", token: credToken } as const;
        }
      }
      const config = yield* readJsonFile(join(home, ".mmx", "config.json"), readText);
      const configApiKey = asTrimmedString(config?.api_key);
      if (configApiKey) return { kind: "found", token: configApiKey } as const;
      const oauth = asRecord(config?.oauth);
      const oauthToken = asTrimmedString(oauth?.access_token);
      if (oauthToken) {
        const expiresAt = asTrimmedString(oauth?.expires_at);
        if (expiresAt && Date.parse(expiresAt) <= nowMs) {
          sawExpired = true;
        } else {
          return { kind: "found", token: oauthToken } as const;
        }
      }
      return sawExpired ? ({ kind: "expired" } as const) : ({ kind: "missing" } as const);
    }

    case "openrouter": {
      const path = url.pathname.toLowerCase();
      const variable = path.endsWith("/credits") ? "OPENROUTER_MANAGEMENT_KEY" : "OPENROUTER_API_KEY";
      const token = env[variable]?.trim();
      return token ? ({ kind: "found", token } as const) : ({ kind: "missing" } as const);
    }

    case "zai": {
      for (const variable of ["Z_AI_API_KEY", "ZAI_API_KEY", "GLM_API_KEY"]) {
        const value = env[variable]?.trim();
        if (value) return { kind: "found", token: value } as const;
      }
      const credPath = join(
        env.XDG_CONFIG_HOME || join(home, ".config"),
        "glm-acp-agent",
        "credentials.json",
      );
      const json = yield* readJsonFile(credPath, readText);
      const token = asTrimmedString(json?.z_ai_api_key);
      return token ? ({ kind: "found", token } as const) : ({ kind: "missing" } as const);
    }
  }
});

export function buildAdapterRequest(
  adapter: BuiltInUsageLimitHttpAdapter,
  url: URL,
  token: string,
): HttpClientRequest.HttpClientRequest {
  const base = HttpClientRequest.get(url).pipe(
    HttpClientRequest.setHeader("Accept", "application/json"),
  );
  if (adapter === "copilot") {
    return base.pipe(
      HttpClientRequest.setHeaders({
        Authorization: `token ${token}`,
        "Editor-Version": "vscode/1.96.2",
        "Editor-Plugin-Version": "copilot-chat/0.26.7",
        "User-Agent": "GitHubCopilotChat/0.26.7",
        "X-Github-Api-Version": "2025-04-01",
      }),
    );
  }
  return base.pipe(HttpClientRequest.setHeader("Authorization", `Bearer ${token}`));
}

export function parseCopilotQuotaResponse(json: unknown): QuotaParseResult {
  const root = asRecord(json);
  if (!root) return { ok: false, error: "Invalid Copilot usage response." };
  const plan = asTrimmedString(root.copilot_plan);
  const resetsAt = toIsoDateTime(root.quota_reset_date_utc ?? root.quota_reset_date);
  const snapshots = asRecord(root.quota_snapshots);
  const premium = asRecord(snapshots?.premium_interactions);
  const windows: QuotaWindow[] = [];

  if (premium) {
    if (premium.unlimited === true) {
      windows.push({
        id: "premium_interactions",
        kind: "monthly",
        label: "Premium requests (Unlimited)",
        usedPercent: 0,
        ...(resetsAt ? { resetsAt } : {}),
      });
    } else {
      const percentRemaining = asFiniteNumber(premium.percent_remaining);
      const entitlement = asFiniteNumber(premium.entitlement);
      const remaining = asFiniteNumber(premium.remaining);
      let usedPercent: number | null = null;
      if (percentRemaining !== null) {
        usedPercent = clampPercent(100 - percentRemaining);
      } else if (entitlement !== null && entitlement > 0 && remaining !== null) {
        usedPercent = clampPercent(((entitlement - remaining) / entitlement) * 100);
      }
      if (usedPercent !== null) {
        const countSuffix =
          remaining !== null && entitlement !== null
            ? ` (${Math.max(0, Math.round(remaining))} / ${Math.round(entitlement)})`
            : "";
        windows.push({
          id: "premium_interactions",
          kind: "monthly",
          label: `Premium requests${countSuffix}`,
          usedPercent,
          ...(resetsAt ? { resetsAt } : {}),
        });
      }
    }
  }

  if (windows.length === 0) {
    return { ok: false, error: "No Copilot quota windows reported." };
  }

  return finalizeAccount({
    id: "copilot",
    label: plan ? `GitHub Copilot (${plan})` : "GitHub Copilot",
    windows,
  });
}

function kimiDurationKind(
  duration: number | null,
  timeUnit: string | undefined,
): ServerProviderUsageWindow["kind"] {
  if (duration === null || !timeUnit) return "other";
  const normalized = timeUnit.replace(/^TIME_UNIT_/i, "").toUpperCase();
  if (normalized === "SECOND" || normalized === "MINUTE" || normalized === "HOUR") {
    return "session";
  }
  if (normalized === "DAY" || normalized === "WEEK") {
    return "weekly";
  }
  return "other";
}

function kimiDurationLabel(duration: number | null, timeUnit: string | undefined): string | null {
  if (duration === null || !timeUnit) return null;
  const normalized = timeUnit.replace(/^TIME_UNIT_/i, "").toUpperCase();
  if (normalized === "MINUTE") {
    return duration % 60 === 0 ? `${duration / 60}-hour limit` : `${duration}-minute limit`;
  }
  if (normalized === "HOUR") return `${duration}-hour limit`;
  if (normalized === "DAY") return `${duration}-day limit`;
  if (normalized === "WEEK") return `${duration}-week limit`;
  if (normalized === "SECOND") return `${duration}-second limit`;
  return null;
}

function parseKimiWindow(
  fields: Record<string, unknown>,
  fallbackId: string,
  fallbackLabel: string,
  kind: ServerProviderUsageWindow["kind"],
  seenIds: Set<string>,
): QuotaWindow | null {
  const limit = asFiniteNumber(fields.limit);
  if (limit === null || limit <= 0) return null;
  const used = asFiniteNumber(fields.used);
  const remaining = asFiniteNumber(fields.remaining);
  const usedValue = used ?? (remaining !== null ? limit - remaining : null);
  if (usedValue === null) return null;
  const resetsAt = toIsoDateTime(
    fields.resetTime ?? fields.resetAt ?? fields.reset_time ?? fields.reset_at,
  );
  const label =
    asTrimmedString(fields.name) ??
    asTrimmedString(fields.title) ??
    asTrimmedString(fields.scope) ??
    fallbackLabel;
  return {
    id: uniqueId(fallbackId, seenIds),
    kind,
    label,
    usedPercent: clampPercent((usedValue / limit) * 100),
    ...(resetsAt ? { resetsAt } : {}),
  };
}

export function parseKimiQuotaResponse(json: unknown): QuotaParseResult {
  const root = asRecord(json);
  if (!root) return { ok: false, error: "Invalid Kimi usage response." };
  const windows: QuotaWindow[] = [];
  const seenIds = new Set<string>();

  const topUsage = asRecord(root.usage);
  if (topUsage) {
    const duration = asFiniteNumber(topUsage.duration);
    const timeUnit = asTrimmedString(topUsage.timeUnit);
    const parsed = parseKimiWindow(
      topUsage,
      "coding_usage",
      kimiDurationLabel(duration, timeUnit) ?? "Usage limit",
      kimiDurationKind(duration, timeUnit),
      seenIds,
    );
    if (parsed) windows.push(parsed);
  }

  const limits = Array.isArray(root.limits) ? root.limits : [];
  for (let index = 0; index < limits.length; index += 1) {
    const entry = asRecord(limits[index]);
    if (!entry) continue;
    const detail = asRecord(entry.detail);
    const hasDetailData =
      detail !== null &&
      (detail.limit !== undefined || detail.used !== undefined || detail.remaining !== undefined);
    const fields = hasDetailData ? detail : entry;
    const winMeta = asRecord(entry.window);
    const duration = asFiniteNumber(winMeta?.duration ?? entry.duration ?? fields.duration);
    const timeUnit =
      asTrimmedString(winMeta?.timeUnit) ??
      asTrimmedString(entry.timeUnit) ??
      asTrimmedString(fields.timeUnit);
    const explicitLabel =
      asTrimmedString(entry.name) ??
      asTrimmedString(entry.title) ??
      asTrimmedString(entry.scope) ??
      asTrimmedString(fields.name) ??
      asTrimmedString(fields.title) ??
      asTrimmedString(fields.scope);
    const generatedLabel = kimiDurationLabel(duration, timeUnit) ?? `Limit ${index + 1}`;
    const baseId =
      duration !== null && timeUnit
        ? `coding_limit_${slugPart(String(duration))}_${slugPart(timeUnit)}`
        : explicitLabel
          ? `coding_limit_${slugPart(explicitLabel)}`
          : `coding_limit_${index + 1}`;
    const parsed = parseKimiWindow(
      fields,
      baseId,
      explicitLabel ?? generatedLabel,
      kimiDurationKind(duration, timeUnit),
      seenIds,
    );
    if (parsed) windows.push(parsed);
  }

  if (windows.length === 0) {
    return { ok: false, error: "No Kimi usage limits reported." };
  }

  return finalizeAccount({
    id: "kimi",
    label: "Kimi Code",
    windows,
  });
}

function computeMiniMaxUsedPct(
  remainingPct: number | null,
  usedCount: number | null,
  totalCount: number | null,
): number | null {
  if (remainingPct !== null) return clampPercent(100 - remainingPct);
  if (totalCount !== null && totalCount > 0 && usedCount !== null) {
    return clampPercent((usedCount / totalCount) * 100);
  }
  return null;
}

export function parseMiniMaxQuotaResponse(json: unknown): QuotaParseResult {
  const root = asRecord(json);
  if (!root) return { ok: false, error: "Invalid MiniMax usage response." };
  const baseResp = asRecord(root.base_resp);
  const statusCode = asFiniteNumber(baseResp?.status_code);
  if (statusCode !== null && statusCode !== 0) {
    return {
      ok: false,
      error: asTrimmedString(baseResp?.status_msg) ?? "No active MiniMax coding plan.",
    };
  }

  const models = Array.isArray(root.model_remains) ? root.model_remains : [];
  const windows: QuotaWindow[] = [];
  const seenIds = new Set<string>();

  for (const rawModel of models) {
    const model = asRecord(rawModel);
    if (!model) continue;
    const modelName = asTrimmedString(model.model_name) ?? "token-plan";
    const intervalPct = computeMiniMaxUsedPct(
      asFiniteNumber(model.current_interval_remaining_percent),
      asFiniteNumber(model.current_interval_usage_count),
      asFiniteNumber(model.current_interval_total_count),
    );
    if (intervalPct !== null) {
      const resetsAt = toIsoDateTime(model.end_time);
      windows.push({
        id: uniqueId(`interval_${slugPart(modelName)}`, seenIds),
        kind: "session",
        label: `${modelName} · Interval`,
        usedPercent: intervalPct,
        ...(resetsAt ? { resetsAt } : {}),
      });
    }
    const weeklyPct = computeMiniMaxUsedPct(
      asFiniteNumber(model.current_weekly_remaining_percent),
      asFiniteNumber(model.current_weekly_usage_count),
      asFiniteNumber(model.current_weekly_total_count),
    );
    if (weeklyPct !== null) {
      const resetsAt = toIsoDateTime(model.weekly_end_time);
      windows.push({
        id: uniqueId(`weekly_${slugPart(modelName)}`, seenIds),
        kind: "weekly",
        label: `${modelName} · Weekly`,
        usedPercent: weeklyPct,
        ...(resetsAt ? { resetsAt } : {}),
      });
    }
  }

  if (windows.length === 0) {
    return { ok: false, error: "No active MiniMax coding plan windows." };
  }

  return finalizeAccount({
    id: "minimax",
    label: "MiniMax Coding Plan",
    windows,
  });
}

export function parseOpenRouterQuotaResponse(json: unknown, url: URL): QuotaParseResult {
  const root = asRecord(json);
  const data = asRecord(root?.data);
  if (!data) return { ok: false, error: "Invalid OpenRouter usage response." };

  const totalCredits = asFiniteNumber(data.total_credits);
  const totalUsage = asFiniteNumber(data.total_usage);
  if (
    url.pathname.toLowerCase().endsWith("/credits") ||
    (totalCredits !== null && totalUsage !== null)
  ) {
    if (totalCredits === null || totalUsage === null) {
      return { ok: false, error: "OpenRouter credits payload is incomplete." };
    }
    const remaining = Math.max(0, totalCredits - totalUsage);
    const usedPercent =
      totalCredits > 0 ? clampPercent((totalUsage / totalCredits) * 100) : totalUsage > 0 ? 100 : 0;
    return finalizeAccount({
      id: "openrouter-credits",
      label: `OpenRouter Credits (${formatUsd(remaining)} left)`,
      windows: [
        {
          id: "credits",
          kind: "other",
          label: `Credits (${formatUsd(remaining)} / ${formatUsd(totalCredits)})`,
          usedPercent,
        },
      ],
    });
  }

  const daily = asFiniteNumber(data.usage_daily);
  const weekly = asFiniteNumber(data.usage_weekly);
  const monthly = asFiniteNumber(data.usage_monthly);
  if (daily === null && weekly === null && monthly === null) {
    return { ok: false, error: "OpenRouter key spend metrics are missing." };
  }

  const keyName = asTrimmedString(data.label);
  const limit = asFiniteNumber(data.limit);
  const limitRemaining = asFiniteNumber(data.limit_remaining);
  const cumulativeUsage = asFiniteNumber(data.usage);

  const windows: QuotaWindow[] = [];
  if (limit !== null && limit > 0) {
    const used =
      limitRemaining !== null ? Math.max(0, limit - limitRemaining) : (cumulativeUsage ?? 0);
    windows.push({
      id: "key_limit",
      kind: "monthly",
      label: `Key limit (${formatUsd(used)} / ${formatUsd(limit)})`,
      usedPercent: clampPercent((used / limit) * 100),
    });
  } else {
    const parts = [
      daily !== null ? `${formatUsd(daily)} today` : null,
      weekly !== null ? `${formatUsd(weekly)} wk` : null,
      monthly !== null ? `${formatUsd(monthly)} mo` : null,
    ]
      .filter(Boolean)
      .join(" · ");
    windows.push({
      id: "spend_summary",
      kind: "monthly",
      label: `Spend: ${parts} (no cap)`,
      usedPercent: 0,
    });
  }

  const labelSummary = [
    daily !== null ? `${formatUsd(daily)} today` : null,
    monthly !== null ? `${formatUsd(monthly)} mo` : null,
  ]
    .filter(Boolean)
    .join(" · ");
  const accountTitle = keyName ? `OpenRouter (${keyName})` : "OpenRouter";

  return finalizeAccount({
    id: "openrouter-key",
    label: labelSummary ? `${accountTitle} · ${labelSummary}` : accountTitle,
    windows,
  });
}

export function parseZaiQuotaResponse(json: unknown): QuotaParseResult {
  const root = asRecord(json);
  if (!root) return { ok: false, error: "Invalid Z.ai usage response." };
  const code = asFiniteNumber(root.code);
  if (root.success === false && (code === 401 || code === 403)) {
    return { ok: false, error: `Authentication rejected (HTTP ${code}).` };
  }

  const entries = Array.isArray(root.data) ? root.data : [];
  const sub = entries.length > 0 ? asRecord(entries[0]) : null;
  if (!sub) {
    return { ok: false, error: "No active Z.ai coding plan." };
  }

  const productName = asTrimmedString(sub.productName) ?? "Z.ai Coding Plan";
  const status = asTrimmedString(sub.status);
  const valid = asTrimmedString(sub.valid);
  const resetsAt = toIsoDateTime(valid);
  const windowLabelParts = [status ? `Status: ${status}` : null, valid ? `Valid: ${valid}` : null]
    .filter(Boolean)
    .join(" · ");

  return finalizeAccount({
    id: "zai",
    label: productName,
    windows: [
      {
        id: "subscription",
        kind: "monthly",
        label: windowLabelParts || productName,
        usedPercent: 0,
        ...(resetsAt ? { resetsAt } : {}),
      },
    ],
  });
}

export function parseAdapterQuotaResponse(
  adapter: BuiltInUsageLimitHttpAdapter,
  json: unknown,
  url: URL,
): QuotaParseResult {
  switch (adapter) {
    case "copilot":
      return parseCopilotQuotaResponse(json);
    case "kimi":
      return parseKimiQuotaResponse(json);
    case "minimax":
      return parseMiniMaxQuotaResponse(json);
    case "openrouter":
      return parseOpenRouterQuotaResponse(json, url);
    case "zai":
      return parseZaiQuotaResponse(json);
  }
}
