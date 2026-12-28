import {
  ProviderDriverKind,
  type ServerProviderAuth,
  type ServerProviderModel,
  type ServerProviderUsageLimits,
} from "@t3tools/contracts";
import * as ProviderHost from "@t3tools/provider-core/server/ProviderHost";
import {
  COMPACT_SLASH_COMMAND,
  DEFAULT_TIMEOUT_MS,
  buildServerProvider,
  isCommandMissingCause,
  nonEmptyTrimmed,
  parseCliVersionResult,
  parseGenericCliVersion,
  providerModelsFromSettings,
  providerProbeEnvironment,
  resolveProviderProbeTimeoutMs,
  spawnAndCollect,
  type CommandResult,
  type ProviderProbeResult,
  type ServerProviderDraft,
} from "@t3tools/provider-core/server/snapshotProbe";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as Option from "effect/Option";
import { HttpClient } from "effect/http";

import type { GrokSettings } from "../settings.ts";
import { resolveGrokBinary } from "./acpSupport.ts";
import { readGrokStoredCredential, refreshAndPersistGrokCredential } from "./auth.ts";
import { readXaiSubscriptionStatus, xaiSubscriptionTierFromAccessToken } from "./xaiOAuth.ts";

const TOKEN_EXPIRY_SKEW_MS = 2 * 60 * 1000;
import { clampPercent, makeUsageLimits } from "@t3tools/provider-core/server/usageLimits";
import { grokReasoningCapabilities } from "./modelCatalog.ts";

export const GROK_DRIVER_KIND = ProviderDriverKind.make("grok");

export const GROK_BUILT_IN_MODELS: ReadonlyArray<ServerProviderModel> = [
  {
    slug: "grok-4.7",
    name: "Grok 4.7",
    isCustom: false,
    isDefault: true,
    aliases: ["default"],
    capabilities: grokReasoningCapabilities(
      [
        {
          value: "xhigh",
          name: "Extra High",
          description: "Maximum reasoning for the hardest tasks.",
        },
        {
          value: "high",
          name: "High",
          description: "Thorough reasoning and quality. Recommended.",
        },
        {
          value: "medium",
          name: "Medium",
          description: "Strong quality with a faster turnaround.",
        },
        { value: "low", name: "Low", description: "Fastest responses. Best for simple tasks." },
      ],
      "high",
    ),
  },
  {
    slug: "grok-4.7-build-fast",
    name: "Grok 4.7 Fast",
    isCustom: false,
    capabilities: grokReasoningCapabilities(
      [
        { value: "xhigh", name: "Extra High" },
        { value: "high", name: "High" },
        { value: "medium", name: "Medium" },
        { value: "low", name: "Low" },
      ],
      "high",
    ),
  },
  {
    slug: "grok-4.6",
    name: "Grok 4.6",
    isCustom: false,
    capabilities: grokReasoningCapabilities(
      [
        { value: "xhigh", name: "Extra High" },
        { value: "high", name: "High" },
        { value: "medium", name: "Medium" },
        { value: "low", name: "Low" },
      ],
      "high",
    ),
  },
  {
    slug: "grok-4.5",
    name: "Grok 4.5",
    isCustom: false,
    capabilities: grokReasoningCapabilities(
      [
        { value: "high", name: "High" },
        { value: "medium", name: "Medium" },
        { value: "low", name: "Low" },
      ],
      "high",
    ),
  },
];

export const parseGrokVersion = (output: string): string | null => parseGenericCliVersion(output);

export function resolveGrokAuth(input: {
  readonly environment: NodeJS.ProcessEnv;
  readonly hasLocalSessionFile: boolean;
}): ServerProviderAuth {
  if (
    nonEmptyTrimmed(input.environment.XAI_API_KEY) !== undefined ||
    nonEmptyTrimmed(input.environment.GROK_API_KEY) !== undefined
  ) {
    return {
      status: "authenticated",
      type: "api_key",
      label: "xAI API key",
    };
  }
  if (input.hasLocalSessionFile) {
    return { status: "authenticated", label: "Grok account" };
  }
  return { status: "unknown" };
}

export function grokDisplayedAuth(input: {
  readonly auth: ServerProviderAuth;
  readonly sessionExpired: boolean;
  readonly billingTier: string | undefined;
  readonly accessToken: string | undefined;
  readonly email: string | null | undefined;
}): ServerProviderAuth {
  if (input.sessionExpired) {
    return { ...input.auth, status: "unauthenticated", label: "Session expired" };
  }
  const plan =
    input.billingTier ??
    (input.accessToken ? xaiSubscriptionTierFromAccessToken(input.accessToken) : undefined);
  return {
    ...input.auth,
    ...(plan ? { label: plan } : {}),
    ...(input.email ? { email: input.email } : {}),
  };
}

export function grokBillingUsageLimits(
  billing: {
    readonly config?:
      | {
          readonly creditUsagePercent?: number | undefined;
          readonly currentPeriod?:
            | { readonly type?: string | undefined; readonly end?: string | undefined }
            | undefined;
        }
      | undefined;
  },
  checkedAt: string,
): ServerProviderUsageLimits {
  const percent =
    billing.config?.creditUsagePercent ?? (billing.config?.currentPeriod ? 0 : undefined);
  const periodType = billing.config?.currentPeriod?.type?.replace(/^USAGE_PERIOD_TYPE_/, "");
  const kind = periodType === "WEEKLY" ? "weekly" : periodType === "MONTHLY" ? "monthly" : "other";
  const reset = DateTime.make(billing.config?.currentPeriod?.end ?? "");
  return makeUsageLimits({
    checkedAt,
    windows:
      percent === undefined
        ? []
        : [
            {
              id: "subscription",
              kind,
              label: kind === "weekly" ? "Weekly" : kind === "monthly" ? "Monthly" : "Subscription",
              usedPercent: clampPercent(percent),
              ...(Option.isSome(reset) ? { resetsAt: DateTime.formatIso(reset.value) } : {}),
            },
          ],
  });
}

const hasLocalGrokAuthFile = Effect.fn("Grok.hasLocalAuthFile")(function* (home: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const candidates = [
    path.join(home, ".grok", "auth.json"),
    path.join(home, ".grok", "credentials.json"),
    path.join(home, ".grok", "config.json"),
  ];
  for (const candidate of candidates) {
    const exists = yield* fs.exists(candidate).pipe(Effect.orElseSucceed(() => false));
    if (exists) return true;
  }
  return false;
});

export const checkGrokProviderStatus = Effect.fn("Grok.checkStatus")(function* (input: {
  readonly settings: GrokSettings;
  readonly environment: NodeJS.ProcessEnv;
  readonly homeDirectory: string;
  readonly models?: ReadonlyArray<ServerProviderModel> | undefined;
}): Effect.fn.Return<
  ServerProviderDraft,
  never,
  | ProviderHost.ProviderHost
  | ChildProcessSpawner.ChildProcessSpawner
  | FileSystem.FileSystem
  | Path.Path
  | HttpClient.HttpClient
> {
  const checkedAt = DateTime.formatIso(yield* DateTime.now);
  const models = providerModelsFromSettings(
    input.models ?? GROK_BUILT_IN_MODELS,
    input.settings.customModels,
    null,
  );
  const presentation = {
    displayName: "Grok Build",
    badgeLabel: "ACP",
    showInteractionModeToggle: false,
    reportsContextWindow: false,
    supportedRuntimeModes: ["approval-required", "auto-accept-edits", "full-access"] as const,
    supportsConversationRollback: true,
  };

  if (!input.settings.enabled) {
    return buildServerProvider({
      driver: GROK_DRIVER_KIND,
      presentation,
      enabled: false,
      checkedAt,
      models,
      slashCommands: [COMPACT_SLASH_COMMAND],
      probe: {
        installed: false,
        version: null,
        status: "error",
        auth: { status: "unknown" },
      },
    });
  }

  const probeEnv = providerProbeEnvironment(input.environment);
  const binaryPath = yield* resolveGrokBinary({
    configuredBinaryPath: input.settings.binaryPath,
    environment: probeEnv,
  });

  const versionTimeoutMs = resolveProviderProbeTimeoutMs("grok", DEFAULT_TIMEOUT_MS, probeEnv);
  const versionResult = yield* spawnAndCollect(
    binaryPath,
    ChildProcess.make(binaryPath, ["--version"], {
      env: probeEnv,
      extendEnv: false,
    }),
  ).pipe(
    Effect.timeout(versionTimeoutMs),
    Effect.catch((cause): Effect.Effect<CommandResult | "missing"> => {
      if (isCommandMissingCause(cause)) {
        return Effect.succeed("missing" as const);
      }
      return Effect.succeed({ stdout: "", stderr: String(cause), code: 1 });
    }),
  );

  const version =
    versionResult === "missing" ? null : parseCliVersionResult(versionResult, parseGrokVersion);
  const hasLocalSessionFile = yield* hasLocalGrokAuthFile(input.homeDirectory);
  const auth = resolveGrokAuth({
    environment: probeEnv,
    hasLocalSessionFile,
  });
  const credential =
    auth.status === "authenticated" && auth.type !== "api_key"
      ? yield* readGrokStoredCredential(input.homeDirectory)
      : null;
  let billing = null;
  let sessionExpired = false;
  let activeAccessToken: string | undefined;
  if (credential) {
    const nowMs = yield* Clock.currentTimeMillis;
    const isNearExpiry =
      credential.expiresAtMs !== null && credential.expiresAtMs <= nowMs + TOKEN_EXPIRY_SKEW_MS;
    activeAccessToken = credential.accessToken;
    let attemptedRefresh = false;

    if (isNearExpiry && credential.refreshToken) {
      attemptedRefresh = true;
      const refreshed = yield* refreshAndPersistGrokCredential(
        input.homeDirectory,
        credential,
      ).pipe(Effect.orElseSucceed(() => null));
      if (refreshed) {
        activeAccessToken = refreshed.accessToken;
      }
    }

    let subStatus = yield* readXaiSubscriptionStatus(activeAccessToken).pipe(
      Effect.orElseSucceed(() => ({ _tag: "unavailable" as const })),
    );
    if (subStatus._tag === "unauthorized" && !attemptedRefresh && credential.refreshToken) {
      attemptedRefresh = true;
      const refreshed = yield* refreshAndPersistGrokCredential(
        input.homeDirectory,
        credential,
      ).pipe(Effect.orElseSucceed(() => null));
      if (refreshed) {
        activeAccessToken = refreshed.accessToken;
        subStatus = yield* readXaiSubscriptionStatus(activeAccessToken).pipe(
          Effect.orElseSucceed(() => ({ _tag: "unavailable" as const })),
        );
      }
    }

    if (subStatus._tag === "ok") {
      billing = subStatus.billing;
    } else if (subStatus._tag === "unauthorized") {
      sessionExpired = true;
    }
  }
  const enrichedAuth = grokDisplayedAuth({
    auth,
    sessionExpired,
    billingTier: billing?.subscriptionTier,
    accessToken: activeAccessToken,
    email: credential?.email,
  });

  if (versionResult === "missing") {
    return buildServerProvider({
      driver: GROK_DRIVER_KIND,
      presentation,
      enabled: true,
      checkedAt,
      models,
      slashCommands: [COMPACT_SLASH_COMMAND],
      probe: {
        installed: false,
        version: null,
        status: "error",
        auth: enrichedAuth,
        ...(billing ? { usageLimits: grokBillingUsageLimits(billing, checkedAt) } : {}),
        message: "Grok Build CLI (grok) not found. Install Grok CLI or set Binary path.",
      },
    });
  }

  const probe: ProviderProbeResult = {
    installed: true,
    version,
    status: "ready",
    auth: enrichedAuth,
    ...(billing ? { usageLimits: grokBillingUsageLimits(billing, checkedAt) } : {}),
    ...(sessionExpired
      ? { message: "Grok sign-in expired. Sign in again to refresh your plan and quota." }
      : {}),
  };

  return buildServerProvider({
    driver: GROK_DRIVER_KIND,
    presentation,
    enabled: true,
    checkedAt,
    models,
    slashCommands: [COMPACT_SLASH_COMMAND],
    probe,
  });
});
