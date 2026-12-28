// @effect-diagnostics nodeBuiltinImport:off processEnvInEffect:off -- the desktop bridge reads Antigravity's leveldb and calls its self-signed local HTTPS server.
import type {
  AntigravitySettings,
  ServerProviderUsageLimits,
  ServerProviderUsageWindow,
} from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { compareSemverVersions } from "@t3tools/shared/semver";
import { resolveSpawnCommand } from "@t3tools/shared/shell";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import { HttpClient, HttpClientRequest } from "effect/http";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import type * as Scope from "effect/Scope";
import * as NodeFSP from "node:fs/promises";
import * as NodeHttps from "node:https";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import { collectUint8StreamText } from "@t3tools/provider-core/server/collectStreamText";
import {
  clampPercent,
  makeUnavailableUsageLimits,
  makeUsageLimits,
} from "@t3tools/provider-core/server/usageLimits";

import {
  antigravityUsageEnvironment,
  resolveAntigravityCaBundle,
} from "./antigravityAuthSupport.ts";
import {
  readAntigravityAccessToken,
  readAntigravityRemoteAccount,
} from "./antigravityOAuthAccount.ts";
import type { AntigravityInstallationError } from "./AntigravityInstallation.ts";

/** The first release with `agy usage`. */
const ANTIGRAVITY_USAGE_MIN_VERSION = "1.5.22";

const UPDATE_MESSAGE = `Update Antigravity to ${ANTIGRAVITY_USAGE_MIN_VERSION} or newer to see limits.`;
const SIGN_IN_MESSAGE = "Sign in with Google to see Antigravity limits.";
const FAILED_MESSAGE = "Could not read Antigravity limits. Refresh provider status to retry.";

const UsageBucket = Schema.Struct({
  id: Schema.String,
  name: Schema.optional(Schema.String),
  window: Schema.optional(Schema.String),
  remaining_fraction: Schema.optional(Schema.Number),
  reset_time: Schema.optional(Schema.String),
});

const UsageOutput = Schema.Struct({
  status: Schema.String,
  command: Schema.Struct({
    name: Schema.Literal("usage"),
    data: Schema.Struct({
      groups: Schema.Array(
        Schema.Struct({
          name: Schema.optional(Schema.String),
          buckets: Schema.optional(Schema.Array(UsageBucket)),
        }),
      ),
    }),
  }),
});
const decodeUsageOutput = Schema.decodeUnknownOption(Schema.fromJsonString(UsageOutput));

const WINDOWS: Record<
  string,
  { kind: ServerProviderUsageWindow["kind"]; label: string; mins: number }
> = {
  "5h": { kind: "session", label: "5-hour", mins: 5 * 60 },
  weekly: { kind: "weekly", label: "Weekly", mins: 7 * 24 * 60 },
};

/** Maps `agy usage --json` output; groups such as Gemini and Claude/GPT are metered apart. */
function antigravityUsageOutputToLimits(
  stdout: string,
  checkedAt: string,
): ServerProviderUsageLimits {
  const decoded = decodeUsageOutput(stdout.trim());
  if (Option.isNone(decoded) || decoded.value.status !== "SUCCESS") {
    return makeUnavailableUsageLimits({
      checkedAt,
      reason: "probeFailed",
      message: FAILED_MESSAGE,
    });
  }
  const windows: ServerProviderUsageWindow[] = [];
  for (const group of decoded.value.command.data.groups) {
    for (const bucket of group.buckets ?? []) {
      const fraction = bucket.remaining_fraction;
      if (fraction === undefined || !Number.isFinite(fraction)) continue;
      const window = WINDOWS[bucket.window ?? ""];
      const reset = DateTime.make(bucket.reset_time ?? "");
      // An untouched bucket reports the Unix epoch: its window has not started.
      const resetsAt =
        Option.isSome(reset) && DateTime.toEpochMillis(reset.value) > 0
          ? DateTime.formatIso(reset.value)
          : undefined;
      windows.push({
        id: bucket.id,
        kind: window?.kind ?? "other",
        label: `${group.name?.trim() || "Antigravity"} · ${window?.label ?? (bucket.name?.trim() || "Quota")}`,
        usedPercent: clampPercent((1 - fraction) * 100),
        ...(resetsAt ? { resetsAt } : {}),
        ...(window ? { windowDurationMins: window.mins } : {}),
      });
    }
  }
  return windows.length > 0
    ? makeUsageLimits({ checkedAt, windows })
    : makeUnavailableUsageLimits({
        checkedAt,
        reason: "probeFailed",
        message: "Antigravity did not return usable quota information.",
      });
}

export const makeAntigravityUsageProbe = Effect.fn("makeAntigravityUsageProbe")(function* (input: {
  readonly profileDirectory: string;
  readonly authMethod: AntigravitySettings["authMethod"];
  readonly environment: NodeJS.ProcessEnv;
  /** The executable sessions use, held for the duration of the read. */
  readonly executable: Effect.Effect<
    { readonly executablePath: string; readonly version: string | null },
    AntigravityInstallationError,
    Scope.Scope
  >;
}) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const caBundlePath = yield* resolveAntigravityCaBundle(
    yield* HostProcess.Platform,
    input.environment,
  );
  const tokenPath = path.join(input.profileDirectory, "antigravity-acp", "antigravity-oauth-token");
  const usageHome = path.join(input.profileDirectory, "usage-home");
  const usageTokenPath = path.join(
    usageHome,
    ".gemini",
    "antigravity-cli",
    "antigravity-oauth-token",
  );

  const read = Effect.gen(function* () {
    const checkedAt = DateTime.formatIso(yield* DateTime.now);
    // API-key and Agent Platform sign-ins have no account quota.
    if (input.authMethod !== "oauth-personal" && input.authMethod !== "oauth-business") {
      return makeUnavailableUsageLimits({ checkedAt, reason: "unsupported" });
    }
    if (!(yield* fs.exists(tokenPath))) {
      yield* fs.remove(usageTokenPath, { force: true });
      return makeUnavailableUsageLimits({
        checkedAt,
        reason: "unsupported",
        message: SIGN_IN_MESSAGE,
      });
    }
    const executable = yield* input.executable;
    if (
      executable.version !== null &&
      compareSemverVersions(executable.version, ANTIGRAVITY_USAGE_MIN_VERSION) < 0
    ) {
      return makeUnavailableUsageLimits({
        checkedAt,
        reason: "unsupported",
        message: UPDATE_MESSAGE,
      });
    }
    // Copy each time so the read follows the instance's current sign-in, not an older account.
    yield* fs.makeDirectory(path.dirname(usageTokenPath), { recursive: true, mode: 0o700 });
    yield* fs.copyFile(tokenPath, usageTokenPath);
    yield* fs.chmod(usageTokenPath, 0o600);
    const env = antigravityUsageEnvironment(input.environment, usageHome, caBundlePath);
    const resolved = yield* resolveSpawnCommand(executable.executablePath, ["usage", "--json"], {
      env,
    });
    const child = yield* spawner.spawn(
      ChildProcess.make(resolved.command, resolved.args, {
        cwd: usageHome,
        env,
        extendEnv: false,
        shell: resolved.shell,
        stdin: "ignore",
      }),
    );
    const [stdout, stderr, exitCode] = yield* Effect.all(
      [
        collectUint8StreamText({ stream: child.stdout, maxBytes: 256 * 1024 }),
        collectUint8StreamText({ stream: child.stderr, maxBytes: 16 * 1024 }),
        child.exitCode,
      ],
      { concurrency: "unbounded" },
    );
    if (Number(exitCode) === 0) return antigravityUsageOutputToLimits(stdout.text, checkedAt);
    if (/please sign in/i.test(stderr.text)) {
      return makeUnavailableUsageLimits({
        checkedAt,
        reason: "unsupported",
        message: SIGN_IN_MESSAGE,
      });
    }
    // An unversioned custom or PATH executable has no known version until it rejects the subcommand.
    if (/unexpected argument "usage"/.test(stderr.text)) {
      return makeUnavailableUsageLimits({
        checkedAt,
        reason: "unsupported",
        message: UPDATE_MESSAGE,
      });
    }
    return yield* Effect.logWarning("Antigravity usage read failed.", {
      exitCode: Number(exitCode),
    }).pipe(
      Effect.as(
        makeUnavailableUsageLimits({ checkedAt, reason: "probeFailed", message: FAILED_MESSAGE }),
      ),
    );
  });

  return {
    probe: read.pipe(
      Effect.scoped,
      Effect.timeout("30 seconds"),
      Effect.catch(() =>
        Effect.map(DateTime.now, (now) =>
          makeUnavailableUsageLimits({
            checkedAt: DateTime.formatIso(now),
            reason: "probeFailed",
            message: FAILED_MESSAGE,
          }),
        ),
      ),
    ),
    // Sign-out removes the copied credential with the instance's own.
    clear: fs.remove(usageTokenPath, { force: true }).pipe(Effect.ignore),
  };
});

export interface AntigravityAccountIdentity {
  readonly email: string;
  readonly label: string;
  readonly authenticated: boolean;
}

export interface AntigravityDesktopAccount {
  readonly email: string;
  readonly plan: string;
  readonly quota: ServerProviderUsageLimits | null;
}

/**
 * The desktop app's language server holds the consumer OAuth session that knows the Google AI
 * plan and live quota. Its local RPCs are the only place that expose the plan name; the CLI token
 * is limited to Code Assist scopes and gets 403 from fetchUserInfo.
 */
export const makeAntigravityDesktopProbe = Effect.fn("makeAntigravityDesktopProbe")(function* () {
  const platform = yield* HostProcess.Platform;
  const probe = Effect.gen(function* () {
    if (platform !== "darwin") {
      return null;
    }
    const home = process.env.HOME;
    if (!home) {
      yield* Effect.logWarning("Antigravity desktop probe: HOME unavailable");
      return null;
    }
    const mainLog = yield* Effect.promise(() =>
      NodeFSP.readFile(`${home}/Library/Logs/Antigravity/main.log`, "utf8").catch(() => ""),
    );
    const ports = [...mainLog.matchAll(/https:\/\/127\.0\.0\.1:(\d+)\//g)].map((match) =>
      Number(match[1]),
    );
    const port = ports.at(-1);
    if (port === undefined || !Number.isFinite(port)) {
      yield* Effect.logWarning("Antigravity desktop probe: no language server port");
      return null;
    }
    const csrf = yield* Effect.promise(() => readDesktopCsrfToken(home, port));
    if (csrf === null) {
      yield* Effect.logWarning("Antigravity desktop probe: no CSRF token", { port });
      return null;
    }
    const status = (yield* Effect.promise(() => fetchDesktopRpc(port, csrf, "GetUserStatus"))) as {
      userStatus?: { email?: string; userTier?: { name?: string } };
    };
    const email = status?.userStatus?.email?.trim().toLowerCase();
    const plan = status?.userStatus?.userTier?.name?.trim();
    if (!email || !plan) {
      yield* Effect.logWarning("Antigravity desktop probe: no plan in user status", {
        hasEmail: Boolean(email),
        hasPlan: Boolean(plan),
      });
      return null;
    }
    const quotaResponse = yield* Effect.promise(() =>
      fetchDesktopRpc(port, csrf, "RetrieveUserQuotaSummary"),
    );
    const checkedAt = DateTime.formatIso(yield* DateTime.now);
    return {
      email,
      plan,
      quota: desktopQuotaToLimits(quotaResponse, checkedAt),
    } satisfies AntigravityDesktopAccount;
  });
  return {
    probe: probe.pipe(
      Effect.timeout("8 seconds"),
      Effect.orElseSucceed(() => null),
    ),
  };
});

async function readDesktopCsrfToken(home: string, port: number): Promise<string | null> {
  const directory = `${home}/Library/Application Support/Antigravity/Local Storage/leveldb`;
  const names = await NodeFSP.readdir(directory).catch(() => [] as string[]);
  const pattern = new RegExp(
    `127\\.0\\.0\\.1:${port}[\\s\\S]{0,300}?agy_session_csrf_token%?[\\s\\S]{0,8}?([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})`,
    "i",
  );
  for (const name of names) {
    if (!/\.(?:log|ldb)$/.test(name)) continue;
    const contents = await NodeFSP.readFile(`${directory}/${name}`).catch(() => null);
    if (contents === null) continue;
    const match = pattern.exec(contents.toString("latin1"));
    if (match?.[1]) return match[1];
  }
  return null;
}

function fetchDesktopRpc(port: number, csrf: string, method: string): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const request = NodeHttps.request(
      {
        hostname: "127.0.0.1",
        port,
        path: `/exa.language_server_pb.LanguageServerService/${method}`,
        method: "POST",
        rejectUnauthorized: false,
        headers: {
          "Content-Type": "application/json",
          "x-codeium-csrf-token": csrf,
        },
      },
      (response) => {
        const chunks: Buffer[] = [];
        response.on("data", (chunk: Buffer) => chunks.push(chunk));
        response.on("end", () => {
          try {
            resolve(JSON.parse(Buffer.concat(chunks).toString("utf8")) as unknown);
          } catch (error) {
            reject(error);
          }
        });
      },
    );
    request.on("error", reject);
    request.end("{}");
  });
}

function desktopQuotaToLimits(
  response: unknown,
  checkedAt: string,
): ServerProviderUsageLimits | null {
  const groups = (
    response as {
      response?: {
        groups?: Array<{
          displayName?: string;
          buckets?: Array<{
            bucketId?: string;
            displayName?: string;
            window?: string;
            remainingFraction?: number;
            resetTime?: string;
            disabled?: boolean;
          }>;
        }>;
      };
    }
  )?.response?.groups;
  if (!Array.isArray(groups)) return null;
  const windows: ServerProviderUsageWindow[] = [];
  for (const group of groups) {
    for (const bucket of group.buckets ?? []) {
      if (!bucket.bucketId || bucket.disabled || !Number.isFinite(bucket.remainingFraction)) {
        continue;
      }
      const resetsAt = quotaResetIso(bucket.resetTime);
      windows.push({
        id: bucket.bucketId,
        kind: bucket.window === "weekly" ? "weekly" : bucket.window === "5h" ? "session" : "other",
        label: `${group.displayName?.trim() || "Antigravity"} · ${bucket.displayName?.trim() || "Quota"}`,
        usedPercent: clampPercent((1 - (bucket.remainingFraction ?? 1)) * 100),
        ...(resetsAt ? { resetsAt } : {}),
      });
    }
  }
  return windows.length > 0 ? makeUsageLimits({ checkedAt, windows }) : null;
}

/** Accepts both the raw JSON file and the `go-keyring-base64:` wrapper the CLI writes. */
export function antigravityTokenEmail(raw: string): string | null {
  let text = raw.trim();
  if (text.startsWith("go-keyring-base64:")) {
    text = Buffer.from(text.slice("go-keyring-base64:".length), "base64").toString("utf8");
  }
  try {
    const parsed = JSON.parse(text) as {
      id_token_email?: unknown;
      token?: { id_token?: unknown };
    };
    if (typeof parsed.id_token_email === "string" && parsed.id_token_email.includes("@")) {
      return parsed.id_token_email;
    }
    const idToken = parsed.token?.id_token;
    if (typeof idToken === "string") {
      const payload = idToken.split(".")[1];
      if (payload === undefined) return null;
      const claims = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as {
        email?: unknown;
      };
      return typeof claims.email === "string" && claims.email.includes("@") ? claims.email : null;
    }
  } catch {
    return null;
  }
  return null;
}

/** Reads the OAuth access token the CLI stores beside its refresh token. */
export function antigravityAccessToken(raw: string): {
  readonly accessToken: string;
  readonly expiresAt: number;
} | null {
  let text = raw.trim();
  if (text.startsWith("go-keyring-base64:")) {
    text = Buffer.from(text.slice("go-keyring-base64:".length), "base64").toString("utf8");
  }
  try {
    const parsed = JSON.parse(text) as {
      token?: { access_token?: unknown; expiry?: unknown };
    };
    const accessToken = parsed.token?.access_token;
    if (typeof accessToken !== "string" || accessToken.length === 0) return null;
    const expiresAt = Date.parse(String(parsed.token?.expiry ?? ""));
    return {
      accessToken,
      expiresAt: Number.isFinite(expiresAt) ? expiresAt : Number.POSITIVE_INFINITY,
    };
  } catch {
    return null;
  }
}

const CLOUD_CODE_QUOTA_URL = "https://cloudcode-pa.googleapis.com/v1internal:retrieveUserQuota";
const CLOUD_CODE_QUOTA_SUMMARY_URL =
  "https://cloudcode-pa.googleapis.com/v1internal:retrieveUserQuotaSummary";
const AICODE_QUOTA_URL = "https://aicode.googleapis.com/v1alpha:fetchQuotaStatus";
const QUOTA_HIT = /hit your\b/i;

interface RawQuotaBucket {
  readonly bucketId?: string;
  readonly displayName?: string;
  readonly refreshWindowLabel?: string;
  readonly window?: string;
  readonly remainingFraction?: number;
  readonly resetTime?: string;
  readonly disabled?: boolean;
  readonly description?: string;
  readonly modelId?: string;
}

interface RawQuotaGroup {
  readonly displayName?: string;
  readonly buckets?: readonly RawQuotaBucket[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function readGroups(value: unknown): readonly RawQuotaGroup[] {
  if (!isRecord(value)) return [];
  const summary = isRecord(value.quotaSummary) ? value.quotaSummary : null;
  const groups = Array.isArray(value.groups)
    ? value.groups
    : summary && Array.isArray(summary.groups)
      ? summary.groups
      : [];
  return groups.filter(isRecord) as RawQuotaGroup[];
}

function readModelBuckets(value: unknown): readonly RawQuotaBucket[] {
  if (!isRecord(value) || !Array.isArray(value.buckets)) return [];
  return value.buckets.filter(
    (bucket): bucket is RawQuotaBucket => isRecord(bucket) && typeof bucket.modelId === "string",
  );
}

function quotaResetIso(value: string | undefined): string | undefined {
  const reset = DateTime.make(value ?? "");
  if (Option.isNone(reset) || DateTime.toEpochMillis(reset.value) <= 0) return undefined;
  return DateTime.formatIso(reset.value);
}

function quotaWindowShape(label: string | undefined): {
  readonly kind: ServerProviderUsageWindow["kind"];
  readonly windowDurationMins?: number;
} {
  if (label === "weekly") return { kind: "weekly", windowDurationMins: 7 * 24 * 60 };
  if (label === "5h") return { kind: "session", windowDurationMins: 5 * 60 };
  return { kind: "other" };
}

function remainingFractionOf(bucket: RawQuotaBucket): number | undefined {
  if (bucket.disabled) return undefined;
  if (typeof bucket.remainingFraction === "number" && Number.isFinite(bucket.remainingFraction)) {
    return bucket.remainingFraction;
  }
  return QUOTA_HIT.test(bucket.description ?? "") ? 0 : undefined;
}

function modelQuotaFamily(modelId: string): "gemini" | "3p" | null {
  if (modelId.startsWith("gemini")) return "gemini";
  if (/^(claude|gpt)-/.test(modelId)) return "3p";
  return null;
}

/** Maps Cloud Code personal quota. A per-model window is added only when it is tighter than the summary. */
export function antigravityCloudQuotaToLimits(
  checkedAt: string,
  summary: unknown,
  models: unknown,
): ServerProviderUsageLimits | null {
  const windows: ServerProviderUsageWindow[] = [];
  for (const group of readGroups(summary)) {
    for (const bucket of group.buckets ?? []) {
      const remaining = remainingFractionOf(bucket);
      const id = bucket.bucketId?.trim();
      if (!id || remaining === undefined) continue;
      const shape = quotaWindowShape(bucket.refreshWindowLabel ?? bucket.window);
      const resetsAt = quotaResetIso(bucket.resetTime);
      windows.push({
        id,
        kind: shape.kind,
        label: `${group.displayName?.trim() || "Antigravity"} · ${bucket.displayName?.trim() || "Quota"}`,
        usedPercent: clampPercent((1 - remaining) * 100),
        ...(resetsAt ? { resetsAt } : {}),
        ...(shape.windowDurationMins !== undefined
          ? { windowDurationMins: shape.windowDurationMins }
          : {}),
      });
    }
  }

  const families = new Map<
    "gemini" | "3p",
    { readonly remaining: number; readonly reset?: string }
  >();
  for (const bucket of readModelBuckets(models)) {
    const family = modelQuotaFamily(bucket.modelId ?? "");
    const remaining = remainingFractionOf(bucket);
    if (!family || remaining === undefined) continue;
    const current = families.get(family);
    if (!current || remaining < current.remaining) {
      const reset = bucket.resetTime?.trim();
      families.set(family, { remaining, ...(reset ? { reset } : {}) });
    }
  }
  for (const [family, quota] of families) {
    const usedPercent = clampPercent((1 - quota.remaining) * 100);
    const summaryWorst = windows
      .filter((window) => window.id.startsWith(`${family}-`))
      .reduce<number | null>(
        (worst, window) =>
          worst === null ? window.usedPercent : Math.max(worst, window.usedPercent),
        null,
      );
    if (summaryWorst !== null && summaryWorst >= usedPercent) continue;
    const resetsAt = quotaResetIso(quota.reset);
    windows.push({
      id: `${family}-model`,
      kind: "other",
      label:
        family === "gemini" ? "Gemini · Individual quota" : "Claude and GPT · Individual quota",
      usedPercent,
      ...(resetsAt ? { resetsAt } : {}),
    });
  }

  return windows.length > 0 ? makeUsageLimits({ checkedAt, windows }) : null;
}

/** Prefers Cloud Code personal quota. aicode group totals stay full after that quota is already spent. */
export const makeAntigravityQuotaApiProbe = Effect.fn("makeAntigravityQuotaApiProbe")(
  function* (input: { readonly profileDirectory: string }) {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const http = yield* HttpClient.HttpClient;
    const tokenPath = path.join(
      input.profileDirectory,
      "antigravity-acp",
      "antigravity-oauth-token",
    );

    const readJson = Effect.fn("AntigravityQuotaApi.readJson")(function* (
      request: HttpClientRequest.HttpClientRequest,
    ) {
      const response = yield* http.execute(request).pipe(Effect.orElseSucceed(() => null));
      if (!response || response.status !== 200) return null;
      return yield* response.json.pipe(Effect.orElseSucceed(() => null));
    });

    const read = Effect.gen(function* () {
      const checkedAt = DateTime.formatIso(yield* DateTime.now);
      if (!(yield* fs.exists(tokenPath))) return null;
      const token = yield* readAntigravityAccessToken(input.profileDirectory).pipe(
        Effect.provideService(FileSystem.FileSystem, fs),
        Effect.provideService(Path.Path, path),
        Effect.provideService(HttpClient.HttpClient, http),
      );
      if (token === null) return null;
      const authorized = (request: HttpClientRequest.HttpClientRequest) =>
        request.pipe(
          HttpClientRequest.bearerToken(token.accessToken),
          HttpClientRequest.setHeader("content-type", "application/json"),
          HttpClientRequest.setHeader("user-agent", "antigravity/2.37.0 darwin/arm64"),
          HttpClientRequest.bodyJsonUnsafe({}),
        );
      const summary = yield* readJson(
        authorized(HttpClientRequest.post(CLOUD_CODE_QUOTA_SUMMARY_URL)),
      );
      const models = yield* readJson(authorized(HttpClientRequest.post(CLOUD_CODE_QUOTA_URL)));
      const cloud = antigravityCloudQuotaToLimits(checkedAt, summary, models);
      if (cloud) return cloud;
      const aicode = yield* readJson(
        HttpClientRequest.get(AICODE_QUOTA_URL).pipe(
          HttpClientRequest.bearerToken(token.accessToken),
        ),
      );
      return antigravityCloudQuotaToLimits(checkedAt, aicode, aicode);
    });

    return {
      probe: read.pipe(
        Effect.timeout("15 seconds"),
        Effect.orElseSucceed(() => null),
      ),
    };
  },
);

const SIGNED_IN_AS_PATTERN = /Signed in as\s+(.+?)\s+\((.+?)\)\.?/i;

/**
 * `agy login --status` names the Google account the CLI is using. With file token storage each
 * profile reads its own sign-in, so this also reveals when two instances share an account.
 */
export const makeAntigravityAccountProbe = Effect.fn("makeAntigravityAccountProbe")(
  function* (input: {
    readonly profileDirectory: string;
    readonly environment: NodeJS.ProcessEnv;
    /** The executable sessions use, held for the duration of the read. */
    readonly executable: Effect.Effect<
      { readonly executablePath: string; readonly version: string | null },
      AntigravityInstallationError,
      Scope.Scope
    >;
  }) {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const http = yield* HttpClient.HttpClient;
    const env: NodeJS.ProcessEnv = {
      ...input.environment,
      GEMINI_HOME: input.profileDirectory,
      // Match the session environment: without file token storage the CLI reads the shared OS
      // keychain and every profile reports the same account (or none).
      AGY_ACP_FORCE_FILE_STORAGE: "1",
      AGY_CLI_FORCE_FILE_TOKEN_STORAGE: "1",
      SSH_CONNECTION: input.environment.SSH_CONNECTION || "127.0.0.1 0 127.0.0.1 0",
      AGY_CLI_DISABLE_AUTO_UPDATE: "true",
    };

    // The CLI stores the Google account's email beside the OAuth token, so the identity is
    // readable even when `login --status` refuses the account or the CLI is unavailable.
    const tokenPath = path.join(
      input.profileDirectory,
      "antigravity-acp",
      "antigravity-oauth-token",
    );
    const readTokenEmail = Effect.gen(function* () {
      if (!(yield* fs.exists(tokenPath))) return null;
      return antigravityTokenEmail(yield* fs.readFileString(tokenPath));
    });

    // The ACP server logs the account it authenticated, which survives a missing token file.
    const readAcpLogEmail = Effect.promise(async () => {
      const logDirectory = `${input.profileDirectory}/antigravity-acp/log`;
      const names = await NodeFSP.readdir(logDirectory).catch(() => [] as string[]);
      const logs = names
        .filter((name) => name.startsWith("acp-server-"))
        .sort()
        .reverse();
      for (const name of logs) {
        const contents = await NodeFSP.readFile(`${logDirectory}/${name}`, "utf8").catch(() => "");
        const match = /applyAuthResult: email=([^,\s]+)/.exec(contents);
        if (match) return match[1];
      }
      return null;
    });

    const read = Effect.gen(function* () {
      const hasTokenFile = yield* fs.exists(tokenPath);
      const tokenEmail = hasTokenFile ? yield* readTokenEmail : null;
      const fallbackEmail = tokenEmail ?? (yield* readAcpLogEmail);
      if (!hasTokenFile && fallbackEmail === null) return null;
      const executable = yield* input.executable;
      const resolved = yield* resolveSpawnCommand(
        executable.executablePath,
        ["login", "--status"],
        {
          env,
        },
      );
      const child = yield* spawner.spawn(
        ChildProcess.make(resolved.command, resolved.args, {
          cwd: input.profileDirectory,
          env,
          extendEnv: false,
          shell: resolved.shell,
          stdin: "ignore",
        }),
      );
      const [stdout, stderr, exitCode] = yield* Effect.all(
        [
          collectUint8StreamText({ stream: child.stdout, maxBytes: 16 * 1024 }),
          collectUint8StreamText({ stream: child.stderr, maxBytes: 16 * 1024 }),
          child.exitCode,
        ],
        { concurrency: "unbounded" },
      );
      if (Number(exitCode) !== 0) {
        const remote = yield* readAntigravityRemoteAccount(input.profileDirectory).pipe(
          Effect.provideService(FileSystem.FileSystem, fs),
          Effect.provideService(Path.Path, path),
          Effect.provideService(HttpClient.HttpClient, http),
        );
        const email = remote?.email ?? fallbackEmail;
        if (remote && email) {
          return {
            email,
            label: remote.plan ?? "Google account",
            authenticated: true,
          } satisfies AntigravityAccountIdentity;
        }
        return fallbackEmail
          ? { email: fallbackEmail, label: "Google account", authenticated: false }
          : null;
      }
      const match = SIGNED_IN_AS_PATTERN.exec(`${stdout.text}\n${stderr.text}`);
      if (!match) {
        const remote = yield* readAntigravityRemoteAccount(input.profileDirectory).pipe(
          Effect.provideService(FileSystem.FileSystem, fs),
          Effect.provideService(Path.Path, path),
          Effect.provideService(HttpClient.HttpClient, http),
        );
        const email = remote?.email ?? fallbackEmail;
        if (remote && email) {
          return {
            email,
            label: remote.plan ?? "Google account",
            authenticated: true,
          } satisfies AntigravityAccountIdentity;
        }
        return fallbackEmail
          ? { email: fallbackEmail, label: "Google account", authenticated: false }
          : null;
      }
      const email = match[1]?.trim() || fallbackEmail;
      const label = match[2]?.trim();
      return email
        ? ({
            email,
            label: label || "Google account",
            authenticated: true,
          } satisfies AntigravityAccountIdentity)
        : null;
    });

    const probe: Effect.Effect<AntigravityAccountIdentity | null, never> = read.pipe(
      Effect.scoped,
      Effect.timeout("15 seconds"),
      Effect.orElseSucceed(() => null),
    );
    return { probe };
  },
);
