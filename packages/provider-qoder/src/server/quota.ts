import type { ServerProviderUsageLimits, ServerProviderUsageWindow } from "@t3tools/contracts";
import { clampPercent, makeUsageLimits } from "@t3tools/provider-core/server/usageLimits";
import {
  nonEmptyTrimmed,
  spawnAndCollect,
  type CommandResult,
} from "@t3tools/provider-core/server/snapshotProbe";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

const QUOTA_PATH = "/api/v2/quota/usage";
/** The CLI treats an end date at or past this unix-ms sentinel as "no expiry". */
const QUOTA_EXPIRES_MS_MAX = 325036512e5;
const CACHE_TEXT_LIMIT = 1_000_000;
const QUOTA_PROBE_TIMEOUT = "15 seconds";
/** A quota host must not receive the bearer token after a redirect. */
const NO_REDIRECT: RequestInit = { redirect: "error" };
const decodeJson = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Unknown));

const CREDIT_BUCKETS = [
  {
    id: "plan-credits",
    label: "Plan Credits",
    keys: ["userQuota", "user_quota"],
    preferCap: false,
  },
  {
    id: "add-on-credits",
    label: "Add-on Credits",
    keys: ["addOnQuota", "add_on_quota"],
    preferCap: false,
  },
  {
    id: "org-resource-package",
    label: "Org Resource Package",
    keys: ["orgResourcePackage", "org_resource_package", "sharedQuota", "shared_quota"],
    preferCap: true,
  },
] as const;

const PLAN_NAMES: Readonly<Record<string, string>> = {
  teams: "Teams",
  team: "Teams",
  free: "Free",
  pro: "Pro",
  plus: "Plus",
  enterprise: "Enterprise",
  personal: "Personal",
  ultra: "Ultra",
};

const DEFAULT_OPENAPI_HOSTS = ["https://openapi.qoder.sh", "https://center.qoder.sh"] as const;

/**
 * Qoder decrypts the login blob inside the CLI and has no quota command.
 * The import watches that parse, then asks the official quota endpoint itself.
 * It writes only the credit snapshot: the token never leaves the child.
 */
const QUOTA_HOOK_SOURCE = `const marker = Symbol.for("korus.qoderQuotaHook");
if (!globalThis[marker]) {
  globalThis[marker] = true;
  const { writeFileSync } = await import("node:fs");
  const out = process.env.KORUS_QODER_QUOTA_FILE;
  const hosts = (process.env.KORUS_QODER_QUOTA_HOSTS ?? "")
    .split(",")
    .map((host) => host.trim())
    .filter((host) => host.startsWith("https://"));
  const original = JSON.parse;
  let pending = null;
  const realExit = process.exit;
  process.exit = function korusQuotaExit(code) {
    if (pending) {
      const task = pending;
      pending = null;
      task.finally(() => realExit.call(process, code));
      return;
    }
    return realExit.call(process, code);
  };
  const number = (value) => (typeof value === "number" && Number.isFinite(value) ? value : undefined);
  const bucket = (source) => {
    if (!source || typeof source !== "object") return null;
    const snapshot = {
      total: number(source.total),
      cap: number(source.cap),
      used: number(source.used),
      remaining: number(source.remaining),
      percentage: number(source.percentage),
    };
    return Object.values(snapshot).some((value) => value !== undefined) ? snapshot : null;
  };
  const pick = (body, keys) => {
    for (const key of keys) {
      const parsed = bucket(body[key]);
      if (parsed) return parsed;
    }
    return null;
  };
  const sanitize = (body) => {
    if (!body || typeof body !== "object") return null;
    const userType = body.userType ?? body.user_type;
    const planTierName = body.planTierName ?? body.plan_tier_name;
    const expiresAt = body.expiresAt ?? body.expires_at;
    return {
      userType: typeof userType === "string" ? userType : undefined,
      planTierName: typeof planTierName === "string" ? planTierName : undefined,
      totalUsagePercentage: number(body.totalUsagePercentage ?? body.total_usage_percentage),
      isQuotaExceeded:
        typeof (body.isQuotaExceeded ?? body.is_quota_exceeded) === "boolean"
          ? (body.isQuotaExceeded ?? body.is_quota_exceeded)
          : undefined,
      expiresAt: typeof expiresAt === "number" || typeof expiresAt === "string" ? expiresAt : undefined,
      userQuota: pick(body, ["userQuota", "user_quota"]),
      addOnQuota: pick(body, ["addOnQuota", "add_on_quota"]),
      orgResourcePackage: pick(body, [
        "orgResourcePackage",
        "org_resource_package",
        "sharedQuota",
        "shared_quota",
      ]),
    };
  };
  JSON.parse = function korusQuotaParse(text, reviver) {
    const value = original.call(JSON, text, reviver);
    if (
      pending === null &&
      out &&
      value &&
      typeof value === "object" &&
      (typeof value.security_oauth_token === "string" || typeof value.access_token === "string")
    ) {
      const token = value.security_oauth_token || value.access_token;
      pending = (async () => {
        for (const host of hosts) {
          try {
            const response = await fetch(host.replace(/\\/$/, "") + ${JSON.stringify(QUOTA_PATH)}, {
              headers: { Authorization: "Bearer " + token, Accept: "application/json" },
              signal: AbortSignal.timeout(8000),
            });
            if (!response.ok) continue;
            const snapshot = sanitize(await response.json());
            const buckets = snapshot
              ? [snapshot.userQuota, snapshot.addOnQuota, snapshot.orgResourcePackage]
              : [];
            const useful =
              snapshot &&
              (snapshot.isQuotaExceeded === true ||
                buckets.some(
                  (bucket) =>
                    bucket &&
                    ((bucket.total ?? 0) > 0 ||
                      (bucket.cap ?? 0) > 0 ||
                      (bucket.used ?? 0) > 0 ||
                      (typeof bucket.percentage === "number" && bucket.percentage > 0)),
                ));
            if (!useful) continue;
            writeFileSync(out, JSON.stringify(snapshot));
            return;
          } catch {
            // The next host is the fallback. The token stays in this process.
          }
        }
      })();
    }
    return value;
  };
}
`;

export interface QoderAccountProbe {
  readonly loggedIn?: boolean;
  /** `status -o json` ran and exited 0, so a text status probe would only repeat it. */
  readonly statusChecked?: boolean;
  readonly email?: string;
  readonly planLabel?: string;
  readonly usageLimits?: ServerProviderUsageLimits;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function finiteNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function stringField(record: Record<string, unknown>, key: string): string | undefined {
  const value = record[key];
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : undefined;
}

function firstRecord(
  source: Record<string, unknown>,
  keys: readonly string[],
): Record<string, unknown> | null {
  for (const key of keys) {
    const record = asRecord(source[key]);
    if (record) return record;
  }
  return null;
}

function pushHost(hosts: string[], value: string) {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return;
  }
  if (url.protocol !== "https:") return;
  if (!hosts.includes(url.origin)) hosts.push(url.origin);
}

/** Official plan name. `account_type: user` is not a plan, and an email is not one either. */
export function qoderPlanLabel(input: {
  readonly userType?: unknown;
  readonly planTierName?: unknown;
}): string | null {
  const tier = typeof input.planTierName === "string" ? input.planTierName.trim() : "";
  if (tier && !tier.includes("@") && !/^(?:user|account)$/i.test(tier)) return tier;
  const userType = typeof input.userType === "string" ? input.userType.trim().toLowerCase() : "";
  if (!userType || userType === "user" || userType === "account") return null;
  return PLAN_NAMES[userType] ?? `${userType.charAt(0).toUpperCase()}${userType.slice(1)}`;
}

export function qoderQuotaResetsAt(value: unknown): string | undefined {
  const millis = expiresMillis(value);
  return millis === null ? undefined : DateTime.formatIso(DateTime.makeUnsafe(millis));
}

function expiresMillis(value: unknown): number | null {
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (!trimmed) return null;
    const numeric = Number(trimmed);
    if (Number.isFinite(numeric)) return expiresMillis(numeric);
    const parsed = Date.parse(trimmed);
    return Number.isFinite(parsed) ? expiresMillis(parsed) : null;
  }
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) return null;
  const millis = value < 1e12 ? value * 1000 : value;
  if (millis < 1e12 || millis >= QUOTA_EXPIRES_MS_MAX) return null;
  return millis;
}

function bucketGrant(
  record: Record<string, unknown>,
  preferCap: boolean,
): { readonly granted: number | null; readonly used: number | null } {
  const cap = finiteNumber(record.cap);
  const total = finiteNumber(record.total);
  const granted = preferCap && cap !== null && cap > 0 ? cap : total !== null ? total : cap;
  return { granted, used: finiteNumber(record.used) };
}

/** Empty 0/0 grants are omitted. A 0–1 fraction matches the CLI's own normalizer. */
export function qoderCreditUsedPercent(
  record: Record<string, unknown>,
  preferCap: boolean,
): number | null {
  const { granted, used } = bucketGrant(record, preferCap);
  const percentage = finiteNumber(record.percentage);
  if ((granted ?? 0) === 0 && (used ?? 0) === 0 && (percentage === null || percentage === 0)) {
    return null;
  }
  if (granted !== null && granted > 0 && used !== null) {
    return clampPercent((used / granted) * 100);
  }
  if (percentage === null) return null;
  return clampPercent(percentage >= 0 && percentage <= 1 ? percentage * 100 : percentage);
}

function quotaExceeded(record: Record<string, unknown>): boolean {
  const flag = record.isQuotaExceeded ?? record.is_quota_exceeded;
  if (typeof flag === "boolean") return flag;
  const total = finiteNumber(record.totalUsagePercentage ?? record.total_usage_percentage);
  if (total === null) return false;
  return (total >= 0 && total <= 1 ? total * 100 : total) >= 100;
}

/**
 * Credit pools stack. The hidden `credits` window is the weighted total the card shows.
 * One full pool does not, by itself, mean the account is out.
 */
export function qoderQuotaResponseToLimits(
  body: unknown,
  checkedAt: string,
): ServerProviderUsageLimits | undefined {
  const record = asRecord(body);
  if (!record) return undefined;
  const resetsAt = qoderQuotaResetsAt(record.expiresAt ?? record.expires_at);
  const windows: ServerProviderUsageWindow[] = [];
  const weights: Array<{ granted: number | null; used: number; usedPercent: number }> = [];
  for (const bucket of CREDIT_BUCKETS) {
    const source = firstRecord(record, bucket.keys);
    if (!source) continue;
    const usedPercent = qoderCreditUsedPercent(source, bucket.preferCap);
    if (usedPercent === null) continue;
    const { granted, used } = bucketGrant(source, bucket.preferCap);
    windows.push({
      id: bucket.id,
      kind: "other",
      label: bucket.label,
      usedPercent,
      ...creditAmount(granted, used),
      ...(resetsAt ? { resetsAt } : {}),
    });
    weights.push({ granted, used: used ?? 0, usedPercent });
  }
  const exceeded = quotaExceeded(record);
  if (windows.length === 0 && !exceeded) return undefined;
  if (exceeded) {
    windows.push({
      id: "quota-exceeded",
      kind: "other",
      label: "Credits",
      usedPercent: 100,
      ...(resetsAt ? { resetsAt } : {}),
    });
  }
  const grantedTotal = weights.every((entry) => entry.granted !== null && entry.granted > 0)
    ? weights.reduce((sum, entry) => sum + (entry.granted ?? 0), 0)
    : null;
  const usedTotal =
    grantedTotal === null ? null : weights.reduce((sum, entry) => sum + entry.used, 0);
  windows.push({
    id: "credits",
    kind: "other",
    label: "Credits",
    usedPercent: exceeded ? 100 : combinedUsedPercent(weights),
    ...creditAmount(grantedTotal, exceeded && grantedTotal !== null ? grantedTotal : usedTotal),
    ...(resetsAt ? { resetsAt } : {}),
  });
  return makeUsageLimits({ checkedAt, windows });
}

function creditAmount(
  granted: number | null,
  used: number | null,
): Pick<ServerProviderUsageWindow, "usedAmount" | "allowance" | "amountUnit"> {
  if (granted === null || granted <= 0 || used === null || used < 0) return {};
  return { usedAmount: used, allowance: granted, amountUnit: "credits" };
}

function combinedUsedPercent(
  weights: readonly { granted: number | null; used: number; usedPercent: number }[],
): number {
  if (weights.length === 0) return 0;
  const weighted = weights.every((entry) => entry.granted !== null && entry.granted > 0);
  if (!weighted) {
    return Math.min(...weights.map((entry) => entry.usedPercent));
  }
  const granted = weights.reduce((sum, entry) => sum + (entry.granted ?? 0), 0);
  const used = weights.reduce((sum, entry) => sum + entry.used, 0);
  return granted > 0 ? clampPercent((used / granted) * 100) : 0;
}

export function readQoderOpenApiHostsFromCache(parsed: unknown): string[] {
  const entries = asRecord(parsed)?.entries;
  const record = asRecord(entries);
  if (!record) return [];
  const hosts: string[] = [];
  for (const entry of Object.values(record)) {
    const spec = asRecord(entry);
    if (!spec) continue;
    if (typeof spec.openapiEndpoint === "string") pushHost(hosts, spec.openapiEndpoint);
    const openapi = asRecord(asRecord(spec.endpointSets)?.openapi);
    if (!openapi) continue;
    if (typeof openapi.selected === "string") pushHost(hosts, openapi.selected);
    if (Array.isArray(openapi.candidates)) {
      for (const candidate of openapi.candidates) {
        if (typeof candidate === "string") pushHost(hosts, candidate);
      }
    }
  }
  return hosts;
}

export function qoderOpenApiHosts(input: {
  readonly binaryPath: string;
  readonly cachedHosts: readonly string[];
}): readonly string[] {
  const hosts: string[] = [];
  for (const host of input.cachedHosts) pushHost(hosts, host);
  if (/qoderclicn/i.test(input.binaryPath)) pushHost(hosts, "https://openapi.qoder.com.cn");
  for (const host of DEFAULT_OPENAPI_HOSTS) pushHost(hosts, host);
  return hosts;
}

export function qoderStatusIdentity(stdout: string): {
  readonly loggedIn: boolean;
  readonly email?: string;
  readonly userType?: string;
  readonly planTierName?: string;
} | null {
  const start = stdout.indexOf("{");
  const end = stdout.lastIndexOf("}");
  if (start < 0 || end <= start) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(stdout.slice(start, end + 1));
  } catch {
    return null;
  }
  const record = asRecord(parsed);
  if (!record || (record.logged_in !== true && record.loggedIn !== true)) return null;
  const email = stringField(record, "email");
  const userType = stringField(record, "user_type") ?? stringField(record, "userType");
  const planTierName = stringField(record, "plan_tier_name") ?? stringField(record, "planTierName");
  return {
    loggedIn: true,
    ...(email ? { email } : {}),
    ...(userType ? { userType } : {}),
    ...(planTierName ? { planTierName } : {}),
  };
}

async function readLeadingText(filePath: string): Promise<string> {
  const handle = await import("node:fs/promises").then((fs) => fs.open(filePath, "r"));
  try {
    const buffer = Buffer.alloc(160);
    await handle.read(buffer, 0, buffer.length, 0);
    return buffer.toString("utf8");
  } finally {
    await handle.close();
  }
}

const readNodeScriptPath = Effect.fn("Qoder.readNodeScriptPath")(function* (binaryPath: string) {
  const fs = yield* FileSystem.FileSystem;
  const realPath = yield* fs.realPath(binaryPath).pipe(Effect.orElseSucceed(() => binaryPath));
  if (/\.(?:[cm]?js)$/i.test(realPath)) return realPath;
  const head = yield* Effect.tryPromise({
    try: () => readLeadingText(realPath),
    catch: () => "unreadable",
  }).pipe(Effect.orElseSucceed(() => ""));
  const shebang = head.split(/\r?\n/u, 1)[0] ?? "";
  return shebang.startsWith("#!") && /\bnode\b/.test(shebang) ? realPath : null;
});

const loadCachedOpenApiHosts = Effect.fn("Qoder.loadCachedOpenApiHosts")(function* (home: string) {
  if (!home) return [] as string[];
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const hosts: string[] = [];
  for (const parts of [
    [".qoder", ".cache", "qoder-client-endpoint-cache.json"],
    [".qoder", ".cache", "endpoint-cache.json"],
  ] as const) {
    const text = yield* fs
      .readFileString(path.join(home, ...parts))
      .pipe(Effect.orElseSucceed(() => ""));
    if (!text || text.length > CACHE_TEXT_LIMIT) continue;
    const parsed = decodeJson(text);
    // A stale endpoint cache just falls through to the public quota host.
    if (Option.isNone(parsed)) continue;
    hosts.push(...readQoderOpenApiHostsFromCache(parsed.value));
  }
  return hosts;
});

const fetchQoderQuota = Effect.fn("Qoder.fetchQuota")(
  function* (token: string, hosts: readonly string[]) {
    const client = yield* HttpClient.HttpClient;
    for (const host of hosts) {
      // The next official host is the fallback. The token stays out of the failure.
      const response = yield* client
        .execute(
          HttpClientRequest.get(`${host}${QUOTA_PATH}`).pipe(
            HttpClientRequest.bearerToken(token),
            HttpClientRequest.acceptJson,
          ),
        )
        .pipe(
          Effect.provideService(FetchHttpClient.RequestInit, NO_REDIRECT),
          Effect.timeout("8 seconds"),
          Effect.option,
        );
      if (Option.isNone(response)) continue;
      if (response.value.status < 200 || response.value.status >= 300) continue;
      const body = yield* response.value.json.pipe(Effect.option);
      if (Option.isSome(body) && asRecord(body.value)) return body.value;
    }
    return null;
  },
  Effect.provide(FetchHttpClient.layer),
  Effect.orElseSucceed(() => null),
);

function accountFromQuota(
  body: unknown,
  checkedAt: string,
  identity?: {
    readonly email?: string;
    readonly userType?: string;
    readonly planTierName?: string;
  },
): QoderAccountProbe {
  const record = asRecord(body);
  const planLabel = qoderPlanLabel({
    userType: identity?.userType ?? record?.userType ?? record?.user_type,
    planTierName: identity?.planTierName ?? record?.planTierName ?? record?.plan_tier_name,
  });
  const usageLimits = body ? qoderQuotaResponseToLimits(body, checkedAt) : undefined;
  return {
    ...(identity
      ? { loggedIn: true as const, ...(identity.email ? { email: identity.email } : {}) }
      : {}),
    ...(planLabel ? { planLabel } : {}),
    ...(usageLimits ? { usageLimits } : {}),
  };
}

const probeQoderCliQuota = Effect.fn("Qoder.probeCliQuota")(function* (input: {
  readonly binaryPath: string;
  readonly scriptPath: string;
  readonly environment: NodeJS.ProcessEnv;
  readonly hosts: readonly string[];
  readonly checkedAt: string;
}) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  return yield* Effect.scoped(
    Effect.gen(function* () {
      const directory = yield* fs.makeTempDirectoryScoped({ prefix: "korus-qoder-quota-" });
      const hookPath = path.join(directory, "quota-hook.mjs");
      const quotaPath = path.join(directory, "quota.json");
      yield* fs.writeFileString(hookPath, QUOTA_HOOK_SOURCE);
      // The desktop server is Electron. `--import` has to be an argv flag: a
      // NODE_OPTIONS hook never showed up in that process, while status still did.
      const electron = "electron" in process.versions;
      const childEnv: NodeJS.ProcessEnv = {
        ...input.environment,
        KORUS_QODER_QUOTA_FILE: quotaPath,
        KORUS_QODER_QUOTA_HOSTS: input.hosts.join(","),
        ...(electron ? { ELECTRON_RUN_AS_NODE: "1" } : {}),
      };
      const command = ChildProcess.make(
        process.execPath,
        ["--import", hookPath, input.scriptPath, "status", "-o", "json"],
        { env: childEnv, extendEnv: false },
      );
      const status: CommandResult = yield* spawnAndCollect(input.binaryPath, command).pipe(
        Effect.orElseSucceed(() => ({ stdout: "", stderr: "", code: 1 })),
      );
      const identity = status.code === 0 ? qoderStatusIdentity(status.stdout) : null;
      const quotaText = yield* fs.readFileString(quotaPath).pipe(Effect.orElseSucceed(() => ""));
      const parsedQuota = quotaText ? decodeJson(quotaText) : Option.none();
      const quota = Option.getOrNull(parsedQuota);
      const account = accountFromQuota(quota, input.checkedAt, identity ?? undefined);
      if (!identity && !asRecord(quota)) return undefined;
      return {
        ...account,
        ...(status.code === 0 ? { statusChecked: true } : {}),
      };
    }),
  );
});

export const readQoderAccountProbe = Effect.fn("Qoder.readAccountProbe")(function* (input: {
  readonly binaryPath: string;
  readonly environment: NodeJS.ProcessEnv;
  readonly homeDirectory: string;
  readonly checkedAt: string;
}): Effect.fn.Return<
  QoderAccountProbe | undefined,
  never,
  ChildProcessSpawner.ChildProcessSpawner | FileSystem.FileSystem | Path.Path
> {
  const cachedHosts = yield* loadCachedOpenApiHosts(input.homeDirectory);
  const hosts = qoderOpenApiHosts({ binaryPath: input.binaryPath, cachedHosts });
  const token = nonEmptyTrimmed(input.environment.QODER_PERSONAL_ACCESS_TOKEN);
  if (token) {
    const body = yield* fetchQoderQuota(token, hosts);
    if (!body) return undefined;
    return accountFromQuota(body, input.checkedAt);
  }
  const scriptPath = yield* readNodeScriptPath(input.binaryPath);
  if (!scriptPath) return undefined;
  return yield* probeQoderCliQuota({
    binaryPath: input.binaryPath,
    scriptPath,
    environment: input.environment,
    hosts,
    checkedAt: input.checkedAt,
  }).pipe(
    Effect.timeoutOption(QUOTA_PROBE_TIMEOUT),
    Effect.map((result) => (result._tag === "Some" ? result.value : undefined)),
    Effect.orElseSucceed(() => undefined),
  );
});
