import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import { DEFAULT_SERVER_SETTINGS, ProjectId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";

import * as ServerConfig from "../config.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as MemoryService from "./MemoryService.ts";

it.effect("persists markdown memories, searches by relevance, and filters by project", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const tempDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-memory-test-" });
      const configLayer = ServerConfig.layerTest(tempDir, tempDir);
      const settingsLayer = Layer.succeed(ServerSettings.ServerSettingsService, {
        getSettings: Effect.succeed(DEFAULT_SERVER_SETTINGS),
        updateSettings: () => Effect.succeed(DEFAULT_SERVER_SETTINGS),
      } as unknown as ServerSettings.ServerSettingsService["Service"]);

      const service = yield* MemoryService.make.pipe(
        Effect.provide(Layer.mergeAll(configLayer, settingsLayer, NodeCrypto.layer)),
      );

      const globalPref = yield* service.upsert({
        title: "Preferred Package Manager",
        scope: "global",
        kind: "preference",
        tags: ["pnpm", "tooling"],
        content: "Always use pnpm and Vite+ (vp) for monorepo scripts.",
      });

      const projectA = ProjectId.make("project-alpha");
      const projectB = ProjectId.make("project-beta");

      const projNote = yield* service.upsert({
        title: "Alpha Gateway Architecture",
        scope: "project",
        projectId: projectA,
        kind: "decision",
        tags: ["gateway", "cliproxy"],
        content: "Route Grok CLI and Codex traffic through local CLIProxyAPI on port 8317.",
      });

      const all = yield* service.list({});
      expect(all.length).toBe(2);

      // Search ranks title & content matches accurately.
      const hits = yield* service.search({ query: "CLIProxyAPI port 8317" });
      expect(hits.length).toBe(1);
      expect(hits[0]?.entry.id).toBe(projNote.id);
      expect(hits[0]?.snippet).toContain("CLIProxyAPI");

      // Project scoping excludes projectA note when querying projectB, while keeping global entries.
      const betaList = yield* service.list({ projectId: projectB });
      expect(betaList.map((e) => e.id)).toEqual([globalPref.id]);

      // Verify markdown file persisted cleanly on disk.
      const mdFile = path.join(path.join(tempDir, "userdata", "memory"), `${globalPref.id}.md`);
      const mdContent = yield* fs.readFileString(mdFile);
      expect(mdContent).toContain("Preferred Package Manager");
      expect(mdContent).toContain("Always use pnpm");

      // Chinese search matches continuous phrases via CJK bigrams without requiring punctuation.
      const zhNote = yield* service.upsert({
        title: "数据库迁移规范",
        scope: "global",
        kind: "runbook",
        tags: ["数据库", "迁移"],
        content: "每次数据库结构迁移时需要先备份并验证回滚脚本。",
      });
      const zhHits = yield* service.search({ query: "数据库迁移备份" });
      expect(zhHits.some((hit) => hit.entry.id === zhNote.id)).toBe(true);

      // Delete works cleanly.
      const deleted = yield* service.delete({ id: projNote.id });
      expect(deleted).toBe(true);
      expect((yield* service.list({})).length).toBe(2);
    }),
  ).pipe(Effect.provide(NodeServices.layer)),
);
