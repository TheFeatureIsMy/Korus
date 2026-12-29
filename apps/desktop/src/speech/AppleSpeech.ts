import type { DesktopAppleSpeechResult } from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

import * as DesktopEnvironment from "../app/DesktopEnvironment.ts";

const SAMPLE_RATE = 16_000;
const MAX_PCM_BYTES = SAMPLE_RATE * Float32Array.BYTES_PER_ELEMENT * 5 * 60;
const LOCALE_RETRY_COOLDOWN_MS = 60_000;
// Preparing a language for the first time downloads Apple's model.
const PREPARE_TIMEOUT = Duration.minutes(10);
const TRANSCRIBE_TIMEOUT = Duration.minutes(5);

const decodeOutput = Schema.decodeUnknownEffect(
  Schema.fromJsonString(Schema.Struct({ value: Schema.String })),
);

/** 16 kHz mono Float32 PCM to a 16-bit WAV that AVAudioFile reads. */
function encodeSpeechWav(pcmBytes: Uint8Array): Uint8Array {
  // Float32Array needs a 4-byte-aligned offset; copy a view that is not (Buffer.slice is a view).
  const aligned =
    pcmBytes.byteOffset % Float32Array.BYTES_PER_ELEMENT === 0
      ? pcmBytes
      : new Uint8Array(pcmBytes);
  const samples = new Float32Array(
    aligned.buffer,
    aligned.byteOffset,
    aligned.byteLength / Float32Array.BYTES_PER_ELEMENT,
  );
  const wav = new Uint8Array(44 + samples.length * 2);
  const view = new DataView(wav.buffer);
  const ascii = (offset: number, text: string) => {
    for (let index = 0; index < text.length; index++)
      view.setUint8(offset + index, text.charCodeAt(index));
  };
  ascii(0, "RIFF");
  view.setUint32(4, 36 + samples.length * 2, true);
  ascii(8, "WAVE");
  ascii(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, SAMPLE_RATE, true);
  view.setUint32(28, SAMPLE_RATE * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  ascii(36, "data");
  view.setUint32(40, samples.length * 2, true);
  samples.forEach((sample, index) => {
    const clamped = Number.isFinite(sample) ? Math.max(-1, Math.min(1, sample)) : 0;
    view.setInt16(44 + index * 2, Math.round(clamped * 0x7fff), true);
  });
  return wav;
}

export interface AppleSpeechRunOutput {
  readonly code: number;
  readonly stdout: string;
  readonly stderr: string;
}

export class AppleSpeechLibraryError extends Schema.TaggedError<AppleSpeechLibraryError>()(
  "AppleSpeechLibraryError",
  {
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    return "Apple Speech library failed to run.";
  }
}

export type AppleSpeechRunner = (
  args: readonly string[],
) => Effect.Effect<AppleSpeechRunOutput, AppleSpeechLibraryError>;

export interface AppleSpeechRunnerContext {
  readonly libraryPath: string;
  readonly workerPath: string;
  readonly executablePath: string;
  readonly hostEnvironment: typeof HostProcess.Environment.Service;
  readonly spawner: ChildProcessSpawner.ChildProcessSpawner["Service"];
}

// Run the dylib in a short-lived ELECTRON_RUN_AS_NODE child of the main Korus binary:
// avoids exec-spawning an unknown standalone helper executable while keeping native crashes
// isolated from Electron main and letting timeouts kill stuck operations cleanly.
export const makeWorkerRunner = ({
  libraryPath,
  workerPath,
  executablePath,
  hostEnvironment,
  spawner,
}: AppleSpeechRunnerContext): AppleSpeechRunner => {
  return (args) =>
    Effect.scoped(
      Effect.gen(function* () {
        const handle = yield* spawner.spawn(
          ChildProcess.make(executablePath, [workerPath, libraryPath, ...args], {
            stdin: "ignore",
            env: {
              ...hostEnvironment,
              ELECTRON_RUN_AS_NODE: "1",
            },
          }),
        );
        const [stdout, stderr, exitCode] = yield* Effect.all(
          [
            handle.stdout.pipe(Stream.decodeText(), Stream.mkString),
            handle.stderr.pipe(Stream.decodeText(), Stream.mkString),
            handle.exitCode,
          ],
          { concurrency: "unbounded" },
        );
        return { code: Number(exitCode), stdout, stderr };
      }),
    ).pipe(Effect.mapError((cause) => new AppleSpeechLibraryError({ cause })));
};

export const AppleSpeechRunnerFactory = Context.Reference<
  (context: AppleSpeechRunnerContext) => AppleSpeechRunner
>("@t3tools/desktop/speech/AppleSpeechRunnerFactory", {
  defaultValue: () => makeWorkerRunner,
});

export class AppleSpeech extends Context.Service<
  AppleSpeech,
  {
    readonly supportedLocales: Effect.Effect<readonly string[]>;
    readonly prepare: (locale: string) => Effect.Effect<DesktopAppleSpeechResult>;
    readonly transcribe: (
      locale: string,
      pcm: Uint8Array,
    ) => Effect.Effect<DesktopAppleSpeechResult>;
  }
>()("@t3tools/desktop/speech/AppleSpeech") {}

const unavailable: DesktopAppleSpeechResult = { ok: false, code: "unavailable" };
const failed: DesktopAppleSpeechResult = { ok: false, code: "failed" };
const emptyLocales: readonly string[] = [];

export const layer = Layer.effect(
  AppleSpeech,
  Effect.gen(function* () {
    const environment = yield* DesktopEnvironment.DesktopEnvironment;
    const fileSystem = yield* FileSystem.FileSystem;
    const kernelRelease = yield* HostProcess.KernelRelease;
    const executablePath = yield* HostProcess.ExecutablePath;
    const hostEnvironment = yield* HostProcess.Environment;
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    const runnerFactory = yield* AppleSpeechRunnerFactory;

    let runner: AppleSpeechRunner | undefined;
    // macOS 26 is Darwin 25, the library's minimum deployment target.
    if (environment.platform === "darwin" && Number.parseInt(kernelRelease, 10) >= 25) {
      const candidate = environment.isPackaged
        ? environment.path.join(
            environment.resourcesPath,
            "apple-speech",
            "libkorus-apple-speech.dylib",
          )
        : environment.path.join(
            environment.rootDir,
            "native",
            "apple-speech",
            "build",
            environment.processArch,
            "libkorus-apple-speech.dylib",
          );
      if (yield* fileSystem.exists(candidate).pipe(Effect.orElseSucceed(() => false))) {
        const workerPath = environment.path.join(
          environment.dirname,
          "speech",
          "AppleSpeechWorker.cjs",
        );
        runner = runnerFactory({
          libraryPath: candidate,
          workerPath,
          executablePath,
          hostEnvironment,
          spawner,
        });
      }
    }

    const run = (args: readonly string[], timeout: Duration.Input) =>
      Effect.suspend(() =>
        runner === undefined
          ? Effect.succeed(unavailable)
          : runner(args).pipe(
              Effect.flatMap(
                ({ code, stdout, stderr }): Effect.Effect<DesktopAppleSpeechResult, never> => {
                  switch (code) {
                    case 0:
                      return decodeOutput(stdout).pipe(
                        Effect.map((parsed) => ({ ok: true as const, value: parsed.value })),
                        Effect.orElseSucceed(() => failed),
                      );
                    case 2:
                      return Effect.succeed({ ok: false as const, code: "unsupported-locale" });
                    case 3:
                      return Effect.succeed(unavailable);
                    default:
                      return Effect.logWarning("Apple Speech library failed", {
                        exitCode: code,
                        stderr: stderr.trim(),
                      }).pipe(Effect.as(failed));
                  }
                },
              ),
              Effect.catch((cause) =>
                Effect.logWarning("Apple Speech library did not run", { cause }).pipe(
                  Effect.as(failed),
                ),
              ),
            ),
      ).pipe(Effect.timeoutOrElse({ duration: timeout, orElse: () => Effect.succeed(failed) }));

    let locales: readonly string[] | undefined;
    let retryAfterMs = 0;
    const supportedLocales = Effect.suspend(() =>
      locales === undefined
        ? Effect.flatMap(Clock.currentTimeMillis, (now) =>
            now < retryAfterMs
              ? Effect.succeed(locales ?? emptyLocales)
              : run(["available"], Duration.seconds(10)).pipe(
                  Effect.map((result) => {
                    if (result.ok) locales = result.value.split(",").filter(Boolean);
                    else if (result.code === "unavailable") locales = [];
                    else retryAfterMs = now + LOCALE_RETRY_COOLDOWN_MS;
                    return locales ?? emptyLocales;
                  }),
                ),
          )
        : Effect.succeed(locales),
    );

    const pending = new Map<string, Effect.Effect<DesktopAppleSpeechResult>>();
    const preparePermit = yield* Semaphore.make(1);
    const getPendingPrepare = Effect.fn("AppleSpeech.getPendingPrepare")(function* (
      locale: string,
    ) {
      const existing = pending.get(locale);
      if (existing) return existing;
      const preparation = yield* Effect.cached(
        run(["prepare", locale], PREPARE_TIMEOUT).pipe(
          Effect.ensuring(Effect.sync(() => pending.delete(locale))),
        ),
      );
      pending.set(locale, preparation);
      return preparation;
    }, preparePermit.withPermits(1));

    return AppleSpeech.of({
      supportedLocales,
      prepare: Effect.fn("AppleSpeech.prepare")(function* (locale) {
        return yield* yield* getPendingPrepare(locale);
      }),
      transcribe: Effect.fn("AppleSpeech.transcribe")(function* (locale, pcm) {
        if (
          pcm.byteLength === 0 ||
          pcm.byteLength > MAX_PCM_BYTES ||
          pcm.byteLength % Float32Array.BYTES_PER_ELEMENT !== 0
        )
          return failed;
        return yield* Effect.scoped(
          Effect.gen(function* () {
            const file = yield* fileSystem.makeTempFileScoped({ suffix: ".wav" });
            yield* fileSystem.writeFile(file, encodeSpeechWav(pcm));
            return yield* run(["transcribe", locale, file], TRANSCRIBE_TIMEOUT);
          }),
        ).pipe(Effect.orElseSucceed(() => failed));
      }),
    });
  }),
);
