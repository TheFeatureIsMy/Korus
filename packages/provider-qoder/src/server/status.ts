import {
  ProviderDriverKind,
  type ServerProviderAuth,
  type ServerProviderModel,
} from "@t3tools/contracts";
import * as ProviderHost from "@t3tools/provider-core/server/ProviderHost";
import {
  AUTH_PROBE_TIMEOUT_MS,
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
import { createModelCapabilities } from "@t3tools/shared/model";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import type { QoderSettings } from "../settings.ts";
import { resolveQoderBinary } from "./acpSupport.ts";
import { readQoderAccountProbe } from "./quota.ts";

export const QODER_DRIVER_KIND = ProviderDriverKind.make("qoder");

export const QODER_BUILT_IN_MODELS: ReadonlyArray<ServerProviderModel> = [
  {
    slug: "default",
    name: "Qoder Default",
    isCustom: false,
    capabilities: createModelCapabilities({
      optionDescriptors: [],
    }),
  },
];

export const parseQoderVersion = (output: string): string | null => parseGenericCliVersion(output);

export function resolveQoderAuth(input: {
  readonly environment: NodeJS.ProcessEnv;
  readonly hasLocalSessionFile: boolean;
  readonly statusCommand?: CommandResult | undefined;
  readonly loggedIn?: boolean | undefined;
  readonly email?: string | undefined;
  readonly planLabel?: string | undefined;
}): ServerProviderAuth {
  const email = nonEmptyTrimmed(input.email);
  const plan = nonEmptyTrimmed(input.planLabel);
  if (nonEmptyTrimmed(input.environment.QODER_PERSONAL_ACCESS_TOKEN) !== undefined) {
    return {
      status: "authenticated",
      type: "api_key",
      label: plan ?? "Qoder PAT",
      ...(email ? { email } : {}),
    };
  }
  if (input.loggedIn === true) {
    return {
      status: "authenticated",
      ...(plan ? { label: plan } : {}),
      ...(email ? { email } : {}),
    };
  }
  const combined =
    `${input.statusCommand?.stdout ?? ""}\n${input.statusCommand?.stderr ?? ""}`.toLowerCase();
  if (input.statusCommand?.code === 0) {
    if (
      combined.includes("not logged in") ||
      combined.includes("unauthenticated") ||
      combined.includes("login required")
    ) {
      return { status: "unauthenticated" };
    }
    const emailMatch = input.statusCommand.stdout.match(/^\s*email:\s*(\S+)/im);
    const hasIdentityLine =
      emailMatch !== null || /^\s*username:\s*\S+/im.test(input.statusCommand.stdout);
    if (combined.includes("logged in") || combined.includes("authenticated") || hasIdentityLine) {
      return {
        status: "authenticated",
        ...(plan ? { label: plan } : emailMatch ? {} : { label: "Qoder account" }),
        ...(emailMatch?.[1] ? { email: emailMatch[1] } : email ? { email } : {}),
      };
    }
  }
  if (input.hasLocalSessionFile) {
    return { status: "authenticated", label: "Qoder account" };
  }
  return { status: "unknown" };
}

const hasLocalQoderAuthFile = Effect.fn("Qoder.hasLocalAuthFile")(function* (home: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const candidates = [
    path.join(home, ".qoder", "qoder-cli-credentials.json"),
    path.join(home, ".qoder", "auth.json"),
    path.join(home, ".qoder", "credentials.json"),
    path.join(home, ".qoder", "credentials", "auth.json"),
    path.join(home, ".qoder", "config.json"),
  ];
  for (const candidate of candidates) {
    const exists = yield* fs.exists(candidate).pipe(Effect.orElseSucceed(() => false));
    if (exists) return true;
  }
  return false;
});

export const checkQoderProviderStatus = Effect.fn("Qoder.checkStatus")(function* (input: {
  readonly settings: QoderSettings;
  readonly environment: NodeJS.ProcessEnv;
  readonly homeDirectory: string;
}): Effect.fn.Return<
  ServerProviderDraft,
  never,
  | ProviderHost.ProviderHost
  | ChildProcessSpawner.ChildProcessSpawner
  | FileSystem.FileSystem
  | Path.Path
> {
  const checkedAt = DateTime.formatIso(yield* DateTime.now);
  const models = providerModelsFromSettings(
    QODER_BUILT_IN_MODELS,
    input.settings.customModels,
    null,
  );
  const presentation = {
    displayName: "Qoder (Local CLI)",
    badgeLabel: "Local ACP",
    showInteractionModeToggle: false,
    reportsContextWindow: false,
    supportedRuntimeModes: ["approval-required", "auto-accept-edits", "full-access"] as const,
    supportsConversationRollback: true,
  };

  if (!input.settings.enabled) {
    return buildServerProvider({
      driver: QODER_DRIVER_KIND,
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
  const binaryPath = yield* resolveQoderBinary({
    configuredBinaryPath: input.settings.binaryPath,
    environment: probeEnv,
  });

  const versionTimeoutMs = resolveProviderProbeTimeoutMs("qoder", DEFAULT_TIMEOUT_MS, probeEnv);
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

  if (versionResult === "missing") {
    return buildServerProvider({
      driver: QODER_DRIVER_KIND,
      presentation,
      enabled: true,
      checkedAt,
      models,
      slashCommands: [COMPACT_SLASH_COMMAND],
      probe: {
        installed: false,
        version: null,
        status: "error",
        auth: { status: "unknown" },
        message:
          "Qoder CLI (qodercli / qoderclicn) not found. Install Qoder CLI or set Binary path.",
      },
    });
  }

  const version = parseCliVersionResult(versionResult, parseQoderVersion);
  const hasLocalSessionFile = yield* hasLocalQoderAuthFile(input.homeDirectory);
  const authTimeoutMs = resolveProviderProbeTimeoutMs("qoder", AUTH_PROBE_TIMEOUT_MS, probeEnv);
  const account = yield* readQoderAccountProbe({
    binaryPath,
    environment: probeEnv,
    homeDirectory: input.homeDirectory,
    checkedAt,
  });
  const statusCommand =
    account?.loggedIn !== undefined || account?.statusChecked === true
      ? undefined
      : nonEmptyTrimmed(probeEnv.QODER_PERSONAL_ACCESS_TOKEN) !== undefined
        ? undefined
        : yield* spawnAndCollect(
            binaryPath,
            ChildProcess.make(binaryPath, ["status"], {
              env: probeEnv,
              extendEnv: false,
            }),
          ).pipe(
            Effect.timeoutOption(authTimeoutMs),
            Effect.map((opt) => (opt._tag === "Some" ? opt.value : undefined)),
            Effect.orElseSucceed(() => undefined),
          );

  const auth = resolveQoderAuth({
    environment: probeEnv,
    hasLocalSessionFile,
    statusCommand,
    ...(account?.loggedIn !== undefined ? { loggedIn: account.loggedIn } : {}),
    ...(account?.email ? { email: account.email } : {}),
    ...(account?.planLabel ? { planLabel: account.planLabel } : {}),
  });

  const probe: ProviderProbeResult =
    auth.status === "unauthenticated"
      ? {
          installed: true,
          version,
          status: "warning",
          auth,
          message: "Sign in via `qodercli` or configure QODER_PERSONAL_ACCESS_TOKEN.",
        }
      : {
          installed: true,
          version,
          status: "ready",
          auth,
          ...(account?.usageLimits ? { usageLimits: account.usageLimits } : {}),
        };

  return buildServerProvider({
    driver: QODER_DRIVER_KIND,
    presentation,
    enabled: true,
    checkedAt,
    models,
    slashCommands: [COMPACT_SLASH_COMMAND],
    probe,
  });
});
