import {
  TextGenerationError,
  type ServerProvider,
  type ServerProviderModel,
} from "@t3tools/contracts";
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
import { HttpClient } from "effect/http";

import { GrokSettings } from "../settings.ts";
import { makeGrokAcpRuntime } from "./acpSupport.ts";
import { GrokAdapterV2Driver, type GrokAdapterV2DriverEnv } from "./adapter.ts";
import { makeGrokAuth } from "./auth.ts";
import { GROK_BUILT_IN_MODELS, GROK_DRIVER_KIND, checkGrokProviderStatus } from "./status.ts";
import { grokModelsFromSession } from "./modelCatalog.ts";

const decodeSettings = Schema.decodeSync(GrokSettings);
const DEFAULT_GROK_SETTINGS = decodeSettings({});
const isTextGenerationError = Schema.is(TextGenerationError);

const MAINTENANCE = makeManualOnlyProviderMaintenanceCapabilities({
  provider: GROK_DRIVER_KIND,
  packageName: null,
});

const makeGrokTextGeneration = Effect.fn("GrokTextGeneration.make")(function* (input: {
  readonly settings: GrokSettings;
  readonly environment: NodeJS.ProcessEnv;
}) {
  const fs = yield* FileSystem.FileSystem;
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const random = yield* SecureRandom.SecureRandom;
  const path = yield* Path.Path;
  const hostPlatform = yield* HostProcess.Platform;
  const hostHome = yield* HostProcess.HomeDirectory;
  const hostEnv = yield* HostProcess.Environment;

  const run: TextGenerationOperations.Runner = Effect.fn("GrokTextGeneration.run")(
    function* (request) {
      const cwd = yield* fs.makeTempDirectoryScoped({ prefix: "t3-grok-text-" });
      const runtime = yield* makeGrokAcpRuntime({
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
          detail: "Grok Build returned no text.",
        });
      }
      return yield* TextGenerationOperations.decodeJsonReply(request, "Grok Build", text);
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
                detail: "Grok Build text generation failed.",
                cause,
              }),
        ),
        Effect.provideService(Path.Path, path),
      ),
  );

  return TextGenerationOperations.fromRunner(
    "Grok Build",
    TextGenerationOperations.withoutInvestigation("Grok Build", run),
  );
});

export type GrokDriverEnv = GrokAdapterV2DriverEnv | Path.Path | HttpClient.HttpClient;

export const GrokDriver: ProviderDriver<GrokSettings, GrokDriverEnv> = {
  driverKind: GROK_DRIVER_KIND,
  metadata: {
    displayName: "Grok Build",
    snapshotOmitsDisplayName: true,
    hasDefaultInstance: true,
  },
  configSchema: GrokSettings,
  defaultConfig: () => DEFAULT_GROK_SETTINGS,
  create: Effect.fn("GrokDriver.create")(function* (input) {
    const hostEnvironment = yield* HostProcess.Environment;
    const homeDirectory = yield* HostProcess.HomeDirectory;
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const host = yield* ProviderHost.ProviderHost;
    const random = yield* SecureRandom.SecureRandom;

    const effectiveSettings: GrokSettings = { ...input.config, enabled: input.enabled };
    const processEnvironment = yield* mergeProviderInstanceEnvironment(
      input.environment,
      hostEnvironment,
    );
    const httpClient = yield* HttpClient.HttpClient;
    const modelsRef = yield* Ref.make<ReadonlyArray<ServerProviderModel>>(GROK_BUILT_IN_MODELS);

    const checkOnce = Effect.gen(function* () {
      return yield* checkGrokProviderStatus({
        settings: effectiveSettings,
        environment: processEnvironment,
        homeDirectory,
        models: yield* Ref.get(modelsRef),
      });
    }).pipe(
      Effect.map((draft): ServerProvider => ({
        ...draft,
        instanceId: input.instanceId,
        driver: GROK_DRIVER_KIND,
        displayName: input.displayName ?? draft.displayName,
        setup: {
          canAuthenticate: true,
          canInstall: true,
        },
        auth: {
          ...draft.auth,
          canLogout: draft.auth.type !== "api_key",
        },
        ...(input.accentColor ? { accentColor: input.accentColor } : {}),
      })),
      Effect.provideService(ProviderHost.ProviderHost, host),
      Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
      Effect.provideService(FileSystem.FileSystem, fs),
      Effect.provideService(Path.Path, path),
      Effect.provideService(HttpClient.HttpClient, httpClient),
    );

    const settingsSource = yield* makeProviderSnapshotSettingsSource(effectiveSettings);

    const snapshot = yield* makeManagedServerProvider({
      resolveMaintenance: () => Effect.succeed(MAINTENANCE),
      getSettings: settingsSource.getSettings,
      streamSettings: settingsSource.streamSettings,
      haveSettingsChanged: haveProviderSnapshotSettingsChanged,
      initialSnapshot: (s) =>
        Effect.map(
          Effect.all([DateTime.now, Ref.get(modelsRef)]),
          ([now, catalog]): ServerProvider => {
            const draft = buildServerProvider({
              driver: GROK_DRIVER_KIND,
              presentation: {
                displayName: input.displayName ?? "Grok Build",
                badgeLabel: "ACP",
                showInteractionModeToggle: false,
                reportsContextWindow: false,
                supportedRuntimeModes: ["approval-required", "auto-accept-edits", "full-access"],
                supportsConversationRollback: true,
              },
              enabled: s.provider.enabled,
              checkedAt: DateTime.formatIso(now),
              models: providerModelsFromSettings(catalog, s.provider.customModels, null),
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
              driver: GROK_DRIVER_KIND,
              displayName: input.displayName ?? draft.displayName,
              setup: {
                canAuthenticate: true,
                canInstall: true,
              },
              auth: {
                ...draft.auth,
                canLogout: draft.auth.type !== "api_key",
              },
              ...(input.accentColor ? { accentColor: input.accentColor } : {}),
            };
          },
        ),
      checkProvider: checkOnce,
      refreshOnInterval: true,
    }).pipe(
      Effect.mapError(
        (cause) =>
          new ProviderDriverError({
            driver: GROK_DRIVER_KIND,
            instanceId: input.instanceId,
            detail: "Failed to initialize Grok Build provider snapshot.",
            cause,
          }),
      ),
    );

    const orchestrationAdapter = yield* GrokAdapterV2Driver.create(input).pipe(
      Effect.mapError(
        (cause) =>
          new ProviderDriverError({
            driver: GROK_DRIVER_KIND,
            instanceId: input.instanceId,
            detail: "Failed to create Grok Build ACP adapter.",
            cause,
          }),
      ),
    );

    const textGeneration = yield* makeGrokTextGeneration({
      settings: effectiveSettings,
      environment: processEnvironment,
    });
    const auth = yield* makeGrokAuth({
      instanceId: input.instanceId,
      homeDirectory,
      onChanged: snapshot.refresh.pipe(Effect.asVoid),
    });

    const refreshModels = Effect.fn("GrokDriver.refreshModels")(
      function* () {
        const cwd = yield* fs.makeTempDirectoryScoped({ prefix: "t3-grok-models-" });
        const runtime = yield* makeGrokAcpRuntime({
          binaryPath: effectiveSettings.binaryPath,
          environment: processEnvironment,
          runtimeMode: "approval-required",
          cwd,
          clientInfo: { name: "korus-model-probe", version: "1.0.0" },
          mcpServers: [],
        }).pipe(
          Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
          Effect.provideService(SecureRandom.SecureRandom, random),
          Effect.provideService(HostProcess.HomeDirectory, homeDirectory),
          Effect.provideService(HostProcess.Environment, hostEnvironment),
        );
        const started = yield* runtime.start();
        const models = grokModelsFromSession(started.sessionSetupResult);
        if (models.length > 0) yield* Ref.set(modelsRef, models);
      },
      (effect) =>
        effect.pipe(
          Effect.scoped,
          Effect.timeout(60_000),
          Effect.mapError(
            (cause) =>
              new ProviderDriverError({
                driver: GROK_DRIVER_KIND,
                instanceId: input.instanceId,
                detail: "Failed to refresh the Grok model catalog.",
                cause,
              }),
          ),
        ),
    );

    return {
      instanceId: input.instanceId,
      driverKind: GROK_DRIVER_KIND,
      continuationIdentity: defaultProviderContinuationIdentity({
        driverKind: GROK_DRIVER_KIND,
        instanceId: input.instanceId,
      }),
      displayName: input.displayName,
      ...(input.accentColor ? { accentColor: input.accentColor } : {}),
      enabled: input.enabled,
      snapshot,
      auth,
      refreshModels,
      orchestrationAdapter,
      textGeneration,
    } satisfies ProviderInstance;
  }),
};
