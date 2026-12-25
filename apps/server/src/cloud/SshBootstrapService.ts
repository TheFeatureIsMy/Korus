import {
  SshBootstrapError,
  type SshBootstrapInspectResult,
  type SshBootstrapRunResult,
  type SshBootstrapTargetInput,
} from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

const SAFE_SSH_TOKEN_PATTERN = /^[A-Za-z0-9._:@-]+$/;
const INSPECT_TIMEOUT = "20 seconds";
const BOOTSTRAP_TIMEOUT = "90 seconds";

const shellSingleQuote = (value: string): string => `'${value.replace(/'/g, `'\\''`)}'`;

export const formatSshDestination = (input: {
  readonly host: string;
  readonly username?: string | undefined;
}): string => {
  const host = input.host.trim();
  const username = input.username?.trim();
  if (!host || host.startsWith("-") || !SAFE_SSH_TOKEN_PATTERN.test(host)) {
    throw new Error(`Invalid SSH host: ${host}`);
  }
  if (username !== undefined && username.length > 0) {
    if (username.startsWith("-") || !SAFE_SSH_TOKEN_PATTERN.test(username) || username.includes("@")) {
      throw new Error(`Invalid SSH username: ${username}`);
    }
    return host.includes("@") ? host : `${username}@${host}`;
  }
  return host;
};

export const buildSshOneLinerCommand = (input: SshBootstrapTargetInput): string => {
  const destination = formatSshDestination({ host: input.host, username: input.username });
  const sshPort = input.port ?? 22;
  const remotePort = input.remotePort ?? 3773;
  const installCmd = input.installCommand?.trim() || "npm install -g t3";
  const remoteScript = [
    "set -e",
    `if ! command -v t3 >/dev/null 2>&1; then ${installCmd}; fi`,
    `if ! curl -fsS http://127.0.0.1:${remotePort}/api/health >/dev/null 2>&1; then nohup t3 --port ${remotePort} --host 127.0.0.1 >/tmp/t3-remote.log 2>&1 </dev/null & sleep 2; fi`,
    "t3 auth pairing create",
  ].join("; ");
  const portFlag = sshPort !== 22 ? `-p ${sshPort} ` : "";
  return `ssh ${portFlag}${destination} ${shellSingleQuote(remoteScript)}`;
};

export const parseSshInspectOutput = (
  stdout: string,
): {
  readonly remoteOs: string | null;
  readonly nodeVersion: string | null;
  readonly serverInstalled: boolean;
  readonly serverBinary: string | null;
  readonly cloudflaredInstalled: boolean;
  readonly tailscaleInstalled: boolean;
} => {
  const values = new Map<string, string>();
  for (const rawLine of stdout.split(/\r?\n/)) {
    const idx = rawLine.indexOf("=");
    if (idx <= 0) continue;
    const key = rawLine.slice(0, idx).trim().toUpperCase();
    const val = rawLine.slice(idx + 1).trim();
    values.set(key, val);
  }
  const serverBinary = values.get("T3") || null;
  const cloudflared = values.get("CLOUDFLARED") || "";
  const tailscale = values.get("TAILSCALE") || "";
  return {
    remoteOs: values.get("OS") || null,
    nodeVersion: values.get("NODE") || null,
    serverInstalled: Boolean(serverBinary),
    serverBinary,
    cloudflaredInstalled: cloudflared.length > 0,
    tailscaleInstalled: tailscale.length > 0,
  };
};

export const parseSshPairingOutput = (
  output: string,
): {
  readonly pairingUrl: string | null;
  readonly pairingCode: string | null;
  readonly serverBinary: string | null;
} => {
  const urlMatch =
    output.match(/pairingUrl:\s*(https?:\/\/[^\s"'<>]+)/i) ??
    output.match(/https?:\/\/[^\s"'<>]*pair[^\s"'<>]*/i);
  const codeMatch =
    output.match(/pairingCode:\s*([A-Za-z0-9-]{4,32})/i) ??
    output.match(/\bcode[:=]\s*([A-Z0-9]{4,}-[A-Z0-9]{4,})\b/i);
  const binMatch = output.match(/SERVER_BIN=(.+)/);
  return {
    pairingUrl: urlMatch ? (urlMatch[1] ?? urlMatch[0]) : null,
    pairingCode: codeMatch ? codeMatch[1] ?? null : null,
    serverBinary: binMatch?.[1]?.trim() || null,
  };
};

export interface SshBootstrapServiceShape {
  readonly inspect: (
    input: SshBootstrapTargetInput,
  ) => Effect.Effect<SshBootstrapInspectResult, SshBootstrapError>;
  readonly run: (
    input: SshBootstrapTargetInput,
  ) => Effect.Effect<SshBootstrapRunResult, SshBootstrapError>;
}

const unconfiguredSshBootstrapError = () =>
  new SshBootstrapError({
    operation: "inspect",
    detail: "SshBootstrapService is not configured in this runtime.",
  });

export class SshBootstrapService extends Context.Reference<SshBootstrapServiceShape>(
  "t3/cloud/SshBootstrapService",
  {
    defaultValue: () => ({
      inspect: () => Effect.fail(unconfiguredSshBootstrapError()),
      run: () => Effect.fail(unconfiguredSshBootstrapError()),
    }),
  },
) {}

const runSshScript = Effect.fn("SshBootstrap.runSshScript")(function* (input: {
  readonly spawner: ChildProcessSpawner.ChildProcessSpawner["Service"];
  readonly destination: string;
  readonly sshPort: number;
  readonly remoteScript: string;
  readonly timeout: "20 seconds" | "90 seconds";
  readonly operation: string;
}) {
  const args = [
    "-o",
    "BatchMode=yes",
    "-o",
    "ConnectTimeout=8",
    "-o",
    "StrictHostKeyChecking=accept-new",
    ...(input.sshPort !== 22 ? ["-p", String(input.sshPort)] : []),
    "--",
    input.destination,
    input.remoteScript,
  ];

  const execEffect = Effect.scoped(
    Effect.gen(function* () {
      const child = yield* input.spawner.spawn(
        ChildProcess.make("ssh", args, { stdin: "ignore" }),
      );
      let stdout = "";
      let stderr = "";
      yield* child.stdout.pipe(
        Stream.decodeText(),
        Stream.runForEach((chunk) =>
          Effect.sync(() => {
            stdout += chunk;
          }),
        ),
      );
      yield* child.stderr.pipe(
        Stream.decodeText(),
        Stream.runForEach((chunk) =>
          Effect.sync(() => {
            stderr += chunk;
          }),
        ),
      );
      const code = yield* child.exitCode;
      return { code, stdout, stderr };
    }),
  ).pipe(
    Effect.mapError(
      (cause) =>
        new SshBootstrapError({
          operation: input.operation,
          detail: `Failed to execute ssh command for ${input.destination}.`,
          cause,
        }),
    ),
  );

  const maybeResult = yield* execEffect.pipe(Effect.timeoutOption(input.timeout));
  if (Option.isNone(maybeResult)) {
    return yield* new SshBootstrapError({
      operation: input.operation,
      detail: `SSH ${input.operation} to ${input.destination} timed out after ${input.timeout}.`,
    });
  }
  return maybeResult.value;
});

const validateTargetAndBuildCommand = (
  input: SshBootstrapTargetInput,
  operation: string,
): Effect.Effect<
  { readonly destination: string; readonly sshPort: number; readonly oneLinerCommand: string },
  SshBootstrapError
> =>
  Effect.try({
    try: () => ({
      destination: formatSshDestination({ host: input.host, username: input.username }),
      sshPort: input.port ?? 22,
      oneLinerCommand: buildSshOneLinerCommand(input),
    }),
    catch: (cause) =>
      new SshBootstrapError({
        operation,
        detail: cause instanceof Error ? cause.message : "Invalid SSH target.",
        cause,
      }),
  });

export const make = Effect.gen(function* () {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const lock = yield* Semaphore.make(1);

  return {
    inspect: Effect.fn("SshBootstrapService.inspect")(function* (input: SshBootstrapTargetInput) {
      const { destination, sshPort, oneLinerCommand } = yield* validateTargetAndBuildCommand(
        input,
        "inspect",
      );

      const inspectScript = [
        "echo OS=$(uname -srm 2>/dev/null || echo unknown)",
        "echo NODE=$(node -v 2>/dev/null || true)",
        "echo T3=$(command -v t3 2>/dev/null || true)",
        "echo CLOUDFLARED=$(command -v cloudflared 2>/dev/null || true)",
        "echo TAILSCALE=$(command -v tailscale 2>/dev/null || true)",
      ].join("; ");

      const result = yield* runSshScript({
        spawner,
        destination,
        sshPort,
        remoteScript: inspectScript,
        timeout: INSPECT_TIMEOUT,
        operation: "inspect",
      });

      if (result.code !== 0) {
        return {
          target: destination,
          reachable: false,
          remoteOs: null,
          nodeVersion: null,
          serverInstalled: false,
          serverBinary: null,
          cloudflaredInstalled: false,
          tailscaleInstalled: false,
          oneLinerCommand,
          detail: result.stderr.trim() || result.stdout.trim() || `SSH exited with code ${result.code}.`,
        } satisfies SshBootstrapInspectResult;
      }

      const parsed = parseSshInspectOutput(result.stdout);
      return {
        target: destination,
        reachable: true,
        remoteOs: parsed.remoteOs,
        nodeVersion: parsed.nodeVersion,
        serverInstalled: parsed.serverInstalled,
        serverBinary: parsed.serverBinary,
        cloudflaredInstalled: parsed.cloudflaredInstalled,
        tailscaleInstalled: parsed.tailscaleInstalled,
        oneLinerCommand,
        detail: null,
      } satisfies SshBootstrapInspectResult;
    }),

    run: Effect.fn("SshBootstrapService.run")(function* (input: SshBootstrapTargetInput) {
      return yield* lock.withPermit(
        Effect.gen(function* () {
          const { destination, sshPort, oneLinerCommand } = yield* validateTargetAndBuildCommand(
            input,
            "run",
          );
          const remotePort = input.remotePort ?? 3773;
          const installCmd = input.installCommand?.trim() || "npm install -g t3";

          const bootstrapScript = [
            "set -e",
            `if ! command -v t3 >/dev/null 2>&1; then ${installCmd}; fi`,
            'echo "SERVER_BIN=$(command -v t3 2>/dev/null || true)"',
            `if ! curl -fsS http://127.0.0.1:${remotePort}/api/health >/dev/null 2>&1; then nohup t3 --port ${remotePort} --host 127.0.0.1 >/tmp/t3-remote.log 2>&1 </dev/null & sleep 2; fi`,
            "t3 auth pairing create",
          ].join("; ");

          const result = yield* runSshScript({
            spawner,
            destination,
            sshPort,
            remoteScript: bootstrapScript,
            timeout: BOOTSTRAP_TIMEOUT,
            operation: "run",
          });

          const combinedOutput = [result.stdout.trim(), result.stderr.trim()]
            .filter((part) => part.length > 0)
            .join("\n");
          const parsed = parseSshPairingOutput(combinedOutput);

          return {
            target: destination,
            ok: result.code === 0,
            pairingUrl: parsed.pairingUrl,
            pairingCode: parsed.pairingCode,
            serverBinary: parsed.serverBinary,
            output: combinedOutput,
            oneLinerCommand,
            error:
              result.code === 0
                ? null
                : result.stderr.trim() || `SSH bootstrap exited with code ${result.code}.`,
          } satisfies SshBootstrapRunResult;
        }),
      );
    }),
  } satisfies SshBootstrapServiceShape;
});

export const layer = Layer.effect(SshBootstrapService, make);
