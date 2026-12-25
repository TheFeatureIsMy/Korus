import { assert, describe, it } from "@effect/vitest";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as RelayClient from "@t3tools/shared/relayClient";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Stream from "effect/Stream";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import * as ServerConfig from "../config.ts";
import * as QuickTunnelService from "./QuickTunnelService.ts";
import {
  extractCloudflareQuickTunnelUrl,
  parseTailscaleFunnelPublicUrl,
  tailscaleFunnelAlreadyActive,
} from "./QuickTunnelService.ts";

describe("QuickTunnelService", () => {
  it("extracts trycloudflare.com URLs from cloudflared logs", () => {
    const sample = `
2026-12-13T12:00:00Z INF +--------------------------------------------------------------------------------------------+
2026-12-13T12:00:00Z INF |  Your quick Tunnel has been created! Visit it at (it may take some time to be reachable):  |
2026-12-13T12:00:00Z INF |  https://gentle-breeze-1234.trycloudflare.com                                              |
`;
    assert.equal(
      extractCloudflareQuickTunnelUrl(sample),
      "https://gentle-breeze-1234.trycloudflare.com",
    );
    assert.equal(extractCloudflareQuickTunnelUrl("Connecting to edge..."), null);
  });

  it("extracts HTTPS hostname from tailscale status JSON", () => {
    const json = JSON.stringify({
      Self: {
        DNSName: "macbook-pro.tail12345.ts.net.",
      },
    });
    assert.equal(parseTailscaleFunnelPublicUrl(json), "https://macbook-pro.tail12345.ts.net");
    assert.equal(parseTailscaleFunnelPublicUrl("{bad-json"), null);
    assert.equal(parseTailscaleFunnelPublicUrl(JSON.stringify({ Self: {} })), null);
  });

  it.effect(
    "reports autoInstallSupported when managed cloudflared is missing and installs on start",
    () =>
      Effect.gen(function* () {
        let installCalls = 0;
        const spawnedCommands: Array<string> = [];
        const relayClientLayer = Layer.succeed(RelayClient.RelayClient, {
          resolve: Effect.succeed({
            status: "missing" as const,
            version: RelayClient.CLOUDFLARED_VERSION,
          }),
          install: Effect.die("install should not be called directly"),
          installWithProgress: (report) =>
            Effect.gen(function* () {
              installCalls += 1;
              yield* report({ type: "progress", stage: "downloading" });
              yield* report({ type: "progress", stage: "verifying" });
              return {
                status: "available" as const,
                executablePath: "/managed/cloudflared",
                source: "managed" as const,
                version: RelayClient.CLOUDFLARED_VERSION,
              };
            }),
          pruneManagedVersions: Effect.void,
        });

        const spawnerLayer = Layer.succeed(
          ChildProcessSpawner.ChildProcessSpawner,
          ChildProcessSpawner.make((command) => {
            spawnedCommands.push(String(command._tag === "StandardCommand" ? command.command : ""));
            return Effect.succeed(
              ChildProcessSpawner.makeHandle({
                pid: ChildProcessSpawner.ProcessId(1234),
                exitCode: Effect.succeed(ChildProcessSpawner.ExitCode(0)),
                exitStatus: Effect.succeed({
                  _tag: "Exited",
                  code: ChildProcessSpawner.ExitCode(0),
                }),
                isRunning: Effect.succeed(false),
                kill: () => Effect.void,
                unref: Effect.succeed(Effect.void),
                stdin: {} as never,
                stdout: Stream.empty,
                stderr: Stream.make(
                  new TextEncoder().encode("https://auto-installed.trycloudflare.com\n"),
                ),
                all: Stream.empty,
                getInputFd: () => ({}) as never,
                getOutputFd: () => Stream.empty,
              }),
            );
          }),
        );

        const fsLayer = Layer.succeed(FileSystem.FileSystem, {
          stat: () => Effect.fail({ _tag: "SystemError" } as never),
        } as unknown as FileSystem.FileSystem);

        const deps = Layer.mergeAll(
          Layer.succeed(ServerConfig.ServerConfig, {
            port: 3773,
          } as unknown as ServerConfig.ServerConfig["Service"]),
          fsLayer,
          Path.layer,
          Layer.succeed(HostProcess.Platform, "darwin"),
          Layer.succeed(HostProcess.Environment, {}),
          spawnerLayer,
          relayClientLayer,
        );

        const status = yield* QuickTunnelService.QuickTunnelService.pipe(
          Effect.flatMap((svc) =>
            Effect.gen(function* () {
              const initial = yield* svc.getStatus;
              const cfInitial = initial.providers.find((p) => p.provider === "cloudflared");
              assert.equal(cfInitial?.installed, false);
              assert.equal(cfInitial?.autoInstallSupported, true);

              const started = yield* svc.start({ provider: "cloudflared" });
              yield* svc.stop;
              return started;
            }),
          ),
          Effect.provide(QuickTunnelService.layer.pipe(Layer.provide(deps))),
        );

        assert.equal(installCalls, 1);
        assert.include(spawnedCommands, "/managed/cloudflared");
        assert.equal(status.state, "running");
        assert.equal(status.publicUrl, "https://auto-installed.trycloudflare.com");
        assert.equal(status.installStage, null);
      }),
  );

  it("detects when tailscale funnel is already active so stop leaves it intact", () => {
    assert.isTrue(
      tailscaleFunnelAlreadyActive(
        "https://mac.tailnet.ts.net (Funnel on)\n|-- / proxy http://127.0.0.1:3773",
      ),
    );
    assert.isFalse(tailscaleFunnelAlreadyActive("No serve config"));
  });
});
