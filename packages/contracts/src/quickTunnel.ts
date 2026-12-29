import * as Schema from "effect/Schema";
import { IsoDateTime, TrimmedNonEmptyString } from "./baseSchemas.ts";
import { RelayClientInstallProgressStageSchema } from "./relayClient.ts";

export const QuickTunnelProvider = Schema.Literals([
  "korus-cloud",
  "cloudflared",
  "tailscale-funnel",
  "ssh-relay",
]);
export type QuickTunnelProvider = typeof QuickTunnelProvider.Type;

export const QuickTunnelState = Schema.Literals(["idle", "starting", "running", "error"]);
export type QuickTunnelState = typeof QuickTunnelState.Type;

export const SshRelayExposureScope = Schema.Literals(["group-guest-only", "full"]);
export type SshRelayExposureScope = typeof SshRelayExposureScope.Type;

export const SshRelayProxyKind = Schema.Literals(["nginx", "caddy", "cloudflared", "none"]);
export type SshRelayProxyKind = typeof SshRelayProxyKind.Type;

export const SshRelayRecommendedStrategy = Schema.Literals([
  "nginx-reload",
  "caddy-reload",
  "cloudflared-guide",
  "manual",
]);
export type SshRelayRecommendedStrategy = typeof SshRelayRecommendedStrategy.Type;

export const SshRelayAuthMode = Schema.Literals(["ssh", "aliyun-ak"]);
export type SshRelayAuthMode = typeof SshRelayAuthMode.Type;

export const AliyunInstanceProduct = Schema.Literals(["ecs", "swas"]);
export type AliyunInstanceProduct = typeof AliyunInstanceProduct.Type;

export const SshRelayConfig = Schema.Struct({
  authMode: Schema.optional(SshRelayAuthMode),
  host: TrimmedNonEmptyString,
  user: Schema.optional(TrimmedNonEmptyString),
  port: Schema.optional(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 65535 }))),
  identityFile: Schema.optional(TrimmedNonEmptyString),
  remotePort: Schema.optional(
    Schema.Int.check(Schema.isBetween({ minimum: 1024, maximum: 65535 })),
  ),
  publicDomain: Schema.optional(TrimmedNonEmptyString),
  useHttps: Schema.optional(Schema.Boolean),
  publicHttpPort: Schema.optional(
    Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 65535 })),
  ),
  exposureScope: Schema.optional(SshRelayExposureScope),
  aliyunRegionId: Schema.optional(TrimmedNonEmptyString),
  aliyunInstanceId: Schema.optional(TrimmedNonEmptyString),
  aliyunProduct: Schema.optional(AliyunInstanceProduct),
});
export type SshRelayConfig = typeof SshRelayConfig.Type;

export const AliyunInstanceSummary = Schema.Struct({
  instanceId: Schema.String,
  instanceName: Schema.String,
  product: AliyunInstanceProduct,
  regionId: Schema.String,
  publicIp: Schema.NullOr(Schema.String),
  status: Schema.String,
  memoryMb: Schema.NullOr(Schema.Number),
  cpu: Schema.NullOr(Schema.Number),
  osName: Schema.NullOr(Schema.String),
});
export type AliyunInstanceSummary = typeof AliyunInstanceSummary.Type;

export const AliyunListInstancesInput = Schema.Struct({
  accessKeyId: Schema.optional(TrimmedNonEmptyString),
  accessKeySecret: Schema.optional(TrimmedNonEmptyString),
  regionId: Schema.optional(TrimmedNonEmptyString),
});
export type AliyunListInstancesInput = typeof AliyunListInstancesInput.Type;

export const AliyunListInstancesResult = Schema.Struct({
  instances: Schema.Array(AliyunInstanceSummary),
  scannedRegions: Schema.Array(Schema.String),
  maskedAccessKeyId: Schema.String,
});
export type AliyunListInstancesResult = typeof AliyunListInstancesResult.Type;

export const SshRelayProbeInput = Schema.Struct({
  config: SshRelayConfig,
});
export type SshRelayProbeInput = typeof SshRelayProbeInput.Type;

export const SshRelayProbeResult = Schema.Struct({
  reachable: Schema.Boolean,
  hostname: Schema.NullOr(Schema.String),
  osPrettyName: Schema.NullOr(Schema.String),
  memoryTotalMb: Schema.NullOr(Schema.Number),
  memoryAvailableMb: Schema.NullOr(Schema.Number),
  detectedProxy: SshRelayProxyKind,
  hasNginx: Schema.Boolean,
  hasCaddy: Schema.Boolean,
  hasCloudflared: Schema.Boolean,
  cloudflaredConfigPath: Schema.NullOr(Schema.String),
  nginxConfDir: Schema.NullOr(Schema.String),
  caddyfilePath: Schema.NullOr(Schema.String),
  existingSslCertPath: Schema.NullOr(Schema.String),
  existingSslKeyPath: Schema.NullOr(Schema.String),
  remotePortInUse: Schema.Boolean,
  isRoot: Schema.Boolean,
  canPasswordlessSudo: Schema.Boolean,
  canWriteProxyConfig: Schema.Boolean,
  recommendedStrategy: SshRelayRecommendedStrategy,
  publicUrl: Schema.String,
  summary: Schema.String,
  targetFilePath: Schema.NullOr(Schema.String),
  previewConfig: Schema.NullOr(Schema.String),
  webStaticReady: Schema.Boolean,
});
export type SshRelayProbeResult = typeof SshRelayProbeResult.Type;

export const SshRelayProvisionInput = Schema.Struct({
  config: SshRelayConfig,
  sslCertPath: Schema.optional(TrimmedNonEmptyString),
  sslKeyPath: Schema.optional(TrimmedNonEmptyString),
  skipReload: Schema.optional(Schema.Boolean),
});
export type SshRelayProvisionInput = typeof SshRelayProvisionInput.Type;

export const SshRelayProvisionResult = Schema.Struct({
  status: Schema.Literals(["provisioned", "manual-step-required"]),
  proxyKind: SshRelayProxyKind,
  writtenFilePath: Schema.NullOr(Schema.String),
  publicUrl: Schema.String,
  message: Schema.String,
  manualInstructions: Schema.NullOr(Schema.String),
  reloadOutput: Schema.NullOr(Schema.String),
  webStaticReady: Schema.Boolean,
});
export type SshRelayProvisionResult = typeof SshRelayProvisionResult.Type;

export const SshRelaySaveConfigInput = Schema.Struct({
  config: Schema.NullOr(SshRelayConfig),
});
export type SshRelaySaveConfigInput = typeof SshRelaySaveConfigInput.Type;

export const KorusCloudAuthMode = Schema.Literals(["login", "register"]);
export type KorusCloudAuthMode = typeof KorusCloudAuthMode.Type;

export const KorusCloudConfig = Schema.Struct({
  cloudUrl: TrimmedNonEmptyString,
  email: TrimmedNonEmptyString,
  environmentId: TrimmedNonEmptyString,
  label: TrimmedNonEmptyString,
  slug: TrimmedNonEmptyString,
  publicUrl: TrimmedNonEmptyString,
  tunnelWsUrl: TrimmedNonEmptyString,
});
export type KorusCloudConfig = typeof KorusCloudConfig.Type;

export const KorusDeviceApprovalRequest = Schema.Struct({
  requestId: TrimmedNonEmptyString,
  deviceLabel: TrimmedNonEmptyString,
  verificationCode: TrimmedNonEmptyString,
  createdAt: TrimmedNonEmptyString,
  expiresAt: TrimmedNonEmptyString,
});
export type KorusDeviceApprovalRequest = typeof KorusDeviceApprovalRequest.Type;

export const KorusDeviceApprovalDecision = Schema.Literals(["approve", "deny"]);
export type KorusDeviceApprovalDecision = typeof KorusDeviceApprovalDecision.Type;

export const KorusCloudResolveDeviceApprovalInput = Schema.Struct({
  requestId: TrimmedNonEmptyString,
  decision: KorusDeviceApprovalDecision,
});
export type KorusCloudResolveDeviceApprovalInput = typeof KorusCloudResolveDeviceApprovalInput.Type;

export const KorusCloudConnectInput = Schema.Struct({
  cloudUrl: TrimmedNonEmptyString,
  email: TrimmedNonEmptyString,
  password: TrimmedNonEmptyString,
  mode: Schema.optional(KorusCloudAuthMode),
  displayName: Schema.optional(TrimmedNonEmptyString),
  inviteCode: Schema.optional(TrimmedNonEmptyString),
  label: Schema.optional(TrimmedNonEmptyString),
  autoStart: Schema.optional(Schema.Boolean),
});
export type KorusCloudConnectInput = typeof KorusCloudConnectInput.Type;

export const QuickTunnelProviderAvailability = Schema.Struct({
  provider: QuickTunnelProvider,
  installed: Schema.Boolean,
  binaryPath: Schema.NullOr(Schema.String),
  detail: Schema.NullOr(Schema.String),
  autoInstallSupported: Schema.optional(Schema.Boolean),
});
export type QuickTunnelProviderAvailability = typeof QuickTunnelProviderAvailability.Type;

export const QuickTunnelStatus = Schema.Struct({
  state: QuickTunnelState,
  activeProvider: Schema.NullOr(QuickTunnelProvider),
  publicUrl: Schema.NullOr(Schema.String),
  targetUrl: Schema.NullOr(Schema.String),
  startedAt: Schema.NullOr(IsoDateTime),
  lastError: Schema.NullOr(Schema.String),
  installStage: Schema.optional(Schema.NullOr(RelayClientInstallProgressStageSchema)),
  korusCloudConfig: Schema.optional(Schema.NullOr(KorusCloudConfig)),
  pendingDeviceApprovals: Schema.optional(Schema.Array(KorusDeviceApprovalRequest)),
  sshRelayConfig: Schema.optional(Schema.NullOr(SshRelayConfig)),
  hasAliyunCredentials: Schema.optional(Schema.Boolean),
  maskedAliyunAccessKeyId: Schema.optional(Schema.NullOr(Schema.String)),
  providers: Schema.Array(QuickTunnelProviderAvailability),
});
export type QuickTunnelStatus = typeof QuickTunnelStatus.Type;

export const SshRelayOneClickInput = Schema.Struct({
  config: SshRelayConfig,
  aliyunAccessKeyId: Schema.optional(TrimmedNonEmptyString),
  aliyunAccessKeySecret: Schema.optional(TrimmedNonEmptyString),
  sslCertPath: Schema.optional(TrimmedNonEmptyString),
  sslKeyPath: Schema.optional(TrimmedNonEmptyString),
});
export type SshRelayOneClickInput = typeof SshRelayOneClickInput.Type;

export const SshRelayOneClickResult = Schema.Struct({
  probe: SshRelayProbeResult,
  provision: SshRelayProvisionResult,
  status: QuickTunnelStatus,
  sshKeyAuthorized: Schema.Boolean,
});
export type SshRelayOneClickResult = typeof SshRelayOneClickResult.Type;

export const QuickTunnelStartInput = Schema.Struct({
  provider: QuickTunnelProvider,
  targetUrl: Schema.optional(TrimmedNonEmptyString),
  sshRelay: Schema.optional(SshRelayConfig),
});
export type QuickTunnelStartInput = typeof QuickTunnelStartInput.Type;

export class QuickTunnelError extends Schema.TaggedError<QuickTunnelError>()("QuickTunnelError", {
  operation: Schema.String,
  detail: Schema.String,
  cause: Schema.optionalKey(Schema.Defect()),
}) {
  override get message(): string {
    return `Quick tunnel ${this.operation} failed: ${this.detail}`;
  }
}
