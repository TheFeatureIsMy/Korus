// @effect-diagnostics nodeBuiltinImport:off -- Runs the same shell command electron-updater would, without blocking.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";

import { AppImageUpdater, autoUpdater, DebUpdater, MacUpdater } from "electron-updater";

type AutoUpdater = typeof autoUpdater;
type SpawnLog = (cmd: string, args?: Array<string>, ...rest: Array<unknown>) => Promise<boolean>;

// Electron holds the AppImage runtime's keepalive pipe and some files without O_CLOEXEC; a
// relaunched AppImage inherits them, so old runtimes and FUSE mounts never exit. bash (AppRun
// already needs it; dash cannot close multi-digit fds) closes them before exec'ing the AppImage.
// -p skips BASH_ENV and exported functions in the helper only; the AppImage still receives both.
const CLOSE_INHERITED_FDS_THEN_EXEC =
  'for fd in /proc/self/fd/*; do fd=${fd##*/}; case $fd in *[!0-9]*|[012]) ;; *) eval "exec $fd>&-" ;; esac; done; exec "$@"';

const relaunchWithoutInheritedDescriptors = (updater: AppImageUpdater) => {
  const spawnLog = (AppImageUpdater.prototype as unknown as { spawnLog: SpawnLog }).spawnLog;
  (updater as unknown as { spawnLog: SpawnLog }).spawnLog = function (cmd, args = [], ...rest) {
    return spawnLog.call(
      this,
      "bash",
      ["-p", "-c", CLOSE_INHERITED_FDS_THEN_EXEC, cmd, cmd, ...args],
      ...rest,
    );
  };
};

interface DebUpdaterInternals {
  readonly installerPath: string | null;
  readonly downloadedUpdateHelper: { readonly downloadedFileInfo: unknown } | null;
  quitAndInstallCalled: boolean;
  readonly app: { relaunch: () => void };
  readonly _logger: {
    info: (message: string) => void;
    warn: (message: string) => void;
    error: (message: string) => void;
  };
  hasCommand: (cmd: string) => boolean;
  detectPackageManager: (pms: Array<string>) => string;
  runCommandWithSudoIfNeeded: (commandWithArgs: Array<string>) => string;
  spawnSyncLog: (cmd: string, args?: Array<string>, env?: object) => string;
  sanitizeEnvPath: (envPath: string) => string;
  doInstall: (options: { readonly isForceRunAfter: boolean }) => boolean;
}

// DebUpdater runs pkexec/sudo and dpkg through spawnSync, which freezes the main thread for the
// whole polkit prompt and install. This resolves the exact command it would run (sudo choice,
// quoting, PATH sanitizing) and runs it asynchronously instead.
const runWithSudoInBackground = (updater: DebUpdaterInternals, commandWithArgs: Array<string>) => {
  let resolved: { cmd: string; args: Array<string> } | undefined;
  updater.spawnSyncLog = function (cmd, args = [], env) {
    if (cmd === "command") return DebUpdater.prototype["spawnSyncLog"].call(this, cmd, args, env);
    resolved = { cmd, args };
    return "";
  };
  try {
    updater.runCommandWithSudoIfNeeded(commandWithArgs);
  } finally {
    delete (updater as Partial<DebUpdaterInternals>).spawnSyncLog;
  }
  const { cmd, args } = resolved!;
  updater._logger.info(`Executing: ${cmd} with args: ${args}`);
  return new Promise<void>((resolve, reject) => {
    const child = NodeChildProcess.spawn(cmd, args, {
      env: { ...process.env, PATH: updater.sanitizeEnvPath(process.env.PATH ?? "") },
      shell: true,
      stdio: ["ignore", "ignore", "pipe"],
    });
    let stderr = "";
    child.stderr?.on("data", (chunk) => {
      stderr += String(chunk);
    });
    child.once("error", reject);
    child.once("close", (status) => {
      if (status === 0) return resolve();
      updater._logger.error(stderr);
      reject(new Error(`Command ${cmd} exited with code ${status}`));
    });
  });
};

const installDebInBackground = async (
  updater: DebUpdaterInternals,
  isSilent: boolean,
  isForceRunAfter: boolean,
) => {
  if (updater.quitAndInstallCalled) return;
  const installerPath = updater.installerPath;
  if (installerPath === null || updater.downloadedUpdateHelper?.downloadedFileInfo == null) {
    throw new Error("No update filepath provided, can't quit and install");
  }
  if (!updater.hasCommand("dpkg") && !updater.hasCommand("apt")) {
    throw new Error("Neither dpkg nor apt command found. Cannot install .deb package.");
  }
  // Only the first command is recorded: the runner never throws, so upstream's fallback never runs.
  let install: Array<string> | undefined;
  DebUpdater.installWithCommandRunner(
    updater.detectPackageManager(["dpkg", "apt"]) as "dpkg" | "apt",
    installerPath,
    (commandWithArgs) => {
      install ??= commandWithArgs;
    },
    updater._logger,
  );
  updater.quitAndInstallCalled = true;
  try {
    await runWithSudoInBackground(updater, install!).catch((error) => {
      if (install![0] !== "dpkg") throw error;
      updater._logger.warn(String(error instanceof Error ? error.message : error));
      updater._logger.warn(
        "dpkg installation failed, trying to fix broken dependencies with apt-get",
      );
      return runWithSudoInBackground(updater, ["apt-get", "install", "-f", "-y"]);
    });
  } finally {
    updater.quitAndInstallCalled = false;
  }
  // The package is installed; let electron-updater's own quitAndInstall relaunch and quit.
  updater.doInstall = function ({ isForceRunAfter }) {
    if (isForceRunAfter) this.app.relaunch();
    return true;
  };
  try {
    (updater as unknown as DebUpdater).quitAndInstall(isSilent, isForceRunAfter);
  } finally {
    delete (updater as Partial<DebUpdaterInternals>).doInstall;
  }
};

interface MacUpdaterInternals {
  readonly app: { quit: () => void };
  readonly downloadedUpdateHelper: { readonly file: string | null } | null;
  readonly _logger?: {
    info: (message: string) => void;
    warn: (message: string) => void;
    error: (message: string) => void;
  } | null;
  updateDownloaded: (zipFileInfo: unknown, event: unknown) => Promise<Array<string>>;
  dispatchUpdateDownloaded: (event: unknown) => void;
}

const patchedUnsignedMacUpdaters = new WeakSet<object>();
const unsignedMacBundleCache = new Map<string, boolean>();

export function resolveMacAppBundlePath(execPath: string): string | null {
  const match = execPath.match(/^(.*\.app)\/Contents\/MacOS\/[^/]+$/);
  return match?.[1] ?? null;
}

export function isUnsignedMacCodesignOutput(output: string): boolean {
  if (/Signature=adhoc/i.test(output)) return true;
  return !output.includes("Authority=Developer ID Application:");
}

function isUnsignedMacAppBundle(execPath: string): boolean {
  const bundlePath = resolveMacAppBundlePath(execPath);
  if (bundlePath === null) return false;
  const cached = unsignedMacBundleCache.get(bundlePath);
  if (cached !== undefined) return cached;

  const result = NodeChildProcess.spawnSync("codesign", ["-dv", "--verbose=2", bundlePath], {
    encoding: "utf8",
  });
  const unsigned =
    result.status !== 0 ||
    isUnsignedMacCodesignOutput(`${result.stdout ?? ""}\n${result.stderr ?? ""}`);
  unsignedMacBundleCache.set(bundlePath, unsigned);
  return unsigned;
}

// Squirrel.Mac rejects unsigned or ad-hoc signed macOS bundles on setFeedURL/install.
// Keep electron-updater's download + SHA-512 verification, and replace only the final handoff.
const patchUnsignedMacDownload = (updater: MacUpdaterInternals) => {
  if (patchedUnsignedMacUpdaters.has(updater)) return;
  patchedUnsignedMacUpdaters.add(updater);
  updater.updateDownloaded = async (_zipFileInfo, event) => {
    updater.dispatchUpdateDownloaded(event);
    return [];
  };
};

const extractMacUpdateZip = (zipPath: string, extractDir: string) =>
  new Promise<void>((resolve, reject) => {
    const child = NodeChildProcess.spawn("ditto", ["-x", "-k", zipPath, extractDir], {
      stdio: ["ignore", "ignore", "pipe"],
    });
    let stderr = "";
    child.stderr?.on("data", (chunk) => {
      stderr += String(chunk);
    });
    child.once("error", reject);
    child.once("close", (status) => {
      if (status === 0) return resolve();
      reject(new Error(`ditto exited with code ${status}: ${stderr.trim()}`));
    });
  });

const UNSIGNED_MAC_SWAP_SCRIPT = [
  'OLD_PID="$1"',
  'TARGET_APP="$2"',
  'STAGED_APP="$3"',
  'STAGING_DIR="$4"',
  'RELAUNCH="$5"',
  'BACKUP_APP="${TARGET_APP}.update-backup.$$"',
  "i=0",
  'while [ "$i" -lt 150 ] && kill -0 "$OLD_PID" 2>/dev/null; do',
  "  sleep 0.1",
  "  i=$((i + 1))",
  "done",
  'rm -rf "$BACKUP_APP"',
  'if [ -d "$TARGET_APP" ]; then',
  '  mv "$TARGET_APP" "$BACKUP_APP" || exit 1',
  "fi",
  'if mv "$STAGED_APP" "$TARGET_APP"; then',
  '  rm -rf "$BACKUP_APP" "$STAGING_DIR"',
  '  if [ "$RELAUNCH" = "1" ]; then',
  '    open -n "$TARGET_APP"',
  "  fi",
  "else",
  '  if [ -d "$BACKUP_APP" ] && [ ! -d "$TARGET_APP" ]; then',
  '    mv "$BACKUP_APP" "$TARGET_APP"',
  "  fi",
  "  exit 1",
  "fi",
].join("\n");

const installUnsignedMacUpdate = async (updater: MacUpdaterInternals, isForceRunAfter: boolean) => {
  const zipPath = updater.downloadedUpdateHelper?.file;
  if (!zipPath || !NodeFS.existsSync(zipPath)) {
    throw new Error("No downloaded update archive found for unsigned macOS install.");
  }
  const appBundlePath = resolveMacAppBundlePath(process.execPath);
  if (appBundlePath === null) {
    throw new Error("Could not determine the running macOS .app bundle path.");
  }

  const extractDir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "korus-update-"));
  let stagedAppPath: string;
  try {
    await extractMacUpdateZip(zipPath, extractDir);
    const preferredName = NodePath.basename(appBundlePath);
    const entries = NodeFS.readdirSync(extractDir);
    const matchedName =
      entries.find((entry) => entry === preferredName) ??
      entries.find((entry) => entry.endsWith(".app"));
    if (!matchedName) {
      throw new Error("Downloaded update archive did not contain a .app bundle.");
    }
    stagedAppPath = NodePath.join(extractDir, matchedName);
  } catch (error) {
    NodeFS.rmSync(extractDir, { recursive: true, force: true });
    throw error;
  }

  const parentDir = NodePath.dirname(appBundlePath);
  let canSwapInPlace = false;
  try {
    NodeFS.accessSync(parentDir, NodeFS.constants.W_OK);
    canSwapInPlace = true;
  } catch {
    canSwapInPlace = false;
  }

  if (!canSwapInPlace) {
    updater._logger?.warn(
      `Directory ${parentDir} is not writable; revealing extracted update in Finder.`,
    );
    const reveal = NodeChildProcess.spawn("open", ["-R", stagedAppPath], {
      detached: true,
      stdio: "ignore",
    });
    reveal.unref();
    updater.app.quit();
    return;
  }

  updater._logger?.info(`Swapping unsigned macOS bundle ${appBundlePath} from ${stagedAppPath}`);
  const swapper = NodeChildProcess.spawn(
    "/bin/sh",
    [
      "-c",
      UNSIGNED_MAC_SWAP_SCRIPT,
      "korus-updater",
      String(process.pid),
      appBundlePath,
      stagedAppPath,
      extractDir,
      isForceRunAfter ? "1" : "0",
    ],
    {
      detached: true,
      stdio: "ignore",
    },
  );
  swapper.unref();
  updater.app.quit();
};

export type ElectronUpdaterFeedUrl = Parameters<AutoUpdater["setFeedURL"]>[0];

export class ElectronUpdaterCheckForUpdatesError extends Schema.TaggedError<ElectronUpdaterCheckForUpdatesError>()(
  "ElectronUpdaterCheckForUpdatesError",
  {
    channel: Schema.NullOr(Schema.String),
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    return `Electron updater failed to check for updates on channel ${this.channel ?? "default"}.`;
  }
}

export class ElectronUpdaterDownloadUpdateError extends Schema.TaggedError<ElectronUpdaterDownloadUpdateError>()(
  "ElectronUpdaterDownloadUpdateError",
  {
    channel: Schema.NullOr(Schema.String),
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    return `Electron updater failed to download the update on channel ${this.channel ?? "default"}.`;
  }
}

export class ElectronUpdaterQuitAndInstallError extends Schema.TaggedError<ElectronUpdaterQuitAndInstallError>()(
  "ElectronUpdaterQuitAndInstallError",
  {
    channel: Schema.NullOr(Schema.String),
    isSilent: Schema.Boolean,
    isForceRunAfter: Schema.Boolean,
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    return `Electron updater failed to quit and install the update on channel ${this.channel ?? "default"} (silent: ${this.isSilent}, force run after: ${this.isForceRunAfter}).`;
  }
}

export const ElectronUpdaterError = Schema.Union([
  ElectronUpdaterCheckForUpdatesError,
  ElectronUpdaterDownloadUpdateError,
  ElectronUpdaterQuitAndInstallError,
]);
export type ElectronUpdaterError = typeof ElectronUpdaterError.Type;

export class ElectronUpdater extends Context.Service<
  ElectronUpdater,
  {
    readonly setFeedURL: (options: ElectronUpdaterFeedUrl) => Effect.Effect<void>;
    readonly setAutoDownload: (value: boolean) => Effect.Effect<void>;
    readonly setAutoInstallOnAppQuit: (value: boolean) => Effect.Effect<void>;
    readonly setChannel: (channel: string) => Effect.Effect<void>;
    readonly setAllowPrerelease: (value: boolean) => Effect.Effect<void>;
    readonly allowDowngrade: Effect.Effect<boolean>;
    readonly setAllowDowngrade: (value: boolean) => Effect.Effect<void>;
    readonly setFullChangelog: (value: boolean) => Effect.Effect<void>;
    readonly setDisableDifferentialDownload: (value: boolean) => Effect.Effect<void>;
    readonly checkForUpdates: Effect.Effect<void, ElectronUpdaterCheckForUpdatesError>;
    readonly downloadUpdate: Effect.Effect<void, ElectronUpdaterDownloadUpdateError>;
    readonly quitAndInstall: (options: {
      readonly isSilent: boolean;
      readonly isForceRunAfter: boolean;
    }) => Effect.Effect<void, ElectronUpdaterQuitAndInstallError>;
    readonly on: <Args extends ReadonlyArray<unknown>>(
      eventName: string,
      listener: (...args: Args) => void,
    ) => Effect.Effect<void, never, Scope.Scope>;
  }
>()("@t3tools/desktop/electron/ElectronUpdater") {}

/** @public */
export const make = ElectronUpdater.of({
  setFeedURL: Effect.fn("ElectronUpdater.setFeedURL")(function (options) {
    return Effect.suspend(() => {
      autoUpdater.setFeedURL(options);
      return Effect.void;
    });
  }),
  setAutoDownload: Effect.fn("ElectronUpdater.setAutoDownload")(function (value) {
    return Effect.suspend(() => {
      autoUpdater.autoDownload = value;
      return Effect.void;
    });
  }),
  setAutoInstallOnAppQuit: Effect.fn("ElectronUpdater.setAutoInstallOnAppQuit")(function (value) {
    return Effect.suspend(() => {
      autoUpdater.autoInstallOnAppQuit = value;
      return Effect.void;
    });
  }),
  setChannel: Effect.fn("ElectronUpdater.setChannel")(function (channel) {
    return Effect.suspend(() => {
      autoUpdater.channel = channel;
      return Effect.void;
    });
  }),
  setAllowPrerelease: Effect.fn("ElectronUpdater.setAllowPrerelease")(function (value) {
    return Effect.suspend(() => {
      autoUpdater.allowPrerelease = value;
      return Effect.void;
    });
  }),
  allowDowngrade: Effect.sync(() => autoUpdater.allowDowngrade),
  setAllowDowngrade: Effect.fn("ElectronUpdater.setAllowDowngrade")(function (value) {
    return Effect.suspend(() => {
      autoUpdater.allowDowngrade = value;
      return Effect.void;
    });
  }),
  setFullChangelog: Effect.fn("ElectronUpdater.setFullChangelog")(function (value) {
    return Effect.suspend(() => {
      autoUpdater.fullChangelog = value;
      return Effect.void;
    });
  }),
  setDisableDifferentialDownload: Effect.fn("ElectronUpdater.setDisableDifferentialDownload")(
    function (value) {
      return Effect.suspend(() => {
        autoUpdater.disableDifferentialDownload = value;
        return Effect.void;
      });
    },
  ),
  checkForUpdates: Effect.suspend(() => {
    const channel = autoUpdater.channel;
    return Effect.tryPromise({
      try: () => autoUpdater.checkForUpdates(),
      catch: (cause) => new ElectronUpdaterCheckForUpdatesError({ channel, cause }),
    }).pipe(Effect.asVoid);
  }),
  downloadUpdate: Effect.suspend(() => {
    const channel = autoUpdater.channel;
    if (autoUpdater instanceof MacUpdater && isUnsignedMacAppBundle(process.execPath)) {
      patchUnsignedMacDownload(autoUpdater as unknown as MacUpdaterInternals);
    }
    return Effect.tryPromise({
      try: () => autoUpdater.downloadUpdate(),
      catch: (cause) => new ElectronUpdaterDownloadUpdateError({ channel, cause }),
    }).pipe(Effect.asVoid);
  }),
  quitAndInstall: Effect.fn("ElectronUpdater.quitAndInstall")(function ({
    isSilent,
    isForceRunAfter,
  }) {
    return Effect.suspend(() => {
      const channel = autoUpdater.channel;
      if (autoUpdater instanceof AppImageUpdater) relaunchWithoutInheritedDescriptors(autoUpdater);
      if (autoUpdater instanceof DebUpdater) {
        const updater = autoUpdater as unknown as DebUpdaterInternals;
        return Effect.tryPromise({
          try: () => installDebInBackground(updater, isSilent, isForceRunAfter),
          catch: (cause) =>
            new ElectronUpdaterQuitAndInstallError({
              channel,
              isSilent,
              isForceRunAfter,
              cause,
            }),
        });
      }
      if (autoUpdater instanceof MacUpdater && isUnsignedMacAppBundle(process.execPath)) {
        const updater = autoUpdater as unknown as MacUpdaterInternals;
        return Effect.tryPromise({
          try: () => installUnsignedMacUpdate(updater, isForceRunAfter),
          catch: (cause) =>
            new ElectronUpdaterQuitAndInstallError({
              channel,
              isSilent,
              isForceRunAfter,
              cause,
            }),
        });
      }
      return Effect.try({
        try: () => autoUpdater.quitAndInstall(isSilent, isForceRunAfter),
        catch: (cause) =>
          new ElectronUpdaterQuitAndInstallError({
            channel,
            isSilent,
            isForceRunAfter,
            cause,
          }),
      });
    });
  }),
  on: Effect.fn("ElectronUpdater.on")(function (eventName, listener) {
    const eventTarget = autoUpdater as unknown as {
      on: (eventName: string, listener: (...args: Array<unknown>) => void) => void;
      removeListener: (eventName: string, listener: (...args: Array<unknown>) => void) => void;
    };
    const untypedListener = listener as unknown as (...args: Array<unknown>) => void;
    return Effect.acquireRelease(
      Effect.sync(() => {
        eventTarget.on(eventName, untypedListener);
      }),
      () =>
        Effect.sync(() => {
          eventTarget.removeListener(eventName, untypedListener);
        }),
    ).pipe(Effect.asVoid);
  }),
});

export const layer = Layer.succeed(ElectronUpdater, make);
