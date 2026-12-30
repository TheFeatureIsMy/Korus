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
  ChevronRightIcon,
  CloudIcon,
  CopyIcon,
  ExternalLinkIcon,
  GlobeIcon,
  PlayIcon,
  RefreshCwIcon,
  SmartphoneIcon,
  SquareIcon,
} from "lucide-react";
import { useEffect, useState } from "react";

import { m as resolveMessage } from "../../i18n/messages";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { toastManager } from "../ui/toast";
import { KorusCloudDialog } from "./KorusCloudDialog";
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
  onConnectMobile,
}: {
  readonly environmentId: EnvironmentId;
  readonly canManage: boolean;
  readonly status: QuickTunnelStatus | null | undefined;
  readonly isPending?: boolean;
  readonly error?: string | null;
  readonly onRefresh: () => void;
  readonly onConnectMobile: () => void;
}) {
  const gt = useGT();
  const searchableSetting = useSearchableSetting();
  const startTunnel = useAtomCommand(serverEnvironment.quickTunnelStart);
  const stopTunnel = useAtomCommand(serverEnvironment.quickTunnelStop);

  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [copiedUrl, setCopiedUrl] = useState(false);
  const [korusCloudDialogOpen, setKorusCloudDialogOpen] = useState(false);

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

  const isKorusRunning =
    status?.state === "running" &&
    status.activeProvider === "korus-cloud" &&
    Boolean(status.publicUrl);
  const isOtherTunnelRunning =
    (status?.state === "running" || status?.state === "starting") && !isKorusRunning;

  const korusStatusBadge = (() => {
    if (error && !status) return <Badge variant="error">{gt`Error`}</Badge>;
    if (isPending && !status) return <Badge variant="secondary">{gt`Loading…`}</Badge>;
    if (isKorusRunning) return <Badge variant="success">{gt`Connected`}</Badge>;
    if (status?.state === "starting" && status.activeProvider === "korus-cloud") {
      return <Badge variant="info">{gt`Connecting…`}</Badge>;
    }
    if (status?.state === "error" && status.activeProvider === "korus-cloud") {
      return <Badge variant="error">{gt`Error`}</Badge>;
    }
    return null;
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
              ? gt`Korus Cloud connected`
              : provider === "cloudflared"
                ? gt`Cloudflare Quick Tunnel started`
                : gt`Tailscale Funnel started`,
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
      toastManager.add({
        type: "success",
        title: isKorusRunning ? gt`Korus Cloud disconnected` : gt`Tunnel stopped`,
      });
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
  const savedKorusCloudConfig = status?.korusCloudConfig ?? null;

  const isKorusActiveOrStarting =
    isKorusRunning || (status?.state === "starting" && status.activeProvider === "korus-cloud");

  return (
    <SettingsSection
      id="quick-tunnel"
      icon={<SmartphoneIcon aria-hidden className="size-4" />}
      title={searchableSetting("quick-tunnel").title}
      description={gt`Pair the Korus mobile app from anywhere with Korus Cloud, or directly over Wi-Fi.`}
      headerAction={
        <Button
          size="sm"
          variant="ghost"
          disabled={isBusy}
          aria-label={gt`Refresh connection status`}
          onClick={() => onRefresh()}
        >
          <RefreshCwIcon aria-hidden />
        </Button>
      }
    >
      <SettingsRow
        title={
          <span className="flex items-center gap-2">
            <T>Korus Cloud</T>
            {korusStatusBadge}
          </span>
        }
        description={
          savedKorusCloudConfig
            ? isKorusRunning
              ? gt`Signed in as ${{ email: savedKorusCloudConfig.email }}. Open Korus on your phone and tap this computer, or tap Connect phone.`
              : gt`Signed in as ${{ email: savedKorusCloudConfig.email }}. Start Korus Cloud so your phone can reach this computer.`
            : gt`Recommended. Sign in once and connect your phone from anywhere. No network setup needed.`
        }
        control={
          <div className="flex flex-wrap items-center gap-2">
            <Button size="sm" variant="default" onClick={onConnectMobile}>
              <SmartphoneIcon aria-hidden />
              <T>Connect phone</T>
            </Button>
            {savedKorusCloudConfig && !isKorusActiveOrStarting ? (
              <Button
                size="sm"
                variant="outline"
                disabled={!canManage || isBusy}
                onClick={() => void handleStart("korus-cloud")}
              >
                {busyAction === "korus-cloud" ? (
                  <RefreshCwIcon aria-hidden className="animate-spin" />
                ) : (
                  <PlayIcon aria-hidden />
                )}
                {busyAction === "korus-cloud" ? <T>Connecting…</T> : <T>Connect</T>}
              </Button>
            ) : null}
            {isKorusActiveOrStarting ? (
              <Button
                size="sm"
                variant="outline"
                disabled={!canManage || isBusy}
                onClick={() => void handleStop()}
              >
                {busyAction === "stop" ? (
                  <RefreshCwIcon aria-hidden className="animate-spin" />
                ) : (
                  <SquareIcon aria-hidden />
                )}
                <T>Disconnect</T>
              </Button>
            ) : null}
            <Button
              size="sm"
              variant="outline"
              disabled={!canManage || isBusy}
              onClick={() => setKorusCloudDialogOpen(true)}
            >
              <CloudIcon aria-hidden />
              {savedKorusCloudConfig ? <T>Account</T> : <T>Sign in</T>}
            </Button>
          </div>
        }
      />

      {isOtherTunnelRunning && status?.publicUrl ? (
        <SettingsRow
          title={gt`Active tunnel address`}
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

      <details className="group">
        <summary className="flex min-h-12 cursor-pointer list-none items-center justify-between gap-3 px-4 py-3 text-sm font-medium text-foreground outline-none transition-colors hover:bg-muted/35 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring sm:px-5 [&::-webkit-details-marker]:hidden">
          <span>
            <T>Advanced connection options</T>
            <span className="ml-2 text-xs font-normal text-muted-foreground">
              <T>Cloudflare Quick Tunnel, Tailscale Funnel</T>
            </span>
          </span>
          <ChevronRightIcon
            aria-hidden
            className="size-4 shrink-0 text-muted-foreground transition-transform duration-150 group-open:rotate-90"
          />
        </summary>
        <div className="border-t border-border/55 *:not-first:border-t *:not-first:border-border/55 [&>[data-slot=settings-row]]:rounded-none [&>[data-slot=settings-row]:last-child]:rounded-b-2xl">
          <SettingsRow
            title={
              <span className="flex items-center gap-2">
                <T>Cloudflare Quick Tunnel</T>
                {status?.activeProvider === "cloudflared" && status.state === "running" ? (
                  <Badge variant="success">{gt`Running`}</Badge>
                ) : null}
              </span>
            }
            description={
              cloudflareProvider?.installed
                ? gt`Temporary public HTTPS address, no account needed. Address changes every restart.`
                : cloudflareProvider?.autoInstallSupported
                  ? gt`Downloads cloudflared automatically to create a temporary public HTTPS address.`
                  : gt`Install cloudflared locally (brew install cloudflared) to create a temporary HTTPS address.`
            }
            control={
              <div className="flex flex-wrap items-center gap-2">
                <Button
                  size="sm"
                  variant={status?.activeProvider === "cloudflared" ? "secondary" : "outline"}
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
                    <T>Start</T>
                  ) : cloudflareProvider?.autoInstallSupported ? (
                    <T>Download &amp; start</T>
                  ) : (
                    <T>Start</T>
                  )}
                </Button>
                {status?.activeProvider === "cloudflared" &&
                (status.state === "running" || status.state === "starting") ? (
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
          />

          <SettingsRow
            title={
              <span className="flex items-center gap-2">
                <T>Tailscale Funnel</T>
                {status?.activeProvider === "tailscale-funnel" && status.state === "running" ? (
                  <Badge variant="success">{gt`Running`}</Badge>
                ) : null}
              </span>
            }
            description={
              tailscaleProvider?.installed
                ? gt`Publish this computer over HTTPS on your Tailscale network.`
                : gt`Install Tailscale and enable Funnel in your tailnet to use Tailscale HTTPS.`
            }
            control={
              <div className="flex flex-wrap items-center gap-2">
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
                {status?.activeProvider === "tailscale-funnel" &&
                (status.state === "running" || status.state === "starting") ? (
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
          />
        </div>
      </details>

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

      <KorusCloudDialog
        open={korusCloudDialogOpen}
        onOpenChange={setKorusCloudDialogOpen}
        environmentId={environmentId}
        status={status}
        canManage={canManage}
        onUpdated={onRefresh}
      />
    </SettingsSection>
  );
}
