import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import { DEFAULT_SERVER_SETTINGS } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import { HttpClient, HttpClientResponse } from "effect/http";

import * as ServerConfig from "../config.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as GatewaySidecarService from "./GatewaySidecarService.ts";

const decodeStateApiKey = Schema.decodeEffect(
  Schema.fromJsonString(Schema.Struct({ apiKey: Schema.String })),
);

it.effect("initializes gateway state, presets, and handles missing binary cleanly", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const tempDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-gateway-test-" });

      const configLayer = ServerConfig.layerTest(tempDir, tempDir);

      const settingsLayer = Layer.succeed(ServerSettings.ServerSettingsService, {
        getSettings: Effect.succeed(DEFAULT_SERVER_SETTINGS),
        updateSettings: () => Effect.succeed(DEFAULT_SERVER_SETTINGS),
      } as unknown as ServerSettings.ServerSettingsService["Service"]);

      const httpLayer = Layer.succeed(
        HttpClient.HttpClient,
        HttpClient.make((request) =>
          Effect.succeed(HttpClientResponse.fromWeb(request, new Response("{}", { status: 200 }))),
        ),
      );

      const service = yield* GatewaySidecarService.make.pipe(
        Effect.provide(Layer.mergeAll(configLayer, settingsLayer, httpLayer, NodeCrypto.layer)),
      );

      // Update with disabled state and non-existent binary path so test never spawns external processes.
      const updated = yield* service.updateConfig({
        enabled: false,
        port: 18317,
        routingStrategy: "fill-first",
        binaryPath: path.join(tempDir, "non-existent-cliproxy"),
      });

      expect(updated.enabled).toBe(false);
      expect(updated.state).toBe("stopped");
      expect(updated.port).toBe(18317);
      expect(updated.routingStrategy).toBe("fill-first");
      expect(updated.apiKey.startsWith("sk-agentos-")).toBe(true);
      expect(updated.managementKey.startsWith("mgmt-")).toBe(true);
      expect(updated.openaiBaseUrl).toBe("http://127.0.0.1:18317/v1");
      expect(updated.anthropicBaseUrl).toBe("http://127.0.0.1:18317");
      expect(updated.presets.map((preset) => preset.id)).toEqual(["claude", "codex", "qoder"]);

      // Enabling with a missing binary surfaces missing_binary cleanly without throwing.
      const missingStatus = yield* service.updateConfig({ enabled: true });
      expect(missingStatus.state).toBe("missing_binary");
      expect(missingStatus.binaryPath).toBeNull();
      expect(missingStatus.lastError).toContain("not found");

      // Verify state.json persisted on disk.
      const rawState = yield* fs.readFileString(
        path.join(path.dirname(updated.configPath), "state.json"),
      );
      const parsed = yield* decodeStateApiKey(rawState);
      expect(parsed.apiKey).toBe(updated.apiKey);
    }),
  ).pipe(Effect.provide(NodeServices.layer)),
);
