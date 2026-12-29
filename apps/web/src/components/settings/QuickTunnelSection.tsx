import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type {
  EnvironmentId,
  QuickTunnelProvider,
  QuickTunnelStatus,
  RelayClientInstallProgressStage,
} from "@t3tools/contracts";
import { T, useGT } from "gt-react";
import {
  CheckIcon,
  CloudIcon,
  CopyIcon,
  ExternalLinkIcon,
  GlobeIcon,
  PlayIcon,
  RefreshCwIcon,
  SquareIcon,
} from "lucide-react";
import { useEffect, useState } from "react";

import { m as resolveMessage } from "../../i18n/messages";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { AnimatedContent } from "../reactbits/AnimatedContent";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { toastManager } from "../ui/toast";
import { KorusCloudDialog } from "./KorusCloudDialog";
import { SshCloudRelayDialog } from "./SshCloudRelayDialog";
import { SettingsRow, SettingsSection } from "./settingsLayout";
import { useSearchableSetting } from "./settingsSearch";

export function formatQuickTunnelInstallStage(
  stage: RelayClientInstallProgressStage | null | undefined,
  gt: ReturnType<typeof useGT>,
): string | null {
  switch (stage) {
    case "checking":
      return gt`Checking cloudflared...`;
    case "waiting_for_lock":
      return gt`Waiting for installer...`;
    case "downloading":
      return gt`Downloading cloudflared...`;
    case "verifying":
      return gt`Verifying download...`;
    case "installing":
      return gt`Installing cloudflared...`;
    case "validating":
      return gt`Validating binary...`;
    case "activating":
      return gt`Activating binary...`;
    default:
      return null;
  }
}

export function QuickTunnelSection({
  environmentId,
  canManage,
  status,
  isPending = false,
  error = null,
  onRefresh,
}: {
  readonly environmentId: EnvironmentId;
  readonly canManage: boolean;
  readonly status: QuickTunnelStatus | null | undefined;
  readonly isPending?: boolean;
  readonly error?: string | null;
  readonly onRefresh: () => void;
}) {
  const gt = useGT();
  const searchableSetting = useSearchableSetting();
  const startTunnel = useAtomCommand(serverEnvironment.quickTunnelStart);
  const stopTunnel = useAtomCommand(serverEnvironment.quickTunnelStop);

  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [copiedUrl, setCopiedUrl] = useState(false);
  const [korusCloudDialogOpen, setKorusCloudDialogOpen] = useState(false);
  const [relayDialogOpen, setRelayDialogOpen] = useState(false);

  const isBusy = busyAction !== null;
  const installStageText = formatQuickTunnelInstallStage(status?.installStage, gt);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- polls installStage progress only while cloudflared is actively starting/downloading
  useEffect(() => {
    if (busyAction !== "cloudflared") return;
    const interval = window.setInterval(() => {
      onRefresh();
    }, 700);
    return () => window.clearInterval(interval);
  }, [busyAction, onRefresh]);

  const statusBadge = (() => {
    if (error && !status) {
      return <Badge variant="error">{gt`Error`}</Badge>;
    }
    if (isPending && !status) {
      return <Badge variant="secondary">{gt`Loading…`}</Badge>;
    }
    switch (status?.state) {
      case "running":
        return <Badge variant="success">{gt`Running`}</Badge>;
      case "starting":
        return <Badge variant="info">{installStageText ?? gt`Starting`}</Badge>;
      case "error":
        return <Badge variant="error">{gt`Error`}</Badge>;
      default:
        return <Badge variant="secondary">{gt`Idle`}</Badge>;
    }
  })();

  const handleStart = async (provider: QuickTunnelProvider) => {
    setBusyAction(provider);
    const res = await startTunnel({ environmentId, input: { provider } });
    setBusyAction(null);
    if (res._tag === "Success") {
      onRefresh();
      if (res.value.state === "running" && res.value.publicUrl) {
        toastManager.add({
          type: "success",
          title:
            provider === "korus-cloud"
              ? gt`Korus Cloud tunnel started`
              : provider === "cloudflared"
                ? gt`Cloudflare Quick Tunnel started`
                : provider === "tailscale-funnel"
                  ? gt`Tailscale Funnel started`
                  : gt`Cloud SSH relay started`,
        });
      } else {
        toastManager.add({
          type: "error",
          title: gt`Could not start tunnel`,
          description: res.value.lastError ?? gt`Failed to start tunnel.`,
        });
      }
    } else if (!isAtomCommandInterrupted(res)) {
      onRefresh();
      const error = squashAtomCommandFailure(res);
      toastManager.add({
        type: "error",
        title: gt`Could not start tunnel`,
        description:
          error instanceof Error
            ? (thrownErrorMessage(error, resolveMessage) ?? error.message)
            : gt`Failed to start tunnel.`,
      });
    }
  };

  const handleStop = async () => {
    setBusyAction("stop");
    const res = await stopTunnel({ environmentId, input: {} });
    setBusyAction(null);
    if (res._tag === "Success") {
      onRefresh();
      toastManager.add({ type: "success", title: gt`Tunnel stopped` });
    } else if (!isAtomCommandInterrupted(res)) {
      const error = squashAtomCommandFailure(res);
      toastManager.add({
        type: "error",
        title: gt`Could not stop tunnel`,
        description:
          error instanceof Error
            ? (thrownErrorMessage(error, resolveMessage) ?? error.message)
            : gt`Failed to stop tunnel.`,
      });
    }
  };

  const handleCopyUrl = (url: string) => {
    void navigator.clipboard.writeText(url).then(
      () => {
        setCopiedUrl(true);
        setTimeout(() => setCopiedUrl(false), 1600);
        toastManager.add({ type: "success", title: gt`Copied public URL` });
      },
      () => {
        toastManager.add({ type: "error", title: gt`Could not copy to clipboard` });
      },
    );
  };

  const cloudflareProvider = status?.providers.find((item) => item.provider === "cloudflared");
  const tailscaleProvider = status?.providers.find((item) => item.provider === "tailscale-funnel");
  const sshRelayProvider = status?.providers.find((item) => item.provider === "ssh-relay");
  const savedKorusCloudConfig = status?.korusCloudConfig ?? null;
  const savedRelayConfig = status?.sshRelayConfig ?? null;

  return (
    <SettingsSection
      id="quick-tunnel"
      title={searchableSetting("quick-tunnel").title}
      headerAction={
        <div className="flex items-center gap-2">
          {statusBadge}
          <Button
            size="sm"
            variant="ghost"
            disabled={isBusy}
            aria-label={gt`Refresh quick tunnel status`}
            onClick={() => onRefresh()}
          >
            <RefreshCwIcon aria-hidden />
          </Button>
          {status?.state === "running" || status?.state === "starting" ? (
            <Button
              size="sm"
              variant="outline"
              disabled={!canManage || isBusy}
              onClick={() => void handleStop()}
            >
              <SquareIcon aria-hidden />
              <T>Stop</T>
            </Button>
          ) : null}
        </div>
      }
    >
      <AnimatedContent distancePx={8}>
        <SettingsRow
          title={gt`Korus Cloud Relay (Self-Hosted WSS)`}
          description={
            savedKorusCloudConfig
              ? gt`Zero-binary 443 WSS tunnel via ${{ url: savedKorusCloudConfig.cloudUrl }} (${{ email: savedKorusCloudConfig.email }}).`
              : gt`Connect to your own self-hosted Korus Cloud server over outbound 443 HTTPS/WSS. No cloudflared, SSH, or T3 Connect required.`
          }
          control={
            <div className="flex items-center gap-2">
              <Button
                size="sm"
                variant="outline"
                disabled={!canManage || isBusy}
                onClick={() => setKorusCloudDialogOpen(true)}
              >
                <CloudIcon aria-hidden />
                {savedKorusCloudConfig ? <T>Configure</T> : <T>Connect Korus Cloud</T>}
              </Button>
              {savedKorusCloudConfig ? (
                <Button
                  size="sm"
                  variant={status?.activeProvider === "korus-cloud" ? "secondary" : "default"}
                  disabled={!canManage || isBusy}
                  onClick={() => void handleStart("korus-cloud")}
                >
                  <PlayIcon aria-hidden />
                  {busyAction === "korus-cloud" ? (
                    <T>Starting...</T>
                  ) : status?.activeProvider === "korus-cloud" ? (
                    <T>Restart</T>
                  ) : (
                    <T>Start tunnel</T>
                  )}
                </Button>
              ) : null}
            </div>
          }
        />

        <SettingsRow
          title={gt`Cloudflare Quick Tunnel`}
          description={
            cloudflareProvider?.installed
              ? gt`Create an instant temporary HTTPS URL without a Cloudflare account.`
              : cloudflareProvider?.autoInstallSupported
                ? gt`Download cloudflared automatically (SHA-256 verified) and create a temporary HTTPS URL without an account.`
                : gt`Install cloudflared locally (brew install cloudflared) for instant accountless HTTPS access.`
          }
          control={
            <Button
              size="sm"
              variant={status?.activeProvider === "cloudflared" ? "secondary" : "default"}
              disabled={
                !canManage ||
                isBusy ||
                (!cloudflareProvider?.installed && !cloudflareProvider?.autoInstallSupported)
              }
              onClick={() => void handleStart("cloudflared")}
            >
              <PlayIcon aria-hidden />
              {busyAction === "cloudflared" ? (
                (installStageText ?? <T>Starting...</T>)
              ) : status?.activeProvider === "cloudflared" ? (
                <T>Restart</T>
              ) : cloudflareProvider?.installed ? (
                <T>One-click tunnel</T>
              ) : cloudflareProvider?.autoInstallSupported ? (
                <T>Download &amp; start</T>
              ) : (
                <T>One-click tunnel</T>
              )}
            </Button>
          }
        />

        <SettingsRow
          title={gt`Tailscale Funnel`}
          description={
            tailscaleProvider?.installed
              ? gt`Publish this machine on your tailnet HTTPS hostname via tailscale funnel.`
              : gt`Install Tailscale and enable Funnel in your tailnet to publish via Tailscale.`
          }
          control={
            <Button
              size="sm"
              variant={status?.activeProvider === "tailscale-funnel" ? "secondary" : "outline"}
              disabled={!canManage || isBusy || !tailscaleProvider?.installed}
              onClick={() => void handleStart("tailscale-funnel")}
            >
              <GlobeIcon aria-hidden />
              {busyAction === "tailscale-funnel" ? (
                <T>Starting...</T>
              ) : status?.activeProvider === "tailscale-funnel" ? (
                <T>Restart</T>
              ) : (
                <T>Enable Funnel</T>
              )}
            </Button>
          }
        />

        <SettingsRow
          title={gt`Cloud Server Relay (Aliyun / VPS)`}
          description={
            savedRelayConfig
              ? gt`SSH reverse tunnel via ${{ host: savedRelayConfig.publicDomain ?? savedRelayConfig.host }} (~5 MB RAM on server, auto-reconnect).`
              : gt`Use your own Aliyun or Linux VPS as an HTTPS proxy entry with one-click Nginx/Caddy/Cloudflare auto-detection (~5 MB RAM).`
          }
          control={
            <div className="flex items-center gap-2">
              <Button
                size="sm"
                variant="outline"
                disabled={!canManage || isBusy || !sshRelayProvider?.installed}
                onClick={() => setRelayDialogOpen(true)}
              >
                <CloudIcon aria-hidden />
                {savedRelayConfig ? <T>Configure</T> : <T>One-click deploy</T>}
              </Button>
              {savedRelayConfig ? (
                <Button
                  size="sm"
                  variant={status?.activeProvider === "ssh-relay" ? "secondary" : "default"}
                  disabled={!canManage || isBusy || !sshRelayProvider?.installed}
                  onClick={() => void handleStart("ssh-relay")}
                >
                  <PlayIcon aria-hidden />
                  {busyAction === "ssh-relay" ? (
                    <T>Starting...</T>
                  ) : status?.activeProvider === "ssh-relay" ? (
                    <T>Restart</T>
                  ) : (
                    <T>Start relay</T>
                  )}
                </Button>
              ) : null}
            </div>
          }
        />

        {status?.publicUrl ? (
          <SettingsRow
            title={gt`Public endpoint`}
            description={
              status.targetUrl
                ? gt`Forwarding to ${{ targetUrl: status.targetUrl }}`
                : gt`Active public tunnel URL`
            }
            control={
              <div className="flex flex-wrap items-center gap-2">
                <code className="max-w-72 truncate rounded-md border border-border bg-muted/40 px-2 py-1 font-mono text-xs text-foreground">
                  {status.publicUrl}
                </code>
                <Button
                  size="sm"
                  variant="outline"
                  aria-label={gt`Copy public URL`}
                  onClick={() => handleCopyUrl(status.publicUrl ?? "")}
                >
                  {copiedUrl ? <CheckIcon aria-hidden /> : <CopyIcon aria-hidden />}
                  <T>Copy</T>
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => {
                    const target = status.publicUrl ?? "";
                    if (target.startsWith("https://") || target.startsWith("http://")) {
                      window.open(target, "_blank", "noopener,noreferrer");
                    }
                  }}
                >
                  <ExternalLinkIcon aria-hidden />
                  <T>Open</T>
                </Button>
              </div>
            }
          />
        ) : null}

        {!canManage ? (
          <div className="mx-3 mb-3 rounded-md border border-border/70 bg-muted/40 px-3 py-2 text-xs text-muted-foreground sm:mx-4">
            <T>This session does not have access write permission to start or stop tunnels.</T>
          </div>
        ) : null}

        {(error ?? status?.lastError) ? (
          <div className="mx-3 mb-3 rounded-md border border-destructive/25 bg-destructive/10 px-3 py-2 text-xs text-destructive sm:mx-4">
            {error ?? status?.lastError}
          </div>
        ) : null}
      </AnimatedContent>
      <KorusCloudDialog
        open={korusCloudDialogOpen}
        onOpenChange={setKorusCloudDialogOpen}
        environmentId={environmentId}
        status={status}
        canManage={canManage}
        onUpdated={onRefresh}
      />
      <SshCloudRelayDialog
        open={relayDialogOpen}
        onOpenChange={setRelayDialogOpen}
        environmentId={environmentId}
        status={status}
        canManage={canManage}
        onUpdated={onRefresh}
      />
    </SettingsSection>
  );
}
