import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";

import * as ServerConfig from "../config.ts";

export const RESOURCE_MONITOR_LIBRARY_NAME = "libkorus_resource_monitor.dylib";

// macOS loads telemetry in-process so endpoint-security policies that block unsigned
// helper executables do not intercept resource monitoring. Other platforms keep the binary.
export const resolveResourceMonitorLibrary: Effect.Effect<
  Option.Option<string>,
  never,
  FileSystem.FileSystem | Path.Path | ServerConfig.ServerConfig
> = Effect.gen(function* () {
  const config = yield* ServerConfig.ServerConfig;
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const platform = yield* HostProcess.Platform;
  const architecture = yield* HostProcess.Architecture;
  const environment = yield* HostProcess.Environment;

  const overridePath = environment.T3CODE_RESOURCE_MONITOR_LIBRARY || undefined;
  if (platform !== "darwin" && overridePath === undefined) {
    return Option.none();
  }

  const rustTarget = architecture === "arm64" ? "aarch64-apple-darwin" : "x86_64-apple-darwin";
  const cargoOutputDirectories = [
    path.join("target", rustTarget, "release"),
    path.join("target", "release"),
    path.join("target", "debug"),
  ];
  const sourceCandidates = [
    path.resolve(import.meta.dirname, "../../../../native/resource-monitor"),
    path.resolve(import.meta.dirname, "../../../native/resource-monitor"),
  ].flatMap((crateDirectory) =>
    cargoOutputDirectories.map((directory) =>
      path.join(crateDirectory, directory, RESOURCE_MONITOR_LIBRARY_NAME),
    ),
  );

  const configuredPath = config.resourceMonitorPath;
  const configuredLibraryCandidates = configuredPath
    ? configuredPath.endsWith(".dylib")
      ? [configuredPath]
      : [path.join(path.dirname(configuredPath), RESOURCE_MONITOR_LIBRARY_NAME)]
    : [];

  const candidates = [
    overridePath,
    ...configuredLibraryCandidates,
    path.resolve(import.meta.dirname, "resource-monitor", RESOURCE_MONITOR_LIBRARY_NAME),
    path.resolve(import.meta.dirname, "../resource-monitor", RESOURCE_MONITOR_LIBRARY_NAME),
    ...sourceCandidates,
  ].filter((candidate): candidate is string => candidate !== undefined);

  for (const candidate of candidates) {
    const exists = yield* fileSystem.exists(candidate).pipe(Effect.orElseSucceed(() => false));
    if (!exists) continue;
    const stat = yield* fileSystem.stat(candidate).pipe(Effect.option);
    if (Option.isSome(stat) && stat.value.type !== "Directory") {
      return Option.some(candidate);
    }
  }

  return Option.none();
});
