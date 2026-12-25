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
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import type * as EffectAcpSchema from "effect-acp/compat";

export const DEFAULT_QODER_BINARIES = ["qodercli", "qoderclicn"] as const;

/**
 * Desktop apps on macOS and Linux launch without the shell's PATH, so the usual install
 * locations of the Qoder CLI are tried directly after the PATH lookup.
 */
export function qoderHomeBinaryCandidates(home: string, platform: NodeJS.Platform): string[] {
  if (platform === "win32" || home.length === 0) return [];
  const root = home.replace(/\/+$/, "");
  return DEFAULT_QODER_BINARIES.flatMap((name) => [
    `${root}/.local/bin/${name}`,
    `${root}/.qoder/bin/${name}`,
  ]);
}

export const resolveQoderBinary = Effect.fn("Qoder.resolveBinary")(function* (input: {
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
    ...DEFAULT_QODER_BINARIES,
    ...qoderHomeBinaryCandidates(home, platform),
  ]) {
    const resolved = yield* Effect.promise(() =>
      Promise.resolve(resolveExecutable(candidate, platform, env)),
    );
    if (resolved !== null && resolved !== undefined) {
      return resolved;
    }
  }
  const fsOpt = yield* Effect.serviceOption(FileSystem.FileSystem);
  if (Option.isSome(fsOpt) && platform !== "win32" && home.length > 0) {
    const root = home.replace(/\/+$/, "");
    for (const name of DEFAULT_QODER_BINARIES) {
      const versionedDir = `${root}/.qoder/bin/${name}`;
      const entries = yield* fsOpt.value
        .readDirectory(versionedDir)
        .pipe(Effect.orElseSucceed(() => [] as ReadonlyArray<string>));
      const matches = entries
        .filter((entry) => entry.startsWith(`${name}-`))
        .toSorted((a, b) => b.localeCompare(a, undefined, { numeric: true }));
      for (const entry of matches) {
        const resolved = yield* Effect.promise(() =>
          Promise.resolve(resolveExecutable(`${versionedDir}/${entry}`, platform, env)),
        );
        if (resolved !== null && resolved !== undefined) {
          return resolved;
        }
      }
    }
  }
  return DEFAULT_QODER_BINARIES[0];
});

export function qoderLaunchArgs(runtimeMode?: RuntimeMode): ReadonlyArray<string> {
  // Always speak ACP over stdio; full-access also accepts Qoder's --yolo autonomous mode when supported.
  return runtimeMode === "full-access" ? ["--acp", "--yolo"] : ["--acp"];
}

export function qoderPermissionDisposition(
  policy: AcpRuntimePolicy,
  request: EffectAcpSchema.RequestPermissionRequest,
): AcpPermissionDisposition {
  return acpPermissionDisposition(policy, request);
}

export const makeQoderAcpRuntime = Effect.fn("Qoder.makeAcpRuntime")(function* (
  options: Omit<AcpSessionRuntime.AcpSessionRuntimeOptions, "spawn"> & {
    readonly binaryPath?: string | undefined;
    readonly environment?: NodeJS.ProcessEnv | undefined;
    readonly runtimeMode?: RuntimeMode | undefined;
  },
) {
  const command = yield* resolveQoderBinary({
    configuredBinaryPath: options.binaryPath,
    environment: options.environment,
  });
  const args = [...qoderLaunchArgs(options.runtimeMode)];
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
