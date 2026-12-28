import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import {
  type AliyunInstanceProduct,
  type AliyunInstanceSummary,
  type AliyunListInstancesResult,
  QuickTunnelError,
} from "@t3tools/contracts";
import * as Digest from "effect/crypto/Digest";
import * as Mac from "effect/crypto/Mac";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import { FetchHttpClient, HttpClient, HttpClientRequest } from "effect/http";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

export const DEFAULT_ALIYUN_REGIONS = [
  "cn-hangzhou",
  "cn-shanghai",
  "cn-beijing",
  "cn-shenzhen",
  "cn-guangzhou",
  "cn-chengdu",
  "cn-hongkong",
  "ap-southeast-1",
  "us-west-1",
] as const;

const ECS_API_VERSION = "2014-05-26";
const SWAS_API_VERSION = "2020-06-01";
const EMPTY_SHA256 = "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855";
const SAFE_REGION_PATTERN = /^[a-z0-9-]{3,32}$/;
const SAFE_INSTANCE_ID_PATTERN = /^[a-zA-Z0-9_-]{4,64}$/;
const RELAY_KEY_FILENAME = "ssh-relay-aliyun.ed25519";

const textEncoder = new TextEncoder();
const utf8 = (value: string) => textEncoder.encode(value);
const bytesToHex = (bytes: Uint8Array): string => Buffer.from(bytes).toString("hex");
const decodeUnknownJsonObject = Schema.decodeUnknownEffect(
  Schema.fromJsonString(Schema.Record(Schema.String, Schema.Unknown)),
);

export interface AliyunCredentials {
  readonly accessKeyId: string;
  readonly accessKeySecret: string;
}

export const maskAliyunAccessKeyId = (accessKeyId: string): string => {
  const trimmed = accessKeyId.trim();
  if (trimmed.length <= 8) return "****";
  return `${trimmed.slice(0, 4)}****${trimmed.slice(-4)}`;
};

const rfc3986Encode = (value: string): string =>
  encodeURIComponent(value).replace(
    /[!'()*]/g,
    (ch) => `%${ch.charCodeAt(0).toString(16).toUpperCase()}`,
  );

export const buildAcs3SignedRequest = Effect.fn("AliyunCloudRelay.buildAcs3SignedRequest")(
  function* (input: {
    readonly credentials: AliyunCredentials;
    readonly method: "GET" | "POST";
    readonly host: string;
    readonly action: string;
    readonly version: string;
    readonly query: Readonly<Record<string, string>>;
    readonly dateIso?: string;
    readonly nonce?: string;
  }) {
    return yield* Effect.gen(function* () {
      const digest = yield* Digest.Digest;
      const mac = yield* Mac.Mac;
      const random = yield* SecureRandom.SecureRandom;

      const dateIso =
        input.dateIso ?? DateTime.formatIso(yield* DateTime.now).replace(/\.\d{3}Z$/, "Z");
      const nonce = input.nonce ?? bytesToHex(yield* random.randomBytes(12));
      const canonicalQuery = Object.entries(input.query)
        .toSorted(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
        .map(([k, v]) => `${rfc3986Encode(k)}=${rfc3986Encode(v)}`)
        .join("&");

      const headersToSign: ReadonlyArray<readonly [string, string]> = [
        ["host", input.host],
        ["x-acs-action", input.action],
        ["x-acs-content-sha256", EMPTY_SHA256],
        ["x-acs-date", dateIso],
        ["x-acs-signature-nonce", nonce],
        ["x-acs-version", input.version],
      ];

      const canonicalHeaders = headersToSign.map(([k, v]) => `${k}:${v.trim()}\n`).join("");
      const signedHeaders = headersToSign.map(([k]) => k).join(";");
      const canonicalRequest = [
        input.method,
        "/",
        canonicalQuery,
        canonicalHeaders,
        signedHeaders,
        EMPTY_SHA256,
      ].join("\n");
      const canonicalHash = bytesToHex(
        yield* digest.digest(Digest.sha256, utf8(canonicalRequest)).pipe(Effect.orDie),
      );
      const stringToSign = `ACS3-HMAC-SHA256\n${canonicalHash}`;
      const hmacKey = yield* Mac.key(Mac.hmacSha256, utf8(input.credentials.accessKeySecret)).pipe(
        Effect.orDie,
      );
      const signature = bytesToHex(yield* mac.sign(hmacKey, utf8(stringToSign)).pipe(Effect.orDie));
      const authorization = `ACS3-HMAC-SHA256 Credential=${input.credentials.accessKeyId},SignedHeaders=${signedHeaders},Signature=${signature}`;

      const url = canonicalQuery
        ? `https://${input.host}/?${canonicalQuery}`
        : `https://${input.host}/`;

      return {
        url,
        headers: {
          Host: input.host,
          "x-acs-action": input.action,
          "x-acs-version": input.version,
          "x-acs-date": dateIso,
          "x-acs-signature-nonce": nonce,
          "x-acs-content-sha256": EMPTY_SHA256,
          Authorization: authorization,
          Accept: "application/json",
        },
      };
    }).pipe(Effect.provide(NodeCrypto.layer));
  },
);

const callAliyunApi = Effect.fn("AliyunCloudRelay.callApi")(function* (input: {
  readonly credentials: AliyunCredentials;
  readonly method: "GET" | "POST";
  readonly host: string;
  readonly action: string;
  readonly version: string;
  readonly query: Readonly<Record<string, string>>;
  readonly operation: string;
}) {
  const signed = yield* buildAcs3SignedRequest(input);
  const execute = Effect.gen(function* () {
    const httpClient = yield* HttpClient.HttpClient;
    const baseReq =
      input.method === "POST"
        ? HttpClientRequest.post(signed.url)
        : HttpClientRequest.get(signed.url);
    const req = HttpClientRequest.setHeaders(baseReq, signed.headers);
    const res = yield* httpClient.execute(req);
    const text = yield* res.text;
    return { status: res.status, ok: res.status >= 200 && res.status < 300, text };
  }).pipe(
    Effect.provide(FetchHttpClient.layer),
    Effect.mapError(
      (cause) =>
        new QuickTunnelError({
          operation: input.operation,
          detail: `Aliyun API request (${input.action}) failed: ${cause instanceof Error ? cause.message : String(cause)}`,
          cause,
        }),
    ),
  );

  const maybeResponse = yield* execute.pipe(Effect.timeoutOption("12 seconds"));
  if (Option.isNone(maybeResponse)) {
    return yield* new QuickTunnelError({
      operation: input.operation,
      detail: `Aliyun API request (${input.action}) timed out after 12 seconds.`,
    });
  }
  const response = maybeResponse.value;

  const parsed = yield* decodeUnknownJsonObject(response.text).pipe(
    Effect.orElseSucceed((): Record<string, unknown> => ({})),
  );

  if (!response.ok) {
    const code = typeof parsed.Code === "string" ? parsed.Code : `HTTP_${response.status}`;
    const message =
      typeof parsed.Message === "string"
        ? parsed.Message
        : response.text.slice(0, 240) || `HTTP ${response.status}`;
    return yield* new QuickTunnelError({
      operation: input.operation,
      detail: `Aliyun ${input.action} (${code}): ${message}`,
    });
  }
  return parsed;
});

const listEcsInRegion = Effect.fn("AliyunCloudRelay.listEcsInRegion")(function* (
  credentials: AliyunCredentials,
  regionId: string,
) {
  const data = yield* callAliyunApi({
    credentials,
    method: "POST",
    host: `ecs.${regionId}.aliyuncs.com`,
    action: "DescribeInstances",
    version: ECS_API_VERSION,
    query: { RegionId: regionId, PageSize: "50" },
    operation: "aliyunListInstances",
  });
  const instancesObj = data.Instances as
    | { readonly Instance?: ReadonlyArray<Record<string, unknown>> }
    | undefined;
  const rawList = Array.isArray(instancesObj?.Instance) ? instancesObj.Instance : [];
  return rawList.map((item): AliyunInstanceSummary => {
    const eip = (item.EipAddress as { readonly IpAddress?: unknown } | undefined)?.IpAddress;
    const pubIps = (
      item.PublicIpAddress as { readonly IpAddress?: ReadonlyArray<unknown> } | undefined
    )?.IpAddress;
    const publicIp =
      typeof eip === "string" && eip.trim()
        ? eip.trim()
        : Array.isArray(pubIps) && typeof pubIps[0] === "string"
          ? pubIps[0].trim()
          : null;
    const memory = typeof item.Memory === "number" ? item.Memory : null;
    const cpu = typeof item.Cpu === "number" ? item.Cpu : null;
    return {
      instanceId: String(item.InstanceId ?? ""),
      instanceName: String(item.InstanceName || item.HostName || item.InstanceId || ""),
      product: "ecs",
      regionId,
      publicIp,
      status: String(item.Status ?? "Unknown"),
      memoryMb: memory,
      cpu,
      osName: typeof item.OSName === "string" ? item.OSName : null,
    };
  });
});

const listSwasInRegion = Effect.fn("AliyunCloudRelay.listSwasInRegion")(function* (
  credentials: AliyunCredentials,
  regionId: string,
) {
  const data = yield* callAliyunApi({
    credentials,
    method: "POST",
    host: `swas.${regionId}.aliyuncs.com`,
    action: "ListInstances",
    version: SWAS_API_VERSION,
    query: { RegionId: regionId, PageSize: "50" },
    operation: "aliyunListInstances",
  });
  const rawList = Array.isArray(data.Instances)
    ? (data.Instances as ReadonlyArray<Record<string, unknown>>)
    : [];
  return rawList.map((item): AliyunInstanceSummary => {
    const spec = item.ResourceSpec as
      | { readonly Memory?: unknown; readonly Cpu?: unknown }
      | undefined;
    const memoryGb = typeof spec?.Memory === "number" ? spec.Memory : null;
    const cpu = typeof spec?.Cpu === "number" ? spec.Cpu : null;
    return {
      instanceId: String(item.InstanceId ?? ""),
      instanceName: String(item.InstanceName || item.InstanceId || ""),
      product: "swas",
      regionId,
      publicIp:
        typeof item.PublicIpAddress === "string" && item.PublicIpAddress.trim()
          ? item.PublicIpAddress.trim()
          : null,
      status: String(item.Status ?? "Unknown"),
      memoryMb: memoryGb !== null ? Math.round(memoryGb * 1024) : null,
      cpu,
      osName: typeof item.ImageId === "string" ? item.ImageId : null,
    };
  });
});

export const listAliyunInstances = Effect.fn("AliyunCloudRelay.listInstances")(function* (input: {
  readonly credentials: AliyunCredentials;
  readonly regionId?: string;
}) {
  const requestedRegion = input.regionId?.trim();
  if (requestedRegion && !SAFE_REGION_PATTERN.test(requestedRegion)) {
    return yield* new QuickTunnelError({
      operation: "aliyunListInstances",
      detail: "Invalid Aliyun region ID (example: cn-hangzhou).",
    });
  }
  const regions = requestedRegion ? [requestedRegion] : [...DEFAULT_ALIYUN_REGIONS];

  const authErrorRef = yield* Ref.make<QuickTunnelError | null>(null);
  const perRegion = yield* Effect.forEach(
    regions,
    (region) =>
      Effect.gen(function* () {
        const ecs = yield* listEcsInRegion(input.credentials, region).pipe(
          Effect.catch((err) =>
            Effect.gen(function* () {
              if (
                err.detail.includes("InvalidAccessKeyId") ||
                err.detail.includes("SignatureDoesNotMatch") ||
                err.detail.includes("Forbidden")
              ) {
                yield* Ref.set(authErrorRef, err);
              }
              return [] as ReadonlyArray<AliyunInstanceSummary>;
            }),
          ),
        );
        const swas = yield* listSwasInRegion(input.credentials, region).pipe(
          Effect.orElseSucceed((): ReadonlyArray<AliyunInstanceSummary> => []),
        );
        return [...ecs, ...swas];
      }),
    { concurrency: 6 },
  );

  const instances = perRegion
    .flat()
    .filter((item) => item.instanceId.length > 0)
    .toSorted((a, b) => {
      const aRunning = a.status.toLowerCase() === "running" ? 0 : 1;
      const bRunning = b.status.toLowerCase() === "running" ? 0 : 1;
      return aRunning - bRunning || a.regionId.localeCompare(b.regionId);
    });

  const authError = yield* Ref.get(authErrorRef);
  if (instances.length === 0 && authError !== null) {
    return yield* authError;
  }

  return {
    instances,
    scannedRegions: regions,
    maskedAccessKeyId: maskAliyunAccessKeyId(input.credentials.accessKeyId),
  } satisfies AliyunListInstancesResult;
});

const decodeBase64Safe = (value: unknown): string => {
  if (typeof value !== "string" || value.length === 0) return "";
  try {
    return Buffer.from(value, "base64").toString("utf8");
  } catch {
    return value;
  }
};

export const runAliyunCloudAssistantScript = Effect.fn("AliyunCloudRelay.runCloudAssistantScript")(
  function* (input: {
    readonly credentials: AliyunCredentials;
    readonly product: AliyunInstanceProduct;
    readonly regionId: string;
    readonly instanceId: string;
    readonly script: string;
    readonly operation: string;
  }) {
    if (!SAFE_REGION_PATTERN.test(input.regionId)) {
      return yield* new QuickTunnelError({
        operation: input.operation,
        detail: "Invalid Aliyun region ID.",
      });
    }
    if (!SAFE_INSTANCE_ID_PATTERN.test(input.instanceId)) {
      return yield* new QuickTunnelError({
        operation: input.operation,
        detail: "Invalid Aliyun instance ID.",
      });
    }

    const scriptBase64 = Buffer.from(input.script, "utf8").toString("base64");

    if (input.product === "ecs") {
      const host = `ecs.${input.regionId}.aliyuncs.com`;
      const runRes = yield* callAliyunApi({
        credentials: input.credentials,
        method: "POST",
        host,
        action: "RunCommand",
        version: ECS_API_VERSION,
        query: {
          RegionId: input.regionId,
          "InstanceId.1": input.instanceId,
          Type: "RunShellScript",
          CommandContent: scriptBase64,
          ContentEncoding: "Base64",
          Timeout: "45",
        },
        operation: input.operation,
      });
      const invokeId = typeof runRes.InvokeId === "string" ? runRes.InvokeId : "";
      if (!invokeId) {
        return yield* new QuickTunnelError({
          operation: input.operation,
          detail: "Aliyun Cloud Assistant did not return an InvokeId.",
        });
      }

      const attemptsRef = yield* Ref.make(0);
      while ((yield* Ref.get(attemptsRef)) < 25) {
        yield* Effect.sleep(Duration.millis(1200));
        yield* Ref.update(attemptsRef, (n) => n + 1);
        const pollRes = yield* callAliyunApi({
          credentials: input.credentials,
          method: "POST",
          host,
          action: "DescribeInvocationResults",
          version: ECS_API_VERSION,
          query: {
            RegionId: input.regionId,
            InvokeId: invokeId,
            InstanceId: input.instanceId,
          },
          operation: input.operation,
        });
        const results = (
          pollRes.Invocation as
            | {
                readonly InvocationResults?: {
                  readonly InvocationResult?: ReadonlyArray<Record<string, unknown>>;
                };
              }
            | undefined
        )?.InvocationResults?.InvocationResult;
        const item = Array.isArray(results) ? results[0] : undefined;
        const status = String(item?.InvocationStatus ?? "");
        if (
          status === "Success" ||
          status === "Failed" ||
          status === "Stopped" ||
          status === "Timeout" ||
          status === "Error"
        ) {
          const exitCode =
            typeof item?.ExitCode === "number" ? item.ExitCode : status === "Success" ? 0 : 1;
          const output = decodeBase64Safe(item?.Output);
          return {
            code: exitCode,
            stdout: output,
            stderr:
              exitCode === 0
                ? ""
                : String(item?.ErrorInfo ?? "") || output || `Cloud Assistant status: ${status}`,
          };
        }
      }

      return yield* new QuickTunnelError({
        operation: input.operation,
        detail: "Timed out waiting for Aliyun Cloud Assistant command result.",
      });
    }

    // SWAS (Lightweight Application Server)
    const host = `swas.${input.regionId}.aliyuncs.com`;
    const wrappedCommand = `printf '%s' '${scriptBase64}' | base64 -d | bash`;
    const runRes = yield* callAliyunApi({
      credentials: input.credentials,
      method: "POST",
      host,
      action: "RunCommand",
      version: SWAS_API_VERSION,
      query: {
        RegionId: input.regionId,
        InstanceId: input.instanceId,
        Type: "RunShellScript",
        CommandContent: wrappedCommand,
        Timeout: "45",
      },
      operation: input.operation,
    });
    const invokeId = typeof runRes.InvokeId === "string" ? runRes.InvokeId : "";
    if (!invokeId) {
      return yield* new QuickTunnelError({
        operation: input.operation,
        detail: "Aliyun SWAS RunCommand did not return an InvokeId.",
      });
    }

    const attemptsRef = yield* Ref.make(0);
    while ((yield* Ref.get(attemptsRef)) < 25) {
      yield* Effect.sleep(Duration.millis(1200));
      yield* Ref.update(attemptsRef, (n) => n + 1);
      const pollRes = yield* callAliyunApi({
        credentials: input.credentials,
        method: "POST",
        host,
        action: "DescribeInvocations",
        version: SWAS_API_VERSION,
        query: {
          RegionId: input.regionId,
          InstanceId: input.instanceId,
          InvokeId: invokeId,
        },
        operation: input.operation,
      });
      const list = Array.isArray(pollRes.Invocations)
        ? (pollRes.Invocations as ReadonlyArray<Record<string, unknown>>)
        : [];
      const item = list[0];
      const status = String(item?.InvocationStatus ?? "");
      if (
        status === "Success" ||
        status === "Failed" ||
        status === "Stopped" ||
        status === "Timeout" ||
        status === "Error"
      ) {
        const exitCode = status === "Success" ? 0 : 1;
        const output = decodeBase64Safe(item?.Output);
        return {
          code: exitCode,
          stdout: output,
          stderr: exitCode === 0 ? "" : output || `SWAS Cloud Assistant status: ${status}`,
        };
      }
    }

    return yield* new QuickTunnelError({
      operation: input.operation,
      detail: "Timed out waiting for Aliyun SWAS command result.",
    });
  },
);

export const ensureLocalAliyunRelayKeypair = Effect.fn("AliyunCloudRelay.ensureKeypair")(
  function* (input: {
    readonly fs: FileSystem.FileSystem;
    readonly path: Path.Path;
    readonly spawner: ChildProcessSpawner.ChildProcessSpawner["Service"];
    readonly stateDir: string;
    readonly sshKeygenPath: string;
  }) {
    const privateKeyPath = input.path.join(input.stateDir, RELAY_KEY_FILENAME);
    const publicKeyPath = `${privateKeyPath}.pub`;
    const existingPub = yield* input.fs
      .readFileString(publicKeyPath)
      .pipe(Effect.orElseSucceed(() => null));
    const existingPriv = yield* input.fs
      .stat(privateKeyPath)
      .pipe(Effect.orElseSucceed(() => null));
    if (
      existingPub &&
      existingPub.trim().startsWith("ssh-ed25519 ") &&
      existingPriv?.type === "File"
    ) {
      yield* input.fs.chmod(privateKeyPath, 0o600).pipe(Effect.ignore);
      return { privateKeyPath, publicKey: existingPub.trim() };
    }

    yield* input.fs.makeDirectory(input.stateDir, { recursive: true }).pipe(Effect.ignore);
    yield* input.fs.remove(privateKeyPath).pipe(Effect.ignore);
    yield* input.fs.remove(publicKeyPath).pipe(Effect.ignore);

    const genExit = yield* Effect.scoped(
      Effect.gen(function* () {
        const child = yield* input.spawner.spawn(
          ChildProcess.make(
            input.sshKeygenPath,
            ["-t", "ed25519", "-N", "", "-C", "t3-group-relay", "-f", privateKeyPath],
            { stdin: "ignore" },
          ),
        );
        let stderr = "";
        yield* child.stderr.pipe(
          Stream.decodeText(),
          Stream.runForEach((chunk) =>
            Effect.sync(() => {
              stderr += chunk;
            }),
          ),
        );
        const code = yield* child.exitCode;
        return { code, stderr };
      }),
    ).pipe(
      Effect.mapError(
        (cause) =>
          new QuickTunnelError({
            operation: "sshRelayOneClickEnable",
            detail: "Could not generate local Ed25519 keypair via ssh-keygen.",
            cause,
          }),
      ),
    );

    if (genExit.code !== 0) {
      return yield* new QuickTunnelError({
        operation: "sshRelayOneClickEnable",
        detail: genExit.stderr.trim() || `ssh-keygen exited with code ${genExit.code}.`,
      });
    }
    yield* input.fs.chmod(privateKeyPath, 0o600).pipe(Effect.ignore);
    const publicKey = yield* input.fs.readFileString(publicKeyPath).pipe(
      Effect.map((s) => s.trim()),
      Effect.mapError(
        (cause) =>
          new QuickTunnelError({
            operation: "sshRelayOneClickEnable",
            detail: "Could not read generated Ed25519 public key.",
            cause,
          }),
      ),
    );
    return { privateKeyPath, publicKey };
  },
);

export const buildAuthorizePublicKeyScript = (publicKey: string, sshUser: string): string => {
  const pubBase64 = Buffer.from(`${publicKey.trim()}\n`, "utf8").toString("base64");
  const targetHome = sshUser === "root" ? "/root" : `/home/${sshUser}`;
  return `
set -eu
HOME_DIR="${targetHome}"
mkdir -p "$HOME_DIR/.ssh"
chmod 700 "$HOME_DIR/.ssh"
AUTH_FILE="$HOME_DIR/.ssh/authorized_keys"
touch "$AUTH_FILE"
chmod 600 "$AUTH_FILE"
PUB_KEY=$(printf '%s' '${pubBase64}' | base64 -d)
if ! grep -Fqx "$PUB_KEY" "$AUTH_FILE"; then
  printf '%s\n' "$PUB_KEY" >> "$AUTH_FILE"
fi
if [ "${sshUser}" != "root" ] && id "${sshUser}" >/dev/null 2>&1; then
  chown -R "${sshUser}:${sshUser}" "$HOME_DIR/.ssh"
fi
echo "KEY_AUTHORIZED=1"
`;
};
