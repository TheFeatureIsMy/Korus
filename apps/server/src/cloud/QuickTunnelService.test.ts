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
import {
  buildAcs3SignedRequest,
  buildAuthorizePublicKeyScript,
  maskAliyunAccessKeyId,
} from "./AliyunCloudRelay.ts";
import {
  buildSshReverseTunnelArgs,
  parseSshRelayProbeOutput,
  renderCaddyRelayBlock,
  renderNginxRelayConfig,
  validateAndNormalizeSshRelayConfig,
} from "./SshCloudRelay.ts";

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

  it.effect("fails immediately with a clear error when cloudflared is killed by SIGKILL", () =>
    Effect.gen(function* () {
      const spawnerLayer = Layer.succeed(
        ChildProcessSpawner.ChildProcessSpawner,
        ChildProcessSpawner.make(() =>
          Effect.succeed(
            ChildProcessSpawner.makeHandle({
              pid: ChildProcessSpawner.ProcessId(4321),
              exitCode: Effect.die("exitCode should not be awaited instead of exitStatus"),
              exitStatus: Effect.succeed({
                _tag: "Signaled",
                signal: "SIGKILL",
              }),
              isRunning: Effect.succeed(false),
              kill: () => Effect.void,
              unref: Effect.succeed(Effect.void),
              stdin: {} as never,
              stdout: Stream.empty,
              stderr: Stream.empty,
              all: Stream.empty,
              getInputFd: () => ({}) as never,
              getOutputFd: () => Stream.empty,
            }),
          ),
        ),
      );

      const fsLayer = Layer.succeed(FileSystem.FileSystem, {
        stat: (target: string) =>
          target === "/opt/homebrew/bin/cloudflared"
            ? Effect.succeed({ type: "File" } as FileSystem.File.Info)
            : Effect.fail({ _tag: "SystemError" } as never),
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
      );

      const result = yield* QuickTunnelService.QuickTunnelService.pipe(
        Effect.flatMap((svc) =>
          Effect.gen(function* () {
            const error = yield* svc.start({ provider: "cloudflared" }).pipe(Effect.flip);
            const status = yield* svc.getStatus;
            return { error, status };
          }),
        ),
        Effect.provide(QuickTunnelService.layer.pipe(Layer.provide(deps))),
      );

      assert.include(result.error.detail, "SIGKILL");
      assert.equal(result.status.state, "error");
      assert.include(result.status.lastError ?? "", "SIGKILL");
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

  it.effect("validates SSH cloud relay config and rejects shell injection inputs", () =>
    Effect.gen(function* () {
      const normalized = yield* validateAndNormalizeSshRelayConfig(
        {
          host: "47.98.10.20",
          user: "root",
          publicDomain: "https://group.example.com/foo",
        },
        "test",
      );
      assert.equal(normalized.host, "47.98.10.20");
      assert.equal(normalized.publicDomain, "group.example.com");
      assert.equal(normalized.remotePort, 18773);
      assert.equal(normalized.exposureScope, "group-guest-only");

      const args = buildSshReverseTunnelArgs(normalized, 13773, "/Users/demo");
      assert.include(args, "127.0.0.1:18773:127.0.0.1:13773");
      assert.include(args, "root@47.98.10.20");

      const badHost = yield* validateAndNormalizeSshRelayConfig(
        { host: "47.98.10.20; rm -rf /" },
        "test",
      ).pipe(Effect.flip);
      assert.include(badHost.detail, "Invalid SSH host");

      const badOption = yield* validateAndNormalizeSshRelayConfig(
        { host: "-oProxyCommand=evil" },
        "test",
      ).pipe(Effect.flip);
      assert.include(badOption.detail, "Invalid SSH host");
    }),
  );

  it.effect("parses Aliyun 2GB probe output and renders isolated Nginx & Caddy configs", () =>
    Effect.gen(function* () {
      const normalized = yield* validateAndNormalizeSshRelayConfig(
        {
          host: "47.98.10.20",
          user: "root",
          publicDomain: "group.quant.example.com",
          remotePort: 18773,
          exposureScope: "group-guest-only",
        },
        "test",
      );

      const nginxProbe = parseSshRelayProbeOutput({
        stdout: [
          "HOSTNAME=aliyun-quant-2g",
          "OS_PRETTY=Ubuntu 22.04.4 LTS",
          "MEM_TOTAL_MB=1980",
          "MEM_AVAIL_MB=1140",
          "IS_ROOT=1",
          "CAN_SUDO=1",
          "HAS_NGINX=1",
          "NGINX_ACTIVE=1",
          "NGINX_CONF_DIR=/etc/nginx/conf.d",
          "SSL_CERT=/etc/nginx/ssl/fullchain.pem",
          "SSL_KEY=/etc/nginx/ssl/privkey.pem",
          "HAS_CADDY=0",
          "CADDY_ACTIVE=0",
          "HAS_CLOUDFLARED=0",
          "CLOUDFLARED_ACTIVE=0",
          "PORT_IN_USE=0",
        ].join("\n"),
        config: normalized,
        webStaticReady: true,
      });

      assert.equal(nginxProbe.detectedProxy, "nginx");
      assert.equal(nginxProbe.memoryTotalMb, 1980);
      assert.equal(nginxProbe.memoryAvailableMb, 1140);
      assert.equal(nginxProbe.targetFilePath, "/etc/nginx/conf.d/t3-group-relay.conf");
      assert.equal(nginxProbe.canWriteProxyConfig, true);
      assert.include(nginxProbe.previewConfig ?? "", "proxy_buffering off;");
      assert.include(nginxProbe.previewConfig ?? "", "location ^~ /api/group-guest/");
      assert.include(nginxProbe.previewConfig ?? "", "return 404;");
      assert.include(
        nginxProbe.previewConfig ?? "",
        "ssl_certificate /etc/nginx/ssl/fullchain.pem;",
      );

      const cfProbe = parseSshRelayProbeOutput({
        stdout: [
          "HOSTNAME=aliyun-cf",
          "HAS_NGINX=0",
          "NGINX_ACTIVE=0",
          "HAS_CADDY=0",
          "CADDY_ACTIVE=0",
          "HAS_CLOUDFLARED=1",
          "CLOUDFLARED_ACTIVE=1",
          "PORT_IN_USE=0",
        ].join("\n"),
        config: normalized,
        webStaticReady: false,
      });
      assert.equal(cfProbe.detectedProxy, "cloudflared");
      assert.equal(cfProbe.recommendedStrategy, "cloudflared-guide");
      assert.include(cfProbe.previewConfig ?? "", "http://127.0.0.1:18773");

      const caddyBlock = renderCaddyRelayBlock(normalized);
      assert.include(caddyBlock, "flush_interval -1");
      assert.include(caddyBlock, "path /group-guest /group-guest/* /api/group-guest/*");

      const fullNginx = renderNginxRelayConfig({
        config: { ...normalized, exposureScope: "full" },
      });
      assert.include(fullNginx, "proxy_set_header Upgrade $http_upgrade;");
    }),
  );

  it.effect("fails immediately with clear stderr when ssh-relay exits during startup", () =>
    Effect.gen(function* () {
      const spawnerLayer = Layer.succeed(
        ChildProcessSpawner.ChildProcessSpawner,
        ChildProcessSpawner.make(() =>
          Effect.succeed(
            ChildProcessSpawner.makeHandle({
              pid: ChildProcessSpawner.ProcessId(9001),
              exitCode: Effect.succeed(ChildProcessSpawner.ExitCode(255)),
              exitStatus: Effect.succeed({
                _tag: "Exited",
                code: ChildProcessSpawner.ExitCode(255),
              }),
              isRunning: Effect.succeed(false),
              kill: () => Effect.void,
              unref: Effect.succeed(Effect.void),
              stdin: {} as never,
              stdout: Stream.empty,
              stderr: Stream.make(new TextEncoder().encode("Permission denied (publickey).\n")),
              all: Stream.empty,
              getInputFd: () => ({}) as never,
              getOutputFd: () => Stream.empty,
            }),
          ),
        ),
      );

      const fsLayer = Layer.succeed(FileSystem.FileSystem, {
        stat: (target: string) =>
          target === "/usr/bin/ssh"
            ? Effect.succeed({ type: "File" } as FileSystem.File.Info)
            : Effect.fail({ _tag: "SystemError" } as never),
      } as unknown as FileSystem.FileSystem);

      const deps = Layer.mergeAll(
        Layer.succeed(ServerConfig.ServerConfig, {
          port: 13773,
        } as unknown as ServerConfig.ServerConfig["Service"]),
        fsLayer,
        Path.layer,
        Layer.succeed(HostProcess.Platform, "darwin"),
        Layer.succeed(HostProcess.Environment, {}),
        spawnerLayer,
      );

      const error = yield* QuickTunnelService.QuickTunnelService.pipe(
        Effect.flatMap((svc) =>
          svc
            .start({
              provider: "ssh-relay",
              sshRelay: {
                host: "47.98.10.20",
                user: "root",
                publicDomain: "group.example.com",
              },
            })
            .pipe(Effect.flip),
        ),
        Effect.provide(QuickTunnelService.layer.pipe(Layer.provide(deps))),
      );

      assert.include(error.detail, "Permission denied (publickey)");
    }),
  );

  it.effect(
    "signs Aliyun OpenAPI v3 (ACS3-HMAC-SHA256) requests deterministically and masks AK",
    () =>
      Effect.gen(function* () {
        const signed = yield* buildAcs3SignedRequest({
          credentials: {
            accessKeyId: "LTAI5tDemoAccessKey1234",
            accessKeySecret: "demo-secret-key-value",
          },
          method: "POST",
          host: "ecs.cn-hangzhou.aliyuncs.com",
          action: "DescribeInstances",
          version: "2014-05-26",
          query: { RegionId: "cn-hangzhou", PageSize: "50" },
          dateIso: "2026-12-28T07:00:00Z",
          nonce: "fixednonce1234",
        });

        assert.equal(
          signed.url,
          "https://ecs.cn-hangzhou.aliyuncs.com/?PageSize=50&RegionId=cn-hangzhou",
        );
        assert.match(
          signed.headers.Authorization ?? "",
          /^ACS3-HMAC-SHA256 Credential=LTAI5tDemoAccessKey1234,SignedHeaders=host;x-acs-action;x-acs-content-sha256;x-acs-date;x-acs-signature-nonce;x-acs-version,Signature=[0-9a-f]{64}$/,
        );
        assert.equal(maskAliyunAccessKeyId("LTAI5tDemoAccessKey1234"), "LTAI****1234");
        assert.equal(maskAliyunAccessKeyId("short"), "****");

        const authScript = buildAuthorizePublicKeyScript(
          "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAItest t3-group-relay",
          "root",
        );
        assert.include(authScript, 'HOME_DIR="/root"');
        assert.include(authScript, "grep -Fqx");
        assert.include(authScript, "KEY_AUTHORIZED=1");
      }),
  );
});
