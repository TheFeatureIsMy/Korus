import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import {
  DEFAULT_SERVER_SETTINGS,
  McpServerName,
  type ServerSettings,
  type CentralSkillName,
} from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";

import * as ServerConfig from "../config.ts";
import * as ServerSettingsService from "../serverSettings.ts";
import * as ToolConfigSyncService from "./ToolConfigSyncService.ts";

it.effect("previews and syncs centralized MCPs & Skills while preserving user-owned configs", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const root = yield* fs.makeTempDirectoryScoped({ prefix: "t3-tool-sync-test-" });
      const home = path.join(root, "home");
      const stateDir = path.join(root, "state");
      yield* fs.makeDirectory(home, { recursive: true });
      yield* fs.makeDirectory(stateDir, { recursive: true });

      const claudeCfgPath = path.join(home, ".claude.json");
      const codexDir = path.join(home, ".codex");
      yield* fs.makeDirectory(codexDir, { recursive: true });
      const codexCfgPath = path.join(codexDir, "config.toml");

      // Pre-populate user-owned servers in both Claude JSON and Codex TOML
      yield* fs.writeFileString(
        claudeCfgPath,
        JSON.stringify(
          {
            mcpServers: {
              "user-custom": { command: "npx", args: ["-y", "custom-mcp"] },
            },
            theme: "dark",
          },
          null,
          2,
        ),
      );
      yield* fs.writeFileString(
        codexCfgPath,
        'model = "gpt-5"\n\n[mcp_servers.user-custom]\ncommand = "npx"\nargs = ["-y", "custom-mcp"]\n',
      );

      // Simulate standalone CLIs / desktop chat app / Antigravity workspace
      const grokBinDir = path.join(home, ".grok", "bin");
      yield* fs.makeDirectory(grokBinDir, { recursive: true });
      yield* fs.writeFileString(path.join(grokBinDir, "grok"), "#!/bin/sh\n");
      yield* fs.writeFileString(
        path.join(home, ".grok", "version.json"),
        '{"version":"1.0.104"}\n',
      );
      yield* fs.makeDirectory(path.join(home, ".gemini", "antigravity"), { recursive: true });
      const userGeminiContentsDir = path.join(home, "Applications", "Gemini.app", "Contents");
      yield* fs.makeDirectory(userGeminiContentsDir, { recursive: true });
      yield* fs.writeFileString(
        path.join(userGeminiContentsDir, "Info.plist"),
        "<plist><dict><key>CFBundleShortVersionString</key><string>1.150.3</string></dict></plist>",
      );

      let currentSettings: ServerSettings = {
        ...DEFAULT_SERVER_SETTINGS,
        mcpServers: {
          [McpServerName.make("shared-docs")]: {
            enabled: true,
            transport: {
              type: "http",
              url: "http://127.0.0.1:4444/mcp",
              headers: [],
            },
          },
          // Collides with user-owned server — must never overwrite user's entry!
          [McpServerName.make("user-custom")]: {
            enabled: true,
            transport: {
              type: "stdio",
              command: "other-cmd",
              args: [],
              env: [],
            },
          },
        },
      };

      const settingsLayer = Layer.succeed(ServerSettingsService.ServerSettingsService, {
        getSettings: Effect.sync(() => currentSettings),
        updateSettings: () => Effect.sync(() => currentSettings),
      } as unknown as ServerSettingsService.ServerSettingsService["Service"]);

      const hostLayer = Layer.mergeAll(
        Layer.succeed(HostProcess.HomeDirectory, home),
        Layer.succeed(HostProcess.Environment, {}),
        Layer.succeed(HostProcess.Platform, "darwin"),
        ServerConfig.layerTest(root, stateDir),
        settingsLayer,
      );

      const syncService = yield* ToolConfigSyncService.make.pipe(Effect.provide(hostLayer));

      yield* syncService.upsertCentralSkill({
        name: "release-checklist" as CentralSkillName,
        content: "---\ndescription: Release workflow check\n---\n# Checklist\n1. Run tests\n",
      });

      const preview = yield* syncService.preview;
      const discovered = preview.localDiscoveredTools ?? [];
      expect(discovered.some((t) => t.id === "gemini-desktop-app" && t.acpCapable === false)).toBe(
        true,
      );
      expect(discovered.find((t) => t.id === "grok-cli")?.version).toBe("1.0.104");
      expect(discovered.some((t) => t.id === "antigravity-ide")).toBe(true);
      const claudePreview = preview.targets.find((t) => t.targetId === "claude")!;
      expect(claudePreview.mcpDiffs.find((d) => d.name === "shared-docs")?.status).toBe("add");
      expect(claudePreview.mcpDiffs.find((d) => d.name === "user-custom")?.status).toBe(
        "conflict_user_owned",
      );
      expect(claudePreview.userPreservedMcpCount).toBe(1);
      expect(claudePreview.skillDiffs.find((d) => d.name === "release-checklist")?.status).toBe(
        "add",
      );

      const applied = yield* syncService.apply({
        targetIds: ["claude", "codex", "qoder"],
        syncMcp: true,
        syncSkills: true,
      });

      const claudeRes = applied.results.find((r) => r.targetId === "claude")!;
      expect(claudeRes.error).toBeNull();
      expect(claudeRes.syncedMcpNames).toEqual(["shared-docs"]);
      expect(claudeRes.skippedConflicts).toEqual(["mcp:user-custom"]);
      expect(claudeRes.syncedSkillNames).toEqual(["release-checklist"]);
      expect(claudeRes.backupPath).toBe(`${claudeCfgPath}.t3-bak`);

      // User setting ("theme": "dark") and user server ("command": "npx") are preserved
      const claudeWritten = JSON.parse(yield* fs.readFileString(claudeCfgPath)) as Record<
        string,
        unknown
      >;
      expect(claudeWritten.theme).toBe("dark");
      const claudeServers = claudeWritten.mcpServers as Record<string, Record<string, unknown>>;
      expect(claudeServers["user-custom"]?.command).toBe("npx");
      expect(claudeServers["shared-docs"]?.url).toBe("http://127.0.0.1:4444/mcp");

      // Codex TOML updated cleanly
      const codexWritten = yield* fs.readFileString(codexCfgPath);
      expect(codexWritten).toContain('model = "gpt-5"');
      expect(codexWritten).toContain("[mcp_servers.shared-docs]");

      // Qoder JSON & Skill directory created cleanly
      const qoderWritten = yield* fs.readFileString(path.join(home, ".qoder", "mcp.json"));
      expect(qoderWritten).toContain("shared-docs");
      expect(
        yield* fs.exists(path.join(home, ".qoder", "skills", "release-checklist", "SKILL.md")),
      ).toBe(true);
    }),
  ).pipe(Effect.provide(NodeServices.layer)),
);
