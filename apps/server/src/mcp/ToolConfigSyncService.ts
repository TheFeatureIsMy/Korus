import {
  type CentralSkill,
  type CentralSkillDeleteInput,
  type CentralSkillName,
  type CentralSkillUpsertInput,
  type LocalDiscoveredAiTool,
  type McpServerConfig,
  ProviderDriverKind,
  type ToolSyncApplyInput,
  type ToolSyncApplyItemResult,
  type ToolSyncApplyResult,
  ToolSyncError,
  type ToolSyncMcpDiff,
  type ToolSyncPreviewResult,
  type ToolSyncSkillDiff,
  type ToolSyncTargetId,
  type ToolSyncTargetPreview,
} from "@t3tools/contracts";
import { writeFileStringAtomically } from "@t3tools/shared/atomicWrite";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import { parse as parseJsonc } from "jsonc-parser";
import { parse as parseToml, stringify as stringifyToml } from "smol-toml";

import { ServerConfig } from "../config.ts";
import * as ServerSettings from "../serverSettings.ts";

interface ToolSyncTargetDescriptor {
  readonly targetId: ToolSyncTargetId;
  readonly agent: string;
  readonly driver: ProviderDriverKind;
  readonly format: "json" | "toml";
  readonly configPath: string;
  readonly skillsDir: string;
}

interface TargetSyncManifest {
  readonly managedMcpNames: ReadonlyArray<string>;
  readonly managedSkillNames: ReadonlyArray<string>;
}

interface SyncManifestFile {
  readonly targets: Partial<Record<ToolSyncTargetId, TargetSyncManifest>>;
}

const SyncManifestSchema = Schema.Struct({
  targets: Schema.Record(
    Schema.String,
    Schema.Struct({
      managedMcpNames: Schema.Array(Schema.String),
      managedSkillNames: Schema.Array(Schema.String),
    }),
  ),
});

const decodeSyncManifest = Schema.decodeUnknownOption(Schema.fromJsonString(SyncManifestSchema));
const decodeGrokVersionJson = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Struct({ version: Schema.String })),
);

const UnknownJsonString = Schema.fromJsonString(Schema.Unknown);
const encodeUnknownJson = Schema.encodeEffect(UnknownJsonString);

function encodePrettyJson(value: unknown): Effect.Effect<string, ToolSyncError> {
  return encodeUnknownJson(value).pipe(
    Effect.map((encoded) => `${encoded}\n`),
    Effect.mapError(
      (cause) =>
        new ToolSyncError({
          detail: "Failed to serialize tool configuration JSON.",
          cause,
        }),
    ),
  );
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function stableJson(value: unknown): string {
  return JSON.stringify(value);
}

function extractSkillDescription(markdown: string): string {
  const match = markdown.match(/^---\s*\n([\s\S]*?)\n---/);
  if (!match?.[1]) return "";
  const descLine = match[1]
    .split(/\r?\n/)
    .find((line) => line.trim().toLowerCase().startsWith("description:"));
  if (!descLine) return "";
  return descLine
    .slice(descLine.indexOf(":") + 1)
    .trim()
    .replace(/^['"]|['"]$/g, "");
}

function serializeMcpEntry(
  config: McpServerConfig,
  format: "json" | "toml",
): Record<string, unknown> {
  if (config.transport.type === "stdio") {
    const env = Object.fromEntries(config.transport.env.map((v) => [v.name, v.value]));
    return {
      command: config.transport.command,
      ...(config.transport.args.length > 0 ? { args: [...config.transport.args] } : {}),
      ...(Object.keys(env).length > 0 ? { env } : {}),
      ...(format === "toml" ? { enabled: true } : {}),
    };
  }
  const headers = Object.fromEntries(config.transport.headers.map((v) => [v.name, v.value]));
  if (format === "toml") {
    return {
      url: config.transport.url,
      ...(Object.keys(headers).length > 0 ? { http_headers: headers } : {}),
      enabled: true,
    };
  }
  return {
    type: "http",
    url: config.transport.url,
    ...(Object.keys(headers).length > 0 ? { headers } : {}),
  };
}

export interface ToolConfigSyncServiceShape {
  readonly preview: Effect.Effect<ToolSyncPreviewResult, ToolSyncError>;
  readonly apply: (input: ToolSyncApplyInput) => Effect.Effect<ToolSyncApplyResult, ToolSyncError>;
  readonly listCentralSkills: Effect.Effect<ReadonlyArray<CentralSkill>, ToolSyncError>;
  readonly upsertCentralSkill: (
    input: CentralSkillUpsertInput,
  ) => Effect.Effect<CentralSkill, ToolSyncError>;
  readonly deleteCentralSkill: (
    input: CentralSkillDeleteInput,
  ) => Effect.Effect<boolean, ToolSyncError>;
}

const unconfiguredToolSyncError = () =>
  new ToolSyncError({ detail: "ToolConfigSyncService is not configured in this test runtime." });

export class ToolConfigSyncService extends Context.Reference<ToolConfigSyncServiceShape>(
  "t3/mcp/ToolConfigSyncService",
  {
    defaultValue: () => ({
      preview: Effect.fail(unconfiguredToolSyncError()),
      apply: () => Effect.fail(unconfiguredToolSyncError()),
      listCentralSkills: Effect.fail(unconfiguredToolSyncError()),
      upsertCentralSkill: () => Effect.fail(unconfiguredToolSyncError()),
      deleteCentralSkill: () => Effect.fail(unconfiguredToolSyncError()),
    }),
  },
) {}

export const make = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const config = yield* ServerConfig;
  const settingsService = yield* ServerSettings.ServerSettingsService;
  const home = yield* HostProcess.HomeDirectory;
  const env = yield* HostProcess.Environment;

  const provideFs = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    effect.pipe(
      Effect.provideService(FileSystem.FileSystem, fs),
      Effect.provideService(Path.Path, path),
    );

  const skillsRootDir = path.join(config.stateDir, "skills");
  const manifestPath = path.join(config.stateDir, "tool-sync-manifest.json");

  const resolveTargets = (): ReadonlyArray<ToolSyncTargetDescriptor> => {
    const dir = (variable: string, fallback: string) => {
      const value = env[variable]?.trim();
      return value && value.length > 0 ? value : path.join(home, fallback);
    };
    const claudeDir = dir("CLAUDE_CONFIG_DIR", ".claude");
    const codexDir = dir("CODEX_HOME", ".codex");
    const cursorDir = dir("CURSOR_CONFIG_DIR", ".cursor");
    const qoderDir = dir("QODER_CONFIG_DIR", ".qoder");
    const kiroDir = path.join(home, ".kiro");
    const antigravityDir = path.join(home, ".gemini", "antigravity");

    return [
      {
        targetId: "claude",
        agent: "Claude",
        driver: ProviderDriverKind.make("claudeAgent"),
        format: "json",
        configPath: env.CLAUDE_CONFIG_DIR?.trim()
          ? path.join(claudeDir, ".claude.json")
          : path.join(home, ".claude.json"),
        skillsDir: path.join(claudeDir, "skills"),
      },
      {
        targetId: "codex",
        agent: "Codex",
        driver: ProviderDriverKind.make("codex"),
        format: "toml",
        configPath: path.join(codexDir, "config.toml"),
        skillsDir: path.join(codexDir, "skills"),
      },
      {
        targetId: "qoder",
        agent: "Qoder",
        driver: ProviderDriverKind.make("qoder"),
        format: "json",
        configPath: path.join(qoderDir, "mcp.json"),
        skillsDir: path.join(qoderDir, "skills"),
      },
      {
        targetId: "cursor",
        agent: "Cursor / Grok Build",
        driver: ProviderDriverKind.make("cursor"),
        format: "json",
        configPath: path.join(cursorDir, "mcp.json"),
        skillsDir: path.join(cursorDir, "skills"),
      },
      {
        targetId: "kiro",
        agent: "Kiro",
        driver: ProviderDriverKind.make("kiro"),
        format: "json",
        configPath: path.join(kiroDir, "settings", "mcp.json"),
        skillsDir: path.join(kiroDir, "skills"),
      },
      {
        targetId: "antigravity",
        agent: "Antigravity",
        driver: ProviderDriverKind.make("antigravity"),
        format: "json",
        configPath: path.join(antigravityDir, "mcp_config.json"),
        skillsDir: path.join(antigravityDir, "skills"),
      },
    ];
  };

  const readManifest = Effect.fn("ToolConfigSyncService.readManifest")(function* () {
    const raw = yield* fs.readFileString(manifestPath).pipe(Effect.option);
    if (Option.isNone(raw)) return { targets: {} } satisfies SyncManifestFile;
    const decoded = decodeSyncManifest(raw.value);
    if (Option.isNone(decoded)) return { targets: {} } satisfies SyncManifestFile;
    return decoded.value as SyncManifestFile;
  });

  const writeManifest = Effect.fn("writeManifest")(function* (manifest: SyncManifestFile) {
    const contents = yield* encodePrettyJson(manifest);
    yield* provideFs(
      Effect.gen(function* () {
        yield* fs.makeDirectory(path.dirname(manifestPath), { recursive: true });
        yield* writeFileStringAtomically({
          filePath: manifestPath,
          contents,
        });
      }),
    ).pipe(
      Effect.mapError(
        (cause) =>
          new ToolSyncError({
            detail: "Failed to persist tool sync manifest.",
            cause,
          }),
      ),
    );
  });

  const listCentralSkills: ToolConfigSyncServiceShape["listCentralSkills"] = Effect.gen(
    function* () {
      const exists = yield* fs.exists(skillsRootDir).pipe(Effect.orElseSucceed(() => false));
      if (!exists) return [];
      const entries = yield* fs
        .readDirectory(skillsRootDir)
        .pipe(
          Effect.mapError(
            (cause) =>
              new ToolSyncError({ detail: "Failed to read central skills directory.", cause }),
          ),
        );
      const skills: Array<CentralSkill> = [];
      for (const entry of entries) {
        if (entry.startsWith(".")) continue;
        const skillFile = path.join(skillsRootDir, entry, "SKILL.md");
        const statOpt = yield* fs.stat(skillFile).pipe(Effect.option);
        if (Option.isNone(statOpt) || statOpt.value.type !== "File") continue;
        const content = yield* fs
          .readFileString(skillFile)
          .pipe(
            Effect.mapError(
              (cause) => new ToolSyncError({ detail: `Failed to read skill ${entry}.`, cause }),
            ),
          );
        const nowFallback = yield* DateTime.now;
        const updatedAt = Option.match(statOpt.value.mtime, {
          onNone: () => DateTime.formatIso(nowFallback),
          onSome: (date) => date.toISOString(),
        });
        skills.push({
          name: entry as CentralSkillName,
          description: extractSkillDescription(content),
          content,
          filePath: skillFile,
          updatedAt,
        });
      }
      skills.sort((a, b) => a.name.localeCompare(b.name));
      return skills;
    },
  ).pipe(Effect.withSpan("ToolConfigSyncService.listCentralSkills"));

  const upsertCentralSkill: ToolConfigSyncServiceShape["upsertCentralSkill"] = Effect.fn(
    "ToolConfigSyncService.upsertCentralSkill",
  )(function* (input) {
    const dir = path.join(skillsRootDir, input.name);
    const skillFile = path.join(dir, "SKILL.md");
    yield* provideFs(
      Effect.gen(function* () {
        yield* fs.makeDirectory(dir, { recursive: true });
        yield* writeFileStringAtomically({
          filePath: skillFile,
          contents: input.content,
        });
      }),
    ).pipe(
      Effect.mapError(
        (cause) => new ToolSyncError({ detail: `Failed to save skill '${input.name}'.`, cause }),
      ),
    );
    const now = DateTime.formatIso(yield* DateTime.now);
    return {
      name: input.name,
      description: extractSkillDescription(input.content),
      content: input.content,
      filePath: skillFile,
      updatedAt: now,
    } satisfies CentralSkill;
  });

  const deleteCentralSkill: ToolConfigSyncServiceShape["deleteCentralSkill"] = Effect.fn(
    "ToolConfigSyncService.deleteCentralSkill",
  )(function* (input) {
    const dir = path.join(skillsRootDir, input.name);
    const exists = yield* fs.exists(dir).pipe(Effect.orElseSucceed(() => false));
    if (!exists) return false;
    yield* fs
      .remove(dir, { recursive: true })
      .pipe(
        Effect.mapError(
          (cause) =>
            new ToolSyncError({ detail: `Failed to delete skill '${input.name}'.`, cause }),
        ),
      );
    return true;
  });

  const readTargetConfig = Effect.fn("ToolConfigSyncService.readTargetConfig")(function* (
    target: ToolSyncTargetDescriptor,
  ) {
    const rawOpt = yield* fs.readFileString(target.configPath).pipe(Effect.option);
    if (Option.isNone(rawOpt)) {
      return { exists: false, root: {} as Record<string, unknown>, raw: "" };
    }
    const parsed = yield* Effect.try({
      try: () => (target.format === "toml" ? parseToml(rawOpt.value) : parseJsonc(rawOpt.value)),
      catch: (cause) =>
        new ToolSyncError({
          detail: `Failed to parse ${target.agent} config at ${target.configPath}.`,
          cause,
        }),
    });
    return {
      exists: true,
      root: isRecord(parsed) ? { ...parsed } : {},
      raw: rawOpt.value,
    };
  });

  const extractTargetServers = (
    root: Record<string, unknown>,
    format: "json" | "toml",
  ): Record<string, unknown> => {
    const key = format === "toml" ? "mcp_servers" : "mcpServers";
    const section = root[key];
    return isRecord(section) ? { ...section } : {};
  };

  const inspectTarget = Effect.fn("ToolConfigSyncService.inspectTarget")(function* (
    target: ToolSyncTargetDescriptor,
    centralServers: Readonly<Record<string, McpServerConfig>>,
    centralSkills: ReadonlyArray<CentralSkill>,
    manifest: TargetSyncManifest | undefined,
  ) {
    const { exists: configExists, root } = yield* readTargetConfig(target);
    const existingServers = extractTargetServers(root, target.format);
    const managedMcpSet = new Set(manifest?.managedMcpNames ?? []);
    const managedSkillSet = new Set(manifest?.managedSkillNames ?? []);

    const activeCentralEntries = Object.entries(centralServers).filter(([, cfg]) => cfg.enabled);
    const activeMcpNames = new Set(activeCentralEntries.map(([name]) => name));
    const mcpDiffs: Array<ToolSyncMcpDiff> = [];

    for (const [name, cfg] of activeCentralEntries) {
      const desired = serializeMcpEntry(cfg, target.format);
      const current = existingServers[name];
      if (current === undefined) {
        mcpDiffs.push({ name, status: "add", transportType: cfg.transport.type });
      } else if (managedMcpSet.has(name)) {
        mcpDiffs.push({
          name,
          status: stableJson(current) === stableJson(desired) ? "unchanged" : "update",
          transportType: cfg.transport.type,
        });
      } else {
        mcpDiffs.push({
          name,
          status: "conflict_user_owned",
          transportType: cfg.transport.type,
        });
      }
    }

    for (const prevName of managedMcpSet) {
      if (!activeMcpNames.has(prevName) && existingServers[prevName] !== undefined) {
        mcpDiffs.push({ name: prevName, status: "remove", transportType: "stdio" });
      }
    }

    const userPreservedMcpCount = Object.keys(existingServers).filter(
      (name) => !managedMcpSet.has(name),
    ).length;

    const existingSkillEntries = yield* fs
      .readDirectory(target.skillsDir)
      .pipe(Effect.orElseSucceed(() => [] as ReadonlyArray<string>));
    const existingSkillSet = new Set(
      existingSkillEntries.filter((entry) => !entry.startsWith(".")),
    );
    const activeSkillNames = new Set(centralSkills.map((skill) => skill.name));
    const skillDiffs: Array<ToolSyncSkillDiff> = [];

    for (const skill of centralSkills) {
      const skillFile = path.join(target.skillsDir, skill.name, "SKILL.md");
      const existingContent = yield* fs.readFileString(skillFile).pipe(Effect.option);
      if (Option.isNone(existingContent)) {
        skillDiffs.push({ name: skill.name, status: "add" });
      } else if (managedSkillSet.has(skill.name)) {
        skillDiffs.push({
          name: skill.name,
          status: existingContent.value === skill.content ? "unchanged" : "update",
        });
      } else {
        skillDiffs.push({ name: skill.name, status: "conflict_user_owned" });
      }
    }

    for (const prevSkill of managedSkillSet) {
      if (!activeSkillNames.has(prevSkill as CentralSkillName) && existingSkillSet.has(prevSkill)) {
        skillDiffs.push({ name: prevSkill, status: "remove" });
      }
    }

    const userPreservedSkillCount = [...existingSkillSet].filter(
      (name) => !managedSkillSet.has(name),
    ).length;

    return {
      targetId: target.targetId,
      agent: target.agent,
      driver: target.driver,
      configPath: target.configPath,
      configExists,
      skillsDir: target.skillsDir,
      mcpDiffs,
      skillDiffs,
      userPreservedMcpCount,
      userPreservedSkillCount,
    } satisfies ToolSyncTargetPreview;
  });

  const platform = yield* HostProcess.Platform;

  const discoverLocalAiTools = Effect.fn("ToolConfigSyncService.discoverLocalAiTools")(
    function* (): Effect.fn.Return<ReadonlyArray<LocalDiscoveredAiTool>> {
      const discovered: Array<LocalDiscoveredAiTool> = [];

      if (platform === "darwin") {
        const geminiAppPaths = [
          "/Applications/Gemini.app",
          path.join(home, "Applications", "Gemini.app"),
        ];
        for (const appPath of geminiAppPaths) {
          const plistPath = path.join(appPath, "Contents", "Info.plist");
          const plistRaw = yield* fs.readFileString(plistPath).pipe(Effect.option);
          if (Option.isSome(plistRaw)) {
            const versionMatch = plistRaw.value.match(
              /<key>CFBundleShortVersionString<\/key>\s*<string>([^<]+)<\/string>/u,
            );
            discovered.push({
              id: "gemini-desktop-app",
              name: "Gemini (macOS App)",
              kind: "desktop_chat_app",
              path: appPath,
              version: versionMatch?.[1]?.trim() ?? null,
              acpCapable: false,
              detail:
                "Google Gemini desktop chat app detected (consumer chat wrapper without ACP/CLI interface; install @google/gemini-cli via ACP Registry or use Local API Gateway to run Gemini agents).",
            });
            break;
          }
        }
      }

      const grokBinPath = path.join(home, ".grok", "bin", "grok");
      if (yield* fs.exists(grokBinPath).pipe(Effect.orElseSucceed(() => false))) {
        const versionRaw = yield* fs
          .readFileString(path.join(home, ".grok", "version.json"))
          .pipe(Effect.option);
        const grokVersion = Option.isSome(versionRaw)
          ? Option.getOrNull(Option.map(decodeGrokVersionJson(versionRaw.value), (v) => v.version))
          : null;
        discovered.push({
          id: "grok-cli",
          name: "Grok CLI",
          kind: "standalone_cli",
          path: grokBinPath,
          version: grokVersion,
          acpCapable: false,
          detail:
            "Standalone xAI Grok CLI binary detected (~/.grok/bin/grok). Managed agent sessions use Cursor SDK Grok Build or Local API Gateway.",
        });
      }

      const antigravityDir = path.join(home, ".gemini", "antigravity");
      if (yield* fs.exists(antigravityDir).pipe(Effect.orElseSucceed(() => false))) {
        discovered.push({
          id: "antigravity-ide",
          name: "Antigravity IDE",
          kind: "ide_workspace",
          path: antigravityDir,
          version: null,
          acpCapable: false,
          detail:
            "Antigravity workspace detected (~/.gemini/antigravity). Click Set up on Antigravity to install or link the agy ACP runtime.",
        });
      }

      return discovered;
    },
  );

  const preview: ToolConfigSyncServiceShape["preview"] = Effect.gen(function* () {
    const settings = yield* settingsService.getSettings.pipe(
      Effect.mapError((cause) => new ToolSyncError({ detail: "Failed to read settings.", cause })),
    );
    const centralSkills = yield* listCentralSkills;
    const manifest = yield* readManifest();
    const targets = resolveTargets();

    const targetPreviews: Array<ToolSyncTargetPreview> = [];
    for (const target of targets) {
      targetPreviews.push(
        yield* inspectTarget(
          target,
          settings.mcpServers,
          centralSkills,
          manifest.targets[target.targetId],
        ),
      );
    }

    const localDiscoveredTools = yield* discoverLocalAiTools();
    const centralMcpCount = Object.values(settings.mcpServers).filter((s) => s.enabled).length;
    return {
      centralMcpCount,
      centralSkillCount: centralSkills.length,
      skillsRootDir,
      targets: targetPreviews,
      localDiscoveredTools,
    } satisfies ToolSyncPreviewResult;
  }).pipe(Effect.withSpan("ToolConfigSyncService.preview"));

  const apply: ToolConfigSyncServiceShape["apply"] = Effect.fn("ToolConfigSyncService.apply")(
    function* (input) {
      const settings = yield* settingsService.getSettings.pipe(
        Effect.mapError(
          (cause) => new ToolSyncError({ detail: "Failed to read settings.", cause }),
        ),
      );
      const centralSkills = yield* listCentralSkills;
      const manifest = yield* readManifest();
      const nextTargetsManifest: Record<string, TargetSyncManifest> = { ...manifest.targets };

      const selectedSet = input.targetIds ? new Set(input.targetIds) : null;
      const targets = resolveTargets().filter(
        (t) => selectedSet === null || selectedSet.has(t.targetId),
      );
      const activeCentralEntries = Object.entries(settings.mcpServers).filter(
        ([, cfg]) => cfg.enabled,
      );
      const activeSkillNames = new Set<string>(centralSkills.map((s) => s.name));

      const results: Array<ToolSyncApplyItemResult> = [];

      for (const target of targets) {
        const prevManifest = manifest.targets[target.targetId] ?? {
          managedMcpNames: [],
          managedSkillNames: [],
        };
        const prevManagedMcp = new Set(prevManifest.managedMcpNames);
        const prevManagedSkills = new Set(prevManifest.managedSkillNames);

        const syncedMcpNames: Array<string> = [];
        const removedMcpNames: Array<string> = [];
        const skippedConflicts: Array<string> = [];
        const syncedSkillNames: Array<string> = [];
        const removedSkillNames: Array<string> = [];
        let backupPath: string | null = null;
        let error: string | null = null;
        let createdConfigFile = false;
        const createdSkillDirs: Array<string> = [];
        const overwrittenSkills: Array<{ readonly filePath: string; readonly content: string }> = [];

        yield* Effect.gen(function* () {
          if (input.syncMcp) {
            const { exists, root, raw } = yield* readTargetConfig(target);
            const serversKey = target.format === "toml" ? "mcp_servers" : "mcpServers";
            const nextServers = extractTargetServers(root, target.format);

            for (const [name, cfg] of activeCentralEntries) {
              const existing = nextServers[name];
              if (existing !== undefined && !prevManagedMcp.has(name)) {
                skippedConflicts.push(`mcp:${name}`);
                continue;
              }
              nextServers[name] = serializeMcpEntry(cfg, target.format);
              syncedMcpNames.push(name);
            }

            const activeMcpSet = new Set(activeCentralEntries.map(([name]) => name));
            for (const oldName of prevManagedMcp) {
              if (!activeMcpSet.has(oldName) && oldName in nextServers) {
                delete nextServers[oldName];
                removedMcpNames.push(oldName);
              }
            }

            if (exists) {
              const candidateBackup = `${target.configPath}.t3-bak`;
              yield* provideFs(
                writeFileStringAtomically({ filePath: candidateBackup, contents: raw }),
              );
              backupPath = candidateBackup;
            } else {
              yield* fs.makeDirectory(path.dirname(target.configPath), { recursive: true });
              createdConfigFile = true;
            }

            const nextRoot = { ...root, [serversKey]: nextServers };
            const serialized =
              target.format === "toml"
                ? `${stringifyToml(nextRoot)}\n`
                : yield* encodePrettyJson(nextRoot);
            yield* provideFs(
              writeFileStringAtomically({
                filePath: target.configPath,
                contents: serialized,
              }),
            );
          }

          if (input.syncSkills) {
            yield* fs.makeDirectory(target.skillsDir, { recursive: true });
            for (const skill of centralSkills) {
              const skillDir = path.join(target.skillsDir, skill.name);
              const skillFile = path.join(skillDir, "SKILL.md");
              const alreadyExists = yield* fs
                .exists(skillFile)
                .pipe(Effect.orElseSucceed(() => false));
              if (alreadyExists && !prevManagedSkills.has(skill.name)) {
                skippedConflicts.push(`skill:${skill.name}`);
                continue;
              }
              if (alreadyExists) {
                const prevSkillContent = yield* fs
                  .readFileString(skillFile)
                  .pipe(Effect.option);
                if (prevSkillContent._tag === "Some") {
                  overwrittenSkills.push({ filePath: skillFile, content: prevSkillContent.value });
                }
              } else {
                const dirExists = yield* fs
                  .exists(skillDir)
                  .pipe(Effect.orElseSucceed(() => false));
                if (!dirExists) {
                  createdSkillDirs.push(skillDir);
                }
              }
              yield* fs.makeDirectory(skillDir, { recursive: true });
              yield* provideFs(
                writeFileStringAtomically({
                  filePath: skillFile,
                  contents: skill.content,
                }),
              );
              syncedSkillNames.push(skill.name);
            }

            for (const oldSkill of prevManagedSkills) {
              if (!activeSkillNames.has(oldSkill)) {
                const oldDir = path.join(target.skillsDir, oldSkill);
                const existsOld = yield* fs.exists(oldDir).pipe(Effect.orElseSucceed(() => false));
                if (existsOld) {
                  yield* fs.remove(oldDir, { recursive: true });
                  removedSkillNames.push(oldSkill);
                }
              }
            }
          }

          nextTargetsManifest[target.targetId] = {
            managedMcpNames: input.syncMcp ? syncedMcpNames : [...prevManifest.managedMcpNames],
            managedSkillNames: input.syncSkills
              ? syncedSkillNames
              : [...prevManifest.managedSkillNames],
          };
        }).pipe(
          Effect.catch((cause) =>
            Effect.gen(function* () {
              error = cause instanceof Error ? cause.message : String(cause);
              // Roll back partial MCP config and skill writes so a failed target never leaves half-synced state.
              if (backupPath !== null) {
                const rawBackup = yield* fs.readFileString(backupPath).pipe(Effect.option);
                if (rawBackup._tag === "Some") {
                  yield* provideFs(
                    writeFileStringAtomically({
                      filePath: target.configPath,
                      contents: rawBackup.value,
                    }),
                  ).pipe(Effect.ignore);
                }
              } else if (createdConfigFile) {
                yield* fs.remove(target.configPath).pipe(Effect.ignore);
              }
              for (const saved of overwrittenSkills) {
                yield* provideFs(
                  writeFileStringAtomically({
                    filePath: saved.filePath,
                    contents: saved.content,
                  }),
                ).pipe(Effect.ignore);
              }
              for (const dir of createdSkillDirs) {
                yield* fs.remove(dir, { recursive: true }).pipe(Effect.ignore);
              }
              syncedMcpNames.length = 0;
              removedMcpNames.length = 0;
              syncedSkillNames.length = 0;
              removedSkillNames.length = 0;
            }),
          ),
        );

        results.push({
          targetId: target.targetId,
          agent: target.agent,
          configPath: target.configPath,
          backupPath,
          syncedMcpNames,
          removedMcpNames,
          skippedConflicts,
          syncedSkillNames,
          removedSkillNames,
          error,
        });
      }

      yield* writeManifest({ targets: nextTargetsManifest });

      return {
        syncedAt: DateTime.formatIso(yield* DateTime.now),
        results,
      } satisfies ToolSyncApplyResult;
    },
  );

  return {
    preview,
    apply,
    listCentralSkills,
    upsertCentralSkill,
    deleteCentralSkill,
  } satisfies ToolConfigSyncServiceShape;
});

export const layer = Layer.effect(ToolConfigSyncService, make);
