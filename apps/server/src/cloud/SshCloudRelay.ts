import {
  QuickTunnelError,
  type SshRelayConfig,
  type SshRelayExposureScope,
  type SshRelayProbeResult,
  type SshRelayProvisionInput,
  type SshRelayProvisionResult,
  type SshRelayProxyKind,
  type SshRelayRecommendedStrategy,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

const DEFAULT_SSH_PORT = 22;
const DEFAULT_REMOTE_PORT = 18773;
const DEFAULT_PUBLIC_HTTP_PORT = 8080;
const NGINX_RELAY_FILENAME = "t3-group-relay.conf";
const CADDY_BLOCK_BEGIN = "# T3-GROUP-RELAY-BEGIN";
const CADDY_BLOCK_END = "# T3-GROUP-RELAY-END";

const SAFE_HOST_PATTERN = /^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,252}$/;
const SAFE_USER_PATTERN = /^[a-zA-Z0-9._-]{1,64}$/;
const SAFE_DOMAIN_PATTERN =
  /^[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?(?:\.[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?)+$/;
const SAFE_PATH_PATTERN = /^[~a-zA-Z0-9._/+-]{1,512}$/;

export interface NormalizedSshRelayConfig {
  readonly host: string;
  readonly user: string | undefined;
  readonly port: number;
  readonly identityFile: string | undefined;
  readonly remotePort: number;
  readonly publicDomain: string | undefined;
  readonly useHttps: boolean;
  readonly publicHttpPort: number;
  readonly exposureScope: SshRelayExposureScope;
}

const stripSchemeAndSlash = (raw: string): string =>
  raw
    .trim()
    .replace(/^https?:\/\//i, "")
    .replace(/\/.*$/, "")
    .replace(/:.*$/, "")
    .trim();

export const validateAndNormalizeSshRelayConfig = Effect.fn("SshCloudRelay.validateConfig")(
  function* (config: SshRelayConfig, operation: string) {
    const host = config.host.trim();
    if (!SAFE_HOST_PATTERN.test(host) || host.startsWith("-")) {
      return yield* new QuickTunnelError({
        operation,
        detail: "Invalid SSH host. Use an IP address, hostname, or ~/.ssh/config alias.",
      });
    }

    const user = config.user?.trim() || undefined;
    if (user && (!SAFE_USER_PATTERN.test(user) || user.startsWith("-"))) {
      return yield* new QuickTunnelError({
        operation,
        detail: "Invalid SSH username.",
      });
    }

    const identityFile = config.identityFile?.trim() || undefined;
    if (
      identityFile &&
      (!SAFE_PATH_PATTERN.test(identityFile) ||
        identityFile.startsWith("-") ||
        identityFile.includes(".."))
    ) {
      return yield* new QuickTunnelError({
        operation,
        detail: "Invalid SSH identity file path.",
      });
    }

    const rawDomain = config.publicDomain?.trim();
    const publicDomain = rawDomain ? stripSchemeAndSlash(rawDomain) : undefined;
    if (publicDomain && !SAFE_DOMAIN_PATTERN.test(publicDomain)) {
      return yield* new QuickTunnelError({
        operation,
        detail: "Invalid public domain. Example: group.example.com",
      });
    }

    const port = config.port ?? DEFAULT_SSH_PORT;
    const remotePort = config.remotePort ?? DEFAULT_REMOTE_PORT;
    const publicHttpPort = config.publicHttpPort ?? DEFAULT_PUBLIC_HTTP_PORT;
    const useHttps = publicDomain ? (config.useHttps ?? true) : false;
    const exposureScope: SshRelayExposureScope = config.exposureScope ?? "group-guest-only";

    return {
      host,
      user,
      port,
      identityFile,
      remotePort,
      publicDomain,
      useHttps,
      publicHttpPort,
      exposureScope,
    } satisfies NormalizedSshRelayConfig;
  },
);

export const validateRemoteFilePath = Effect.fn("SshCloudRelay.validateRemoteFilePath")(function* (
  rawPath: string | undefined,
  label: string,
  operation: string,
) {
  const trimmed = rawPath?.trim();
  if (!trimmed) return undefined;
  if (!trimmed.startsWith("/") || !SAFE_PATH_PATTERN.test(trimmed) || trimmed.includes("..")) {
    return yield* new QuickTunnelError({
      operation,
      detail: `Invalid ${label} path: must be an absolute path without spaces or shell characters.`,
    });
  }
  return trimmed;
});

export const resolveSshRelayPublicUrl = (config: NormalizedSshRelayConfig): string => {
  if (config.publicDomain) {
    return `${config.useHttps ? "https" : "http"}://${config.publicDomain}`;
  }
  const portSuffix = config.publicHttpPort === 80 ? "" : `:${config.publicHttpPort}`;
  return `http://${config.host}${portSuffix}`;
};

export const resolveSshDestination = (config: NormalizedSshRelayConfig): string =>
  config.user ? `${config.user}@${config.host}` : config.host;

export const expandTildePath = (filePath: string, homeDir: string | undefined): string => {
  if (filePath.startsWith("~/") && homeDir) {
    return `${homeDir.replace(/\/+$/, "")}/${filePath.slice(2)}`;
  }
  return filePath;
};

export const buildSshConnectionArgs = (
  config: NormalizedSshRelayConfig,
  homeDir: string | undefined,
): ReadonlyArray<string> => [
  "-o",
  "BatchMode=yes",
  "-o",
  "ConnectTimeout=10",
  "-o",
  "ServerAliveInterval=30",
  "-o",
  "ServerAliveCountMax=3",
  "-o",
  "StrictHostKeyChecking=accept-new",
  ...(config.port !== DEFAULT_SSH_PORT ? ["-p", String(config.port)] : []),
  ...(config.identityFile ? ["-i", expandTildePath(config.identityFile, homeDir)] : []),
];

export const buildSshReverseTunnelArgs = (
  config: NormalizedSshRelayConfig,
  localPort: number,
  homeDir: string | undefined,
): ReadonlyArray<string> => [
  "-N",
  "-T",
  "-o",
  "ExitOnForwardFailure=yes",
  ...buildSshConnectionArgs(config, homeDir),
  "-R",
  `127.0.0.1:${config.remotePort}:127.0.0.1:${localPort}`,
  "--",
  resolveSshDestination(config),
];

export const renderNginxRelayConfig = (input: {
  readonly config: NormalizedSshRelayConfig;
  readonly sslCertPath?: string | null;
  readonly sslKeyPath?: string | null;
}): string => {
  const { config, sslCertPath, sslKeyPath } = input;
  const hasCerts = Boolean(sslCertPath && sslKeyPath);
  const serverName = config.publicDomain ?? "_";
  const upstream = `http://127.0.0.1:${config.remotePort}`;
  const listenLines = config.publicDomain
    ? hasCerts
      ? [
          "    listen 443 ssl http2;",
          "    listen 80;",
          `    ssl_certificate ${sslCertPath};`,
          `    ssl_certificate_key ${sslKeyPath};`,
        ]
      : ["    listen 80;"]
    : [`    listen ${config.publicHttpPort};`];

  const locationBlocks =
    config.exposureScope === "group-guest-only"
      ? [
          "    # Group guest SSE stream & remote local-agent bridge (unbuffered long-lived stream)",
          "    location ^~ /api/group-guest/ {",
          `        proxy_pass ${upstream};`,
          "        proxy_http_version 1.1;",
          "        proxy_set_header Host $host;",
          "        proxy_set_header X-Forwarded-Proto $scheme;",
          "        proxy_set_header X-Real-IP $remote_addr;",
          '        proxy_set_header Connection "";',
          "        proxy_buffering off;",
          "        proxy_cache off;",
          "        proxy_read_timeout 3600s;",
          "        proxy_send_timeout 3600s;",
          "    }",
          "",
          "    # Group guest page & static assets only",
          "    location ~ ^/(group-guest|assets/|favicon|icon|manifest) {",
          `        proxy_pass ${upstream};`,
          "        proxy_http_version 1.1;",
          "        proxy_set_header Host $host;",
          "        proxy_set_header X-Forwarded-Proto $scheme;",
          "        proxy_set_header X-Real-IP $remote_addr;",
          "    }",
          "",
          "    # Block host admin UI, /ws, and other routes from public internet",
          "    location / {",
          "        return 404;",
          "    }",
        ]
      : [
          "    # Full reverse proxy (WebSocket + SSE unbuffered)",
          "    location / {",
          `        proxy_pass ${upstream};`,
          "        proxy_http_version 1.1;",
          "        proxy_set_header Host $host;",
          "        proxy_set_header X-Forwarded-Proto $scheme;",
          "        proxy_set_header X-Real-IP $remote_addr;",
          "        proxy_set_header Upgrade $http_upgrade;",
          '        proxy_set_header Connection "upgrade";',
          "        proxy_buffering off;",
          "        proxy_cache off;",
          "        proxy_read_timeout 3600s;",
          "        proxy_send_timeout 3600s;",
          "    }",
        ];

  return [
    "# Managed by T3 Code SSH Cloud Relay",
    "# Isolated file: never modifies existing services on this server.",
    "server {",
    ...listenLines,
    `    server_name ${serverName};`,
    "",
    ...locationBlocks,
    "}",
    "",
  ].join("\n");
};

export const renderCaddyRelayBlock = (config: NormalizedSshRelayConfig): string => {
  const siteAddress = config.publicDomain
    ? config.useHttps
      ? config.publicDomain
      : `http://${config.publicDomain}`
    : `:${config.publicHttpPort}`;
  const upstream = `127.0.0.1:${config.remotePort}`;
  const body =
    config.exposureScope === "group-guest-only"
      ? [
          "    @group_public {",
          "        path /group-guest /group-guest/* /api/group-guest/* /assets/* /favicon* /icon* /manifest*",
          "    }",
          "    handle @group_public {",
          `        reverse_proxy ${upstream} {`,
          "            flush_interval -1",
          "            header_up Host {host}",
          "            header_up X-Forwarded-Proto {scheme}",
          "        }",
          "    }",
          "    handle {",
          "        respond 404",
          "    }",
        ]
      : [
          `    reverse_proxy ${upstream} {`,
          "        flush_interval -1",
          "        header_up Host {host}",
          "        header_up X-Forwarded-Proto {scheme}",
          "    }",
        ];

  return [CADDY_BLOCK_BEGIN, `${siteAddress} {`, ...body, "}", CADDY_BLOCK_END, ""].join("\n");
};

export const renderCloudflaredManualInstructions = (input: {
  readonly config: NormalizedSshRelayConfig;
  readonly cloudflaredConfigPath: string | null;
}): string => {
  const hostLabel = input.config.publicDomain ?? "group.your-domain.com";
  const upstream = `http://127.0.0.1:${input.config.remotePort}`;
  const lines = [
    `1. In Cloudflare Zero Trust -> Networks -> Tunnels -> your existing Tunnel -> Public Hostname -> Add:`,
    `   - Hostname: ${hostLabel}`,
    `   - Service: HTTP -> ${upstream}`,
  ];
  if (input.config.exposureScope === "group-guest-only") {
    lines.push(
      `2. (Recommended) Add a Cloudflare WAF Custom Rule on ${hostLabel} to block paths not starting with /group-guest, /api/group-guest/, or /assets/.`,
    );
  }
  if (input.cloudflaredConfigPath) {
    lines.push(
      `Note: Local cloudflared config detected at ${input.cloudflaredConfigPath}. If you manage ingress locally, add:\n  - hostname: ${hostLabel}\n    service: ${upstream}`,
    );
  }
  lines.push(`3. Click "Start Tunnel" below to open the SSH reverse tunnel from this Mac.`);
  return lines.join("\n");
};

const REMOTE_PROBE_SCRIPT = (remotePort: number) => `
set -u
printf 'HOSTNAME=%s\n' "$(hostname 2>/dev/null || echo unknown)"
if [ -r /etc/os-release ]; then
  OS_NAME=$(grep -m1 '^PRETTY_NAME=' /etc/os-release | cut -d= -f2- | tr -d '"')
  printf 'OS_PRETTY=%s\n' "$OS_NAME"
fi
if [ -r /proc/meminfo ]; then
  MEM_TOTAL_KB=$(awk '/^MemTotal:/ {print $2; exit}' /proc/meminfo)
  MEM_AVAIL_KB=$(awk '/^MemAvailable:/ {print $2; exit}' /proc/meminfo)
  printf 'MEM_TOTAL_MB=%s\n' "$((MEM_TOTAL_KB / 1024))"
  printf 'MEM_AVAIL_MB=%s\n' "$((MEM_AVAIL_KB / 1024))"
fi
if [ "$(id -u)" = "0" ]; then
  printf 'IS_ROOT=1\nCAN_SUDO=1\n'
else
  printf 'IS_ROOT=0\n'
  if command -v sudo >/dev/null 2>&1 && sudo -n true >/dev/null 2>&1; then
    printf 'CAN_SUDO=1\n'
  else
    printf 'CAN_SUDO=0\n'
  fi
fi
if command -v nginx >/dev/null 2>&1; then
  printf 'HAS_NGINX=1\n'
  if pgrep -x nginx >/dev/null 2>&1; then printf 'NGINX_ACTIVE=1\n'; else printf 'NGINX_ACTIVE=0\n'; fi
  if [ -d /etc/nginx/conf.d ]; then
    printf 'NGINX_CONF_DIR=/etc/nginx/conf.d\n'
  elif [ -d /etc/nginx/sites-enabled ]; then
    printf 'NGINX_CONF_DIR=/etc/nginx/sites-enabled\n'
  fi
  CERT_PAIR=$(grep -RhoE 'ssl_certificate(_key)?[[:space:]]+[^;[:space:]]+' /etc/nginx/conf.d /etc/nginx/sites-enabled /etc/nginx/nginx.conf 2>/dev/null || true)
  CERT_FILE=$(printf '%s\n' "$CERT_PAIR" | awk '$1=="ssl_certificate" {print $2; exit}')
  KEY_FILE=$(printf '%s\n' "$CERT_PAIR" | awk '$1=="ssl_certificate_key" {print $2; exit}')
  if [ -n "$CERT_FILE" ] && [ -r "$CERT_FILE" ] && [ -n "$KEY_FILE" ] && [ -r "$KEY_FILE" ]; then
    printf 'SSL_CERT=%s\n' "$CERT_FILE"
    printf 'SSL_KEY=%s\n' "$KEY_FILE"
  fi
else
  printf 'HAS_NGINX=0\nNGINX_ACTIVE=0\n'
fi
if command -v caddy >/dev/null 2>&1; then
  printf 'HAS_CADDY=1\n'
  if pgrep -x caddy >/dev/null 2>&1; then printf 'CADDY_ACTIVE=1\n'; else printf 'CADDY_ACTIVE=0\n'; fi
  if [ -f /etc/caddy/Caddyfile ]; then printf 'CADDYFILE_PATH=/etc/caddy/Caddyfile\n'; fi
else
  printf 'HAS_CADDY=0\nCADDY_ACTIVE=0\n'
fi
if command -v cloudflared >/dev/null 2>&1 || pgrep -x cloudflared >/dev/null 2>&1; then
  printf 'HAS_CLOUDFLARED=1\n'
  if pgrep -x cloudflared >/dev/null 2>&1; then printf 'CLOUDFLARED_ACTIVE=1\n'; else printf 'CLOUDFLARED_ACTIVE=0\n'; fi
  for p in /etc/cloudflared/config.yml /root/.cloudflared/config.yml "$HOME/.cloudflared/config.yml"; do
    if [ -f "$p" ]; then printf 'CLOUDFLARED_CONFIG=%s\n' "$p"; break; fi
  done
else
  printf 'HAS_CLOUDFLARED=0\nCLOUDFLARED_ACTIVE=0\n'
fi
if (command -v ss >/dev/null 2>&1 && ss -ltn 2>/dev/null | grep -qE "[:.]${remotePort}[[:space:]]") || (command -v netstat >/dev/null 2>&1 && netstat -ltn 2>/dev/null | grep -qE "[:.]${remotePort}[[:space:]]"); then
  printf 'PORT_IN_USE=1\n'
else
  printf 'PORT_IN_USE=0\n'
fi
`;

const parseKeyValues = (stdout: string): ReadonlyMap<string, string> => {
  const map = new Map<string, string>();
  for (const rawLine of stdout.split(/\r?\n/)) {
    const idx = rawLine.indexOf("=");
    if (idx <= 0) continue;
    const key = rawLine.slice(0, idx).trim();
    const value = rawLine.slice(idx + 1).trim();
    if (key) map.set(key, value);
  }
  return map;
};

const parseOptionalInt = (raw: string | undefined): number | null => {
  if (!raw) return null;
  const num = Number.parseInt(raw, 10);
  return Number.isFinite(num) ? num : null;
};

export const parseSshRelayProbeOutput = (input: {
  readonly stdout: string;
  readonly config: NormalizedSshRelayConfig;
  readonly webStaticReady: boolean;
}): SshRelayProbeResult => {
  const kv = parseKeyValues(input.stdout);
  const hostname = kv.get("HOSTNAME") || null;
  const osPrettyName = kv.get("OS_PRETTY") || null;
  const memoryTotalMb = parseOptionalInt(kv.get("MEM_TOTAL_MB"));
  const memoryAvailableMb = parseOptionalInt(kv.get("MEM_AVAIL_MB"));
  const isRoot = kv.get("IS_ROOT") === "1";
  const canPasswordlessSudo = kv.get("CAN_SUDO") === "1";
  const hasNginx = kv.get("HAS_NGINX") === "1";
  const nginxActive = kv.get("NGINX_ACTIVE") === "1";
  const nginxConfDir = kv.get("NGINX_CONF_DIR") || null;
  const hasCaddy = kv.get("HAS_CADDY") === "1";
  const caddyActive = kv.get("CADDY_ACTIVE") === "1";
  const caddyfilePath = kv.get("CADDYFILE_PATH") || null;
  const hasCloudflared = kv.get("HAS_CLOUDFLARED") === "1";
  const cloudflaredActive = kv.get("CLOUDFLARED_ACTIVE") === "1";
  const cloudflaredConfigPath = kv.get("CLOUDFLARED_CONFIG") || null;
  const existingSslCertPath = kv.get("SSL_CERT") || null;
  const existingSslKeyPath = kv.get("SSL_KEY") || null;
  const remotePortInUse = kv.get("PORT_IN_USE") === "1";

  let detectedProxy: SshRelayProxyKind = "none";
  if (nginxActive && nginxConfDir) {
    detectedProxy = "nginx";
  } else if (caddyActive) {
    detectedProxy = "caddy";
  } else if (cloudflaredActive) {
    detectedProxy = "cloudflared";
  } else if (hasNginx && nginxConfDir) {
    detectedProxy = "nginx";
  } else if (hasCaddy) {
    detectedProxy = "caddy";
  } else if (hasCloudflared) {
    detectedProxy = "cloudflared";
  }

  const canWriteProxyConfig =
    detectedProxy === "nginx" || detectedProxy === "caddy" ? isRoot || canPasswordlessSudo : false;

  let recommendedStrategy: SshRelayRecommendedStrategy = "manual";
  let targetFilePath: string | null = null;
  let previewConfig: string | null = null;
  let summary = "";

  if (detectedProxy === "nginx" && nginxConfDir) {
    recommendedStrategy = "nginx-reload";
    targetFilePath = `${nginxConfDir}/${NGINX_RELAY_FILENAME}`;
    previewConfig = renderNginxRelayConfig({
      config: input.config,
      sslCertPath: existingSslCertPath,
      sslKeyPath: existingSslKeyPath,
    });
    summary = existingSslCertPath
      ? `Detected Nginx (${nginxConfDir}) with existing TLS certs. Ready to write an isolated site file and reload cleanly (~5 MB RAM overhead).`
      : `Detected Nginx (${nginxConfDir}). Ready to write an isolated HTTP/Cloudflare-proxied site file and reload cleanly (~5 MB RAM overhead).`;
  } else if (detectedProxy === "caddy") {
    recommendedStrategy = "caddy-reload";
    targetFilePath = caddyfilePath ?? "/etc/caddy/Caddyfile";
    previewConfig = renderCaddyRelayBlock(input.config);
    summary = `Detected Caddy (${targetFilePath}). Ready to append an isolated managed block and reload cleanly (~5 MB RAM overhead).`;
  } else if (detectedProxy === "cloudflared") {
    recommendedStrategy = "cloudflared-guide";
    targetFilePath = cloudflaredConfigPath;
    previewConfig = renderCloudflaredManualInstructions({
      config: input.config,
      cloudflaredConfigPath,
    });
    summary = `Detected Cloudflare Tunnel (cloudflared). Zero server config changes needed: point your subdomain in Cloudflare Zero Trust to http://127.0.0.1:${input.config.remotePort} and start the SSH relay.`;
  } else {
    recommendedStrategy = "manual";
    summary = `Connected to ${hostname ?? input.config.host}, but neither Nginx, Caddy, nor cloudflared was detected. Install Nginx/Caddy or add a Cloudflare Tunnel route to http://127.0.0.1:${input.config.remotePort}.`;
  }

  return {
    reachable: true,
    hostname,
    osPrettyName,
    memoryTotalMb,
    memoryAvailableMb,
    detectedProxy,
    hasNginx,
    hasCaddy,
    hasCloudflared,
    cloudflaredConfigPath,
    nginxConfDir,
    caddyfilePath,
    existingSslCertPath,
    existingSslKeyPath,
    remotePortInUse,
    isRoot,
    canPasswordlessSudo,
    canWriteProxyConfig,
    recommendedStrategy,
    publicUrl: resolveSshRelayPublicUrl(input.config),
    summary,
    targetFilePath,
    previewConfig,
    webStaticReady: input.webStaticReady,
  };
};

export const runSshRemoteScript = Effect.fn("SshCloudRelay.runSshRemoteScript")(function* (input: {
  readonly spawner: ChildProcessSpawner.ChildProcessSpawner["Service"];
  readonly sshPath: string;
  readonly config: NormalizedSshRelayConfig;
  readonly homeDir: string | undefined;
  readonly remoteScript: string;
  readonly timeout: "15 seconds" | "30 seconds";
  readonly operation: string;
}) {
  const args = [
    ...buildSshConnectionArgs(input.config, input.homeDir),
    "--",
    resolveSshDestination(input.config),
    input.remoteScript,
  ];

  const execEffect = Effect.scoped(
    Effect.gen(function* () {
      const child = yield* input.spawner.spawn(
        ChildProcess.make(input.sshPath, args, { stdin: "ignore" }),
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
        new QuickTunnelError({
          operation: input.operation,
          detail: `Failed to execute ssh against ${resolveSshDestination(input.config)}.`,
          cause,
        }),
    ),
  );

  const maybe = yield* execEffect.pipe(Effect.timeoutOption(input.timeout));
  if (Option.isNone(maybe)) {
    return yield* new QuickTunnelError({
      operation: input.operation,
      detail: `SSH ${input.operation} to ${resolveSshDestination(input.config)} timed out after ${input.timeout}.`,
    });
  }
  return maybe.value;
});

export interface RemoteScriptExecResult {
  readonly code: number;
  readonly stdout: string;
  readonly stderr: string;
}

export type RemoteScriptRunner = (input: {
  readonly remoteScript: string;
  readonly timeout: "15 seconds" | "30 seconds";
  readonly operation: string;
}) => Effect.Effect<RemoteScriptExecResult, QuickTunnelError>;

export const probeSshRelayServer = Effect.fn("SshCloudRelay.probe")(function* (input: {
  readonly spawner: ChildProcessSpawner.ChildProcessSpawner["Service"];
  readonly sshPath: string;
  readonly config: SshRelayConfig;
  readonly homeDir: string | undefined;
  readonly webStaticReady: boolean;
  readonly remoteRunner?: RemoteScriptRunner;
}) {
  const normalized = yield* validateAndNormalizeSshRelayConfig(input.config, "sshRelayProbe");
  const result = input.remoteRunner
    ? yield* input.remoteRunner({
        remoteScript: REMOTE_PROBE_SCRIPT(normalized.remotePort),
        timeout: "15 seconds",
        operation: "sshRelayProbe",
      })
    : yield* runSshRemoteScript({
        spawner: input.spawner,
        sshPath: input.sshPath,
        config: normalized,
        homeDir: input.homeDir,
        remoteScript: REMOTE_PROBE_SCRIPT(normalized.remotePort),
        timeout: "15 seconds",
        operation: "sshRelayProbe",
      });
  if (result.code !== 0) {
    const detail =
      result.stderr.trim() ||
      result.stdout.trim() ||
      `Remote probe exited with code ${result.code}. Check login to ${resolveSshDestination(normalized)}.`;
    return yield* new QuickTunnelError({
      operation: "sshRelayProbe",
      detail,
    });
  }
  return parseSshRelayProbeOutput({
    stdout: result.stdout,
    config: normalized,
    webStaticReady: input.webStaticReady,
  });
});

const buildNginxProvisionScript = (input: {
  readonly targetPath: string;
  readonly configBase64: string;
  readonly useSudo: boolean;
  readonly skipReload: boolean;
}): string => {
  const sudoPrefix = input.useSudo ? "sudo -n " : "";
  return `
set -eu
TARGET="${input.targetPath}"
BACKUP="/tmp/t3-group-relay.conf.bak.$$"
HAD_PREV=0
if [ -f "$TARGET" ]; then
  ${sudoPrefix}cp "$TARGET" "$BACKUP"
  HAD_PREV=1
fi
rollback() {
  if [ "$HAD_PREV" = "1" ]; then
    ${sudoPrefix}mv -f "$BACKUP" "$TARGET"
  else
    ${sudoPrefix}rm -f "$TARGET"
  fi
}
printf '%s' '${input.configBase64}' | base64 -d | ${sudoPrefix}tee "$TARGET" >/dev/null
if ! ${sudoPrefix}nginx -t; then
  rollback
  exit 1
fi
rm -f "$BACKUP" 2>/dev/null || true
${
  input.skipReload
    ? "echo 'Config validated (reload skipped).'"
    : `if ! ${sudoPrefix}nginx -s reload 2>/dev/null; then ${sudoPrefix}systemctl reload nginx; fi`
}
`;
};

const buildCaddyProvisionScript = (input: {
  readonly caddyfilePath: string;
  readonly blockBase64: string;
  readonly useSudo: boolean;
  readonly skipReload: boolean;
}): string => {
  const sudoPrefix = input.useSudo ? "sudo -n " : "";
  return `
set -eu
TARGET="${input.caddyfilePath}"
BACKUP="/tmp/Caddyfile.t3.bak.$$"
TMP_NEW="/tmp/Caddyfile.t3.new.$$"
${sudoPrefix}mkdir -p "$(dirname "$TARGET")"
if [ -f "$TARGET" ]; then
  ${sudoPrefix}cp "$TARGET" "$BACKUP"
  awk '/^${CADDY_BLOCK_BEGIN}$/{skip=1;next}/^${CADDY_BLOCK_END}$/{skip=0;next}!skip{print}' "$TARGET" > "$TMP_NEW"
else
  : > "$TMP_NEW"
fi
printf '\n' >> "$TMP_NEW"
printf '%s' '${input.blockBase64}' | base64 -d >> "$TMP_NEW"
${sudoPrefix}cp "$TMP_NEW" "$TARGET"
rm -f "$TMP_NEW"
if ! ${sudoPrefix}caddy validate --config "$TARGET"; then
  if [ -f "$BACKUP" ]; then ${sudoPrefix}mv -f "$BACKUP" "$TARGET"; else ${sudoPrefix}rm -f "$TARGET"; fi
  exit 1
fi
rm -f "$BACKUP" 2>/dev/null || true
${
  input.skipReload
    ? "echo 'Caddyfile validated (reload skipped).'"
    : `if ! ${sudoPrefix}caddy reload --config "$TARGET" 2>/dev/null; then ${sudoPrefix}systemctl reload caddy; fi`
}
`;
};

export const provisionSshRelayProxy = Effect.fn("SshCloudRelay.provision")(function* (input: {
  readonly spawner: ChildProcessSpawner.ChildProcessSpawner["Service"];
  readonly sshPath: string;
  readonly request: SshRelayProvisionInput;
  readonly homeDir: string | undefined;
  readonly webStaticReady: boolean;
  readonly remoteRunner?: RemoteScriptRunner;
  readonly existingProbe?: SshRelayProbeResult;
}) {
  const normalized = yield* validateAndNormalizeSshRelayConfig(
    input.request.config,
    "sshRelayProvision",
  );
  const customCert = yield* validateRemoteFilePath(
    input.request.sslCertPath,
    "SSL certificate",
    "sshRelayProvision",
  );
  const customKey = yield* validateRemoteFilePath(
    input.request.sslKeyPath,
    "SSL private key",
    "sshRelayProvision",
  );
  const probe =
    input.existingProbe ??
    (yield* probeSshRelayServer({
      spawner: input.spawner,
      sshPath: input.sshPath,
      config: input.request.config,
      homeDir: input.homeDir,
      webStaticReady: input.webStaticReady,
      ...(input.remoteRunner ? { remoteRunner: input.remoteRunner } : {}),
    }));
  const publicUrl = resolveSshRelayPublicUrl(normalized);
  const execRemote = (script: string) =>
    input.remoteRunner
      ? input.remoteRunner({
          remoteScript: script,
          timeout: "30 seconds",
          operation: "sshRelayProvision",
        })
      : runSshRemoteScript({
          spawner: input.spawner,
          sshPath: input.sshPath,
          config: normalized,
          homeDir: input.homeDir,
          remoteScript: script,
          timeout: "30 seconds",
          operation: "sshRelayProvision",
        });

  if (probe.detectedProxy === "cloudflared") {
    return {
      status: "manual-step-required" as const,
      proxyKind: "cloudflared" as const,
      writtenFilePath: null,
      publicUrl,
      message:
        "Cloudflare Tunnel detected. Add one Public Hostname route in Cloudflare Zero Trust, then click Start Tunnel.",
      manualInstructions: renderCloudflaredManualInstructions({
        config: normalized,
        cloudflaredConfigPath: probe.cloudflaredConfigPath,
      }),
      reloadOutput: null,
      webStaticReady: input.webStaticReady,
    } satisfies SshRelayProvisionResult;
  }

  if (probe.detectedProxy === "none") {
    return {
      status: "manual-step-required" as const,
      proxyKind: "none" as const,
      writtenFilePath: null,
      publicUrl,
      message:
        "No Nginx, Caddy, or cloudflared found on the cloud server. Install Nginx/Caddy or add a Cloudflare Tunnel route to forward traffic to 127.0.0.1.",
      manualInstructions: `Forward your domain to http://127.0.0.1:${normalized.remotePort} with SSE buffering disabled (proxy_buffering off), then start the SSH relay.`,
      reloadOutput: null,
      webStaticReady: input.webStaticReady,
    } satisfies SshRelayProvisionResult;
  }

  if (!probe.canWriteProxyConfig) {
    return yield* new QuickTunnelError({
      operation: "sshRelayProvision",
      detail: `SSH user is not root and passwordless sudo is unavailable. Connect as root or grant passwordless sudo for ${probe.detectedProxy}.`,
    });
  }

  const useSudo = !probe.isRoot;

  if (probe.detectedProxy === "nginx" && probe.nginxConfDir) {
    const targetPath = `${probe.nginxConfDir}/${NGINX_RELAY_FILENAME}`;
    const sslCertPath = customCert ?? probe.existingSslCertPath;
    const sslKeyPath = customKey ?? probe.existingSslKeyPath;
    const nginxConfig = renderNginxRelayConfig({
      config: normalized,
      sslCertPath,
      sslKeyPath,
    });
    const script = buildNginxProvisionScript({
      targetPath,
      configBase64: Buffer.from(nginxConfig, "utf8").toString("base64"),
      useSudo,
      skipReload: input.request.skipReload === true,
    });
    const res = yield* execRemote(script);
    if (res.code !== 0) {
      return yield* new QuickTunnelError({
        operation: "sshRelayProvision",
        detail:
          res.stderr.trim() ||
          res.stdout.trim() ||
          "Nginx validation or reload failed. Changes were rolled back automatically.",
      });
    }
    return {
      status: "provisioned" as const,
      proxyKind: "nginx" as const,
      writtenFilePath: targetPath,
      publicUrl,
      message: `Wrote isolated Nginx config ${targetPath} and reloaded without interrupting existing services.`,
      manualInstructions:
        normalized.publicDomain && !sslCertPath
          ? `Note: No local TLS certificate was found on the server, so Nginx is listening on port 80 for ${normalized.publicDomain}. Ensure Cloudflare SSL/TLS is set to Flexible or install a Cloudflare Origin Certificate.`
          : null,
      reloadOutput: [res.stdout.trim(), res.stderr.trim()].filter(Boolean).join("\n") || null,
      webStaticReady: input.webStaticReady,
    } satisfies SshRelayProvisionResult;
  }

  const caddyfilePath = probe.caddyfilePath ?? "/etc/caddy/Caddyfile";
  const caddyBlock = renderCaddyRelayBlock(normalized);
  const script = buildCaddyProvisionScript({
    caddyfilePath,
    blockBase64: Buffer.from(caddyBlock, "utf8").toString("base64"),
    useSudo,
    skipReload: input.request.skipReload === true,
  });
  const res = yield* execRemote(script);
  if (res.code !== 0) {
    return yield* new QuickTunnelError({
      operation: "sshRelayProvision",
      detail:
        res.stderr.trim() ||
        res.stdout.trim() ||
        "Caddy validation or reload failed. Caddyfile was rolled back automatically.",
    });
  }
  return {
    status: "provisioned" as const,
    proxyKind: "caddy" as const,
    writtenFilePath: caddyfilePath,
    publicUrl,
    message: `Updated managed Caddy block in ${caddyfilePath} and reloaded without interrupting existing services.`,
    manualInstructions: null,
    reloadOutput: [res.stdout.trim(), res.stderr.trim()].filter(Boolean).join("\n") || null,
    webStaticReady: input.webStaticReady,
  } satisfies SshRelayProvisionResult;
});
