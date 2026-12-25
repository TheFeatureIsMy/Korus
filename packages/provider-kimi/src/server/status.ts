import {
  ProviderDriverKind,
  type ServerProviderAuth,
  type ServerProviderModel,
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
import { createModelCapabilities } from "@t3tools/shared/model";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import type { KimiSettings } from "../settings.ts";
import { resolveKimiBinary } from "./acpSupport.ts";

export const KIMI_DRIVER_KIND = ProviderDriverKind.make("kimi");

export const KIMI_BUILT_IN_MODELS: ReadonlyArray<ServerProviderModel> = [
  {
    slug: "default",
    name: "Kimi Code Default",
    isCustom: false,
    capabilities: createModelCapabilities({
      optionDescriptors: [],
    }),
  },
  {
    slug: "kimi-k2.5",
    name: "Kimi K2.5",
    isCustom: false,
    capabilities: createModelCapabilities({
      optionDescriptors: [],
    }),
  },
  {
    slug: "kimi-k2-thinking",
    name: "Kimi K2 Thinking",
    isCustom: false,
    capabilities: createModelCapabilities({
      optionDescriptors: [],
    }),
  },
];

export const parseKimiVersion = (output: string): string | null => parseGenericCliVersion(output);

export function resolveKimiAuth(input: {
  readonly environment: NodeJS.ProcessEnv;
  readonly hasLocalSessionFile: boolean;
}): ServerProviderAuth {
  if (
    nonEmptyTrimmed(input.environment.KIMI_API_KEY) !== undefined ||
    nonEmptyTrimmed(input.environment.MOONSHOT_API_KEY) !== undefined
  ) {
    return {
      status: "authenticated",
      type: "api_key",
      label: "Kimi API key",
    };
  }
  if (input.hasLocalSessionFile) {
    return { status: "authenticated", label: "Kimi Code account" };
  }
  return { status: "unknown" };
}

const hasLocalKimiAuthFile = Effect.fn("Kimi.hasLocalAuthFile")(function* (home: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const candidates = [
    path.join(home, ".kimi", "credentials.json"),
    path.join(home, ".kimi", "config.toml"),
    path.join(home, ".kimi", "config.json"),
    path.join(home, ".kimi-code", "credentials.json"),
    path.join(home, ".kimi-code", "config.json"),
  ];
  for (const candidate of candidates) {
    const exists = yield* fs.exists(candidate).pipe(Effect.orElseSucceed(() => false));
    if (exists) return true;
  }
  return false;
});

export const checkKimiProviderStatus = Effect.fn("Kimi.checkStatus")(function* (input: {
  readonly settings: KimiSettings;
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
    KIMI_BUILT_IN_MODELS,
    input.settings.customModels,
    null,
  );
  const presentation = {
    displayName: "Kimi Code",
    badgeLabel: "ACP",
    showInteractionModeToggle: false,
    reportsContextWindow: false,
    supportedRuntimeModes: ["approval-required", "auto-accept-edits", "full-access"] as const,
    supportsConversationRollback: true,
  };

  if (!input.settings.enabled) {
    return buildServerProvider({
      driver: KIMI_DRIVER_KIND,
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
  const binaryPath = yield* resolveKimiBinary({
    configuredBinaryPath: input.settings.binaryPath,
    environment: probeEnv,
  });

  const versionTimeoutMs = resolveProviderProbeTimeoutMs("kimi", DEFAULT_TIMEOUT_MS, probeEnv);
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
      driver: KIMI_DRIVER_KIND,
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
        message: "Kimi Code CLI (kimi) not found. Install Kimi CLI or set Binary path.",
      },
    });
  }

  const version = parseCliVersionResult(versionResult, parseKimiVersion);
  const hasLocalSessionFile = yield* hasLocalKimiAuthFile(input.homeDirectory);
  const auth = resolveKimiAuth({
    environment: probeEnv,
    hasLocalSessionFile,
  });

  const probe: ProviderProbeResult = {
    installed: true,
    version,
    status: "ready",
    auth,
  };

  return buildServerProvider({
    driver: KIMI_DRIVER_KIND,
    presentation,
    enabled: true,
    checkedAt,
    models,
    slashCommands: [COMPACT_SLASH_COMMAND],
    probe,
  });
});
