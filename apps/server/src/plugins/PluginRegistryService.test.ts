import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";

import * as ServerConfig from "../config.ts";
import * as PluginRegistryService from "./PluginRegistryService.ts";

describe("PluginRegistryService", () => {
  it.layer(NodeServices.layer)("discovery, isolation, overrides, and persistence", (it) => {
    it.effect(
      "loads valid global and workspace plugins, isolates invalid manifests, and persists enabled state",
      () =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const tempRoot = yield* fs.makeTempDirectoryScoped({ prefix: "xcode-plugins-test-" });
          const baseDir = path.join(tempRoot, "server-home");
          const workspaceDir = path.join(tempRoot, "workspace");

          const globalPluginDir = path.join(baseDir, "plugins", "shared-helper");
          const brokenPluginDir = path.join(baseDir, "plugins", "broken-plugin");
          const workspaceOverrideDir = path.join(workspaceDir, ".xcode", "plugins", "shared-helper");

          yield* fs.makeDirectory(globalPluginDir, { recursive: true });
          yield* fs.makeDirectory(brokenPluginDir, { recursive: true });
          yield* fs.makeDirectory(workspaceOverrideDir, { recursive: true });

          yield* fs.writeFileString(
            path.join(globalPluginDir, "xcode-plugin.json"),
            JSON.stringify({
              id: "shared-helper",
              name: "Shared Helper Global",
              version: "1.0.0",
              contributes: {
                composerActions: [
                  {
                    id: "insert-checklist",
                    label: "Insert Checklist",
                    promptTemplate: "Review checklist:\n- ",
                  },
                ],
              },
            }),
          );

          yield* fs.writeFileString(path.join(brokenPluginDir, "plugin.json"), "{ invalid json");

          yield* fs.writeFileString(
            path.join(workspaceOverrideDir, "xcode-plugin.json"),
            JSON.stringify({
              id: "shared-helper",
              name: "Shared Helper Workspace",
              version: "2.0.0",
              contributes: {
                sidebarEntries: [
                  {
                    id: "docs-link",
                    label: "Workspace Docs",
                    url: "https://example.com/docs",
                  },
                ],
              },
            }),
          );

          const serverConfigLayer = ServerConfig.layerTest(tempRoot, baseDir);
          const pluginLayer = PluginRegistryService.layer.pipe(Layer.provide(serverConfigLayer));

          const result = yield* Effect.gen(function* () {
            const service = yield* PluginRegistryService.PluginRegistryService;
            const initial = yield* service.list({ workspaceCwd: workspaceDir });
            const toggled = yield* service.setEnabled({
              id: "shared-helper",
              enabled: false,
              workspaceCwd: workspaceDir,
            });
            const reloaded = yield* service.list({ workspaceCwd: workspaceDir });
            return { initial, toggled, reloaded };
          }).pipe(Effect.provide(pluginLayer));

          assert.equal(result.initial.plugins.length, 2);
          const helper = result.initial.plugins.find((p) => p.id === "shared-helper");
          const broken = result.initial.plugins.find((p) => p.id === "broken-plugin");
          assert.isDefined(helper);
          assert.equal(helper?.source, "workspace");
          assert.equal(helper?.name, "Shared Helper Workspace");
          assert.equal(helper?.enabled, true);
          assert.equal(helper?.valid, true);
          assert.equal(helper?.sidebarEntries.length, 1);

          assert.isDefined(broken);
          assert.equal(broken?.valid, false);
          assert.equal(broken?.enabled, false);
          assert.isNotNull(broken?.error);

          assert.equal(result.toggled.enabled, false);
          const helperAfter = result.reloaded.plugins.find((p) => p.id === "shared-helper");
          assert.equal(helperAfter?.enabled, false);
        }),
    );
  });
});
