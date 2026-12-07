import {
  ProviderDriverKind,
  ProviderInstanceId,
  defaultInstanceIdForDriver,
} from "@t3tools/contracts";
import * as AcpSessionRuntime from "@t3tools/provider-acp/server/AcpSessionRuntime";
import {
  AcpProviderCapabilitiesV2,
  makeAcpAdapterV2,
  type AcpAdapterV2NativeLogging,
  type AcpAdapterV2Options,
} from "@t3tools/provider-acp/server/adapter";
import { makeAcpNativeLoggerFactory } from "@t3tools/provider-acp/server/nativeLogging";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import * as McpProviderSessions from "@t3tools/provider-core/server/McpProviderSessions";
import * as ProviderContinuationRequests from "@t3tools/provider-core/server/ProviderContinuationRequests";
import * as ProviderEventLoggers from "@t3tools/provider-core/server/ProviderEventLoggers";
import * as ProviderHost from "@t3tools/provider-core/server/ProviderHost";
import {
  ProviderAdapterDriverCreateError,
  type ProviderAdapterDriver,
  type ProviderAdapterDriverCreateInput,
} from "@t3tools/provider-core/server/adapterDriver";
import { mergeProviderInstanceEnvironment } from "@t3tools/provider-core/server/instanceEnvironment";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { readCustomModelEntries } from "@t3tools/shared/model";
import { resolveSelfInvocation, type SelfInvocation } from "@t3tools/shared/nodeRuntime";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import { QoderSettings } from "../settings.ts";
import { makeQoderAcpRuntime, qoderPermissionDisposition } from "./acpSupport.ts";
import { QODER_DRIVER_KIND } from "./status.ts";

export const QODER_PROVIDER = QODER_DRIVER_KIND;
const decodeSettings = Schema.decodeSync(QoderSettings);
const DEFAULT_QODER_SETTINGS = decodeSettings({});

export interface QoderAdapterV2Options {
  readonly instanceId?: ProviderInstanceId | undefined;
  readonly settings?: QoderSettings | undefined;
  readonly binaryPath?: string | undefined;
  readonly environment?: NodeJS.ProcessEnv | undefined;
  readonly selfInvocation?: SelfInvocation | undefined;
  readonly nativeLogging?: AcpAdapterV2Options["nativeLogging"];
  readonly continuationRequests?: AcpAdapterV2Options["continuationRequests"];
}

export const makeQoderAdapterV2 = Effect.fn("makeQoderAdapterV2")(function* (
  options: QoderAdapterV2Options = {},
) {
  const selfInvocation = options.selfInvocation ?? (yield* resolveSelfInvocation());
  const settings = options.settings ?? DEFAULT_QODER_SETTINGS;
  const binaryPath = options.binaryPath ?? settings.binaryPath;
  const customModels = readCustomModelEntries(settings.customModels).map((entry) => entry.slug);

  return yield* makeAcpAdapterV2({
    instanceId: options.instanceId ?? defaultInstanceIdForDriver(QODER_PROVIDER),
    selfInvocation,
    ...(options.continuationRequests === undefined
      ? {}
      : { continuationRequests: options.continuationRequests }),
    ...(options.nativeLogging === undefined ? {} : { nativeLogging: options.nativeLogging }),
    flavor: {
      driver: ProviderDriverKind.make("qoder"),
      capabilities: AcpProviderCapabilitiesV2,
      deferMcpTools: "proxy",
      ...(customModels.length > 0 ? { customModels } : {}),
      permissionDisposition: qoderPermissionDisposition,
      makeRuntime: (runtimeInput) =>
        makeQoderAcpRuntime({
          binaryPath,
          environment: runtimeInput.processEnvironment ?? options.environment,
          runtimeMode: runtimeInput.runtimePolicy.runtimeMode,
          cwd: runtimeInput.cwd,
          ...(runtimeInput.resumeSessionId !== undefined
            ? { resumeSessionId: runtimeInput.resumeSessionId }
            : {}),
          ...(runtimeInput.interruptPromptOnCancel !== undefined
            ? { interruptPromptOnCancel: runtimeInput.interruptPromptOnCancel }
            : {}),
          ...(runtimeInput.sessionMeta !== undefined
            ? { sessionMeta: runtimeInput.sessionMeta }
            : {}),
          ...(runtimeInput.extraRoots !== undefined ? { extraRoots: runtimeInput.extraRoots } : {}),
          clientCapabilities: runtimeInput.clientCapabilities,
          clientInfo: runtimeInput.clientInfo,
          mcpServers: runtimeInput.mcpServers,
          ...(runtimeInput.acpMcpServers !== undefined
            ? { acpMcpServers: runtimeInput.acpMcpServers }
            : {}),
          ...(runtimeInput.httpMcpServers !== undefined
            ? { httpMcpServers: runtimeInput.httpMcpServers }
            : {}),
          ...(runtimeInput.requestLogger !== undefined
            ? { requestLogger: runtimeInput.requestLogger }
            : {}),
          protocolLogging: runtimeInput.protocolLogging,
          onTermination: runtimeInput.onTermination,
          ...(runtimeInput.onIncomingRequest !== undefined
            ? { onIncomingRequest: runtimeInput.onIncomingRequest }
            : {}),
          ...(runtimeInput.onOutgoingResponse !== undefined
            ? { onOutgoingResponse: runtimeInput.onOutgoingResponse }
            : {}),
          ...(runtimeInput.onOutgoingResponseFailure !== undefined
            ? { onOutgoingResponseFailure: runtimeInput.onOutgoingResponseFailure }
            : {}),
          ...(runtimeInput.onUndecodableNotification !== undefined
            ? { onUndecodableNotification: runtimeInput.onUndecodableNotification }
            : {}),
          ...(customModels.length > 0 ? { customModels } : {}),
        }),
    },
  });
});

export type QoderAdapterV2DriverEnv =
  | ChildProcessSpawner.ChildProcessSpawner
  | SecureRandom.SecureRandom
  | FileSystem.FileSystem
  | Path.Path
  | IdAllocator.IdAllocatorV2
  | McpProviderSessions.McpProviderSessions
  | ProviderEventLoggers.ProviderEventLoggers
  | ProviderHost.ProviderHost;

export const QoderAdapterV2Driver: ProviderAdapterDriver<QoderSettings, QoderAdapterV2DriverEnv> = {
  driverKind: QODER_PROVIDER,
  configSchema: QoderSettings,
  defaultConfig: (): QoderSettings => DEFAULT_QODER_SETTINGS,
  create: Effect.fn("QoderAdapterV2Driver.create")(
    function* (input: ProviderAdapterDriverCreateInput<QoderSettings>) {
      const hostEnvironment = yield* HostProcess.Environment;
      const selfInvocation = yield* resolveSelfInvocation();
      const providerEventLoggers = yield* ProviderEventLoggers.ProviderEventLoggers;
      const makeNativeLogger = yield* makeAcpNativeLoggerFactory();
      const continuationRequests = yield* ProviderContinuationRequests.ProviderContinuationRequests;
      return yield* makeQoderAdapterV2({
        instanceId: input.instanceId,
        settings: { ...input.config, enabled: input.enabled },
        environment: yield* mergeProviderInstanceEnvironment(input.environment, hostEnvironment),
        selfInvocation,
        continuationRequests,
        nativeLogging: (threadId): AcpAdapterV2NativeLogging =>
          makeNativeLogger({
            nativeEventLogger: providerEventLoggers.native,
            provider: QODER_PROVIDER,
            threadId,
          }),
      });
    },
    (effect, input) =>
      effect.pipe(
        Effect.mapError(
          (cause) =>
            new ProviderAdapterDriverCreateError({
              driver: QODER_PROVIDER,
              instanceId: input.instanceId,
              detail: "Failed to create Qoder ACP adapter.",
              cause,
            }),
        ),
      ),
  ),
};

export type { AcpSessionRuntime };
