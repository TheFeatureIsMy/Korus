// @effect-diagnostics nodeBuiltinImport:off globalTimers:off globalFetch:off globalFetchInEffect:off -- Real loopback HTTP/SSE/WS end-to-end tunnel test.
import * as NodeServices from "@effect/platform-node/NodeServices";
import { afterEach, assert, describe, expect, it } from "@effect/vitest";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as NodeAssert from "node:assert/strict";
import * as NodeFS from "node:fs";
import * as NodeHttp from "node:http";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import {
  authenticateKorusCloudAccount,
  createKorusDeviceApproval,
  decideKorusDeviceApproval,
  deleteKorusCloudMobileDevice,
  getKorusDeviceApproval,
  listKorusCloudEnvironments,
  listKorusCloudMobileDevices,
  listKorusDeviceApprovals,
  refreshKorusCloudAccount,
  registerKorusCloudMobileDevice,
} from "@t3tools/shared/korusCloudApi";
import {
  createDeviceApprovalKeyPair,
  openSealedDeviceApproval,
  sealDeviceApproval,
} from "@t3tools/shared/korusDeviceApproval";
import { setPairingTokenOnUrl } from "@t3tools/shared/remote";
import {
  createKorusCloudServer,
  type KorusCloudServerHandle,
} from "../../../../infra/korus-cloud/src/server.ts";
import { acceptWebSocketUpgrade } from "../../../../infra/korus-cloud/src/wsServer.ts";
import * as ServerConfig from "../config.ts";
import { startKorusWssTunnel, type KorusWssTunnelClient } from "./KorusWssTunnel.ts";
import * as QuickTunnelService from "./QuickTunnelService.ts";

describe("Korus Cloud + WSS Reverse Tunnel E2E", () => {
  const cleanups: Array<() => Promise<void>> = [];

  afterEach(async () => {
    while (cleanups.length > 0) {
      const fn = cleanups.pop()!;
      await fn().catch(() => undefined);
    }
  });

  async function startLocalTargetServer() {
    const server = NodeHttp.createServer((req, res) => {
      if (req.url === "/api/hello") {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(
          JSON.stringify({
            ok: true,
            forwardedHost: req.headers["x-forwarded-host"] ?? null,
          }),
        );
        return;
      }

      if (req.url === "/api/echo" && req.method === "POST") {
        const chunks: Buffer[] = [];
        req.on("data", (chunk: Buffer) => chunks.push(chunk));
        req.on("end", () => {
          const body = Buffer.concat(chunks).toString("utf8");
          res.writeHead(200, { "content-type": "application/json", "x-custom-echo": "yes" });
          res.end(JSON.stringify({ echoed: JSON.parse(body) }));
        });
        return;
      }

      if (req.url === "/api/sse") {
        res.writeHead(200, {
          "content-type": "text/event-stream",
          "cache-control": "no-cache",
        });
        res.write("data: chunk-1\n\n");
        setTimeout(() => {
          res.write("data: chunk-2\n\n");
          res.end();
        }, 30);
        return;
      }

      res.writeHead(404);
      res.end("not found");
    });

    server.on("upgrade", (req, socket, head) => {
      if (req.url === "/ws-reject") {
        const body = JSON.stringify({ reason: "invalid_credential", code: "auth_invalid" });
        socket.write(
          `HTTP/1.1 401 Unauthorized\r\nConnection: close\r\nContent-Type: application/json\r\nContent-Length: ${Buffer.byteLength(body)}\r\n\r\n${body}`,
        );
        socket.end();
        return;
      }
      if (req.url !== "/ws") {
        socket.write("HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n");
        socket.destroy();
        return;
      }
      const ws = acceptWebSocketUpgrade(req, socket, head);
      if (!ws) return;
      ws.onBinary((data) => {
        ws.sendBinary(Buffer.concat([Buffer.from("echo:"), data]));
      });
    });

    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
    const address = server.address();
    const port = typeof address === "object" && address !== null ? address.port : 0;
    cleanups.push(async () => {
      await new Promise<void>((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections?.();
      });
    });
    return { port };
  }

  it("authenticates, links an environment, and tunnels HTTP, SSE, and full-duplex WebSockets", async () => {
    const dataDir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "korus-cloud-e2e-"));
    cleanups.push(async () => {
      NodeFS.rmSync(dataDir, { recursive: true, force: true });
    });

    const cloud: KorusCloudServerHandle = await createKorusCloudServer({
      host: "127.0.0.1",
      port: 0,
      dataDir,
      relayBaseDomain: "relay.korus.local",
      inviteCode: "secret-invite",
    });
    cleanups.push(() => cloud.close());

    const local = await startLocalTargetServer();

    // 1. Health & JWKS
    const health = (await fetch(`${cloud.origin}/healthz`).then((r) => r.json())) as {
      ok: boolean;
      service: string;
    };
    assert.equal(health.ok, true);
    assert.equal(health.service, "korus-cloud");

    const jwks = (await fetch(`${cloud.origin}/.well-known/jwks.json`).then((r) => r.json())) as {
      keys: Array<{ alg: string }>;
    };
    assert.equal(jwks.keys[0]?.alg, "EdDSA");

    // 2. Invite code gate + register + login + refresh rotation
    const badInvite = await fetch(`${cloud.origin}/v1/auth/register`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        email: "dev@korus.local",
        password: "super-secret-password",
        inviteCode: "wrong",
      }),
    });
    assert.equal(badInvite.status, 403);

    const registered = (await fetch(`${cloud.origin}/v1/auth/register`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        email: "dev@korus.local",
        password: "super-secret-password",
        displayName: "Korus Dev",
        inviteCode: "secret-invite",
      }),
    }).then((r) => r.json())) as {
      accessToken: string;
      refreshToken: string;
      user: { id: string; email: string };
    };
    assert.equal(registered.user.email, "dev@korus.local");

    const refreshed = (await fetch(`${cloud.origin}/v1/auth/refresh`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ refreshToken: registered.refreshToken }),
    }).then((r) => r.json())) as { accessToken: string; refreshToken: string };
    assert.isString(refreshed.accessToken);
    assert.notEqual(refreshed.refreshToken, registered.refreshToken);

    // Reusing old refresh token fails (one-time rotation).
    const replay = await fetch(`${cloud.origin}/v1/auth/refresh`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ refreshToken: registered.refreshToken }),
    });
    assert.equal(replay.status, 401);

    const authHeaders = {
      authorization: `Bearer ${refreshed.accessToken}`,
      "content-type": "application/json",
    };

    // 3. Link environment + register mobile device + record E2EE activity
    const linked = (await fetch(`${cloud.origin}/v1/environments/link`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({
        environmentId: "env-macbook-pro",
        label: "MacBook Pro",
        publicKey: "ed25519:test-key",
      }),
    }).then((r) => r.json())) as {
      environment: { slug: string; online: boolean };
      tunnelToken: string;
      tunnelWsUrl: string;
    };
    assert.equal(linked.environment.online, false);

    const deviceRes = await fetch(`${cloud.origin}/v1/mobile/devices/iphone-1`, {
      method: "PUT",
      headers: authHeaders,
      body: JSON.stringify({
        platform: "ios",
        bundleId: "com.korus.app",
        pushToken: "apns-token-123",
        preferences: { enabled: true },
      }),
    });
    assert.equal(deviceRes.status, 200);

    const activity = (await fetch(`${cloud.origin}/v1/environments/env-macbook-pro/activity`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({ encryptedPayload: "e2ee:ciphertext" }),
    }).then((r) => r.json())) as { accepted: boolean; targetDeviceCount: number };
    assert.equal(activity.accepted, true);
    assert.equal(activity.targetDeviceCount, 1);

    // Offline environment returns 502 cleanly
    const offline = await fetch(`${cloud.origin}/e/${linked.environment.slug}/api/hello`);
    assert.equal(offline.status, 502);

    // 4. Connect zero-binary KorusWssTunnel client
    const tunnel: KorusWssTunnelClient = startKorusWssTunnel({
      tunnelWsUrl: linked.tunnelWsUrl,
      getTunnelToken: () => linked.tunnelToken,
      localPort: local.port,
    });
    cleanups.push(() => tunnel.close());
    await tunnel.waitForConnected(5_000);
    assert.equal(cloud.activeTunnelCount(), 1);

    // Directory reports online: true
    const listed = (await fetch(`${cloud.origin}/v1/environments`, {
      headers: authHeaders,
    }).then((r) => r.json())) as {
      environments: Array<{ environmentId: string; online: boolean }>;
    };
    assert.equal(listed.environments[0]?.online, true);

    // 5. HTTP GET via path routing (/e/<slug>/...)
    const getRes = (await fetch(`${cloud.origin}/e/${linked.environment.slug}/api/hello`).then(
      (r) => r.json(),
    )) as { ok: boolean };
    assert.equal(getRes.ok, true);

    // 6. HTTP POST JSON via path routing
    const postRes = await fetch(`${cloud.origin}/e/${linked.environment.slug}/api/echo`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ message: "hello korus" }),
    });
    assert.equal(postRes.status, 200);
    assert.equal(postRes.headers.get("x-custom-echo"), "yes");
    assert.deepEqual(await postRes.json(), { echoed: { message: "hello korus" } });

    // 7. HTTP GET via wildcard subdomain Host header (<slug>.relay.korus.local)
    const subdomainPayload = await new Promise<string>((resolve, reject) => {
      const req = NodeHttp.request(
        {
          hostname: "127.0.0.1",
          port: cloud.port,
          path: "/api/hello",
          headers: { host: `${linked.environment.slug}.relay.korus.local` },
        },
        (res) => {
          const chunks: Buffer[] = [];
          res.on("data", (c: Buffer) => chunks.push(c));
          res.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
        },
      );
      req.on("error", reject);
      req.end();
    });
    assert.deepEqual(JSON.parse(subdomainPayload), {
      ok: true,
      forwardedHost: `${linked.environment.slug}.relay.korus.local`,
    });

    // 8. Real-time SSE streaming over tunnel
    const sseText = await fetch(`${cloud.origin}/e/${linked.environment.slug}/api/sse`).then((r) =>
      r.text(),
    );
    assert.equal(sseText, "data: chunk-1\n\ndata: chunk-2\n\n");

    // 9. Full-duplex WebSocket upgrade through tunnel
    const wsUrl = `${cloud.origin.replace(/^http/, "ws")}/e/${linked.environment.slug}/ws`;
    const wsReply = await new Promise<string>((resolve, reject) => {
      const client = new WebSocket(wsUrl);
      client.binaryType = "arraybuffer";
      client.addEventListener("open", () => {
        client.send(new TextEncoder().encode("ping-over-korus-relay"));
      });
      client.addEventListener("message", (event) => {
        const text =
          event.data instanceof ArrayBuffer
            ? new TextDecoder().decode(new Uint8Array(event.data))
            : String(event.data);
        client.close();
        resolve(text);
      });
      client.addEventListener("error", () => {
        reject(new Error("WS tunnel client error"));
      });
    });
    assert.equal(wsReply, "echo:ping-over-korus-relay");

    // 9b. Non-101 WS upgrade rejection preserves status, headers, and full JSON body
    const rejectedUpgrade = await new Promise<{
      statusCode: number | undefined;
      body: string;
      contentLength: string | undefined;
    }>((resolve, reject) => {
      const req = NodeHttp.request({
        hostname: "127.0.0.1",
        port: cloud.port,
        path: `/k/${linked.environment.slug}/ws-reject`,
        method: "GET",
        headers: {
          Connection: "Upgrade",
          Upgrade: "websocket",
          "Sec-WebSocket-Version": "13",
          "Sec-WebSocket-Key": Buffer.from("korus-test-key").toString("base64"),
        },
      });
      req.on("response", (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (c: Buffer) => chunks.push(c));
        res.on("end", () => {
          resolve({
            statusCode: res.statusCode,
            body: Buffer.concat(chunks).toString("utf8"),
            contentLength:
              typeof res.headers["content-length"] === "string"
                ? res.headers["content-length"]
                : undefined,
          });
        });
        res.on("error", reject);
      });
      req.on("error", reject);
      req.end();
    });
    assert.equal(rejectedUpgrade.statusCode, 401);
    assert.deepEqual(JSON.parse(rejectedUpgrade.body), {
      reason: "invalid_credential",
      code: "auth_invalid",
    });
    assert.equal(Number(rejectedUpgrade.contentLength), Buffer.byteLength(rejectedUpgrade.body));

    // 10. Unlink environment disconnects tunnel and rejects further requests with 502
    const delRes = await fetch(`${cloud.origin}/v1/environments/env-macbook-pro`, {
      method: "DELETE",
      headers: authHeaders,
    });
    assert.equal(delRes.status, 200);
    assert.equal(cloud.activeTunnelCount(), 0);
    const afterUnlink = await fetch(`${cloud.origin}/e/${linked.environment.slug}/api/hello`);
    assert.equal(afterUnlink.status, 502);
  });

  it.live(
    "integrates with QuickTunnelService for connect, stop, restart via refresh token, and disconnect",
    () =>
      Effect.gen(function* () {
        const cloudDir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "korus-cloud-svc-"));
        const stateDir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "korus-state-svc-"));
        cleanups.push(async () => {
          NodeFS.rmSync(cloudDir, { recursive: true, force: true });
          NodeFS.rmSync(stateDir, { recursive: true, force: true });
        });

        const cloud = yield* Effect.promise(() =>
          createKorusCloudServer({
            host: "127.0.0.1",
            port: 0,
            dataDir: cloudDir,
          }),
        );
        cleanups.push(() => cloud.close());

        const local = yield* Effect.promise(() => startLocalTargetServer());

        const serverConfigLayer = Layer.effect(
          ServerConfig.ServerConfig,
          Effect.gen(function* () {
            const base = yield* ServerConfig.ServerConfig;
            return { ...base, port: local.port, stateDir };
          }),
        ).pipe(
          Layer.provide(
            ServerConfig.ServerConfig.layerTest(stateDir, {
              prefix: "korus-state-svc-",
            }),
          ),
        );

        const serviceLayer = QuickTunnelService.layer.pipe(
          Layer.provide(
            Layer.mergeAll(serverConfigLayer, SecureRandom.layerWebCrypto).pipe(
              Layer.provideMerge(NodeServices.layer),
            ),
          ),
        );

        yield* Effect.gen(function* () {
          const qt = yield* QuickTunnelService.QuickTunnelService;

          const initial = yield* qt.getStatus;
          assert.isTrue(
            initial.providers.some((p) => p.provider === "korus-cloud" && p.installed === true),
          );

          // 1. Register + auto-start Korus Cloud tunnel
          const connected = yield* qt.korusCloudConnect({
            cloudUrl: cloud.origin,
            email: "ops@korus.local",
            password: "strong-password-123",
            mode: "register",
            label: "Studio Mac",
            autoStart: true,
          });
          assert.equal(connected.state, "running");
          assert.equal(connected.activeProvider, "korus-cloud");
          assert.isString(connected.publicUrl);
          assert.equal(connected.korusCloudConfig?.email, "ops@korus.local");

          const firstHello = (yield* Effect.promise(() =>
            fetch(`${connected.publicUrl}/api/hello`).then((r) => r.json()),
          )) as { ok: boolean };
          assert.equal(firstHello.ok, true);

          // 2. Stop & restart using persisted refresh token (no password needed!)
          const stopped = yield* qt.stop;
          assert.equal(stopped.state, "idle");
          assert.equal(cloud.activeTunnelCount(), 0);

          const restarted = yield* qt.start({ provider: "korus-cloud" });
          assert.equal(restarted.state, "running");
          assert.equal(restarted.activeProvider, "korus-cloud");

          const secondHello = (yield* Effect.promise(() =>
            fetch(`${restarted.publicUrl}/api/hello`).then((r) => r.json()),
          )) as { ok: boolean };
          assert.equal(secondHello.ok, true);

          // 3. Disconnect unlinks from server and clears saved config
          const disconnected = yield* qt.korusCloudDisconnect;
          assert.equal(disconnected.state, "idle");
          assert.isNull(disconnected.korusCloudConfig);
          assert.equal(cloud.activeTunnelCount(), 0);
        }).pipe(Effect.provide(serviceLayer), Effect.scoped);
      }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.live(
    "auto-restores a saved Korus Cloud tunnel on service startup and leaves manual stop intact",
    () =>
      Effect.gen(function* () {
        const cloudDir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "korus-cloud-restore-"));
        const stateDir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "korus-state-restore-"));
        cleanups.push(async () => {
          NodeFS.rmSync(cloudDir, { recursive: true, force: true });
          NodeFS.rmSync(stateDir, { recursive: true, force: true });
        });

        const cloud = yield* Effect.promise(() =>
          createKorusCloudServer({
            host: "127.0.0.1",
            port: 0,
            dataDir: cloudDir,
          }),
        );
        cleanups.push(() => cloud.close());

        const local = yield* Effect.promise(() => startLocalTargetServer());

        const makeServiceLayer = () => {
          const serverConfigLayer = Layer.effect(
            ServerConfig.ServerConfig,
            Effect.gen(function* () {
              const base = yield* ServerConfig.ServerConfig;
              return { ...base, port: local.port, stateDir };
            }),
          ).pipe(
            Layer.provide(
              ServerConfig.ServerConfig.layerTest(stateDir, {
                prefix: "korus-state-restore-",
              }),
            ),
          );
          return QuickTunnelService.layer.pipe(
            Layer.provide(
              Layer.mergeAll(serverConfigLayer, SecureRandom.layerWebCrypto).pipe(
                Layer.provideMerge(NodeServices.layer),
              ),
            ),
          );
        };

        const firstPublicUrl = yield* Effect.gen(function* () {
          const qt = yield* QuickTunnelService.QuickTunnelService;
          const connected = yield* qt.korusCloudConnect({
            cloudUrl: cloud.origin,
            email: "restore@korus.local",
            password: "strong-password-123",
            mode: "register",
            label: "Studio Mac",
          });
          assert.equal(connected.state, "running");
          assert.isString(connected.publicUrl);
          return connected.publicUrl;
        }).pipe(Effect.provide(makeServiceLayer()), Effect.scoped);

        // A fresh service instance on the same stateDir stands in for an app/server restart.
        yield* Effect.gen(function* () {
          const qt = yield* QuickTunnelService.QuickTunnelService;

          yield* Effect.promise(() =>
            expect
              .poll(
                async () => {
                  if (cloud.activeTunnelCount() !== 1) return null;
                  const response = await fetch(`${firstPublicUrl}/api/hello`);
                  if (response.status !== 200) return null;
                  const body = (await response.json()) as { ok: boolean };
                  return body.ok ? "ok" : null;
                },
                { timeout: 15_000, interval: 100 },
              )
              .toBe("ok"),
          );

          const statusAfterRestore = yield* qt.getStatus;
          assert.equal(statusAfterRestore.activeProvider, "korus-cloud");
          assert.equal(statusAfterRestore.publicUrl, firstPublicUrl);

          const stopped = yield* qt.stop;
          assert.equal(stopped.state, "idle");
          assert.equal((yield* qt.getStatus).state, "idle");
        }).pipe(Effect.provide(makeServiceLayer()), Effect.scoped);
      }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.live(
    "discovers environments via korusCloudApi and dispatches APNs/FCM push with invalid-token pruning",
    () =>
      Effect.promise(async () => {
        const dataDir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "korus-cloud-push-"));
        cleanups.push(async () => NodeFS.rmSync(dataDir, { recursive: true, force: true }));

        const delivered: Array<{
          deviceId: string;
          platform: string;
          envId: string;
          localEnvironmentId?: string;
          threadId?: string;
          deepLink?: string;
        }> = [];
        const cloud = await createKorusCloudServer({
          host: "127.0.0.1",
          port: 0,
          dataDir,
          pushDispatcher: {
            isConfiguredFor: () => true,
            send: async (device, payload) => {
              if (device.pushToken === "stale-apns-token") {
                return { delivered: false, invalidToken: true, status: 410, error: "Unregistered" };
              }
              delivered.push({
                deviceId: device.deviceId,
                platform: device.platform,
                envId: payload.environmentId,
                ...(payload.localEnvironmentId
                  ? { localEnvironmentId: payload.localEnvironmentId }
                  : {}),
                ...(payload.threadId ? { threadId: payload.threadId } : {}),
                ...(payload.deepLink ? { deepLink: payload.deepLink } : {}),
              });
              return { delivered: true, status: 200 };
            },
          },
        });
        cleanups.push(() => cloud.close());

        // 1. Register + refresh via shared mobile client
        const initial = await authenticateKorusCloudAccount({
          cloudUrl: cloud.origin,
          mode: "register",
          email: "mobile@korus.local",
          password: "strong-password-123",
        });
        const session = await refreshKorusCloudAccount({
          cloudUrl: cloud.origin,
          refreshToken: initial.refreshToken,
        });
        assert.equal(session.email, "mobile@korus.local");

        // 2. Link an environment and verify mobile discovery lists it
        const linkRes = await fetch(`${cloud.origin}/v1/environments/link`, {
          method: "POST",
          headers: {
            authorization: `Bearer ${session.accessToken}`,
            "content-type": "application/json",
          },
          body: JSON.stringify({
            environmentId: "env-mobile-1",
            label: "Work Laptop",
            publicKey: "pub-key-1",
          }),
        });
        assert.equal(linkRes.status, 200);

        const envs = await listKorusCloudEnvironments({
          cloudUrl: cloud.origin,
          accessToken: session.accessToken,
        });
        assert.equal(envs.length, 1);
        assert.equal(envs[0]?.label, "Work Laptop");
        assert.isTrue(envs[0]?.publicUrl.includes("/k/"));

        // 3. Register 3 devices: healthy iOS, muted Android, stale iOS token
        await registerKorusCloudMobileDevice({
          cloudUrl: cloud.origin,
          accessToken: session.accessToken,
          deviceId: "ios-live",
          platform: "ios",
          bundleId: "com.korus.app",
          pushToken: "live-apns-token",
          preferences: { notificationsEnabled: true },
        });
        await registerKorusCloudMobileDevice({
          cloudUrl: cloud.origin,
          accessToken: session.accessToken,
          deviceId: "android-muted",
          platform: "android",
          bundleId: "com.korus.app",
          pushToken: "muted-fcm-token",
          preferences: { notificationsEnabled: false },
        });
        await registerKorusCloudMobileDevice({
          cloudUrl: cloud.origin,
          accessToken: session.accessToken,
          deviceId: "ios-stale",
          platform: "ios",
          bundleId: "com.korus.app",
          pushToken: "stale-apns-token",
          preferences: { notificationsEnabled: true },
        });

        // 4. Trigger activity -> live device receives push, muted skipped, stale pruned
        const actRes = await fetch(`${cloud.origin}/v1/environments/env-mobile-1/activity`, {
          method: "POST",
          headers: {
            authorization: `Bearer ${session.accessToken}`,
            "content-type": "application/json",
          },
          body: JSON.stringify({
            encryptedPayload: "ciphertext-v1",
            title: "Work Laptop",
            body: "Build succeeded",
            localEnvironmentId: "local-env",
            threadId: "thread-1",
            deepLink: "/threads/local-env/thread-1",
          }),
        });
        assert.equal(actRes.status, 202);
        const actJson = (await actRes.json()) as {
          targetDeviceCount: number;
          deliveredCount: number;
          failedCount: number;
          prunedCount: number;
        };
        assert.equal(actJson.targetDeviceCount, 2);
        assert.equal(actJson.deliveredCount, 1);
        assert.equal(actJson.failedCount, 1);
        assert.equal(actJson.prunedCount, 1);
        assert.deepEqual(delivered, [
          {
            deviceId: "ios-live",
            platform: "ios",
            envId: "env-mobile-1",
            localEnvironmentId: "local-env",
            threadId: "thread-1",
            deepLink: "/threads/local-env/thread-1",
          },
        ]);

        const rejectedLink = await fetch(`${cloud.origin}/v1/environments/env-mobile-1/activity`, {
          method: "POST",
          headers: {
            authorization: `Bearer ${session.accessToken}`,
            "content-type": "application/json",
          },
          body: JSON.stringify({
            encryptedPayload: "ciphertext-v1",
            deepLink: "https://evil.example/threads/a/b",
          }),
        });
        assert.equal(rejectedLink.status, 400);

        // 5. Verify stale device was pruned from SQLite and remaining device can be deleted
        const remaining = await listKorusCloudMobileDevices({
          cloudUrl: cloud.origin,
          accessToken: session.accessToken,
        });
        assert.deepEqual(remaining.devices.map((d) => d.deviceId).sort(), [
          "android-muted",
          "ios-live",
        ]);
        assert.equal(remaining.pushConfigured.ios, true);
        assert.equal(remaining.pushConfigured.android, true);

        await deleteKorusCloudMobileDevice({
          cloudUrl: cloud.origin,
          accessToken: session.accessToken,
          deviceId: "ios-live",
        });
        const afterDelete = await listKorusCloudMobileDevices({
          cloudUrl: cloud.origin,
          accessToken: session.accessToken,
        });
        assert.deepEqual(
          afterDelete.devices.map((d) => d.deviceId),
          ["android-muted"],
        );
      }),
  );

  it("seals a one-time pairing URL for a phone and refuses approval while the machine is offline", async () => {
    const dataDir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "korus-cloud-approval-"));
    cleanups.push(async () => NodeFS.rmSync(dataDir, { recursive: true, force: true }));

    const cloud = await createKorusCloudServer({
      host: "127.0.0.1",
      port: 0,
      dataDir,
    });
    cleanups.push(() => cloud.close());
    const local = await startLocalTargetServer();

    const session = await authenticateKorusCloudAccount({
      cloudUrl: cloud.origin,
      mode: "register",
      email: "phone@korus.local",
      password: "strong-password-123",
    });
    const linked = (await fetch(`${cloud.origin}/v1/environments/link`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${session.accessToken}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        environmentId: "env-desk",
        label: "Desk",
        publicKey: "korus-env:env-desk",
      }),
    }).then((response) => response.json())) as {
      environment: { slug: string; publicUrl: string };
      tunnelToken: string;
      tunnelWsUrl: string;
    };

    const keys = await createDeviceApprovalKeyPair();
    await NodeAssert.rejects(
      () =>
        createKorusDeviceApproval({
          cloudUrl: cloud.origin,
          accessToken: session.accessToken,
          environmentId: "env-desk",
          deviceLabel: "iPhone",
          verificationCode: "842917",
          publicJwk: keys.publicJwk,
        }),
      /offline/,
    );

    const tunnel = startKorusWssTunnel({
      tunnelWsUrl: linked.tunnelWsUrl,
      getTunnelToken: () => linked.tunnelToken,
      localPort: local.port,
    });
    cleanups.push(() => tunnel.close());
    await tunnel.waitForConnected(5_000);

    const created = await createKorusDeviceApproval({
      cloudUrl: cloud.origin,
      accessToken: session.accessToken,
      environmentId: "env-desk",
      deviceLabel: "iPhone",
      verificationCode: "842917",
      publicJwk: keys.publicJwk,
    });
    assert.equal(created.status, "pending");
    assert.equal(created.publicJwk?.x, keys.publicJwk.x);

    const listed = await listKorusDeviceApprovals({
      cloudUrl: cloud.origin,
      accessToken: session.accessToken,
      environmentId: "env-desk",
    });
    assert.deepEqual(
      listed.map((request) => request.requestId),
      [created.requestId],
    );
    assert.equal("publicJwk" in (listed[0] ?? {}), false);

    const pairingUrl = setPairingTokenOnUrl(
      new URL(linked.environment.publicUrl),
      "one-time-token",
    ).toString();
    assert.match(pairingUrl, /\/k\/[^/]+#token=one-time-token$/);
    const sealed = await sealDeviceApproval({
      recipientPublicJwk: keys.publicJwk,
      pairingUrl,
    });
    const approved = await decideKorusDeviceApproval({
      cloudUrl: cloud.origin,
      accessToken: session.accessToken,
      environmentId: "env-desk",
      requestId: created.requestId,
      decision: "approve",
      sealedCredential: sealed,
    });
    assert.equal(approved.status, "approved");
    assert.equal(approved.sealedCredential, sealed);
    assert.equal(
      await openSealedDeviceApproval({ privateJwk: keys.privateJwk, sealed: sealed }),
      pairingUrl,
    );

    const otherKeys = await createDeviceApprovalKeyPair();
    await NodeAssert.rejects(() =>
      openSealedDeviceApproval({ privateJwk: otherKeys.privateJwk, sealed }),
    );

    const fetched = await getKorusDeviceApproval({
      cloudUrl: cloud.origin,
      accessToken: session.accessToken,
      environmentId: "env-desk",
      requestId: created.requestId,
    });
    assert.equal(fetched.sealedCredential, sealed);

    const second = await createKorusDeviceApproval({
      cloudUrl: cloud.origin,
      accessToken: session.accessToken,
      environmentId: "env-desk",
      deviceLabel: "Android",
      verificationCode: "111222",
      publicJwk: otherKeys.publicJwk,
    });
    const denied = await decideKorusDeviceApproval({
      cloudUrl: cloud.origin,
      accessToken: session.accessToken,
      environmentId: "env-desk",
      requestId: second.requestId,
      decision: "deny",
    });
    assert.equal(denied.status, "denied");
    assert.equal(denied.sealedCredential, null);
  });
});
