import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type {
  AliyunInstanceProduct,
  AliyunInstanceSummary,
  EnvironmentId,
  QuickTunnelStatus,
  SshRelayAuthMode,
  SshRelayConfig,
  SshRelayExposureScope,
  SshRelayProbeResult,
  SshRelayProvisionResult,
} from "@t3tools/contracts";
import { T, useGT, Var } from "gt-react";
import {
  AlertTriangleIcon,
  CheckIcon,
  CloudIcon,
  CopyIcon,
  KeyRoundIcon,
  PlayIcon,
  RefreshCwIcon,
  ServerIcon,
  ShieldCheckIcon,
  SquareIcon,
  TerminalIcon,
} from "lucide-react";
import { useState } from "react";

import { useCopyToClipboard } from "~/hooks/useCopyToClipboard";
import { m as resolveMessage } from "~/i18n/messages";
import { serverEnvironment } from "~/state/server";
import { useAtomCommand } from "~/state/use-atom-command";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Checkbox } from "../ui/checkbox";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { Input } from "../ui/input";
import { Spinner } from "../ui/spinner";
import { toastManager } from "../ui/toast";

const COMMON_ALIYUN_REGION_IDS = [
  "",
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

function commandFailureMessage(
  res: Parameters<typeof squashAtomCommandFailure>[0],
  fallback: string,
) {
  const err = squashAtomCommandFailure(res);
  if (err instanceof Error) {
    return thrownErrorMessage(err, resolveMessage) ?? err.message;
  }
  return fallback;
}

export function SshCloudRelayDialog(props: {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly environmentId: EnvironmentId;
  readonly status: QuickTunnelStatus | null | undefined;
  readonly canManage: boolean;
  readonly onUpdated: () => void;
}) {
  if (!props.open) {
    return null;
  }
  const saved = props.status?.sshRelayConfig;
  const formKey = `${saved?.authMode ?? ""}:${saved?.host ?? ""}:${saved?.aliyunInstanceId ?? ""}:${saved?.publicDomain ?? ""}`;
  return <SshCloudRelayDialogInner key={formKey} {...props} />;
}

function SshCloudRelayDialogInner({
  open,
  onOpenChange,
  environmentId,
  status,
  canManage,
  onUpdated,
}: {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly environmentId: EnvironmentId;
  readonly status: QuickTunnelStatus | null | undefined;
  readonly canManage: boolean;
  readonly onUpdated: () => void;
}) {
  const gt = useGT();
  const listAliyun = useAtomCommand(serverEnvironment.quickTunnelAliyunListInstances);
  const probeServer = useAtomCommand(serverEnvironment.quickTunnelSshRelayProbe);
  const oneClickEnable = useAtomCommand(serverEnvironment.quickTunnelSshRelayOneClickEnable);
  const stopTunnel = useAtomCommand(serverEnvironment.quickTunnelStop);

  const saved = status?.sshRelayConfig;
  const [authMode, setAuthMode] = useState<SshRelayAuthMode>(saved?.authMode ?? "aliyun-ak");
  const [accessKeyId, setAccessKeyId] = useState("");
  const [accessKeySecret, setAccessKeySecret] = useState("");
  const [regionFilter, setRegionFilter] = useState(saved?.aliyunRegionId ?? "");
  const [instances, setInstances] = useState<ReadonlyArray<AliyunInstanceSummary>>([]);
  const [selectedInstanceId, setSelectedInstanceId] = useState(saved?.aliyunInstanceId ?? "");
  const [selectedRegionId, setSelectedRegionId] = useState(saved?.aliyunRegionId ?? "");
  const [selectedProduct, setSelectedProduct] = useState<AliyunInstanceProduct>(
    saved?.aliyunProduct ?? "ecs",
  );

  const [host, setHost] = useState(saved?.host ?? "");
  const [user, setUser] = useState(saved?.user ?? "root");
  const [port, setPort] = useState(String(saved?.port ?? 22));
  const [identityFile, setIdentityFile] = useState(saved?.identityFile ?? "");
  const [publicDomain, setPublicDomain] = useState(saved?.publicDomain ?? "");
  const [useHttps, setUseHttps] = useState(saved?.useHttps ?? true);
  const [remotePort, setRemotePort] = useState(String(saved?.remotePort ?? 18773));
  const [exposureScope, setExposureScope] = useState<SshRelayExposureScope>(
    saved?.exposureScope ?? "group-guest-only",
  );
  const [sslCertPath, setSslCertPath] = useState("");
  const [sslKeyPath, setSslKeyPath] = useState("");

  const [busyAction, setBusyAction] = useState<"list" | "probe" | "enable" | "stop" | null>(null);
  const [probeResult, setProbeResult] = useState<SshRelayProbeResult | null>(null);
  const [provisionResult, setProvisionResult] = useState<SshRelayProvisionResult | null>(null);
  const [sshKeyAuthorized, setSshKeyAuthorized] = useState(false);
  const [errorDetail, setErrorDetail] = useState<string | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  const { copyToClipboard } = useCopyToClipboard<{ kind: string }>({
    onCopy: ({ kind }) => {
      setCopiedKey(kind);
      setTimeout(() => setCopiedKey((cur) => (cur === kind ? null : cur)), 1600);
    },
    onError: (err) => {
      toastManager.add({
        type: "error",
        title: gt`Could not copy to clipboard`,
        description: err.message,
      });
    },
  });

  const buildConfig = (): SshRelayConfig | null => {
    const trimmedHost = host.trim();
    if (!trimmedHost) return null;
    const parsedPort = Number.parseInt(port, 10);
    const parsedRemotePort = Number.parseInt(remotePort, 10);
    const trimmedUser = user.trim();
    const trimmedIdentity = identityFile.trim();
    const trimmedDomain = publicDomain.trim();
    return {
      authMode,
      host: trimmedHost,
      ...(trimmedUser ? { user: trimmedUser } : {}),
      port: Number.isFinite(parsedPort) && parsedPort >= 1 && parsedPort <= 65535 ? parsedPort : 22,
      ...(trimmedIdentity ? { identityFile: trimmedIdentity } : {}),
      remotePort:
        Number.isFinite(parsedRemotePort) && parsedRemotePort >= 1024 && parsedRemotePort <= 65535
          ? parsedRemotePort
          : 18773,
      ...(trimmedDomain ? { publicDomain: trimmedDomain } : {}),
      useHttps: Boolean(trimmedDomain) && useHttps,
      exposureScope,
      ...(authMode === "aliyun-ak" && selectedRegionId ? { aliyunRegionId: selectedRegionId } : {}),
      ...(authMode === "aliyun-ak" && selectedInstanceId
        ? { aliyunInstanceId: selectedInstanceId, aliyunProduct: selectedProduct }
        : {}),
    };
  };

  const selectAliyunInstance = (item: AliyunInstanceSummary) => {
    setSelectedInstanceId(item.instanceId);
    setSelectedRegionId(item.regionId);
    setSelectedProduct(item.product);
    if (item.publicIp) {
      setHost(item.publicIp);
    }
    setErrorDetail(null);
  };

  const handleLoadAliyunInstances = async () => {
    setErrorDetail(null);
    setBusyAction("list");
    const ak = accessKeyId.trim();
    const sk = accessKeySecret.trim();
    const region = regionFilter.trim();
    const res = await listAliyun({
      environmentId,
      input: {
        ...(ak ? { accessKeyId: ak } : {}),
        ...(sk ? { accessKeySecret: sk } : {}),
        ...(region ? { regionId: region } : {}),
      },
    });
    setBusyAction(null);
    if (res._tag === "Success") {
      setInstances(res.value.instances);
      onUpdated();
      if (res.value.instances.length === 0) {
        setErrorDetail(
          gt`Connected to Aliyun, but no ECS or Lightweight Application Server instances were found in the scanned regions. Try specifying your exact region ID.`,
        );
      } else {
        const firstWithIp =
          res.value.instances.find(
            (item) => item.publicIp && item.status.toLowerCase() === "running",
          ) ??
          res.value.instances.find((item) => item.publicIp) ??
          res.value.instances[0];
        if (firstWithIp) {
          selectAliyunInstance(firstWithIp);
        }
        toastManager.add({
          type: "success",
          title: gt`Loaded Aliyun instances`,
        });
      }
    } else if (!isAtomCommandInterrupted(res)) {
      setErrorDetail(commandFailureMessage(res, gt`Could not query Aliyun instances.`));
    }
  };

  const handleProbeOnly = async () => {
    const config = buildConfig();
    if (!config) {
      setErrorDetail(
        authMode === "aliyun-ak"
          ? gt`Load and select your Aliyun instance first.`
          : gt`Enter your cloud server IP, hostname, or SSH config alias first.`,
      );
      return;
    }
    setErrorDetail(null);
    setBusyAction("probe");
    const res = await probeServer({ environmentId, input: { config } });
    setBusyAction(null);
    if (res._tag === "Success") {
      setProbeResult(res.value);
      if (res.value.existingSslCertPath && !sslCertPath) {
        setSslCertPath(res.value.existingSslCertPath);
      }
      if (res.value.existingSslKeyPath && !sslKeyPath) {
        setSslKeyPath(res.value.existingSslKeyPath);
      }
      toastManager.add({ type: "success", title: gt`Cloud server detected` });
    } else if (!isAtomCommandInterrupted(res)) {
      setErrorDetail(commandFailureMessage(res, gt`Could not probe cloud server.`));
    }
  };

  const handleOneClickEnable = async () => {
    const config = buildConfig();
    if (!config) {
      setErrorDetail(
        authMode === "aliyun-ak"
          ? gt`Load and select your Aliyun instance first.`
          : gt`Enter your cloud server IP, hostname, or SSH config alias first.`,
      );
      return;
    }
    if (authMode === "aliyun-ak" && (!selectedInstanceId || !selectedRegionId)) {
      setErrorDetail(gt`Click "Load instances" and select your Aliyun server first.`);
      return;
    }
    setErrorDetail(null);
    setBusyAction("enable");
    const ak = accessKeyId.trim();
    const sk = accessKeySecret.trim();
    const trimmedCert = sslCertPath.trim();
    const trimmedKey = sslKeyPath.trim();
    const res = await oneClickEnable({
      environmentId,
      input: {
        config,
        ...(ak ? { aliyunAccessKeyId: ak } : {}),
        ...(sk ? { aliyunAccessKeySecret: sk } : {}),
        ...(trimmedCert ? { sslCertPath: trimmedCert } : {}),
        ...(trimmedKey ? { sslKeyPath: trimmedKey } : {}),
      },
    });
    setBusyAction(null);
    if (res._tag === "Success") {
      setProbeResult(res.value.probe);
      setProvisionResult(res.value.provision);
      setSshKeyAuthorized(res.value.sshKeyAuthorized);
      onUpdated();
      toastManager.add({
        type: "success",
        title: gt`Cloud relay enabled`,
        description: res.value.status.publicUrl ?? res.value.provision.publicUrl,
      });
    } else if (!isAtomCommandInterrupted(res)) {
      setErrorDetail(commandFailureMessage(res, gt`One-click cloud relay setup failed.`));
    }
  };

  const handleStopTunnel = async () => {
    setErrorDetail(null);
    setBusyAction("stop");
    const res = await stopTunnel({ environmentId, input: {} });
    setBusyAction(null);
    if (res._tag === "Success") {
      onUpdated();
      toastManager.add({ type: "success", title: gt`Cloud SSH relay stopped` });
    } else if (!isAtomCommandInterrupted(res)) {
      setErrorDetail(commandFailureMessage(res, gt`Could not stop SSH relay tunnel.`));
    }
  };

  const isRunningRelay =
    status?.state === "running" &&
    status.activeProvider === "ssh-relay" &&
    Boolean(status.publicUrl);
  const canSubmit = canManage && busyAction === null;
  const hasSavedAliyunCreds = status?.hasAliyunCredentials === true;
  const canLoadInstances =
    canSubmit &&
    (hasSavedAliyunCreds || (accessKeyId.trim().length > 0 && accessKeySecret.trim().length > 0));
  const canEnable =
    canSubmit &&
    host.trim().length > 0 &&
    (authMode !== "aliyun-ak" || (selectedInstanceId.length > 0 && selectedRegionId.length > 0));

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogPopup className="max-w-2xl">
        <DialogHeader>
          <DialogTitle>
            <span className="flex items-center gap-2">
              <CloudIcon className="size-4" />
              <T>Cloud Server Relay (Aliyun / VPS)</T>
            </span>
          </DialogTitle>
          <DialogDescription>
            <T>
              One click automatically authorizes a dedicated SSH key (in Aliyun AK/SK mode), detects
              Nginx/Caddy/Cloudflare Tunnel, deploys an isolated proxy config (~5 MB RAM), and
              starts the auto-reconnecting tunnel. Existing services are never modified or
              restarted.
            </T>
          </DialogDescription>
        </DialogHeader>

        <DialogPanel>
          <div className="space-y-4">
            <div className="flex flex-wrap gap-1.5 rounded-xl border border-border bg-muted/20 p-1.5">
              <button
                type="button"
                disabled={!canManage}
                onClick={() => setAuthMode("aliyun-ak")}
                className={`flex flex-1 items-center justify-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium transition-colors ${
                  authMode === "aliyun-ak"
                    ? "bg-background text-foreground shadow-xs"
                    : "text-muted-foreground hover:text-foreground"
                }`}
              >
                <KeyRoundIcon className="size-3.5" />
                <T>Aliyun AK / SK (Recommended)</T>
              </button>
              <button
                type="button"
                disabled={!canManage}
                onClick={() => setAuthMode("ssh")}
                className={`flex flex-1 items-center justify-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium transition-colors ${
                  authMode === "ssh"
                    ? "bg-background text-foreground shadow-xs"
                    : "text-muted-foreground hover:text-foreground"
                }`}
              >
                <TerminalIcon className="size-3.5" />
                <T>Direct SSH (Any Linux VPS)</T>
              </button>
            </div>

            {authMode === "aliyun-ak" ? (
              <div className="space-y-3 rounded-xl border border-border bg-muted/15 p-3.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-xs font-medium text-foreground">
                    <T>Aliyun OpenAPI Credentials</T>
                  </span>
                  {hasSavedAliyunCreds && status?.maskedAliyunAccessKeyId ? (
                    <Badge variant="success">
                      <T>
                        Saved securely (<Var>{status.maskedAliyunAccessKeyId}</Var>)
                      </T>
                    </Badge>
                  ) : null}
                </div>

                <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                  <div className="space-y-1">
                    <label className="text-2xs text-muted-foreground">
                      <T>AccessKey ID</T>
                    </label>
                    <Input
                      value={accessKeyId}
                      onChange={(e) => setAccessKeyId(e.target.value)}
                      placeholder={
                        hasSavedAliyunCreds ? gt`Leave blank to reuse saved key` : gt`LTAI5t...`
                      }
                      disabled={!canManage}
                    />
                  </div>
                  <div className="space-y-1">
                    <label className="text-2xs text-muted-foreground">
                      <T>AccessKey Secret</T>
                    </label>
                    <Input
                      type="password"
                      value={accessKeySecret}
                      onChange={(e) => setAccessKeySecret(e.target.value)}
                      placeholder={
                        hasSavedAliyunCreds ? gt`Leave blank to reuse saved secret` : "••••••••"
                      }
                      disabled={!canManage}
                    />
                  </div>
                </div>

                <div className="flex flex-wrap items-end gap-2">
                  <div className="min-w-44 flex-1 space-y-1">
                    <label className="text-2xs text-muted-foreground">
                      <T>Region</T>
                    </label>
                    <select
                      value={regionFilter}
                      onChange={(e) => setRegionFilter(e.target.value)}
                      disabled={!canManage}
                      className="h-8 w-full rounded-lg border border-input bg-background px-2.5 text-xs text-foreground"
                    >
                      {COMMON_ALIYUN_REGION_IDS.map((regionId) => (
                        <option key={regionId || "auto"} value={regionId}>
                          {regionId === "" ? gt`Auto-scan common regions` : regionId}
                        </option>
                      ))}
                    </select>
                  </div>
                  <Button
                    size="sm"
                    variant="secondary"
                    disabled={!canLoadInstances}
                    onClick={() => void handleLoadAliyunInstances()}
                  >
                    {busyAction === "list" ? (
                      <Spinner className="size-3.5" />
                    ) : (
                      <RefreshCwIcon className="size-3.5" />
                    )}
                    <T>Load instances</T>
                  </Button>
                </div>

                {instances.length > 0 ? (
                  <div className="space-y-1.5">
                    <p className="text-2xs font-medium text-muted-foreground">
                      <T>Select your Aliyun server (ECS &amp; Lightweight Application Server)</T>
                    </p>
                    <div className="max-h-36 space-y-1.5 overflow-y-auto pr-0.5">
                      {instances.map((item) => {
                        const selected = item.instanceId === selectedInstanceId;
                        const ramLabel =
                          item.memoryMb !== null
                            ? `${(item.memoryMb / 1024).toFixed(item.memoryMb % 1024 === 0 ? 0 : 1)} GB`
                            : null;
                        return (
                          <button
                            key={`${item.product}:${item.regionId}:${item.instanceId}`}
                            type="button"
                            onClick={() => selectAliyunInstance(item)}
                            className={`flex w-full items-center justify-between gap-2 rounded-lg border px-3 py-2 text-left text-xs transition-colors ${
                              selected
                                ? "border-primary/60 bg-primary/10 text-foreground"
                                : "border-border bg-background text-muted-foreground hover:text-foreground"
                            }`}
                          >
                            <div className="min-w-0">
                              <div className="flex items-center gap-1.5 font-medium text-foreground">
                                <span className="truncate">{item.instanceName}</span>
                                <Badge variant="outline">
                                  {item.product === "ecs" ? gt`ECS` : gt`SWAS`}
                                </Badge>
                              </div>
                              <p className="truncate font-mono text-2xs text-muted-foreground">
                                {item.publicIp ?? gt`No public IP`} · {item.regionId} ·{" "}
                                {item.instanceId}
                              </p>
                            </div>
                            <div className="flex shrink-0 items-center gap-1.5">
                              {ramLabel ? <Badge variant="secondary">{ramLabel}</Badge> : null}
                              <Badge
                                variant={
                                  item.status.toLowerCase() === "running" ? "success" : "secondary"
                                }
                              >
                                {item.status}
                              </Badge>
                            </div>
                          </button>
                        );
                      })}
                    </div>
                  </div>
                ) : selectedInstanceId ? (
                  <div className="flex items-center justify-between rounded-lg border border-border bg-background px-3 py-2 text-xs">
                    <span className="font-mono text-foreground">
                      {host} ({selectedRegionId} / {selectedInstanceId})
                    </span>
                    <Badge variant="outline">
                      {selectedProduct === "ecs" ? gt`ECS` : gt`SWAS`}
                    </Badge>
                  </div>
                ) : null}
              </div>
            ) : (
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div className="space-y-1">
                  <label className="text-xs font-medium text-foreground">
                    <T>Server IP, hostname, or SSH alias</T>
                  </label>
                  <Input
                    value={host}
                    onChange={(e) => setHost(e.target.value)}
                    placeholder={gt`47.x.x.x or aliyun`}
                    disabled={!canManage}
                  />
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <div className="space-y-1">
                    <label className="text-xs font-medium text-foreground">
                      <T>SSH user</T>
                    </label>
                    <Input
                      value={user}
                      onChange={(e) => setUser(e.target.value)}
                      placeholder="root"
                      disabled={!canManage}
                    />
                  </div>
                  <div className="space-y-1">
                    <label className="text-xs font-medium text-foreground">
                      <T>SSH port</T>
                    </label>
                    <Input
                      type="number"
                      min={1}
                      max={65535}
                      value={port}
                      onChange={(e) => setPort(e.target.value)}
                      disabled={!canManage}
                    />
                  </div>
                </div>
                <div className="space-y-1 sm:col-span-2">
                  <label className="text-xs font-medium text-foreground">
                    <T>SSH key path (optional)</T>
                  </label>
                  <Input
                    value={identityFile}
                    onChange={(e) => setIdentityFile(e.target.value)}
                    placeholder="~/.ssh/id_ed25519"
                    disabled={!canManage}
                  />
                </div>
              </div>
            )}

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div className="space-y-1">
                <label className="text-xs font-medium text-foreground">
                  <T>Public subdomain (Cloudflare DNS)</T>
                </label>
                <Input
                  value={publicDomain}
                  onChange={(e) => setPublicDomain(e.target.value)}
                  placeholder="group.yourdomain.com"
                  disabled={!canManage}
                />
              </div>

              <div className="space-y-1">
                <label className="text-xs font-medium text-foreground">
                  <T>Public exposure policy</T>
                </label>
                <div className="flex flex-wrap gap-1.5 pt-0.5">
                  <button
                    type="button"
                    disabled={!canManage}
                    onClick={() => setExposureScope("group-guest-only")}
                    className={`rounded-md border px-2.5 py-1.5 text-2xs transition-colors ${
                      exposureScope === "group-guest-only"
                        ? "border-primary/60 bg-primary/10 font-medium text-foreground"
                        : "border-border bg-background text-muted-foreground hover:text-foreground"
                    }`}
                  >
                    <T>Group guest &amp; agent bridge only (Recommended)</T>
                  </button>
                  <button
                    type="button"
                    disabled={!canManage}
                    onClick={() => setExposureScope("full")}
                    className={`rounded-md border px-2.5 py-1.5 text-2xs transition-colors ${
                      exposureScope === "full"
                        ? "border-primary/60 bg-primary/10 font-medium text-foreground"
                        : "border-border bg-background text-muted-foreground hover:text-foreground"
                    }`}
                  >
                    <T>Full access (also allow my phone)</T>
                  </button>
                </div>
              </div>
            </div>

            <details className="rounded-xl border border-border bg-muted/15 px-3 py-2">
              <summary className="cursor-pointer text-xs font-medium text-muted-foreground hover:text-foreground">
                <T>Advanced options (port, HTTPS, custom TLS cert)</T>
              </summary>
              <div className="mt-3 grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                <div className="space-y-1">
                  <label className="text-2xs text-muted-foreground">
                    <T>Remote loopback port</T>
                  </label>
                  <Input
                    type="number"
                    min={1024}
                    max={65535}
                    value={remotePort}
                    onChange={(e) => setRemotePort(e.target.value)}
                    disabled={!canManage}
                  />
                </div>
                <div className="flex items-end pb-1">
                  <label className="flex items-center gap-2 text-xs text-muted-foreground">
                    <Checkbox
                      checked={useHttps}
                      disabled={!canManage || !publicDomain.trim()}
                      onCheckedChange={(checked) => setUseHttps(checked === true)}
                    />
                    <span>
                      <T>HTTPS URL</T>
                    </span>
                  </label>
                </div>
                <div className="space-y-1">
                  <label className="text-2xs text-muted-foreground">
                    <T>TLS cert path (optional, auto-detected if present)</T>
                  </label>
                  <Input
                    value={sslCertPath}
                    onChange={(e) => setSslCertPath(e.target.value)}
                    placeholder="/etc/nginx/ssl/fullchain.pem"
                    disabled={!canManage}
                  />
                </div>
                <div className="space-y-1">
                  <label className="text-2xs text-muted-foreground">
                    <T>TLS key path (optional)</T>
                  </label>
                  <Input
                    value={sslKeyPath}
                    onChange={(e) => setSslKeyPath(e.target.value)}
                    placeholder="/etc/nginx/ssl/privkey.pem"
                    disabled={!canManage}
                  />
                </div>
              </div>
            </details>

            {errorDetail ? (
              <div className="flex items-start gap-2 rounded-lg border border-destructive/40 bg-destructive/10 p-3 text-xs text-destructive">
                <AlertTriangleIcon className="mt-0.5 size-4 shrink-0" />
                <p className="break-words whitespace-pre-wrap">{errorDetail}</p>
              </div>
            ) : null}

            {probeResult ? (
              <div className="space-y-2.5 rounded-xl border border-border bg-muted/15 p-3.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <ServerIcon className="size-4 text-primary" />
                    <span className="text-xs font-semibold text-foreground">
                      {probeResult.hostname ?? host}
                    </span>
                    {sshKeyAuthorized ? (
                      <Badge variant="success">
                        <T>SSH key auto-authorized</T>
                      </Badge>
                    ) : null}
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5">
                    <Badge variant="outline">
                      {probeResult.detectedProxy === "nginx"
                        ? gt`Nginx`
                        : probeResult.detectedProxy === "caddy"
                          ? gt`Caddy`
                          : probeResult.detectedProxy === "cloudflared"
                            ? gt`Cloudflare Tunnel`
                            : gt`No proxy detected`}
                    </Badge>
                    {probeResult.memoryAvailableMb !== null &&
                    probeResult.memoryTotalMb !== null ? (
                      <Badge variant="secondary">
                        <T>
                          RAM: <Var>{probeResult.memoryAvailableMb}</Var> /{" "}
                          <Var>{probeResult.memoryTotalMb}</Var> MB free
                        </T>
                      </Badge>
                    ) : null}
                  </div>
                </div>

                <p className="text-xs text-muted-foreground">{probeResult.summary}</p>

                {!probeResult.webStaticReady ? (
                  <p className="text-2xs text-warning">
                    <T>
                      Dev mode note: build the web bundle once (vp --filter @t3tools/web build) so
                      remote browsers receive the guest page directly instead of a localhost
                      redirect.
                    </T>
                  </p>
                ) : null}

                {probeResult.previewConfig ? (
                  <details className="rounded-lg border border-border/70 bg-background/80 p-2.5">
                    <summary className="cursor-pointer text-2xs font-medium text-foreground">
                      {probeResult.targetFilePath ? (
                        <T>
                          Preview isolated config (<Var>{probeResult.targetFilePath}</Var>)
                        </T>
                      ) : (
                        <T>Preview setup instructions</T>
                      )}
                    </summary>
                    <pre className="mt-2 max-h-44 overflow-auto whitespace-pre-wrap break-all font-mono text-2xs text-muted-foreground">
                      {probeResult.previewConfig}
                    </pre>
                  </details>
                ) : null}
              </div>
            ) : null}

            {provisionResult ? (
              <div className="space-y-2 rounded-xl border border-primary/30 bg-primary/5 p-3.5">
                <div className="flex items-center gap-2 text-xs font-medium text-foreground">
                  <ShieldCheckIcon className="size-4 text-primary" />
                  <span>{provisionResult.message}</span>
                </div>
                {provisionResult.manualInstructions ? (
                  <div className="space-y-1.5">
                    <pre className="max-h-44 overflow-auto whitespace-pre-wrap break-words rounded-md border border-border bg-background p-2.5 font-mono text-2xs text-foreground">
                      {provisionResult.manualInstructions}
                    </pre>
                    <Button
                      size="xs"
                      variant="outline"
                      onClick={() =>
                        copyToClipboard(provisionResult.manualInstructions ?? "", {
                          kind: "manual",
                        })
                      }
                    >
                      {copiedKey === "manual" ? (
                        <CheckIcon className="size-3.5" />
                      ) : (
                        <CopyIcon className="size-3.5" />
                      )}
                      <T>Copy instructions</T>
                    </Button>
                  </div>
                ) : null}
              </div>
            ) : null}

            {isRunningRelay && status?.publicUrl ? (
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-border bg-muted/20 p-3">
                <div className="flex min-w-0 items-center gap-2">
                  <Badge variant="success">
                    <T>Relay active</T>
                  </Badge>
                  <code className="truncate font-mono text-xs text-foreground">
                    {status.publicUrl}
                  </code>
                </div>
                <div className="flex items-center gap-1.5">
                  <Button
                    size="xs"
                    variant="outline"
                    onClick={() => copyToClipboard(status.publicUrl ?? "", { kind: "url" })}
                  >
                    {copiedKey === "url" ? (
                      <CheckIcon className="size-3.5" />
                    ) : (
                      <CopyIcon className="size-3.5" />
                    )}
                    <T>Copy URL</T>
                  </Button>
                  <Button
                    size="xs"
                    variant="outline"
                    disabled={!canSubmit}
                    onClick={() => void handleStopTunnel()}
                  >
                    <SquareIcon className="size-3.5" />
                    <T>Stop</T>
                  </Button>
                </div>
              </div>
            ) : null}
          </div>
        </DialogPanel>

        <DialogFooter className="flex-wrap items-center justify-between">
          <Button
            size="sm"
            variant="ghost"
            disabled={!canEnable}
            onClick={() => void handleProbeOnly()}
          >
            {busyAction === "probe" ? (
              <Spinner className="size-3.5" />
            ) : (
              <RefreshCwIcon className="size-3.5" />
            )}
            <T>Inspect only</T>
          </Button>

          <div className="flex items-center gap-2">
            {isRunningRelay ? (
              <Button
                size="sm"
                variant="outline"
                disabled={!canSubmit}
                onClick={() => void handleStopTunnel()}
              >
                <SquareIcon className="size-3.5" />
                <T>Stop</T>
              </Button>
            ) : null}
            <Button size="sm" disabled={!canEnable} onClick={() => void handleOneClickEnable()}>
              {busyAction === "enable" ? (
                <Spinner className="size-3.5" />
              ) : (
                <PlayIcon className="size-3.5" />
              )}
              {busyAction === "enable" ? (
                <T>Deploying &amp; starting...</T>
              ) : isRunningRelay ? (
                <T>Redeploy &amp; restart</T>
              ) : (
                <T>One-click enable</T>
              )}
            </Button>
          </div>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
