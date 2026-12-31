// @effect-diagnostics nodeBuiltinImport:off -- Intercepts the spawn electron-updater requires natively.
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { autoUpdater } from "electron-updater";
import type * as NodeChildProcess from "node:child_process";
import * as NodeModule from "node:module";
import { vi } from "vite-plus/test";

// electron-updater requires Electron natively, outside vi.mock's reach, and builds its
// autoUpdater singleton as soon as it is imported.
vi.hoisted(() => {
  const NodeModule = process.getBuiltinModule("node:module");
  const NodeEvents = process.getBuiltinModule("node:events");
  const require = NodeModule.createRequire(import.meta.url);
  const electronPath = NodeModule.createRequire(require.resolve("electron-updater")).resolve(
    "electron",
  );
  const electronModule = new NodeModule.Module(electronPath);
  electronModule.filename = electronPath;
  electronModule.loaded = true;
  electronModule.exports = {
    app: {
      getVersion: () => "1.0.0",
      getName: () => "T3 Code",
      isPackaged: true,
      quit: () => undefined,
      once: () => undefined,
    },
    autoUpdater: new NodeEvents.EventEmitter(),
  };
  require.cache[electronPath] = electronModule;
});

import * as ElectronUpdater from "./ElectronUpdater.ts";

const childProcess = NodeModule.createRequire(import.meta.url)("node:child_process") as {
  spawn: (
    command: string,
    args: ReadonlyArray<string>,
    options: NodeChildProcess.SpawnOptions,
  ) => NodeChildProcess.ChildProcess;
};

describe.skipIf(HostProcess.Platform.defaultValue() !== "linux")(
  "ElectronUpdater AppImage install",
  () => {
    it.live("relaunches the installed AppImage without the updating process's descriptors", () =>
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const dir = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-appimage-install-" });
        const appImagePath = path.join(dir, "T3-Code.AppImage");
        const stagedPath = path.join(dir, "T3-Code-1.0.1.AppImage");
        const fdReportPath = path.join(dir, "relaunched-fds.txt");
        yield* fileSystem.writeFileString(appImagePath, "old AppImage");
        yield* fileSystem.writeFileString(
          stagedPath,
          `#!/bin/sh\nls /proc/self/fd > '${fdReportPath}'\n`,
        );
        yield* fileSystem.chmod(stagedPath, 0o755);

        yield* Effect.acquireRelease(
          Effect.sync(() => vi.stubEnv("APPIMAGE", appImagePath)),
          () => Effect.sync(() => vi.unstubAllEnvs()),
        );

        autoUpdater.logger = null;
        Object.assign(autoUpdater, {
          downloadedUpdateHelper: {
            file: stagedPath,
            downloadedFileInfo: { isAdminRightsRequired: false },
          },
        });

        // Electron's main process holds the AppImage runtime's keepalive pipe and some
        // Chromium files without O_CLOEXEC. Node cannot hold such a descriptor, so the
        // relaunch runs with fd 7 opened that way to stand in for them.
        const relaunched = yield* Deferred.make<void>();
        const realSpawn = childProcess.spawn;
        yield* Effect.acquireRelease(
          Effect.sync(() => {
            childProcess.spawn = (command, args, options) => {
              const child = realSpawn(
                "bash",
                ["-c", 'exec 7</dev/null; exec "$@"', "leaky-parent", command, ...args],
                options,
              );
              child.once("exit", () => Deferred.doneUnsafe(relaunched, Effect.void));
              return child;
            };
            NodeModule.syncBuiltinESMExports();
          }),
          () =>
            Effect.sync(() => {
              childProcess.spawn = realSpawn;
              NodeModule.syncBuiltinESMExports();
            }),
        );

        const electronUpdater = yield* ElectronUpdater.ElectronUpdater;
        yield* electronUpdater.quitAndInstall({ isSilent: true, isForceRunAfter: true });
        yield* Deferred.await(relaunched);

        const descriptors = (yield* fileSystem.readFileString(fdReportPath)).trim().split("\n");
        assert.notInclude(
          descriptors,
          "7",
          `relaunched AppImage inherited the updating process's fd 7 (open fds: ${descriptors.join(" ")})`,
        );
      }).pipe(Effect.provide([ElectronUpdater.layer, NodeServices.layer])),
    );
  },
);

describe("ElectronUpdater unsigned macOS helpers", () => {
  it("extracts the running .app bundle path from macOS executable paths", () => {
    assert.equal(
      ElectronUpdater.resolveMacAppBundlePath("/Applications/Korus.app/Contents/MacOS/Korus"),
      "/Applications/Korus.app",
    );
    assert.equal(
      ElectronUpdater.resolveMacAppBundlePath(
        "/Users/alice/Apps/Korus (Beta).app/Contents/MacOS/Korus (Beta)",
      ),
      "/Users/alice/Apps/Korus (Beta).app",
    );
    assert.isNull(ElectronUpdater.resolveMacAppBundlePath("/usr/local/bin/node"));
  });

  it("treats ad-hoc or non-Developer-ID codesign output as unsigned", () => {
    assert.isTrue(
      ElectronUpdater.isUnsignedMacCodesignOutput(
        "Executable=/Applications/Korus.app/Contents/MacOS/Korus\nSignature=adhoc\n",
      ),
    );
    assert.isTrue(ElectronUpdater.isUnsignedMacCodesignOutput("code object is not signed at all"));
    assert.isFalse(
      ElectronUpdater.isUnsignedMacCodesignOutput(
        "Identifier=com.t3tools.t3code\nAuthority=Developer ID Application: Example Inc (TEAMID1234)\n",
      ),
    );
  });
});

describe("ElectronUpdater DoH lookup", () => {
  it("extracts only public IPv4 A answers from DoH responses", () => {
    assert.deepEqual(
      ElectronUpdater.extractDohIpv4Answers({
        Status: 0,
        Answer: [
          { name: "x.", type: 5, data: "alias.example." },
          { name: "x.", type: 1, data: "185.199.108.133" },
          { name: "x.", type: 1, data: "29.240.3.181" },
          { name: "x.", type: 1, data: "not-an-ip" },
        ],
      }),
      [{ address: "185.199.108.133", family: 4 }],
    );
    assert.deepEqual(ElectronUpdater.extractDohIpv4Answers({ Status: 3, Answer: [] }), []);
    assert.deepEqual(ElectronUpdater.extractDohIpv4Answers(null), []);
  });

  it("lists system relay addresses first with DoH fallback for GitHub asset hosts", async () => {
    const assetResult = await ElectronUpdater.resolveUpdaterAddresses(
      "release-assets.githubusercontent.com",
      {
        systemLookup: async () => [{ address: "29.240.3.181", family: 4 }],
        dohLookup: async () => [
          { address: "29.240.3.181", family: 4 },
          { address: "185.199.110.133", family: 4 },
          { address: "29.240.3.182", family: 4 },
        ],
      },
    );
    assert.deepEqual(assetResult, [
      { address: "29.240.3.181", family: 4 },
      { address: "185.199.110.133", family: 4 },
    ]);

    const fallback = await ElectronUpdater.resolveUpdaterAddresses(
      "release-assets.githubusercontent.com",
      {
        systemLookup: async () => [{ address: "29.240.3.181", family: 4 }],
        dohLookup: async () => {
          throw new Error("doh unreachable");
        },
      },
    );
    assert.deepEqual(fallback, [{ address: "29.240.3.181", family: 4 }]);

    const systemFailure = await ElectronUpdater.resolveUpdaterAddresses(
      "release-assets.githubusercontent.com",
      {
        systemLookup: async () => {
          throw new Error("ENOTFOUND");
        },
        dohLookup: async () => [{ address: "185.199.110.133", family: 4 }],
      },
    );
    assert.deepEqual(systemFailure, [{ address: "185.199.110.133", family: 4 }]);
  });

  it("keeps system DNS first for main sites and non-GitHub hosts and uses DoH on lookup failure", async () => {
    let dohCalls = 0;
    const proxyAnswer = await ElectronUpdater.resolveUpdaterAddresses("github.com", {
      systemLookup: async () => [{ address: "29.240.4.58", family: 4 }],
      dohLookup: async () => {
        dohCalls += 1;
        return [{ address: "20.6.7.17", family: 4 }];
      },
    });
    assert.deepEqual(proxyAnswer, [{ address: "29.240.4.58", family: 4 }]);
    assert.equal(dohCalls, 0);

    const intranet = await ElectronUpdater.resolveUpdaterAddresses("updates.corp.internal", {
      systemLookup: async () => [{ address: "10.1.2.3", family: 4 }],
      dohLookup: async () => {
        dohCalls += 1;
        return [{ address: "8.8.8.8", family: 4 }];
      },
    });
    assert.deepEqual(intranet, [{ address: "10.1.2.3", family: 4 }]);
    assert.equal(dohCalls, 0);

    const rescued = await ElectronUpdater.resolveUpdaterAddresses("mirror.example.com", {
      systemLookup: async () => {
        throw new Error("ENOTFOUND");
      },
      dohLookup: async () => [{ address: "203.0.113.9", family: 4 }],
    });
    assert.deepEqual(rescued, [{ address: "203.0.113.9", family: 4 }]);

    const literal = await ElectronUpdater.resolveUpdaterAddresses("127.0.0.1", {
      systemLookup: async () => {
        throw new Error("must not resolve literal");
      },
      dohLookup: async () => {
        throw new Error("must not DoH literal");
      },
    });
    assert.deepEqual(literal, [{ address: "127.0.0.1", family: 4 }]);
  });

  it("honors Node lookup all vs single callback shapes and ENOTFOUND", async () => {
    const lookup = ElectronUpdater.createUpdaterLookup({
      systemLookup: async () => [{ address: "29.240.3.181", family: 4 }],
      dohLookup: async () => [
        { address: "185.199.108.133", family: 4 },
        { address: "185.199.109.133", family: 4 },
      ],
    });

    const single = await new Promise<{ address: unknown; family: unknown }>((resolve, reject) => {
      lookup("release-assets.githubusercontent.com", {}, (error, address, family) => {
        if (error) reject(error);
        else resolve({ address, family });
      });
    });
    assert.deepEqual(single, { address: "29.240.3.181", family: 4 });

    const all = await new Promise<{ address: unknown; family: unknown }[]>((resolve, reject) => {
      lookup("release-assets.githubusercontent.com", { all: true }, (error, addresses) => {
        if (error) reject(error);
        else resolve(addresses as { address: string; family: number }[]);
      });
    });
    assert.deepEqual(all, [
      { address: "29.240.3.181", family: 4 },
      { address: "185.199.108.133", family: 4 },
      { address: "185.199.109.133", family: 4 },
    ]);

    const familyMiss = await new Promise<NodeJS.ErrnoException | null>((resolve) => {
      lookup("release-assets.githubusercontent.com", { all: true, family: 6 }, (error) =>
        resolve(error),
      );
    });
    assert.equal(familyMiss?.code, "ENOTFOUND");
  });

  it("patches httpExecutor createRequest once without dropping prototype methods", () => {
    const originalCreate = () => {
      throw new Error("electron net");
    };
    const fakeUpdater = {
      httpExecutor: {
        createRequest: originalCreate as (...args: Array<never>) => unknown,
        addRedirectHandlers: () => undefined,
        downloadToBuffer: async () => Buffer.from("ok"),
      },
    };
    const updaterArg = fakeUpdater as unknown as Parameters<
      typeof ElectronUpdater.ensureUpdaterHttpExecutor
    >[0];

    ElectronUpdater.ensureUpdaterHttpExecutor(updaterArg);
    const executor = fakeUpdater.httpExecutor;
    assert.notEqual(executor.createRequest, originalCreate);
    assert.isFunction(executor.downloadToBuffer);

    const patchedCreate = executor.createRequest;
    ElectronUpdater.ensureUpdaterHttpExecutor(updaterArg);
    assert.equal(executor.createRequest, patchedCreate);
  });
});
