import type { RuntimeMode } from "@t3tools/contracts";
import * as AcpSessionRuntime from "@t3tools/provider-acp/server/AcpSessionRuntime";
import {
  acpPermissionDisposition,
  type AcpPermissionDisposition,
  type AcpRuntimePolicy,
} from "@t3tools/provider-acp/server/clientPolicy";
import { nonEmptyTrimmed } from "@t3tools/provider-core/server/snapshotProbe";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { SpawnExecutableResolution } from "@t3tools/shared/shell";
import * as Effect from "effect/Effect";
import type * as EffectAcpSchema from "effect-acp/compat";

export const DEFAULT_KIMI_BINARIES = ["kimi"] as const;

export function kimiHomeBinaryCandidates(home: string, platform: NodeJS.Platform): string[] {
  if (platform === "win32" || home.length === 0) return [];
  const root = home.replace(/\/+$/, "");
  return DEFAULT_KIMI_BINARIES.flatMap((name) => [
    `${root}/.local/bin/${name}`,
    `${root}/.kimi/bin/${name}`,
    `${root}/.kimi-code/bin/${name}`,
  ]);
}

export const resolveKimiBinary = Effect.fn("Kimi.resolveBinary")(function* (input: {
  readonly configuredBinaryPath?: string | undefined;
  readonly environment?: NodeJS.ProcessEnv | undefined;
}) {
  const configured = nonEmptyTrimmed(input.configuredBinaryPath);
  const platform = yield* HostProcess.Platform;
  const hostEnv = yield* HostProcess.Environment;
  const home = yield* HostProcess.HomeDirectory;
  const resolveExecutable = yield* SpawnExecutableResolution;
  const env = input.environment ?? hostEnv;
  if (configured !== undefined) {
    const resolved = yield* Effect.promise(() =>
      Promise.resolve(resolveExecutable(configured, platform, env)),
    );
    return resolved ?? configured;
  }
  for (const candidate of [
    ...DEFAULT_KIMI_BINARIES,
    ...kimiHomeBinaryCandidates(home, platform),
  ]) {
    const resolved = yield* Effect.promise(() =>
      Promise.resolve(resolveExecutable(candidate, platform, env)),
    );
    if (resolved !== null && resolved !== undefined) {
      return resolved;
    }
  }
  return DEFAULT_KIMI_BINARIES[0];
});

export function kimiLaunchArgs(runtimeMode?: RuntimeMode): ReadonlyArray<string> {
  return runtimeMode === "full-access" ? ["acp", "--yolo"] : ["acp"];
}

export function kimiPermissionDisposition(
  policy: AcpRuntimePolicy,
  request: EffectAcpSchema.RequestPermissionRequest,
): AcpPermissionDisposition {
  return acpPermissionDisposition(policy, request);
}

export const makeKimiAcpRuntime = Effect.fn("Kimi.makeAcpRuntime")(function* (
  options: Omit<AcpSessionRuntime.AcpSessionRuntimeOptions, "spawn"> & {
    readonly binaryPath?: string | undefined;
    readonly environment?: NodeJS.ProcessEnv | undefined;
    readonly runtimeMode?: RuntimeMode | undefined;
  },
) {
  const command = yield* resolveKimiBinary({
    configuredBinaryPath: options.binaryPath,
    environment: options.environment,
  });
  const args = [...kimiLaunchArgs(options.runtimeMode)];
  return yield* AcpSessionRuntime.make({
    ...options,
    spawn: {
      command,
      args,
      cwd: options.cwd,
      ...(options.environment ? { env: options.environment } : {}),
    },
  });
});
