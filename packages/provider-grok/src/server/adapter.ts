import {
  ProviderDriverKind,
  ProviderInstanceId,
  defaultInstanceIdForDriver,
} from "@t3tools/contracts";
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

import { GrokSettings } from "../settings.ts";
import { grokPermissionDisposition, makeGrokAcpRuntime } from "./acpSupport.ts";
import { GROK_DRIVER_KIND } from "./status.ts";

export const GROK_PROVIDER = GROK_DRIVER_KIND;
const decodeSettings = Schema.decodeSync(GrokSettings);
const DEFAULT_GROK_SETTINGS = decodeSettings({});

export interface GrokAdapterV2Options {
  readonly instanceId?: ProviderInstanceId | undefined;
  readonly settings?: GrokSettings | undefined;
  readonly binaryPath?: string | undefined;
  readonly environment?: NodeJS.ProcessEnv | undefined;
  readonly selfInvocation?: SelfInvocation | undefined;
  readonly nativeLogging?: AcpAdapterV2Options["nativeLogging"];
  readonly continuationRequests?: AcpAdapterV2Options["continuationRequests"];
}

export const makeGrokAdapterV2 = Effect.fn("makeGrokAdapterV2")(function* (
  options: GrokAdapterV2Options = {},
) {
  const selfInvocation = options.selfInvocation ?? (yield* resolveSelfInvocation());
  const settings = options.settings ?? DEFAULT_GROK_SETTINGS;
  const binaryPath = options.binaryPath ?? settings.binaryPath;
  const customModels = readCustomModelEntries(settings.customModels).map((entry) => entry.slug);

  return yield* makeAcpAdapterV2({
    instanceId: options.instanceId ?? defaultInstanceIdForDriver(GROK_PROVIDER),
    selfInvocation,
    ...(options.continuationRequests === undefined
      ? {}
      : { continuationRequests: options.continuationRequests }),
    ...(options.nativeLogging === undefined ? {} : { nativeLogging: options.nativeLogging }),
    flavor: {
      driver: ProviderDriverKind.make("grok"),
      capabilities: AcpProviderCapabilitiesV2,
      deferMcpTools: "proxy",
      ...(customModels.length > 0 ? { customModels } : {}),
      permissionDisposition: grokPermissionDisposition,
      makeRuntime: (runtimeInput) =>
        makeGrokAcpRuntime({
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

export type GrokAdapterV2DriverEnv =
  | ChildProcessSpawner.ChildProcessSpawner
  | SecureRandom.SecureRandom
  | FileSystem.FileSystem
  | Path.Path
  | IdAllocator.IdAllocatorV2
  | McpProviderSessions.McpProviderSessions
  | ProviderEventLoggers.ProviderEventLoggers
  | ProviderHost.ProviderHost;

export const GrokAdapterV2Driver: ProviderAdapterDriver<GrokSettings, GrokAdapterV2DriverEnv> = {
  driverKind: GROK_PROVIDER,
  configSchema: GrokSettings,
  defaultConfig: (): GrokSettings => DEFAULT_GROK_SETTINGS,
  create: Effect.fn("GrokAdapterV2Driver.create")(
    function* (input: ProviderAdapterDriverCreateInput<GrokSettings>) {
      const hostEnvironment = yield* HostProcess.Environment;
      const selfInvocation = yield* resolveSelfInvocation();
      const providerEventLoggers = yield* ProviderEventLoggers.ProviderEventLoggers;
      const makeNativeLogger = yield* makeAcpNativeLoggerFactory();
      const continuationRequests = yield* ProviderContinuationRequests.ProviderContinuationRequests;
      return yield* makeGrokAdapterV2({
        instanceId: input.instanceId,
        settings: { ...input.config, enabled: input.enabled },
        environment: yield* mergeProviderInstanceEnvironment(input.environment, hostEnvironment),
        selfInvocation,
        continuationRequests,
        nativeLogging: (threadId): AcpAdapterV2NativeLogging =>
          makeNativeLogger({
            nativeEventLogger: providerEventLoggers.native,
            provider: GROK_PROVIDER,
            threadId,
          }),
      });
    },
    (effect, input) =>
      effect.pipe(
        Effect.mapError(
          (cause) =>
            new ProviderAdapterDriverCreateError({
              driver: GROK_PROVIDER,
              instanceId: input.instanceId,
              detail: "Failed to create Grok Build ACP adapter.",
              cause,
            }),
        ),
      ),
  ),
};
