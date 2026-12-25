import {
  PluginError,
  PluginManifest,
  type PluginListInput,
  type PluginListResult,
  type PluginRecord,
  type PluginSetEnabledInput,
  type PluginSourceScope,
} from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";

import * as ServerConfig from "../config.ts";

const decodePluginManifest = Schema.decodeUnknownSync(PluginManifest);
const StateMapFromJson = Schema.fromJsonString(Schema.Record(Schema.String, Schema.Boolean));
const decodeStateMapJson = Schema.decodeUnknownEffect(StateMapFromJson);
const encodeStateMapJson = Schema.encodeEffect(StateMapFromJson);

const MANIFEST_FILENAMES = ["xcode-plugin.json", "plugin.json"] as const;
const STATE_FILENAME = "plugins-state.json";

export interface PluginRegistryServiceShape {
  readonly list: (input: PluginListInput) => Effect.Effect<PluginListResult, PluginError>;
  readonly setEnabled: (
    input: PluginSetEnabledInput,
  ) => Effect.Effect<PluginRecord, PluginError>;
}

const unconfiguredPluginError = () =>
  new PluginError({
    operation: "list",
    detail: "PluginRegistryService is not configured in this runtime.",
  });

export class PluginRegistryService extends Context.Reference<PluginRegistryServiceShape>(
  "t3/plugins/PluginRegistryService",
  {
    defaultValue: () => ({
      list: () => Effect.fail(unconfiguredPluginError()),
      setEnabled: () => Effect.fail(unconfiguredPluginError()),
    }),
  },
) {}

const readPluginsState = Effect.fn("PluginRegistry.readState")(function* (
  fs: FileSystem.FileSystem,
  statePath: string,
) {
  const raw = yield* fs.readFileString(statePath).pipe(Effect.orElseSucceed(() => null));
  if (!raw) return {} as Record<string, boolean>;
  return yield* decodeStateMapJson(raw).pipe(
    Effect.orElseSucceed(() => ({}) as Record<string, boolean>),
  );
});

const parseManifestFile = (
  rawText: string,
  fallbackId: string,
  source: PluginSourceScope,
  manifestPath: string,
  stateMap: Readonly<Record<string, boolean>>,
): PluginRecord => {
  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(rawText);
  } catch (cause) {
    return {
      id: fallbackId,
      name: fallbackId,
      version: "0.0.0",
      description: null,
      author: null,
      source,
      manifestPath,
      enabled: false,
      valid: false,
      error: cause instanceof Error ? cause.message : "Invalid JSON syntax.",
      composerActions: [],
      sidebarEntries: [],
      commands: [],
    };
  }

  try {
    const manifest = decodePluginManifest(parsedJson);
    const enabled = stateMap[manifest.id] ?? true;
    return {
      id: manifest.id,
      name: manifest.name,
      version: manifest.version,
      description: manifest.description ?? null,
      author: manifest.author ?? null,
      source,
      manifestPath,
      enabled,
      valid: true,
      error: null,
      composerActions: [...(manifest.contributes?.composerActions ?? [])],
      sidebarEntries: [...(manifest.contributes?.sidebarEntries ?? [])],
      commands: [...(manifest.contributes?.commands ?? [])],
    };
  } catch (cause) {
    const candidate =
      parsedJson && typeof parsedJson === "object"
        ? (parsedJson as { readonly id?: unknown; readonly name?: unknown })
        : null;
    const rawId =
      typeof candidate?.id === "string" && candidate.id.trim().length > 0
        ? candidate.id.trim()
        : fallbackId;
    const rawName =
      typeof candidate?.name === "string" && candidate.name.trim().length > 0
        ? candidate.name.trim()
        : rawId;
    return {
      id: rawId,
      name: rawName,
      version: "0.0.0",
      description: null,
      author: null,
      source,
      manifestPath,
      enabled: false,
      valid: false,
      error: cause instanceof Error ? cause.message : "Plugin manifest failed schema validation.",
      composerActions: [],
      sidebarEntries: [],
      commands: [],
    };
  }
};

const scanPluginsDirectory = Effect.fn("PluginRegistry.scanDirectory")(function* (input: {
  readonly fs: FileSystem.FileSystem;
  readonly path: Path.Path;
  readonly dir: string;
  readonly source: PluginSourceScope;
  readonly stateMap: Readonly<Record<string, boolean>>;
}) {
  const entries = yield* input.fs
    .readDirectory(input.dir)
    .pipe(Effect.orElseSucceed(() => [] as Array<string>));
  const records: Array<PluginRecord> = [];

  for (const entryName of entries.toSorted()) {
    const entryPath = input.path.join(input.dir, entryName);
    const info = yield* input.fs.stat(entryPath).pipe(Effect.orElseSucceed(() => null));
    if (!info) continue;

    let manifestPath: string | null = null;
    if (info.type === "Directory") {
      for (const candidateName of MANIFEST_FILENAMES) {
        const candidatePath = input.path.join(entryPath, candidateName);
        const candidateStat = yield* input.fs
          .stat(candidatePath)
          .pipe(Effect.orElseSucceed(() => null));
        if (candidateStat && candidateStat.type === "File") {
          manifestPath = candidatePath;
          break;
        }
      }
    } else if (info.type === "File" && entryName.endsWith(".json")) {
      manifestPath = entryPath;
    }

    if (!manifestPath) continue;

    const fallbackId = entryName.replace(/\.json$/i, "") || "unknown-plugin";
    const content = yield* input.fs
      .readFileString(manifestPath)
      .pipe(Effect.orElseSucceed(() => null));
    if (content === null) {
      records.push({
        id: fallbackId,
        name: fallbackId,
        version: "0.0.0",
        description: null,
        author: null,
        source: input.source,
        manifestPath,
        enabled: false,
        valid: false,
        error: "Could not read plugin manifest file.",
        composerActions: [],
        sidebarEntries: [],
        commands: [],
      });
      continue;
    }

    records.push(
      parseManifestFile(content, fallbackId, input.source, manifestPath, input.stateMap),
    );
  }

  return records;
});

export const make = Effect.gen(function* () {
  const serverConfig = yield* ServerConfig.ServerConfig;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const lock = yield* Semaphore.make(1);

  const globalPluginsDir = path.join(serverConfig.baseDir, "plugins");
  const statePath = path.join(serverConfig.baseDir, STATE_FILENAME);

  const listPlugins = Effect.fn("PluginRegistryService.list")(function* (input: PluginListInput) {
    const stateMap = yield* readPluginsState(fs, statePath);
    const workspacePluginsDir = input.workspaceCwd
      ? path.join(input.workspaceCwd, ".xcode", "plugins")
      : null;

    const globalRecords = yield* scanPluginsDirectory({
      fs,
      path,
      dir: globalPluginsDir,
      source: "global",
      stateMap,
    });
    const workspaceRecords = workspacePluginsDir
      ? yield* scanPluginsDirectory({
          fs,
          path,
          dir: workspacePluginsDir,
          source: "workspace",
          stateMap,
        })
      : [];

    const mergedById = new Map<string, PluginRecord>();
    for (const record of globalRecords) {
      mergedById.set(record.id, record);
    }
    for (const record of workspaceRecords) {
      mergedById.set(record.id, record);
    }

    const plugins = Array.from(mergedById.values()).toSorted(
      (a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id),
    );

    return {
      globalPluginsDir,
      workspacePluginsDir,
      plugins,
    } satisfies PluginListResult;
  });

  return {
    list: listPlugins,
    setEnabled: Effect.fn("PluginRegistryService.setEnabled")(function* (
      input: PluginSetEnabledInput,
    ) {
      return yield* lock.withPermit(
        Effect.gen(function* () {
          const currentList = yield* listPlugins(
            input.workspaceCwd ? { workspaceCwd: input.workspaceCwd } : {},
          );
          const target = currentList.plugins.find((plugin) => plugin.id === input.id);
          if (!target) {
            return yield* new PluginError({
              operation: "setEnabled",
              detail: `Plugin \`${input.id}\` was not found.`,
            });
          }
          if (!target.valid) {
            return yield* new PluginError({
              operation: "setEnabled",
              detail: `Plugin \`${input.id}\` has an invalid manifest and cannot be enabled.`,
            });
          }

          const existingState = yield* readPluginsState(fs, statePath);
          const nextState: Record<string, boolean> = {
            ...existingState,
            [input.id]: input.enabled,
          };

          yield* fs.makeDirectory(path.dirname(statePath), { recursive: true }).pipe(
            Effect.mapError(
              (cause) =>
                new PluginError({
                  operation: "setEnabled",
                  detail: "Could not create plugin state directory.",
                  cause,
                }),
            ),
          );
          const encodedState = yield* encodeStateMapJson(nextState).pipe(
            Effect.mapError(
              (cause) =>
                new PluginError({
                  operation: "setEnabled",
                  detail: "Could not encode plugin state.",
                  cause,
                }),
            ),
          );
          yield* fs
            .writeFileString(statePath, `${encodedState}\n`)
            .pipe(
              Effect.mapError(
                (cause) =>
                  new PluginError({
                    operation: "setEnabled",
                    detail: "Could not persist plugin state.",
                    cause,
                  }),
              ),
            );

          const updatedList = yield* listPlugins(
            input.workspaceCwd ? { workspaceCwd: input.workspaceCwd } : {},
          );
          const updated = updatedList.plugins.find((plugin) => plugin.id === input.id);
          if (!updated) {
            return yield* new PluginError({
              operation: "setEnabled",
              detail: `Plugin \`${input.id}\` disappeared after state update.`,
            });
          }
          return updated;
        }),
      );
    }),
  } satisfies PluginRegistryServiceShape;
});

export const layer = Layer.effect(PluginRegistryService, make);
