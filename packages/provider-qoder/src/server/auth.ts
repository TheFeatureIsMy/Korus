import {
  ProviderSetupError,
  type ProviderAuthInteraction,
  type ProviderAuthMethod,
  type ProviderInstanceId,
} from "@t3tools/contracts";
import * as ProviderHost from "@t3tools/provider-core/server/ProviderHost";
import * as ProviderAuthFlow from "@t3tools/provider-core/server/providerAuthFlow";
import type { ProviderAuthFlowContext } from "@t3tools/provider-core/server/providerAuthFlow";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import type { QoderSettings } from "../settings.ts";
import { resolveQoderBinary } from "./acpSupport.ts";
import { checkQoderProviderStatus } from "./status.ts";

const AUTH_URL_PATTERN = /https?:\/\/[^\s"'<>`]+/gi;
const CAPTURE_POLL_INTERVAL = "150 millis";
const isProviderSetupError = Schema.is(ProviderSetupError);

const QODER_AUTH_METHODS: ReadonlyArray<ProviderAuthMethod> = [
  {
    id: "qoder-cli",
    name: "Qoder account",
    description: "Sign in to Qoder in your browser via `qodercli login`.",
    type: "agent",
  },
];

export const extractQoderAuthUrl = (text: string): string | null => {
  const matches = text.match(AUTH_URL_PATTERN);
  if (!matches) return null;
  for (const rawMatch of matches) {
    const cleaned = rawMatch.replace(/[.,);:!?]+$/g, "");
    if (cleaned.startsWith("http://") || cleaned.startsWith("https://")) {
      return cleaned;
    }
  }
  return null;
};

const setupError = (
  instanceId: ProviderInstanceId,
  operation: string,
  detail: string,
  cause?: unknown,
) =>
  new ProviderSetupError({
    instanceId,
    operation,
    detail,
    ...(cause !== undefined ? { cause } : {}),
  });

const normalizeProcessEnv = (env: NodeJS.ProcessEnv): Record<string, string | undefined> => {
  const result: Record<string, string | undefined> = {};
  for (const [key, value] of Object.entries(env)) {
    if (value !== undefined) {
      result[key] = value;
    }
  }
  return result;
};

const createBrowserCaptureShims = Effect.fn("qoder.createBrowserCaptureShims")(function* (input: {
  readonly fs: FileSystem.FileSystem;
  readonly path: Path.Path;
  readonly platform: NodeJS.Platform;
  readonly captureDir: string;
}) {
  const captureFile = input.path.join(input.captureDir, "auth-url.txt");
  const binDir = input.path.join(input.captureDir, "bin");
  yield* input.fs.makeDirectory(binDir, { recursive: true });

  if (input.platform === "win32") {
    const browserCmd = input.path.join(binDir, "xcode-browser-capture.cmd");
    yield* input.fs.writeFileString(browserCmd, `@echo off\r\necho %~1>"${captureFile}"\r\n`);
    return {
      captureFile,
      binDir,
      browserCommand: browserCmd,
    };
  }

  const posixScript = `#!/bin/sh\nfor arg in "$@"; do\n  case "$arg" in\n    http://*|https://*)\n      printf '%s\\n' "$arg" > "${captureFile}"\n      exit 0\n      ;;\n  esac\ndone\nexit 0\n`;
  const browserSh = input.path.join(binDir, "xcode-browser-capture.sh");
  const openShim = input.path.join(binDir, "open");
  const xdgOpenShim = input.path.join(binDir, "xdg-open");

  for (const target of [browserSh, openShim, xdgOpenShim]) {
    yield* input.fs.writeFileString(target, posixScript);
    yield* input.fs.chmod(target, 0o755);
  }

  return {
    captureFile,
    binDir,
    browserCommand: browserSh,
  };
});

const publishBrowserUrl = Effect.fn("qoder.publishBrowserUrl")(function* (
  publishedRef: Ref.Ref<string | null>,
  setInteraction: (interaction: ProviderAuthInteraction) => Effect.Effect<void>,
  url: string,
) {
  const shouldPublish = yield* Ref.modify(publishedRef, (current) =>
    current === url ? [false, current] : [true, url],
  );
  if (!shouldPublish) return;
  yield* setInteraction({
    type: "browser",
    id: "qoder-browser",
    url,
    requiresConsent: false,
  });
});

export interface MakeQoderAuthOptions {
  readonly instanceId: ProviderInstanceId;
  readonly credentialKey: string;
  readonly getSettings: Effect.Effect<QoderSettings>;
  readonly environment: NodeJS.ProcessEnv;
  readonly homeDirectory: string;
  readonly onChanged: Effect.Effect<void>;
}

export const makeQoderAuth = Effect.fn("makeQoderAuth")(function* (options: MakeQoderAuthOptions) {
  const host = yield* ProviderHost.ProviderHost;
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const platform = yield* HostProcess.Platform;

  const authenticate = Effect.fn("qoder.auth.authenticate")(
    function* (_methodId: string, context: ProviderAuthFlowContext) {
      const settings = yield* options.getSettings;
      const binaryPath = yield* resolveQoderBinary({
        configuredBinaryPath: settings.binaryPath,
        environment: options.environment,
      }).pipe(
        Effect.provideService(HostProcess.Platform, platform),
        Effect.provideService(HostProcess.Environment, options.environment),
        Effect.provideService(HostProcess.HomeDirectory, options.homeDirectory),
        Effect.provideService(FileSystem.FileSystem, fs),
        Effect.provideService(Path.Path, path),
      );

      if (!binaryPath) {
        return yield* setupError(
          options.instanceId,
          "authenticate",
          "Qoder CLI (`qodercli`) is not installed or could not be found.",
        );
      }

      const checkedAt = DateTime.formatIso(yield* DateTime.now);
      const initialProbe = yield* checkQoderProviderStatus({
        settings,
        environment: options.environment,
        homeDirectory: options.homeDirectory,
      }).pipe(
        Effect.provideService(ProviderHost.ProviderHost, host),
        Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
        Effect.provideService(FileSystem.FileSystem, fs),
        Effect.provideService(Path.Path, path),
        Effect.orElseSucceed(() => null),
      );
      if (initialProbe && initialProbe.auth.status === "authenticated") {
        yield* options.onChanged;
        return;
      }

      yield* Effect.scoped(
        Effect.gen(function* () {
          const captureDir = yield* fs.makeTempDirectoryScoped({ prefix: "xcode-qoder-auth-" });
          const shims = yield* createBrowserCaptureShims({
            fs,
            path,
            platform,
            captureDir,
          });
          const pathSep = platform === "win32" ? ";" : ":";
          const currentPath = options.environment.PATH ?? "";
          const childEnv = {
            ...normalizeProcessEnv(options.environment),
            BROWSER: shims.browserCommand,
            PATH: currentPath ? `${shims.binDir}${pathSep}${currentPath}` : shims.binDir,
          };

          const command = ChildProcess.make(binaryPath, ["login"], {
            env: childEnv,
            extendEnv: false,
            stdin: "ignore",
          });
          const child = yield* spawner.spawn(command).pipe(
            Effect.mapError((cause) =>
              setupError(
                options.instanceId,
                "authenticate",
                `Failed to launch Qoder login (\`${binaryPath} login\` at ${checkedAt}).`,
                cause,
              ),
            ),
          );

          const publishedUrlRef = yield* Ref.make<string | null>(null);
          const outputLinesRef = yield* Ref.make<Array<string>>([]);

          const inspectChunk = Effect.fn("qoder.auth.inspectChunk")(function* (chunk: string) {
            yield* Ref.update(outputLinesRef, (lines) => {
              const next = [...lines, chunk];
              return next.length > 40 ? next.slice(-40) : next;
            });
            const url = extractQoderAuthUrl(chunk);
            if (url) {
              yield* publishBrowserUrl(publishedUrlRef, context.setInteraction, url);
            }
          });

          const stdoutFiber = yield* child.stdout.pipe(
            Stream.decodeText(),
            Stream.runForEach(inspectChunk),
            Effect.ignore,
            Effect.forkScoped,
          );
          const stderrFiber = yield* child.stderr.pipe(
            Stream.decodeText(),
            Stream.runForEach(inspectChunk),
            Effect.ignore,
            Effect.forkScoped,
          );

          const capturePollFiber = yield* Effect.forever(
            Effect.gen(function* () {
              const captured = yield* fs
                .readFileString(shims.captureFile)
                .pipe(Effect.orElseSucceed(() => ""));
              const url = extractQoderAuthUrl(captured);
              if (url) {
                yield* publishBrowserUrl(publishedUrlRef, context.setInteraction, url);
              }
              yield* Effect.sleep(CAPTURE_POLL_INTERVAL);
            }),
          ).pipe(Effect.forkScoped);

          const exitCode = yield* child.exitCode.pipe(
            Effect.mapError((cause) =>
              setupError(options.instanceId, "authenticate", "Qoder sign-in failed.", cause),
            ),
          );

          yield* Fiber.interrupt(capturePollFiber);
          yield* Fiber.await(stdoutFiber);
          yield* Fiber.await(stderrFiber);

          const finalCaptured = yield* fs
            .readFileString(shims.captureFile)
            .pipe(Effect.orElseSucceed(() => ""));
          const finalUrl = extractQoderAuthUrl(finalCaptured);
          if (finalUrl) {
            yield* publishBrowserUrl(publishedUrlRef, context.setInteraction, finalUrl);
          }

          if (exitCode !== 0) {
            const outputTail = (yield* Ref.get(outputLinesRef)).join("").trim();
            return yield* setupError(
              options.instanceId,
              "authenticate",
              outputTail
                ? `Qoder sign-in failed (${exitCode}): ${outputTail.slice(-300)}`
                : `Qoder sign-in exited with code ${exitCode}.`,
            );
          }

          yield* context.verifying;
          yield* options.onChanged;
        }),
      );
    },
    (effect) =>
      effect.pipe(
        Effect.provideService(FileSystem.FileSystem, fs),
        Effect.provideService(Path.Path, path),
        Effect.mapError((cause) =>
          isProviderSetupError(cause)
            ? cause
            : setupError(options.instanceId, "authenticate", "Qoder sign-in failed.", cause),
        ),
      ),
  );

  return yield* ProviderAuthFlow.make({
    instanceId: options.instanceId,
    credentialBinding: {
      owner: "provider",
      key: options.credentialKey,
    },
    methods: Effect.succeed(QODER_AUTH_METHODS),
    defaultMethodId: "qoder-cli",
    authenticate,
    logout: Effect.undefined,
  });
});
