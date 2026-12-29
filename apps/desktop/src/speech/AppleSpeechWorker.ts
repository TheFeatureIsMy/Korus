// Dedicated ELECTRON_RUN_AS_NODE worker that loads libkorus-apple-speech.dylib so
// native Speech/AVFoundation crashes stay isolated from Electron main and timeouts can kill it.
const LIBRARY_NAME = "korus-apple-speech";
const OUT_BUFFER_BYTES = 4 * 1024 * 1024;

function writeAndExit(code: number, text: string): void {
  const exitCode = Number.isInteger(code) && code >= 0 && code <= 255 ? code : 1;
  const stream = exitCode === 0 ? process.stdout : process.stderr;
  if (text.length > 0) {
    stream.write(text, () => process.exit(exitCode));
  } else {
    process.exit(exitCode);
  }
}

async function run(): Promise<void> {
  const [, , libraryPath, command = "", arg1 = "", arg2 = ""] = process.argv;
  if (!libraryPath || !command) {
    writeAndExit(64, "Usage: AppleSpeechWorker <libraryPath> <command> [arg1] [arg2]\n");
    return;
  }

  const { DataType, load, open } = await import("ffi-rs");
  open({ library: LIBRARY_NAME, path: libraryPath });

  const out = Buffer.alloc(OUT_BUFFER_BYTES);
  const code = Number(
    load({
      library: LIBRARY_NAME,
      funcName: "korus_apple_speech_run",
      retType: DataType.I32,
      paramsType: [
        DataType.U8Array,
        DataType.U8Array,
        DataType.U8Array,
        DataType.U8Array,
        DataType.I32,
      ],
      paramsValue: [
        Buffer.from(`${command}\0`, "utf8"),
        Buffer.from(`${arg1}\0`, "utf8"),
        Buffer.from(`${arg2}\0`, "utf8"),
        out,
        out.byteLength,
      ],
    }),
  );

  const end = out.indexOf(0);
  const text = out.subarray(0, end === -1 ? out.length : end).toString("utf8");
  writeAndExit(code, text);
}

void run().catch((error: unknown) => {
  const message = error instanceof Error ? (error.stack ?? error.message) : String(error);
  writeAndExit(1, `${message}\n`);
});
