import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Sink from "effect/Sink";
import * as Stream from "effect/Stream";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import * as DesktopCliCommand from "./DesktopCliCommand.ts";
import * as DesktopCliShim from "./DesktopCliShim.ts";
import * as DesktopEnvironment from "./DesktopEnvironment.ts";

const environmentFor = (
  path: Path.Path,
  input: { home: string; baseDir: string; platform?: NodeJS.Platform; isPackaged?: boolean },
) =>
  DesktopEnvironment.DesktopEnvironment.of({
    path,
    platform: input.platform ?? "linux",
    isPackaged: input.isPackaged ?? true,
    homeDirectory: input.home,
    baseDir: input.baseDir,
    stateDir: path.join(input.baseDir, "userdata"),
    desktopSettingsPath: path.join(input.baseDir, "userdata", "desktop-settings.json"),
    serverRoot: "/opt/T3 Code/resources/app.asar",
    appImagePath: Option.none(),
  } as unknown as DesktopEnvironment.DesktopEnvironment["Service"]);

const commandIn = (
  input: {
    home: string;
    baseDir?: string;
    platform?: NodeJS.Platform;
    isPackaged?: boolean;
    env?: NodeJS.ProcessEnv;
  },
  spawner?: ChildProcessSpawner.ChildProcessSpawner["Service"],
) =>
  Effect.gen(function* () {
    const path = yield* Path.Path;
    const fs = yield* FileSystem.FileSystem;
    const baseDir = input.baseDir ?? path.join(input.home, ".t3");
    yield* fs.makeDirectory(path.join(baseDir, "userdata"), { recursive: true });
    const make = DesktopCliCommand.make.pipe(
      Effect.provideService(
        DesktopEnvironment.DesktopEnvironment,
        environmentFor(path, { ...input, baseDir }),
      ),
      Effect.provideService(HostProcess.Environment, input.env ?? { PATH: "", SHELL: "/bin/zsh" }),
    );
    return yield* spawner
      ? make.pipe(Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner))
      : make;
  });

/** `inherited` stands in for the app's own environment, which `extendEnv` passes on. */
const fakePowerShell = (initial: string, inherited: Record<string, string> = {}) => {
  const registry = {
    path: initial,
    failReads: false,
    failAfterWrite: false,
    failWrites: false,
    writes: 0,
  };
  const spawner = ChildProcessSpawner.make((command) =>
    Effect.sync(() => {
      const { options } = command as unknown as {
        readonly options: { readonly env?: Record<string, string>; readonly extendEnv?: boolean };
      };
      const env = { ...(options.extendEnv ? inherited : {}), ...options.env };
      let exitCode = 0;
      let stdout = "";
      if (env.T3_SET === "1" && registry.failWrites) {
        exitCode = 1;
        registry.failReads = true;
      } else if (env.T3_SET === "1") {
        registry.path = env.T3_PATH ?? "";
        registry.writes += 1;
        if (registry.failAfterWrite) exitCode = 1;
      } else if (registry.failReads) {
        exitCode = 1;
      } else {
        stdout = Buffer.from(registry.path, "utf8").toString("base64");
      }
      return ChildProcessSpawner.makeHandle({
        pid: ChildProcessSpawner.ProcessId(1),
        exitCode: Effect.succeed(ChildProcessSpawner.ExitCode(exitCode)),
        exitStatus: Effect.succeed({
          _tag: "Exited",
          code: ChildProcessSpawner.ExitCode(exitCode),
        }),
        isRunning: Effect.succeed(false),
        kill: () => Effect.void,
        unref: Effect.succeed(Effect.void),
        stdin: Sink.drain,
        stdout: Stream.make(new TextEncoder().encode(stdout)),
        stderr: Stream.empty,
        all: Stream.empty,
        getInputFd: () => Sink.drain,
        getOutputFd: () => Stream.empty,
      });
    }),
  );
  return { registry, spawner };
};

it.layer(NodeServices.layer)("DesktopCliCommand", (it) => {
  it.effect("links the launcher onto PATH and removes only that link", () =>
    Effect.gen(function* () {
      const env: NodeJS.ProcessEnv = { PATH: "", SHELL: "/bin/zsh" };
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const home = yield* fs.makeTempDirectoryScoped();
      const command = yield* commandIn({ home, env });
      const link = path.join(home, ".local", "bin", "korus");

      expect(yield* command.state).toEqual({
        supported: true,
        installedPath: null,
        onPath: false,
        launcherPath: null,
      });
      yield* command.installOnFirstLaunch;
      expect((yield* command.state).installedPath).toBe(link);
      const installed = yield* command.install;
      expect(installed.installedPath).toBe(link);
      expect(installed.launcherPath).toBe(path.join(home, ".t3", "bin", "korus"));
      expect(installed.pathSetup).toEqual({ file: "~/.zshrc", added: false });
      expect(yield* fs.readLink(link)).toBe(path.join(home, ".t3", "bin", "korus"));
      expect((yield* command.install).installedPath).toBe(link);

      // Add to PATH appends one line, once, and keeps a final line with no newline intact.
      const zshrc = path.join(home, ".zshrc");
      yield* fs.writeFileString(zshrc, "# mine");
      // A folder already on PATH needs nothing.
      env.PATH = path.join(home, ".local", "bin");
      yield* command.addToPath;
      expect(yield* fs.readFileString(zshrc)).toBe("# mine");
      env.PATH = "";
      yield* Effect.all([command.addToPath, command.addToPath], { concurrency: "unbounded" });
      expect((yield* command.addToPath).pathSetup).toEqual({ file: "~/.zshrc", added: true });
      expect(yield* fs.readFileString(zshrc)).toBe(
        '# mine\n# Added by Korus\nexport PATH="$PATH:$HOME/.local/bin"\n',
      );

      expect((yield* command.uninstall).installedPath).toBeNull();
      expect(yield* fs.exists(link)).toBe(false);
      expect(yield* fs.exists(path.join(home, ".t3", "bin", "korus"))).toBe(true);
      // Removed stays removed: first launch never installs again.
      yield* command.installOnFirstLaunch;
      expect(yield* fs.exists(link)).toBe(false);

      // Also when first launch was put off (no shell PATH yet) and the user removed it meanwhile.
      const laterHome = yield* fs.makeTempDirectoryScoped();
      const later = yield* commandIn({ home: laterHome, env });
      yield* later.install;
      yield* later.uninstall;
      yield* later.installOnFirstLaunch;
      expect(yield* fs.exists(path.join(laterHome, ".local", "bin", "korus"))).toBe(false);

      // An app that ran before left its settings or launcher. Its user may have removed korus or
      // chosen another, so first launch leaves it to Settings, where Install still works.
      for (const left of ["userdata/desktop-settings.json", "bin/korus", "bin/t3"]) {
        const upgradedHome = yield* fs.makeTempDirectoryScoped();
        const leftFile = path.join(upgradedHome, ".t3", left);
        yield* fs.makeDirectory(path.dirname(leftFile), { recursive: true });
        yield* fs.writeFileString(leftFile, `#!/bin/sh\n# ${DesktopCliShim.MARKER}\n`);
        const upgraded = yield* commandIn({ home: upgradedHome, env });
        yield* upgraded.installOnFirstLaunch;
        const upgradedLink = path.join(upgradedHome, ".local", "bin", "korus");
        expect(yield* fs.exists(upgradedLink)).toBe(false);
        expect((yield* upgraded.install).installedPath).toBe(upgradedLink);
      }
    }),
  );

  it.effect(
    "never replaces or removes a korus it did not create, and leaves another t3 alone",
    () =>
      Effect.gen(function* () {
        const env: NodeJS.ProcessEnv = { PATH: "", SHELL: "/bin/zsh" };
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const home = yield* fs.makeTempDirectoryScoped();
        const command = yield* commandIn({ home, env });
        const theirs = path.join(home, ".local", "bin", "t3");
        yield* fs.makeDirectory(path.dirname(theirs), { recursive: true });
        yield* fs.writeFileString(theirs, "npm's t3\n");
        yield* fs.makeDirectory(path.join(home, "bin"), { recursive: true });
        yield* fs.symlink(path.join(home, "gone"), path.join(home, "bin", "t3"));

        const installed = yield* command.install;
        expect(installed.installedPath).toBe(path.join(home, ".local", "bin", "korus"));
        yield* command.uninstall;
        expect(yield* fs.readFileString(theirs)).toBe("npm's t3\n");
        expect(yield* fs.readLink(path.join(home, "bin", "t3"))).toBe(path.join(home, "gone"));
        expect(yield* fs.exists(path.join(home, ".local", "bin", "korus"))).toBe(false);

        // Foreign korus commands occupying both link locations are never overwritten or removed.
        const busyHome = yield* fs.makeTempDirectoryScoped();
        const busy = yield* commandIn({ home: busyHome, env });
        const busyLocal = path.join(busyHome, ".local", "bin", "korus");
        const busyBin = path.join(busyHome, "bin", "korus");
        yield* fs.makeDirectory(path.dirname(busyLocal), { recursive: true });
        yield* fs.writeFileString(busyLocal, "another korus\n");
        yield* fs.makeDirectory(path.dirname(busyBin), { recursive: true });
        yield* fs.symlink(path.join(busyHome, "gone"), busyBin);

        const error = yield* Effect.flip(busy.install);
        expect(error.message).toContain("Another korus command is already in");
        yield* busy.uninstall;
        expect(yield* fs.readFileString(busyLocal)).toBe("another korus\n");
        expect(yield* fs.readLink(busyBin)).toBe(path.join(busyHome, "gone"));

        // A fresh install beside someone else's korus (even off PATH or a dangling link) adds no
        // second korus in ~/bin.
        for (const dangling of [false, true]) {
          const besideHome = yield* fs.makeTempDirectoryScoped();
          const other = path.join(besideHome, ".local", "bin", "korus");
          yield* fs.makeDirectory(path.dirname(other), { recursive: true });
          yield* dangling
            ? fs.symlink(path.join(besideHome, "gone"), other)
            : fs.writeFileString(other, "another korus\n");
          yield* (yield* commandIn({ home: besideHome })).installOnFirstLaunch;
          expect(yield* fs.exists(path.join(besideHome, "bin", "korus"))).toBe(false);
        }

        const launcher = path.join(home, ".t3", "bin", "korus");
        yield* fs.writeFileString(launcher, "another korus\n");
        env.PATH = path.dirname(launcher);
        expect(yield* command.state).toMatchObject({ onPath: false, shadowedBy: launcher });
        expect((yield* Effect.flip(command.install)).message).toContain("Could not set up");
        yield* command.uninstall;
        expect(yield* fs.readFileString(launcher)).toBe("another korus\n");
      }),
  );

  it.effect("migrates only its own legacy t3 links and launcher to korus", () =>
    Effect.gen(function* () {
      const env: NodeJS.ProcessEnv = { PATH: "", SHELL: "/bin/zsh" };
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const home = yield* fs.makeTempDirectoryScoped();
      const baseDir = path.join(home, ".t3");
      const command = yield* commandIn({ home, baseDir, env });
      const legacyLauncher = path.join(baseDir, "bin", "t3");
      const legacyLink = path.join(home, ".local", "bin", "t3");
      const korusLink = path.join(home, ".local", "bin", "korus");
      yield* fs.makeDirectory(path.dirname(legacyLauncher), { recursive: true });
      yield* fs.writeFileString(
        legacyLauncher,
        DesktopCliShim.renderCliShim({
          target: {
            kind: "direct",
            executable: "/opt/Korus/korus",
            entry: "/opt/Korus/resources/app.asar/apps/server/dist/bin.mjs",
          },
          shimPath: legacyLauncher,
          t3Home: baseDir,
        }),
        { mode: 0o755 },
      );
      yield* fs.makeDirectory(path.dirname(legacyLink), { recursive: true });
      yield* fs.symlink(legacyLauncher, legacyLink);
      // Simulates an existing install whose first launch already ran.
      yield* fs.writeFileString(path.join(baseDir, "userdata", "cli-command-first-launch"), "");

      yield* command.installOnFirstLaunch;
      expect(yield* fs.readLink(korusLink)).toBe(path.join(baseDir, "bin", "korus"));
      expect(Option.isSome(yield* fs.readLink(legacyLink).pipe(Effect.option))).toBe(false);
      expect(yield* fs.exists(legacyLauncher)).toBe(false);

      // A user who removed the link and only has an unlinked leftover shim gets nothing reinstalled.
      const removedHome = yield* fs.makeTempDirectoryScoped();
      const removedBase = path.join(removedHome, ".t3");
      const removed = yield* commandIn({ home: removedHome, baseDir: removedBase, env });
      const leftoverShim = path.join(removedBase, "bin", "t3");
      yield* fs.makeDirectory(path.dirname(leftoverShim), { recursive: true });
      yield* fs.writeFileString(leftoverShim, `#!/bin/sh\n# ${DesktopCliShim.MARKER}\n`);
      yield* fs.writeFileString(path.join(removedBase, "userdata", "cli-command-first-launch"), "");
      yield* removed.installOnFirstLaunch;
      expect(yield* fs.exists(path.join(removedHome, ".local", "bin", "korus"))).toBe(false);
    }),
  );

  it.effect("leaves the Windows PATH alone when it cannot be read", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const home = yield* fs.makeTempDirectoryScoped();
      const userPath = "C:\\Users\\Me\\npm;%USERPROFILE%\\tools";
      const { registry, spawner } = fakePowerShell(userPath);
      const command = yield* commandIn({ home, platform: "win32" }, spawner);

      registry.failReads = true;
      const error = yield* Effect.flip(command.install);
      expect(error.message).toContain("left unchanged");
      expect(registry).toMatchObject({ path: userPath, writes: 0 });

      registry.failReads = false;
      const launcherDir = DesktopCliShim.launcherPath(
        environmentFor(yield* Path.Path, { home, baseDir: `${home}/.t3`, platform: "win32" }),
      ).replace(/[\\/]korus\.cmd$/, "");
      yield* command.install;
      expect(registry.path).toBe(`${userPath};${launcherDir}`);
      yield* command.uninstall;
      expect(registry.path).toBe(userPath);

      // A `;` in the folder would split it into two PATH entries, so nothing is written.
      const split = fakePowerShell(userPath);
      const semicolon = yield* commandIn(
        { home, baseDir: `${home}\\T3;Home`, platform: "win32" },
        split.spawner,
      );
      expect((yield* Effect.flip(semicolon.install)).message).toContain('has a ";"');
      expect(split.registry).toMatchObject({ path: userPath, writes: 0 });

      // An inherited T3_SET=1 never turns a read into a write of the whole PATH.
      const inherited = fakePowerShell(userPath, { T3_SET: "1", T3_PATH: "C:\\other" });
      const reader = yield* commandIn({ home, platform: "win32" }, inherited.spawner);
      yield* reader.install;
      expect(inherited.registry).toMatchObject({ path: `${userPath};${launcherDir}`, writes: 1 });
    }),
  );
});
