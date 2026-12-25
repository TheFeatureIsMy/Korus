import { TextGenerationError, type ServerProvider } from "@t3tools/contracts";
import * as ProviderHost from "@t3tools/provider-core/server/ProviderHost";
import {
  defaultProviderContinuationIdentity,
  type ProviderDriver,
  type ProviderInstance,
} from "@t3tools/provider-core/server/driver";
import { ProviderDriverError } from "@t3tools/provider-core/server/errors";
import { mergeProviderInstanceEnvironment } from "@t3tools/provider-core/server/instanceEnvironment";
import { makeManualOnlyProviderMaintenanceCapabilities } from "@t3tools/provider-core/server/maintenanceResolver";
import { makeManagedServerProvider } from "@t3tools/provider-core/server/managedProvider";
import {
  COMPACT_SLASH_COMMAND,
  buildServerProvider,
  providerModelsFromSettings,
} from "@t3tools/provider-core/server/snapshotProbe";
import {
  haveProviderSnapshotSettingsChanged,
  makeProviderSnapshotSettingsSource,
} from "@t3tools/provider-core/server/snapshotSettings";
import * as TextGenerationOperations from "@t3tools/provider-core/server/textGenerationOperations";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import { KimiSettings } from "../settings.ts";
import { makeKimiAcpRuntime } from "./acpSupport.ts";
import { KimiAdapterV2Driver, type KimiAdapterV2DriverEnv } from "./adapter.ts";
import { KIMI_BUILT_IN_MODELS, KIMI_DRIVER_KIND, checkKimiProviderStatus } from "./status.ts";

const decodeSettings = Schema.decodeSync(KimiSettings);
const DEFAULT_KIMI_SETTINGS = decodeSettings({});
const isTextGenerationError = Schema.is(TextGenerationError);

const MAINTENANCE = makeManualOnlyProviderMaintenanceCapabilities({
  provider: KIMI_DRIVER_KIND,
  packageName: null,
});

const makeKimiTextGeneration = Effect.fn("KimiTextGeneration.make")(function* (input: {
  readonly settings: KimiSettings;
  readonly environment: NodeJS.ProcessEnv;
}) {
  const fs = yield* FileSystem.FileSystem;
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const random = yield* SecureRandom.SecureRandom;
  const path = yield* Path.Path;
  const hostPlatform = yield* HostProcess.Platform;
  const hostHome = yield* HostProcess.HomeDirectory;
  const hostEnv = yield* HostProcess.Environment;

  const run: TextGenerationOperations.Runner = Effect.fn("KimiTextGeneration.run")(
    function* (request) {
      const cwd = yield* fs.makeTempDirectoryScoped({ prefix: "t3-kimi-text-" });
      const runtime = yield* makeKimiAcpRuntime({
        binaryPath: input.settings.binaryPath,
        environment: input.environment,
        runtimeMode: "approval-required",
        cwd,
        clientInfo: { name: "korus", version: "1.0.0" },
        mcpServers: [],
      }).pipe(
        Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
        Effect.provideService(SecureRandom.SecureRandom, random),
        Effect.provideService(HostProcess.Platform, hostPlatform),
        Effect.provideService(HostProcess.HomeDirectory, hostHome),
        Effect.provideService(HostProcess.Environment, hostEnv),
      );
      const messages = yield* Ref.make(new Map<string, string>());
      const setMessage = (messageId: string, next: (text: string) => string) =>
        Ref.update(messages, (current) =>
          new Map(current).set(messageId, next(current.get(messageId) ?? "")),
        );
      yield* runtime.handleSessionUpdate(({ update }) => {
        if (update.sessionUpdate === "agent_message" && update.content !== undefined) {
          const text = (update.content ?? [])
            .map((block) => (block.type === "text" ? block.text : ""))
            .join("");
          return setMessage(update.messageId, () => text);
        }
        if (update.sessionUpdate !== "agent_message_chunk" || update.content.type !== "text") {
          return Effect.void;
        }
        const chunk = update.content.text;
        return setMessage(update.messageId ?? "", (text) => text + chunk);
      });
      yield* runtime.handleRequestPermission(() =>
        Effect.succeed({ outcome: { outcome: "cancelled" } } as const),
      );
      yield* runtime.start();
      yield* runtime.prompt({ prompt: [{ type: "text", text: request.prompt }] });
      const text = [...(yield* Ref.get(messages)).values()].join("").trim();
      if (text.length === 0) {
        return yield* new TextGenerationError({
          operation: request.operation,
          detail: "Kimi Code returned no text.",
        });
      }
      return yield* TextGenerationOperations.decodeJsonReply(request, "Kimi Code", text);
    },
    (effect, request) =>
      effect.pipe(
        Effect.scoped,
        Effect.timeout("3 minutes"),
        Effect.mapError((cause) =>
          isTextGenerationError(cause)
            ? cause
            : new TextGenerationError({
                operation: request.operation,
                detail: "Kimi Code text generation failed.",
                cause,
              }),
        ),
        Effect.provideService(Path.Path, path),
      ),
  );

  return TextGenerationOperations.fromRunner(
    "Kimi Code",
    TextGenerationOperations.withoutInvestigation("Kimi Code", run),
  );
});

export type KimiDriverEnv = KimiAdapterV2DriverEnv | Path.Path;

export const KimiDriver: ProviderDriver<KimiSettings, KimiDriverEnv> = {
  driverKind: KIMI_DRIVER_KIND,
  metadata: {
    displayName: "Kimi Code",
    snapshotOmitsDisplayName: true,
    hasDefaultInstance: true,
  },
  configSchema: KimiSettings,
  defaultConfig: () => DEFAULT_KIMI_SETTINGS,
  create: Effect.fn("KimiDriver.create")(function* (input) {
    const hostEnvironment = yield* HostProcess.Environment;
    const homeDirectory = yield* HostProcess.HomeDirectory;
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const host = yield* ProviderHost.ProviderHost;

    const effectiveSettings: KimiSettings = { ...input.config, enabled: input.enabled };
    const processEnvironment = yield* mergeProviderInstanceEnvironment(
      input.environment,
      hostEnvironment,
    );

    const checkOnce = checkKimiProviderStatus({
      settings: effectiveSettings,
      environment: processEnvironment,
      homeDirectory,
    }).pipe(
      Effect.map(
        (draft): ServerProvider => ({
          ...draft,
          instanceId: input.instanceId,
          driver: KIMI_DRIVER_KIND,
          displayName: input.displayName ?? draft.displayName,
          setup: {
            canAuthenticate: false,
            canInstall: false,
          },
          auth: {
            ...draft.auth,
            canLogout: false,
          },
          ...(input.accentColor ? { accentColor: input.accentColor } : {}),
        }),
      ),
      Effect.provideService(ProviderHost.ProviderHost, host),
      Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
      Effect.provideService(FileSystem.FileSystem, fs),
      Effect.provideService(Path.Path, path),
    );

    const settingsSource = yield* makeProviderSnapshotSettingsSource(effectiveSettings);

    const snapshot = yield* makeManagedServerProvider({
      resolveMaintenance: () => Effect.succeed(MAINTENANCE),
      getSettings: settingsSource.getSettings,
      streamSettings: settingsSource.streamSettings,
      haveSettingsChanged: haveProviderSnapshotSettingsChanged,
      initialSnapshot: (s) =>
        Effect.map(DateTime.now, (now): ServerProvider => {
          const draft = buildServerProvider({
            driver: KIMI_DRIVER_KIND,
            presentation: {
              displayName: input.displayName ?? "Kimi Code",
              badgeLabel: "ACP",
              showInteractionModeToggle: false,
              reportsContextWindow: false,
              supportedRuntimeModes: ["approval-required", "auto-accept-edits", "full-access"],
              supportsConversationRollback: true,
            },
            enabled: s.provider.enabled,
            checkedAt: DateTime.formatIso(now),
            models: providerModelsFromSettings(
              KIMI_BUILT_IN_MODELS,
              s.provider.customModels,
              null,
            ),
            slashCommands: [COMPACT_SLASH_COMMAND],
            probe: {
              installed: false,
              version: null,
              status: "warning",
              auth: { status: "unknown" },
            },
          });
          return {
            ...draft,
            instanceId: input.instanceId,
            driver: KIMI_DRIVER_KIND,
            displayName: input.displayName ?? draft.displayName,
            setup: {
              canAuthenticate: false,
              canInstall: false,
            },
            auth: {
              ...draft.auth,
              canLogout: false,
            },
            ...(input.accentColor ? { accentColor: input.accentColor } : {}),
          };
        }),
      checkProvider: checkOnce,
      refreshOnInterval: true,
    }).pipe(
      Effect.mapError(
        (cause) =>
          new ProviderDriverError({
            driver: KIMI_DRIVER_KIND,
            instanceId: input.instanceId,
            detail: "Failed to initialize Kimi Code provider snapshot.",
            cause,
          }),
      ),
    );

    const orchestrationAdapter = yield* KimiAdapterV2Driver.create(input).pipe(
      Effect.mapError(
        (cause) =>
          new ProviderDriverError({
            driver: KIMI_DRIVER_KIND,
            instanceId: input.instanceId,
            detail: "Failed to create Kimi Code orchestration adapter.",
            cause,
          }),
      ),
    );

    const textGeneration = yield* makeKimiTextGeneration({
      settings: effectiveSettings,
      environment: processEnvironment,
    });

    return {
      instanceId: input.instanceId,
      driverKind: KIMI_DRIVER_KIND,
      continuationIdentity: defaultProviderContinuationIdentity({
        driverKind: KIMI_DRIVER_KIND,
        instanceId: input.instanceId,
      }),
      displayName: input.displayName,
      ...(input.accentColor ? { accentColor: input.accentColor } : {}),
      enabled: input.enabled,
      snapshot,
      orchestrationAdapter,
      textGeneration,
    } satisfies ProviderInstance;
  }),
};
