import { assert, describe, it } from "@effect/vitest";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import { ChildProcessSpawner } from "effect/process";

import * as DesktopEnvironment from "../app/DesktopEnvironment.ts";
import * as AppleSpeech from "./AppleSpeech.ts";

type HelperOutput = {
  stdout?: string;
  stderr?: string;
  exitCode: number;
};

function setup(result: HelperOutput, kernelRelease = "25.0.0", libraryExists = true) {
  const commands: Array<ReadonlyArray<string>> = [];
  const checkedPaths: string[] = [];
  const written: Uint8Array[] = [];
  const contexts: Array<AppleSpeech.AppleSpeechRunnerContext> = [];
  const spawner = ChildProcessSpawner.make(() => Effect.die("unexpected spawn in stubbed test"));
  const layer = AppleSpeech.layer.pipe(
    Layer.provide(
      Layer.mergeAll(
        Layer.succeed(HostProcess.KernelRelease, kernelRelease),
        Layer.succeed(HostProcess.ExecutablePath, "/Applications/Korus.app/Contents/MacOS/Korus"),
        Layer.succeed(HostProcess.Environment, {}),
        Layer.succeed(ChildProcessSpawner.ChildProcessSpawner, spawner),
        Layer.succeed(AppleSpeech.AppleSpeechRunnerFactory, (context) => {
          contexts.push(context);
          return (args) =>
            Effect.sync(() => {
              commands.push(args);
              return {
                code: result.exitCode,
                stdout: result.stdout ?? "",
                stderr: result.stderr ?? "",
              };
            });
        }),
        Layer.succeed(DesktopEnvironment.DesktopEnvironment, {
          platform: "darwin",
          dirname: "/app/app.asar/dist-electron",
          isPackaged: true,
          resourcesPath: "/app/Resources",
          path: { join: (...parts: string[]) => parts.join("/") },
        } as unknown as DesktopEnvironment.DesktopEnvironment["Service"]),
        FileSystem.layerNoop({
          exists: (path) =>
            Effect.sync(() => {
              checkedPaths.push(String(path));
              return libraryExists;
            }),
          makeTempFileScoped: () => Effect.succeed("/tmp/recording.wav"),
          writeFile: (_path, data) => Effect.sync(() => void written.push(data)),
        }),
      ),
    ),
  );
  return { commands, checkedPaths, written, contexts, layer };
}

describe("AppleSpeech", () => {
  it.effect.each([
    [
      { stdout: '{"value":"en-US"}', exitCode: 0 },
      { ok: true, value: "en-US" },
    ],
    [
      { stderr: "Locale not supported: xx\n", exitCode: 2 },
      { ok: false, code: "unsupported-locale" },
    ],
  ] as const)("maps library output %j to %j", ([output, expected]) => {
    const { layer, commands, checkedPaths } = setup(output);
    return Effect.gen(function* () {
      const speech = yield* AppleSpeech.AppleSpeech;
      assert.deepEqual(yield* speech.prepare("en-US"), expected);
      assert.deepEqual(commands, [["prepare", "en-US"]]);
      assert.deepInclude(checkedPaths, "/app/Resources/apple-speech/libkorus-apple-speech.dylib");
    }).pipe(Effect.provide(layer));
  });

  it.effect.each([
    ["25.0.0", 0, ["en-US", "fr-FR"], 1],
    ["24.6.0", 0, [], 0],
  ] as const)(
    "on Darwin %s resolves locales on library exit %i to %j with %i probe(s) across two calls",
    ([release, exitCode, expected, probes]) => {
      const { layer, commands } = setup({ stdout: '{"value":"en-US,fr-FR"}', exitCode }, release);
      return Effect.gen(function* () {
        const speech = yield* AppleSpeech.AppleSpeech;
        assert.deepEqual(yield* speech.supportedLocales, expected);
        assert.deepEqual(yield* speech.supportedLocales, expected);
        assert.lengthOf(commands, probes);
      }).pipe(Effect.provide(layer));
    },
  );

  it.effect("never falls back to a standalone process when the library is missing", () => {
    const { layer, commands } = setup(
      { stdout: '{"value":"en-US"}', exitCode: 0 },
      "25.0.0",
      false,
    );
    return Effect.gen(function* () {
      const speech = yield* AppleSpeech.AppleSpeech;
      assert.deepEqual(yield* speech.supportedLocales, []);
      assert.deepEqual(yield* speech.prepare("en-US"), { ok: false, code: "unavailable" });
      assert.deepEqual(commands, []);
    }).pipe(Effect.provide(layer));
  });

  it.effect("caches empty locales on unavailability without re-probing on every call", () => {
    const { layer, commands } = setup({
      stderr: "Speech transcription is not available.\n",
      exitCode: 3,
    });
    return Effect.gen(function* () {
      const speech = yield* AppleSpeech.AppleSpeech;
      assert.deepEqual(yield* speech.supportedLocales, []);
      assert.deepEqual(yield* speech.supportedLocales, []);
      assert.deepEqual(commands, [["available"]]);
    }).pipe(Effect.provide(layer));
  });

  it.effect("transcribes Float32 PCM through a 16-bit WAV file", () => {
    const { layer, commands, written } = setup({ stdout: '{"value":"hello"}', exitCode: 0 });
    // An unaligned Buffer view: Buffer.slice and subarray do not copy.
    const pcm = new Uint8Array(17);
    new DataView(pcm.buffer).setFloat32(1, 0, true);
    new DataView(pcm.buffer).setFloat32(5, 1, true);
    new DataView(pcm.buffer).setFloat32(9, -1, true);
    new DataView(pcm.buffer).setFloat32(13, 2, true);
    return Effect.gen(function* () {
      const result = yield* (yield* AppleSpeech.AppleSpeech).transcribe(
        "en-US",
        Buffer.from(pcm.buffer).subarray(1),
      );
      assert.deepEqual(result, { ok: true, value: "hello" });
      assert.deepEqual(commands, [["transcribe", "en-US", "/tmp/recording.wav"]]);
      const wav = new DataView(written[0]!.buffer);
      assert.equal(new TextDecoder().decode(written[0]!.subarray(0, 4)), "RIFF");
      assert.equal(wav.getUint16(20, true), 1);
      assert.equal(wav.getUint32(24, true), 16_000);
      assert.equal(wav.getUint16(34, true), 16);
      assert.equal(wav.getUint32(40, true), 8);
      assert.deepEqual(
        [0, 1, 2, 3].map((index) => wav.getInt16(44 + index * 2, true)),
        [0, 32767, -32767, 32767],
      );
    }).pipe(Effect.provide(layer));
  });

  it.effect("worker runner spawns the host executable with ELECTRON_RUN_AS_NODE", () =>
    Effect.gen(function* () {
      const spawned: Array<{
        readonly command: string;
        readonly args: ReadonlyArray<unknown>;
        readonly env: Record<string, unknown> | undefined;
      }> = [];
      const spawner = ChildProcessSpawner.make((command) => {
        if (command._tag === "StandardCommand") {
          spawned.push({
            command: command.command,
            args: command.args,
            env: command.options.env,
          });
        }
        return Effect.succeed({
          pid: ChildProcessSpawner.ProcessId(1),
          exitCode: Effect.succeed(ChildProcessSpawner.ExitCode(0)),
          isRunning: Effect.succeed(false),
          kill: () => Effect.void,
          stdin: undefined as never,
          stdout: Stream.make(new TextEncoder().encode('{"value":"en-US"}')),
          stderr: Stream.empty,
          all: Stream.empty,
          getInputFd: () => undefined as never,
          getOutputFd: () => Stream.empty,
        } as unknown as ChildProcessSpawner.ChildProcessHandle);
      });
      const runner = AppleSpeech.makeWorkerRunner({
        libraryPath: "/app/Resources/apple-speech/libkorus-apple-speech.dylib",
        workerPath: "/app/app.asar/dist-electron/speech/AppleSpeechWorker.cjs",
        executablePath: "/Applications/Korus.app/Contents/MacOS/Korus",
        hostEnvironment: { PATH: "/usr/bin" },
        spawner,
      });
      const result = yield* runner(["prepare", "en-US"]);
      assert.deepEqual(result, { code: 0, stdout: '{"value":"en-US"}', stderr: "" });
      assert.deepEqual(spawned, [
        {
          command: "/Applications/Korus.app/Contents/MacOS/Korus",
          args: [
            "/app/app.asar/dist-electron/speech/AppleSpeechWorker.cjs",
            "/app/Resources/apple-speech/libkorus-apple-speech.dylib",
            "prepare",
            "en-US",
          ],
          env: { PATH: "/usr/bin", ELECTRON_RUN_AS_NODE: "1" },
        },
      ]);
    }),
  );
});
