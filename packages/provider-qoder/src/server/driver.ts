import { TextGenerationError, type ServerProvider } from "@t3tools/contracts";
import { findModelConfigOption } from "@t3tools/provider-acp/server/runtimeModel";
import { flattenSelectChoices } from "@t3tools/provider-acp/server/sessionConfig";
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
import { readCustomModelEntries } from "@t3tools/shared/model";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as SecureRandom from "effect/crypto/SecureRandom";

import { QoderSettings } from "../settings.ts";
import { makeQoderAcpRuntime } from "./acpSupport.ts";
import { QoderAdapterV2Driver, type QoderAdapterV2DriverEnv } from "./adapter.ts";
import { makeQoderAuth } from "./auth.ts";
import { QODER_BUILT_IN_MODELS, QODER_DRIVER_KIND, checkQoderProviderStatus } from "./status.ts";

const decodeSettings = Schema.decodeSync(QoderSettings);
const DEFAULT_QODER_SETTINGS = decodeSettings({});
const isTextGenerationError = Schema.is(TextGenerationError);

const MAINTENANCE = makeManualOnlyProviderMaintenanceCapabilities({
  provider: QODER_DRIVER_KIND,
  packageName: null,
});

const makeQoderTextGeneration = Effect.fn("QoderTextGeneration.make")(function* (input: {
  readonly settings: QoderSettings;
  readonly environment: NodeJS.ProcessEnv;
}) {
  const fs = yield* FileSystem.FileSystem;
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const random = yield* SecureRandom.SecureRandom;
  const path = yield* Path.Path;
  const hostPlatform = yield* HostProcess.Platform;
  const hostHome = yield* HostProcess.HomeDirectory;
  const hostEnv = yield* HostProcess.Environment;

  const run: TextGenerationOperations.Runner = Effect.fn("QoderTextGeneration.run")(
    function* (request) {
      const cwd = yield* fs.makeTempDirectoryScoped({ prefix: "t3-qoder-text-" });
      const runtime = yield* makeQoderAcpRuntime({
        binaryPath: input.settings.binaryPath,
        environment: input.environment,
        runtimeMode: "approval-required",
        cwd,
        clientInfo: { name: "t3code", version: "1.0.0" },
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
      const started = yield* runtime.start();
      const model = request.modelSelection.model;
      const modelOption = findModelConfigOption(yield* runtime.getConfigOptions);
      if (model.length > 0 && model !== "default" && modelOption?.currentValue !== model) {
        const modelState = started.sessionSetupResult.models;
        const isCustomModel = readCustomModelEntries(input.settings.customModels).some(
          (entry) => entry.slug === model,
        );
        if (modelOption !== undefined) {
          if (
            isCustomModel ||
            flattenSelectChoices(modelOption.options).some((choice) => choice.value === model)
          ) {
            yield* runtime.setConfigOption(modelOption.id, model, {
              allowUnlistedValue: isCustomModel,
            });
          }
        } else if (
          modelState != null &&
          modelState.currentModelId !== model &&
          (isCustomModel || modelState.availableModels.some((choice) => choice.modelId === model))
        ) {
          yield* runtime.setSessionModel(model);
        }
      }
      yield* runtime.prompt({ prompt: [{ type: "text", text: request.prompt }] });
      const text = [...(yield* Ref.get(messages)).values()].join("").trim();
      if (text.length === 0) {
        return yield* new TextGenerationError({
          operation: request.operation,
          detail: "Qoder returned no text.",
        });
      }
      return yield* TextGenerationOperations.decodeJsonReply(request, "Qoder", text);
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
                detail: "Qoder text generation failed.",
                cause,
              }),
        ),
        Effect.provideService(Path.Path, path),
      ),
  );

  return TextGenerationOperations.fromRunner(
    "Qoder",
    TextGenerationOperations.withoutInvestigation("Qoder", run),
  );
});

export type QoderDriverEnv = QoderAdapterV2DriverEnv | Path.Path;

export const QoderDriver: ProviderDriver<QoderSettings, QoderDriverEnv> = {
  driverKind: QODER_DRIVER_KIND,
  metadata: {
    displayName: "Qoder (Local CLI)",
    snapshotOmitsDisplayName: true,
    hasDefaultInstance: true,
  },
  configSchema: QoderSettings,
  defaultConfig: () => DEFAULT_QODER_SETTINGS,
  create: Effect.fn("QoderDriver.create")(function* (input) {
    const hostEnvironment = yield* HostProcess.Environment;
    const homeDirectory = yield* HostProcess.HomeDirectory;
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const host = yield* ProviderHost.ProviderHost;

    const effectiveSettings: QoderSettings = { ...input.config, enabled: input.enabled };
    const processEnvironment = yield* mergeProviderInstanceEnvironment(
      input.environment,
      hostEnvironment,
    );

    const checkOnce = checkQoderProviderStatus({
      settings: effectiveSettings,
      environment: processEnvironment,
      homeDirectory,
    }).pipe(
      Effect.map(
        (draft): ServerProvider => ({
          ...draft,
          instanceId: input.instanceId,
          driver: QODER_DRIVER_KIND,
          displayName: input.displayName ?? draft.displayName,
          setup: {
            canAuthenticate: draft.installed,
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
            driver: QODER_DRIVER_KIND,
            presentation: {
              displayName: input.displayName ?? "Qoder (Local CLI)",
              badgeLabel: "Local ACP",
              showInteractionModeToggle: false,
              reportsContextWindow: false,
              supportedRuntimeModes: ["approval-required", "auto-accept-edits", "full-access"],
              supportsConversationRollback: true,
            },
            enabled: s.provider.enabled,
            checkedAt: DateTime.formatIso(now),
            models: providerModelsFromSettings(
              QODER_BUILT_IN_MODELS,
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
            driver: QODER_DRIVER_KIND,
            displayName: input.displayName ?? draft.displayName,
            setup: {
              canAuthenticate: draft.installed,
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
            driver: QODER_DRIVER_KIND,
            instanceId: input.instanceId,
            detail: "Failed to initialize Qoder provider snapshot.",
            cause,
          }),
      ),
    );

    const orchestrationAdapter = yield* QoderAdapterV2Driver.create(input).pipe(
      Effect.mapError(
        (cause) =>
          new ProviderDriverError({
            driver: QODER_DRIVER_KIND,
            instanceId: input.instanceId,
            detail: "Failed to create Qoder orchestration adapter.",
            cause,
          }),
      ),
    );

    const textGeneration = yield* makeQoderTextGeneration({
      settings: effectiveSettings,
      environment: processEnvironment,
    });

    const auth = yield* makeQoderAuth({
      instanceId: input.instanceId,
      credentialKey: `qoder:${input.instanceId}`,
      getSettings: settingsSource.getSettings.pipe(
        Effect.map((s) => s.provider),
        Effect.orElseSucceed(() => DEFAULT_QODER_SETTINGS),
      ),
      environment: processEnvironment,
      homeDirectory,
      onChanged: snapshot.refresh.pipe(Effect.asVoid),
    });

    return {
      instanceId: input.instanceId,
      driverKind: QODER_DRIVER_KIND,
      continuationIdentity: defaultProviderContinuationIdentity({
        driverKind: QODER_DRIVER_KIND,
        instanceId: input.instanceId,
      }),
      displayName: input.displayName,
      ...(input.accentColor ? { accentColor: input.accentColor } : {}),
      enabled: input.enabled,
      snapshot,
      auth,
      orchestrationAdapter,
      textGeneration,
    } satisfies ProviderInstance;
  }),
};
