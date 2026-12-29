import {
  AuthAccessWriteScope,
  AuthStandardClientScopes,
  type AdvertisedEndpoint,
  type AuthEnvironmentScope,
  type AuthPairingCredentialResult,
  type EnvironmentId,
  type QuickTunnelProvider,
  type QuickTunnelStatus,
} from "@t3tools/contracts";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { T, useGT } from "gt-react";
import {
  CheckCircle2Icon,
  CheckIcon,
  CopyIcon,
  GlobeIcon,
  NetworkIcon,
  RefreshCwIcon,
  SmartphoneIcon,
  SquareIcon,
  WifiIcon,
} from "lucide-react";
import { useEffect, useEffectEvent, useState } from "react";

import type { ServerClientSessionRecord } from "~/environments/primary";
import { useCopyToClipboard } from "~/hooks/useCopyToClipboard";
import { m as resolveMessage } from "~/i18n/messages";
import { authEnvironment } from "~/state/auth";
import { readEnvironmentScope } from "~/state/session";
import { serverEnvironment } from "~/state/server";
import { useAtomCommand } from "~/state/use-atom-command";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { QRCodeSvg } from "../ui/qr-code";
import { Spinner } from "../ui/spinner";
import { stackedThreadToast, toastManager } from "../ui/toast";
import {
  connectDeviceName,
  isQrShareableEndpoint,
  isTailscaleHttpsEndpoint,
  resolveAdvertisedEndpointPairingUrl,
} from "./ConnectionsSettings.logic";
import { formatQuickTunnelInstallStage } from "./QuickTunnelSection";

type ConnectMobileTab = "lan" | "tailscale" | "cloudflared";

function resolveDefaultTab(
  endpoints: ReadonlyArray<AdvertisedEndpoint>,
  quickTunnelStatus: QuickTunnelStatus | null | undefined,
  isNetworkAccessible: boolean,
): ConnectMobileTab {
  if (quickTunnelStatus?.state === "running") {
    return quickTunnelStatus.activeProvider === "tailscale-funnel" ? "tailscale" : "cloudflared";
  }
  if (endpoints.some(isTailscaleHttpsEndpoint)) {
    return "tailscale";
  }
  if (
    isNetworkAccessible &&
    endpoints.some((e) => e.reachability === "lan" && isQrShareableEndpoint(e))
  ) {
    return "lan";
  }
  if (quickTunnelStatus?.providers.some((p) => p.provider === "tailscale-funnel" && p.installed)) {
    return "tailscale";
  }
  if (
    quickTunnelStatus?.providers.some(
      (p) => p.provider === "cloudflared" && (p.installed || p.autoInstallSupported),
    )
  ) {
    return "cloudflared";
  }
  return "lan";
}

function findEndpointForTab(
  tab: ConnectMobileTab,
  endpoints: ReadonlyArray<AdvertisedEndpoint>,
): AdvertisedEndpoint | null {
  if (tab === "lan") {
    return (
      endpoints.find((e) => e.reachability === "lan" && isQrShareableEndpoint(e)) ??
      endpoints.find(
        (e) =>
          e.reachability === "private-network" &&
          !isTailscaleHttpsEndpoint(e) &&
          isQrShareableEndpoint(e),
      ) ??
      null
    );
  }
  if (tab === "tailscale") {
    return (
      endpoints.find((e) => e.id.startsWith("quick-tunnel:tailscale-funnel:")) ??
      endpoints.find(isTailscaleHttpsEndpoint) ??
      null
    );
  }
  return endpoints.find((e) => e.id.startsWith("quick-tunnel:cloudflared:")) ?? null;
}

export function ConnectMobileDialog({
  open,
  onOpenChange,
  environmentId,
  endpoints,
  activePairingIds,
  clientSessions,
  baselineSessionIds,
  createdPairingCredentials,
  activeCredentialId,
  isAutoMintingCode,
  autoMintError,
  onPairingLinkCreated,
  delegatableScopes,
  canWriteAccess,
  canManageLocalBackend,
  hasDesktopBridge,
  isNetworkAccessible,
  quickTunnelStatus,
  onQuickTunnelRefresh,
  onRequestEnableNetworkAccess,
}: {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly environmentId: EnvironmentId;
  readonly endpoints: ReadonlyArray<AdvertisedEndpoint>;
  readonly activePairingIds: ReadonlySet<string> | null;
  readonly clientSessions: ReadonlyArray<ServerClientSessionRecord> | null;
  readonly baselineSessionIds: ReadonlySet<string> | null;
  readonly createdPairingCredentials: ReadonlyMap<string, string>;
  readonly activeCredentialId: string | null;
  readonly isAutoMintingCode: boolean;
  readonly autoMintError: string | null;
  readonly onPairingLinkCreated: (result: AuthPairingCredentialResult) => void;
  readonly delegatableScopes: ReadonlyArray<AuthEnvironmentScope>;
  readonly canWriteAccess: boolean;
  readonly canManageLocalBackend: boolean;
  readonly hasDesktopBridge: boolean;
  readonly isNetworkAccessible: boolean;
  readonly quickTunnelStatus: QuickTunnelStatus | null | undefined;
  readonly onQuickTunnelRefresh: () => void;
  readonly onRequestEnableNetworkAccess: () => void;
}) {
  const gt = useGT();
  const createPairingCredential = useAtomCommand(authEnvironment.createPairingCredential, {
    reportFailure: false,
  });
  const startTunnel = useAtomCommand(serverEnvironment.quickTunnelStart);
  const stopTunnel = useAtomCommand(serverEnvironment.quickTunnelStop);

  const [selectedTab, setSelectedTab] = useState<ConnectMobileTab | null>(null);
  const [isMintingCode, setIsMintingCode] = useState(false);
  const [mintError, setMintError] = useState<string | null>(null);
  const [busyTunnel, setBusyTunnel] = useState<QuickTunnelProvider | "stop" | null>(null);
  const [copiedField, setCopiedField] = useState<"url" | "code" | "cmd" | null>(null);

  const refreshTunnelProgress = useEffectEvent(onQuickTunnelRefresh);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- polls installStage progress only while cloudflared is actively starting/downloading
  useEffect(() => {
    if (!open || busyTunnel !== "cloudflared") return;
    const interval = window.setInterval(() => refreshTunnelProgress(), 700);
    return () => window.clearInterval(interval);
  }, [open, busyTunnel]);

  const { copyToClipboard } = useCopyToClipboard<{ kind: "url" | "code" | "cmd" }>({
    onCopy: ({ kind }) => {
      setCopiedField(kind);
      setTimeout(() => setCopiedField((current) => (current === kind ? null : current)), 1600);
    },
    onError: (error) => {
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: gt`Could not copy to clipboard`,
          description: error.message,
        }),
      );
    },
  });

  const activeTab =
    selectedTab ?? resolveDefaultTab(endpoints, quickTunnelStatus, isNetworkAccessible);
  const endpoint = findEndpointForTab(activeTab, endpoints);

  const activeCredential =
    activeCredentialId !== null &&
    (activePairingIds === null || activePairingIds.has(activeCredentialId))
      ? (createdPairingCredentials.get(activeCredentialId) ?? null)
      : null;
  const wasRedeemed =
    activeCredentialId !== null &&
    activePairingIds !== null &&
    !activePairingIds.has(activeCredentialId);
  const connectedSession =
    wasRedeemed && clientSessions !== null && baselineSessionIds !== null
      ? (clientSessions.find((session) => !baselineSessionIds.has(session.sessionId)) ?? null)
      : null;
  const effectiveMinting = isMintingCode || isAutoMintingCode;
  const effectiveMintError = mintError ?? autoMintError;
  const installStageText = formatQuickTunnelInstallStage(quickTunnelStatus?.installStage, gt);
  const activeTunnelForTab =
    endpoint !== null &&
    quickTunnelStatus?.state === "running" &&
    ((activeTab === "cloudflared" &&
      (quickTunnelStatus.activeProvider === "korus-cloud" ||
        quickTunnelStatus.activeProvider === "cloudflared" ||
        quickTunnelStatus.activeProvider === "ssh-relay")) ||
      (activeTab === "tailscale" && quickTunnelStatus.activeProvider === "tailscale-funnel"));

  const pairingUrl =
    endpoint && activeCredential
      ? resolveAdvertisedEndpointPairingUrl(endpoint, activeCredential)
      : null;

  const cloudflareProvider = quickTunnelStatus?.providers.find((p) => p.provider === "cloudflared");
  const tailscaleProvider = quickTunnelStatus?.providers.find(
    (p) => p.provider === "tailscale-funnel",
  );
  const standardScopes = AuthStandardClientScopes.filter((scope) =>
    delegatableScopes.includes(scope),
  );
  const canCreateCode = canWriteAccess && standardScopes.length > 0;

  const handleMintCode = async () => {
    if (
      !canCreateCode ||
      !readEnvironmentScope(environmentId, AuthAccessWriteScope) ||
      !standardScopes.every((scope) => readEnvironmentScope(environmentId, scope))
    ) {
      return;
    }
    setMintError(null);
    setIsMintingCode(true);
    const result = await createPairingCredential({
      environmentId,
      input: { label: gt`Mobile app`, scopes: standardScopes },
    });
    setIsMintingCode(false);
    if (result._tag === "Success") {
      onPairingLinkCreated(result.value);
    } else if (!isAtomCommandInterrupted(result)) {
      const error = squashAtomCommandFailure(result);
      setMintError(
        error instanceof Error
          ? (thrownErrorMessage(error, resolveMessage) ?? error.message)
          : gt`Failed to create pairing code.`,
      );
    }
  };

  const handleStartTunnel = async (provider: QuickTunnelProvider) => {
    setBusyTunnel(provider);
    const res = await startTunnel({ environmentId, input: { provider } });
    setBusyTunnel(null);
    if (res._tag === "Success") {
      onQuickTunnelRefresh();
      if (res.value.state === "running" && res.value.publicUrl) {
        setSelectedTab(provider === "tailscale-funnel" ? "tailscale" : "cloudflared");
        toastManager.add(
          stackedThreadToast({
            type: "success",
            title:
              provider === "cloudflared"
                ? gt`Cloudflare Quick Tunnel started`
                : gt`Tailscale Funnel started`,
          }),
        );
      } else {
        toastManager.add(
          stackedThreadToast({
            type: "error",
            title: gt`Could not start tunnel`,
            description: res.value.lastError ?? gt`Failed to start tunnel.`,
          }),
        );
      }
    } else if (!isAtomCommandInterrupted(res)) {
      onQuickTunnelRefresh();
      const error = squashAtomCommandFailure(res);
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: gt`Could not start tunnel`,
          description:
            error instanceof Error
              ? (thrownErrorMessage(error, resolveMessage) ?? error.message)
              : gt`Failed to start tunnel.`,
        }),
      );
    }
  };

  const handleStopTunnel = async () => {
    setBusyTunnel("stop");
    const res = await stopTunnel({ environmentId, input: {} });
    setBusyTunnel(null);
    if (res._tag === "Success") {
      onQuickTunnelRefresh();
      toastManager.add(stackedThreadToast({ type: "success", title: gt`Tunnel stopped` }));
    } else if (!isAtomCommandInterrupted(res)) {
      const error = squashAtomCommandFailure(res);
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: gt`Could not stop tunnel`,
          description:
            error instanceof Error
              ? (thrownErrorMessage(error, resolveMessage) ?? error.message)
              : gt`Failed to stop tunnel.`,
        }),
      );
    }
  };

  const handleDialogOpenChange = (nextOpen: boolean) => {
    if (!nextOpen) {
      setSelectedTab(null);
      setMintError(null);
    }
    onOpenChange(nextOpen);
  };

  return (
    <Dialog open={open} onOpenChange={handleDialogOpenChange}>
      <DialogPopup>
        <DialogHeader>
          <DialogTitle>
            <span className="flex items-center gap-2">
              <SmartphoneIcon aria-hidden className="size-4" />
              <T>Connect mobile app</T>
            </span>
          </DialogTitle>
          <DialogDescription>
            <T>
              Choose how your phone reaches this computer, then scan the QR code in the mobile app.
            </T>
          </DialogDescription>
        </DialogHeader>

        <DialogPanel>
          <div className="space-y-4">
            <div className="flex flex-wrap gap-2" role="tablist" aria-label={gt`Connection method`}>
              <Button
                size="sm"
                variant={activeTab === "lan" ? "secondary" : "outline"}
                role="tab"
                aria-selected={activeTab === "lan"}
                onClick={() => setSelectedTab("lan")}
              >
                <WifiIcon aria-hidden />
                <T>Local network</T>
              </Button>
              <Button
                size="sm"
                variant={activeTab === "tailscale" ? "secondary" : "outline"}
                role="tab"
                aria-selected={activeTab === "tailscale"}
                onClick={() => setSelectedTab("tailscale")}
              >
                <NetworkIcon aria-hidden />
                <T>Tailscale</T>
              </Button>
              <Button
                size="sm"
                variant={activeTab === "cloudflared" ? "secondary" : "outline"}
                role="tab"
                aria-selected={activeTab === "cloudflared"}
                onClick={() => setSelectedTab("cloudflared")}
              >
                <GlobeIcon aria-hidden />
                <T>Quick Tunnel</T>
              </Button>
            </div>

            {activeTab === "cloudflared" ? (
              <div className="rounded-lg border border-border/60 bg-muted/30 px-3 py-2 text-xs text-muted-foreground">
                <T>
                  Creates a temporary HTTPS URL with no account required. Restarting the tunnel
                  generates a new address, so scan again after restarting.
                </T>
              </div>
            ) : activeTab === "tailscale" ? (
              <div className="rounded-lg border border-border/60 bg-muted/30 px-3 py-2 text-xs text-muted-foreground">
                <T>
                  Uses your stable Tailscale HTTPS hostname. Works from anywhere and supports live
                  device video streams.
                </T>
              </div>
            ) : (
              <div className="rounded-lg border border-border/60 bg-muted/30 px-3 py-2 text-xs text-muted-foreground">
                <T>
                  Fastest and keeps traffic on your local Wi-Fi. Both devices must be on the same
                  network.
                </T>
              </div>
            )}

            {endpoint === null ? (
              <div className="flex flex-col items-start gap-3 rounded-xl border border-border/60 bg-muted/20 p-4">
                {activeTab === "lan" ? (
                  <>
                    <p className="text-sm text-foreground">
                      {isNetworkAccessible
                        ? gt`No local network address is available yet.`
                        : gt`Network access is currently turned off on this machine.`}
                    </p>
                    {canManageLocalBackend && hasDesktopBridge && !isNetworkAccessible ? (
                      <Button
                        size="sm"
                        onClick={() => {
                          handleDialogOpenChange(false);
                          onRequestEnableNetworkAccess();
                        }}
                      >
                        <T>Enable network access</T>
                      </Button>
                    ) : null}
                  </>
                ) : activeTab === "tailscale" ? (
                  <>
                    <p className="text-sm text-foreground">
                      {tailscaleProvider?.installed
                        ? gt`Start Tailscale Funnel to get a stable HTTPS pairing address.`
                        : gt`Install Tailscale and enable Funnel in your tailnet to connect over a stable HTTPS address.`}
                    </p>
                    {tailscaleProvider?.installed ? (
                      <Button
                        size="sm"
                        disabled={!canWriteAccess || busyTunnel !== null}
                        onClick={() => void handleStartTunnel("tailscale-funnel")}
                      >
                        {busyTunnel === "tailscale-funnel" ? <Spinner size="sm" /> : null}
                        <T>Enable Funnel</T>
                      </Button>
                    ) : null}
                  </>
                ) : (
                  <>
                    <p className="text-sm text-foreground">
                      {cloudflareProvider?.installed
                        ? gt`Start a temporary Cloudflare Quick Tunnel (no network access restart needed).`
                        : cloudflareProvider?.autoInstallSupported
                          ? gt`cloudflared will be downloaded automatically (SHA-256 verified) to start a temporary HTTPS tunnel.`
                          : gt`Install cloudflared locally for accountless public HTTPS access.`}
                    </p>
                    {cloudflareProvider?.installed || cloudflareProvider?.autoInstallSupported ? (
                      <Button
                        size="sm"
                        disabled={!canWriteAccess || busyTunnel !== null}
                        onClick={() => void handleStartTunnel("cloudflared")}
                      >
                        {busyTunnel === "cloudflared" ? <Spinner size="sm" /> : null}
                        {busyTunnel === "cloudflared" && installStageText ? (
                          installStageText
                        ) : cloudflareProvider?.installed ? (
                          <T>Start Quick Tunnel</T>
                        ) : (
                          <T>Download &amp; start</T>
                        )}
                      </Button>
                    ) : (
                      <div className="flex flex-wrap items-center gap-2">
                        <code className="rounded-md border border-border bg-muted/40 px-2 py-1 font-mono text-xs text-foreground">
                          brew install cloudflared
                        </code>
                        <Button
                          size="sm"
                          variant="outline"
                          onClick={() =>
                            copyToClipboard("brew install cloudflared", { kind: "cmd" })
                          }
                        >
                          {copiedField === "cmd" ? (
                            <CheckIcon aria-hidden />
                          ) : (
                            <CopyIcon aria-hidden />
                          )}
                          <T>Copy</T>
                        </Button>
                      </div>
                    )}
                    {quickTunnelStatus?.lastError ? (
                      <p className="text-xs text-destructive">{quickTunnelStatus.lastError}</p>
                    ) : null}
                  </>
                )}
              </div>
            ) : wasRedeemed ? (
              <div className="flex flex-col items-center gap-3 rounded-xl border border-border/60 bg-muted/20 p-6 text-center">
                <CheckCircle2Icon aria-hidden className="size-8 text-success" />
                <p className="text-sm font-medium text-foreground">
                  {connectedSession ? (
                    gt`Connected: ${{ device: connectDeviceName(connectedSession, resolveMessage) }}`
                  ) : (
                    <T>Pairing code used or expired</T>
                  )}
                </p>
                <p className="text-xs text-muted-foreground">
                  {connectedSession ? (
                    <T>Your device is now paired and ready to use.</T>
                  ) : (
                    <T>If you want to connect another device, generate a fresh QR code.</T>
                  )}
                </p>
                <Button
                  size="sm"
                  disabled={!canCreateCode || effectiveMinting}
                  onClick={() => void handleMintCode()}
                >
                  {effectiveMinting ? <Spinner size="sm" /> : <RefreshCwIcon aria-hidden />}
                  <T>Generate new QR code</T>
                </Button>
              </div>
            ) : pairingUrl === null ? (
              <div className="flex flex-col items-center gap-3 rounded-xl border border-border/60 bg-muted/20 p-6 text-center">
                <p className="text-sm text-foreground">
                  <T>Ready to pair over</T>{" "}
                  <code className="rounded-md bg-muted px-1.5 py-0.5 font-mono text-xs">
                    {endpoint.httpBaseUrl}
                  </code>
                </p>
                {effectiveMintError ? (
                  <p className="text-xs text-destructive">{effectiveMintError}</p>
                ) : null}
                <Button
                  size="sm"
                  disabled={!canCreateCode || effectiveMinting}
                  onClick={() => void handleMintCode()}
                >
                  {effectiveMinting ? <Spinner size="sm" /> : null}
                  {effectiveMinting ? <T>Generating...</T> : <T>Generate QR code</T>}
                </Button>
                {!canWriteAccess ? (
                  <p className="text-xs text-muted-foreground">
                    <T>This session does not have permission to create pairing codes.</T>
                  </p>
                ) : null}
              </div>
            ) : (
              <div className="flex flex-col items-center gap-4">
                <div className="flex flex-wrap items-center justify-center gap-2">
                  <Badge variant="success">{endpoint.label}</Badge>
                  {activeTab === "cloudflared" ? (
                    <Badge variant="secondary">{gt`Temporary`}</Badge>
                  ) : null}
                </div>
                <div className="rounded-xl bg-white p-3">
                  <QRCodeSvg
                    value={pairingUrl}
                    size={192}
                    level="M"
                    marginSize={1}
                    title={gt`Mobile pairing QR code`}
                  />
                </div>
                <div className="flex w-full items-center gap-2 rounded-lg border border-border/60 bg-muted/30 px-2.5 py-1.5">
                  <code className="min-w-0 flex-1 truncate font-mono text-2xs text-muted-foreground">
                    {pairingUrl}
                  </code>
                  <Button
                    size="xs"
                    variant="ghost"
                    onClick={() => copyToClipboard(pairingUrl, { kind: "url" })}
                  >
                    {copiedField === "url" ? <CheckIcon aria-hidden /> : <CopyIcon aria-hidden />}
                    <T>Copy link</T>
                  </Button>
                </div>
                <div className="flex flex-wrap items-center justify-center gap-2">
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => {
                      if (activeCredential) copyToClipboard(activeCredential, { kind: "code" });
                    }}
                  >
                    {copiedField === "code" ? <CheckIcon aria-hidden /> : <CopyIcon aria-hidden />}
                    <T>Copy code only</T>
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    disabled={!canCreateCode || effectiveMinting}
                    onClick={() => void handleMintCode()}
                  >
                    {effectiveMinting ? <Spinner size="sm" /> : <RefreshCwIcon aria-hidden />}
                    <T>New code</T>
                  </Button>
                  {activeTunnelForTab && canWriteAccess ? (
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={busyTunnel !== null}
                      onClick={() => void handleStopTunnel()}
                    >
                      {busyTunnel === "stop" ? <Spinner size="sm" /> : <SquareIcon aria-hidden />}
                      <T>Stop tunnel</T>
                    </Button>
                  ) : null}
                </div>
                {effectiveMintError ? (
                  <p className="text-xs text-destructive">{effectiveMintError}</p>
                ) : null}
              </div>
            )}
          </div>
        </DialogPanel>

        <DialogFooter variant="bare">
          <Button variant="outline" onClick={() => handleDialogOpenChange(false)}>
            <T>Done</T>
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
