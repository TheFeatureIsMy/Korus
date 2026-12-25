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

export const DEFAULT_GROK_BINARIES = ["grok"] as const;

export function grokHomeBinaryCandidates(home: string, platform: NodeJS.Platform): string[] {
  if (platform === "win32" || home.length === 0) return [];
  const root = home.replace(/\/+$/, "");
  return DEFAULT_GROK_BINARIES.flatMap((name) => [
    `${root}/.local/bin/${name}`,
    `${root}/.grok/bin/${name}`,
  ]);
}

export const resolveGrokBinary = Effect.fn("Grok.resolveBinary")(function* (input: {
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
    if (resolved !== null && resolved !== undefined) return resolved;
    // The schema default is the command name, not a user-chosen absolute path. Runtime PATHs are
    // often smaller than the status probe's, so the default must still try the managed locations.
    if (configured !== DEFAULT_GROK_BINARIES[0]) return configured;
  }
  for (const candidate of [...DEFAULT_GROK_BINARIES, ...grokHomeBinaryCandidates(home, platform)]) {
    const resolved = yield* Effect.promise(() =>
      Promise.resolve(resolveExecutable(candidate, platform, env)),
    );
    if (resolved !== null && resolved !== undefined) {
      return resolved;
    }
  }
  return DEFAULT_GROK_BINARIES[0];
});

export function grokLaunchArgs(runtimeMode?: RuntimeMode): ReadonlyArray<string> {
  return runtimeMode === "full-access"
    ? ["--no-auto-update", "agent", "--always-approve", "stdio"]
    : ["--no-auto-update", "agent", "stdio"];
}

export function grokPermissionDisposition(
  policy: AcpRuntimePolicy,
  request: EffectAcpSchema.RequestPermissionRequest,
): AcpPermissionDisposition {
  return acpPermissionDisposition(policy, request);
}

export const makeGrokAcpRuntime = Effect.fn("Grok.makeAcpRuntime")(function* (
  options: Omit<AcpSessionRuntime.AcpSessionRuntimeOptions, "spawn"> & {
    readonly binaryPath?: string | undefined;
    readonly environment?: NodeJS.ProcessEnv | undefined;
    readonly runtimeMode?: RuntimeMode | undefined;
  },
) {
  const command = yield* resolveGrokBinary({
    configuredBinaryPath: options.binaryPath,
    environment: options.environment,
  });
  const args = [...grokLaunchArgs(options.runtimeMode)];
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
