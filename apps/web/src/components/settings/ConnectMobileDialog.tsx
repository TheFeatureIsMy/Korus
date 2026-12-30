import {
  AuthAccessWriteScope,
  AuthStandardClientScopes,
  type AdvertisedEndpoint,
  type AuthEnvironmentScope,
  type AuthPairingCredentialResult,
  type EnvironmentId,
  type KorusCloudAuthMode,
  type KorusDeviceApprovalRequest,
  type QuickTunnelProvider,
  type QuickTunnelStatus,
} from "@t3tools/contracts";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { formatDeviceApprovalCode } from "@t3tools/shared/korusDeviceApproval";
import { useAtomSet } from "@effect/atom-react";
import { T, useGT } from "gt-react";
import {
  CheckCircle2Icon,
  CheckIcon,
  ChevronRightIcon,
  CloudIcon,
  CopyIcon,
  GlobeIcon,
  NetworkIcon,
  PlayIcon,
  RefreshCwIcon,
  SmartphoneIcon,
  SquareIcon,
  WifiIcon,
} from "lucide-react";
import { useEffect, useEffectEvent, useRef, useState, type FormEvent } from "react";

import { defaultKorusCloudUrl } from "~/cloud/defaultKorusCloudUrl";
import type { ServerClientSessionRecord } from "~/environments/primary";
import { useCopyToClipboard } from "~/hooks/useCopyToClipboard";
import { m as resolveMessage } from "~/i18n/messages";
import { authEnvironment } from "~/state/auth";
import { readEnvironmentScope } from "~/state/session";
import { serverEnvironment } from "~/state/server";
import { useAtomCommand } from "~/state/use-atom-command";
import { connectMobileDialogOpenAtom } from "../KorusDeviceApprovalCoordinator";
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
import { Input } from "../ui/input";
import { QRCodeSvg } from "../ui/qr-code";
import { Spinner } from "../ui/spinner";
import { stackedThreadToast, toastManager } from "../ui/toast";
import {
  connectDeviceName,
  isQrShareableEndpoint,
  isTailscaleHttpsEndpoint,
  quickTunnelToAdvertisedEndpoint,
  resolveAdvertisedEndpointPairingUrl,
} from "./ConnectionsSettings.logic";
import { KorusCloudDialog } from "./KorusCloudDialog";
import { formatQuickTunnelInstallStage } from "./QuickTunnelSection";

type AdvancedTab = "lan" | "tailscale" | "cloudflared";

function resolveDefaultAdvancedTab(
  endpoints: ReadonlyArray<AdvertisedEndpoint>,
  quickTunnelStatus: QuickTunnelStatus | null | undefined,
  isNetworkAccessible: boolean,
): AdvancedTab {
  if (
    isNetworkAccessible &&
    endpoints.some((e) => e.reachability === "lan" && isQrShareableEndpoint(e))
  ) {
    return "lan";
  }
  if (endpoints.some(isTailscaleHttpsEndpoint)) {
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

function findEndpointForAdvancedTab(
  tab: AdvancedTab,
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
  const connectCloud = useAtomCommand(serverEnvironment.quickTunnelKorusCloudConnect, {
    reportFailure: false,
  });
  const resolveApproval = useAtomCommand(
    serverEnvironment.quickTunnelKorusCloudResolveDeviceApproval,
    { reportFailure: false },
  );
  const setConnectMobileDialogOpen = useAtomSet(connectMobileDialogOpenAtom);

  const [advancedTab, setAdvancedTab] = useState<AdvancedTab | null>(null);
  const [isMintingCode, setIsMintingCode] = useState(false);
  const [mintError, setMintError] = useState<string | null>(null);
  const [busyTunnel, setBusyTunnel] = useState<QuickTunnelProvider | "stop" | null>(null);
  const [copiedField, setCopiedField] = useState<"url" | "code" | "cmd" | null>(null);
  const [accountDialogOpen, setAccountDialogOpen] = useState(false);

  const [cloudAuthMode, setCloudAuthMode] = useState<KorusCloudAuthMode>("login");
  const [cloudEmail, setCloudEmail] = useState("");
  const [cloudPassword, setCloudPassword] = useState("");
  const [cloudLabel, setCloudLabel] = useState("");
  const [cloudInviteCode, setCloudInviteCode] = useState("");
  const [cloudServerUrl, setCloudServerUrl] = useState(() => defaultKorusCloudUrl());
  const [cloudAuthBusy, setCloudAuthBusy] = useState(false);
  const [cloudAuthError, setCloudAuthError] = useState<string | null>(null);
  const [busyApprovalId, setBusyApprovalId] = useState<string | null>(null);
  const [approvalError, setApprovalError] = useState<string | null>(null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- tells the global approval coordinator to yield while this dialog renders approvals inline
  useEffect(() => {
    setConnectMobileDialogOpen(open);
    return () => setConnectMobileDialogOpen(false);
  }, [open, setConnectMobileDialogOpen]);

  const refreshTunnelProgress = useEffectEvent(onQuickTunnelRefresh);
  const isTunnelStarting = busyTunnel !== null || quickTunnelStatus?.state === "starting";
  const hasKorusCloudConfig = Boolean(quickTunnelStatus?.korusCloudConfig);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- refreshes tunnel startup progress and incoming Korus Cloud phone approvals while the dialog is open
  useEffect(() => {
    if (!open || (!isTunnelStarting && !hasKorusCloudConfig)) return;
    const interval = window.setInterval(
      () => refreshTunnelProgress(),
      isTunnelStarting ? 700 : 3_000,
    );
    return () => window.clearInterval(interval);
  }, [open, isTunnelStarting, hasKorusCloudConfig]);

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

  const activeAdvancedTab =
    advancedTab ?? resolveDefaultAdvancedTab(endpoints, quickTunnelStatus, isNetworkAccessible);
  const advancedEndpoint = findEndpointForAdvancedTab(activeAdvancedTab, endpoints);
  const korusEndpoint = quickTunnelToAdvertisedEndpoint(quickTunnelStatus, resolveMessage);
  const isKorusEndpoint =
    korusEndpoint !== null && quickTunnelStatus?.activeProvider === "korus-cloud";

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
  const activeTunnelForAdvanced =
    advancedEndpoint !== null &&
    quickTunnelStatus?.state === "running" &&
    ((activeAdvancedTab === "cloudflared" &&
      (quickTunnelStatus.activeProvider === "cloudflared" ||
        quickTunnelStatus.activeProvider === "ssh-relay")) ||
      (activeAdvancedTab === "tailscale" &&
        quickTunnelStatus.activeProvider === "tailscale-funnel"));

  const pairingUrlFor = (endpoint: AdvertisedEndpoint | null): string | null =>
    endpoint && activeCredential
      ? resolveAdvertisedEndpointPairingUrl(endpoint, activeCredential)
      : null;

  const cloudflareProvider = quickTunnelStatus?.providers.find((p) => p.provider === "cloudflared");
  const tailscaleProvider = quickTunnelStatus?.providers.find(
    (p) => p.provider === "tailscale-funnel",
  );
  const savedKorusCloudConfig = quickTunnelStatus?.korusCloudConfig ?? null;
  const isKorusRunning = isKorusEndpoint && korusEndpoint !== null;
  const pendingApprovals = [...(quickTunnelStatus?.pendingDeviceApprovals ?? [])].sort(
    (left, right) => left.createdAt.localeCompare(right.createdAt),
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

  const mintCodeEvent = useEffectEvent(handleMintCode);
  const autoMintAttemptRef = useRef<string | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- automatically mints a fresh QR code once a running endpoint is shown and none is active yet
  useEffect(() => {
    if (
      !open ||
      !canCreateCode ||
      activeCredential ||
      wasRedeemed ||
      effectiveMinting ||
      effectiveMintError
    ) {
      if (!open) autoMintAttemptRef.current = null;
      return;
    }
    const targetEndpoint = isKorusRunning
      ? korusEndpoint
      : activeTabHasVisibleQrEndpoint(activeAdvancedTab, endpoints);
    if (!targetEndpoint) return;
    const key = targetEndpoint.httpBaseUrl;
    if (autoMintAttemptRef.current === key) return;
    autoMintAttemptRef.current = key;
    void mintCodeEvent();
  }, [
    open,
    canCreateCode,
    activeCredential,
    wasRedeemed,
    effectiveMinting,
    effectiveMintError,
    isKorusRunning,
    korusEndpoint,
    activeAdvancedTab,
    endpoints,
    autoMintAttemptRef,
  ]);

  const handleStartTunnel = async (provider: QuickTunnelProvider) => {
    setBusyTunnel(provider);
    const res = await startTunnel({ environmentId, input: { provider } });
    setBusyTunnel(null);
    if (res._tag === "Success") {
      onQuickTunnelRefresh();
      if (res.value.state === "running" && res.value.publicUrl) {
        toastManager.add(
          stackedThreadToast({
            type: "success",
            title:
              provider === "korus-cloud"
                ? gt`Korus Cloud connected`
                : provider === "cloudflared"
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
      onQuickTunnelRefresh();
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

  const handleCloudAuthSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (cloudAuthBusy || !canWriteAccess) return;
    const serverUrl = cloudServerUrl.trim() || defaultKorusCloudUrl();
    if (!serverUrl || !cloudEmail.trim() || cloudPassword.length < 8) return;
    setCloudAuthBusy(true);
    setCloudAuthError(null);
    const res = await connectCloud({
      environmentId,
      input: {
        cloudUrl: serverUrl,
        email: cloudEmail.trim(),
        password: cloudPassword,
        mode: cloudAuthMode,
        ...(cloudLabel.trim() ? { label: cloudLabel.trim() } : {}),
        ...(cloudAuthMode === "register" && cloudInviteCode.trim()
          ? { inviteCode: cloudInviteCode.trim() }
          : {}),
        autoStart: true,
      },
    });
    setCloudAuthBusy(false);
    if (res._tag === "Success") {
      setCloudPassword("");
      onQuickTunnelRefresh();
      toastManager.add(stackedThreadToast({ type: "success", title: gt`Korus Cloud connected` }));
    } else if (!isAtomCommandInterrupted(res)) {
      const failure = squashAtomCommandFailure(res);
      setCloudAuthError(
        failure instanceof Error
          ? (thrownErrorMessage(failure, resolveMessage) ?? failure.message)
          : gt`Could not connect to Korus Cloud.`,
      );
    }
  };

  const handleResolveApproval = async (
    request: KorusDeviceApprovalRequest,
    decision: "approve" | "deny",
  ) => {
    if (busyApprovalId !== null) return;
    setBusyApprovalId(request.requestId);
    setApprovalError(null);
    const result = await resolveApproval({
      environmentId,
      input: { requestId: request.requestId, decision },
    });
    setBusyApprovalId(null);
    onQuickTunnelRefresh();
    if (result._tag === "Success") {
      if (decision === "approve") {
        toastManager.add(
          stackedThreadToast({
            type: "success",
            title: gt`Approved ${{ device: request.deviceLabel }}`,
          }),
        );
      }
      return;
    }
    if (isAtomCommandInterrupted(result)) return;
    const failure = squashAtomCommandFailure(result);
    setApprovalError(
      failure instanceof Error
        ? (thrownErrorMessage(failure, resolveMessage) ?? failure.message)
        : gt`Could not update this phone request.`,
    );
  };

  const handleDialogOpenChange = (nextOpen: boolean) => {
    if (!nextOpen) {
      setAdvancedTab(null);
      setMintError(null);
      setApprovalError(null);
    }
    onOpenChange(nextOpen);
  };

  const renderRedeemedOrQr = (
    endpoint: AdvertisedEndpoint,
    isTemporary: boolean,
    isKorusCloud = false,
  ) => {
    if (wasRedeemed) {
      return (
        <div className="flex flex-col items-center gap-3 rounded-2xl border border-border/60 bg-muted/15 p-6 text-center">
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
            <T>Pair another device</T>
          </Button>
        </div>
      );
    }
    const url = pairingUrlFor(endpoint);
    if (url === null) {
      return (
        <div className="flex flex-col items-center gap-3 rounded-2xl border border-border/60 bg-muted/15 p-6 text-center">
          <p className="text-sm text-foreground">
            {effectiveMinting ? <T>Preparing your secure link…</T> : <T>Ready to pair over</T>}{" "}
            {!effectiveMinting ? (
              <code className="rounded-md bg-muted px-1.5 py-0.5 font-mono text-xs">
                {endpoint.httpBaseUrl}
              </code>
            ) : null}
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
            {effectiveMinting ? <T>Generating…</T> : <T>Show QR code</T>}
          </Button>
          {!canWriteAccess ? (
            <p className="text-xs text-muted-foreground">
              <T>This session does not have permission to create pairing codes.</T>
            </p>
          ) : null}
        </div>
      );
    }
    return (
      <div className="flex flex-col items-center gap-4 rounded-2xl border border-border/60 bg-muted/15 p-5 text-center">
        <div className="space-y-1">
          <div className="flex flex-wrap items-center justify-center gap-2">
            <Badge variant="success">{endpoint.label}</Badge>
            {isTemporary ? <Badge variant="secondary">{gt`Temporary`}</Badge> : null}
          </div>
          {isKorusCloud ? (
            <p className="text-xs text-muted-foreground">
              <T>
                Scan in Korus, or sign in to the same Korus Cloud account on your phone and tap this
                computer.
              </T>
            </p>
          ) : null}
        </div>
        <div className="rounded-2xl bg-white p-3.5 shadow-xs">
          <QRCodeSvg
            value={url}
            size={192}
            level="M"
            marginSize={1}
            title={gt`Mobile pairing QR code`}
          />
        </div>
        <div className="flex w-full items-center gap-2 rounded-lg border border-border/60 bg-background/80 px-2.5 py-1.5">
          <code className="min-w-0 flex-1 truncate font-mono text-2xs text-muted-foreground">
            {url}
          </code>
          <Button size="xs" variant="ghost" onClick={() => copyToClipboard(url, { kind: "url" })}>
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
            <T>Copy code</T>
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
        </div>
        {effectiveMintError ? (
          <p className="text-xs text-destructive">{effectiveMintError}</p>
        ) : null}
      </div>
    );
  };

  const canSubmitCloudAuth =
    canWriteAccess && !cloudAuthBusy && cloudEmail.trim().length > 0 && cloudPassword.length >= 8;

  return (
    <>
      <Dialog open={open} onOpenChange={handleDialogOpenChange}>
        <DialogPopup className="max-w-xl">
          <DialogHeader>
            <DialogTitle>
              <span className="flex items-center gap-2">
                <SmartphoneIcon aria-hidden className="size-4" />
                <T>Connect your phone</T>
              </span>
            </DialogTitle>
            <DialogDescription>
              <T>Use the Korus mobile app to connect securely from anywhere with Korus Cloud.</T>
            </DialogDescription>
          </DialogHeader>

          <DialogPanel>
            <div className="space-y-5">
              <section className="space-y-3">
                <div className="flex items-center justify-between gap-3">
                  <div className="flex items-center gap-2">
                    <CloudIcon aria-hidden className="size-4 text-primary" />
                    <span className="text-sm font-semibold text-foreground">
                      <T>Korus Cloud</T>
                    </span>
                    {isKorusRunning ? (
                      <Badge variant="success">{gt`Online`}</Badge>
                    ) : savedKorusCloudConfig ? (
                      <Badge variant="secondary">{gt`Signed in`}</Badge>
                    ) : (
                      <Badge variant="outline">{gt`Recommended`}</Badge>
                    )}
                  </div>
                  {savedKorusCloudConfig ? (
                    <div className="flex items-center gap-1">
                      {isKorusRunning && canWriteAccess ? (
                        <Button
                          size="sm"
                          variant="ghost"
                          disabled={busyTunnel !== null}
                          onClick={() => void handleStopTunnel()}
                        >
                          {busyTunnel === "stop" ? (
                            <Spinner size="sm" />
                          ) : (
                            <SquareIcon aria-hidden />
                          )}
                          <T>Disconnect</T>
                        </Button>
                      ) : null}
                      <Button size="sm" variant="ghost" onClick={() => setAccountDialogOpen(true)}>
                        <T>Manage account</T>
                      </Button>
                    </div>
                  ) : null}
                </div>

                {pendingApprovals.length > 0 ? (
                  <div className="space-y-2.5">
                    {pendingApprovals.map((request) => (
                      <div
                        key={request.requestId}
                        className="space-y-3 rounded-2xl border border-primary/40 bg-primary/5 p-4"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <p className="text-sm font-medium text-foreground">
                            {gt`${{ device: request.deviceLabel }} wants to connect`}
                          </p>
                          <SmartphoneIcon aria-hidden className="size-4 text-muted-foreground" />
                        </div>
                        <p className="text-center font-mono text-3xl tracking-widest text-foreground">
                          {formatDeviceApprovalCode(request.verificationCode)}
                        </p>
                        <p className="text-center text-xs text-muted-foreground">
                          <T>Check that this code matches the one shown on your phone.</T>
                        </p>
                        <div className="flex items-center justify-end gap-2">
                          <Button
                            size="sm"
                            variant="outline"
                            disabled={busyApprovalId !== null}
                            onClick={() => void handleResolveApproval(request, "deny")}
                          >
                            {busyApprovalId === request.requestId ? gt`Working…` : gt`Don't allow`}
                          </Button>
                          <Button
                            size="sm"
                            disabled={busyApprovalId !== null}
                            onClick={() => void handleResolveApproval(request, "approve")}
                          >
                            {busyApprovalId === request.requestId ? gt`Working…` : gt`Approve`}
                          </Button>
                        </div>
                      </div>
                    ))}
                    {approvalError ? (
                      <p className="text-xs text-destructive">{approvalError}</p>
                    ) : null}
                  </div>
                ) : null}

                {!savedKorusCloudConfig ? (
                  <form
                    onSubmit={(event) => void handleCloudAuthSubmit(event)}
                    className="space-y-3 rounded-2xl border border-border/60 bg-muted/15 p-4"
                  >
                    <p className="text-sm text-foreground">
                      <T>Sign in once so your phone finds this computer automatically.</T>
                    </p>
                    <div className="flex items-center gap-2">
                      <Button
                        type="button"
                        size="sm"
                        variant={cloudAuthMode === "login" ? "default" : "outline"}
                        disabled={cloudAuthBusy}
                        onClick={() => setCloudAuthMode("login")}
                      >
                        <T>Sign in</T>
                      </Button>
                      <Button
                        type="button"
                        size="sm"
                        variant={cloudAuthMode === "register" ? "default" : "outline"}
                        disabled={cloudAuthBusy}
                        onClick={() => setCloudAuthMode("register")}
                      >
                        <T>Create account</T>
                      </Button>
                    </div>
                    <div className="grid gap-3 sm:grid-cols-2">
                      <label className="block space-y-1">
                        <span className="text-xs font-medium text-muted-foreground">
                          <T>Email</T>
                        </span>
                        <Input
                          type="email"
                          autoComplete="email"
                          value={cloudEmail}
                          placeholder="you@example.com"
                          disabled={cloudAuthBusy}
                          onChange={(event) => setCloudEmail(event.target.value)}
                        />
                      </label>
                      <label className="block space-y-1">
                        <span className="text-xs font-medium text-muted-foreground">
                          <T>Password</T>
                        </span>
                        <Input
                          type="password"
                          autoComplete={
                            cloudAuthMode === "login" ? "current-password" : "new-password"
                          }
                          value={cloudPassword}
                          placeholder={gt`At least 8 characters`}
                          disabled={cloudAuthBusy}
                          onChange={(event) => setCloudPassword(event.target.value)}
                        />
                      </label>
                    </div>
                    <label className="block space-y-1">
                      <span className="text-xs font-medium text-muted-foreground">
                        <T>Machine name (optional)</T>
                      </span>
                      <Input
                        value={cloudLabel}
                        placeholder={gt`e.g. MacBook Pro`}
                        disabled={cloudAuthBusy}
                        onChange={(event) => setCloudLabel(event.target.value)}
                      />
                    </label>
                    {cloudAuthMode === "register" ? (
                      <label className="block space-y-1">
                        <span className="text-xs font-medium text-muted-foreground">
                          <T>Invite code (optional)</T>
                        </span>
                        <Input
                          value={cloudInviteCode}
                          placeholder={gt`Only needed if the server requires one`}
                          disabled={cloudAuthBusy}
                          onChange={(event) => setCloudInviteCode(event.target.value)}
                        />
                      </label>
                    ) : null}
                    <details className="group">
                      <summary className="flex cursor-pointer list-none items-center gap-1 text-xs text-muted-foreground hover:text-foreground [&::-webkit-details-marker]:hidden">
                        <ChevronRightIcon
                          aria-hidden
                          className="size-3 transition-transform group-open:rotate-90"
                        />
                        <T>Advanced server settings</T>
                      </summary>
                      <label className="mt-2 block space-y-1">
                        <span className="text-xs font-medium text-muted-foreground">
                          <T>Korus Cloud server URL</T>
                        </span>
                        <Input
                          value={cloudServerUrl}
                          placeholder="https://korus.novspaceai.xyz"
                          disabled={cloudAuthBusy}
                          onChange={(event) => setCloudServerUrl(event.target.value)}
                        />
                      </label>
                    </details>
                    {cloudAuthError ? (
                      <p className="text-xs text-destructive">{cloudAuthError}</p>
                    ) : null}
                    <div className="flex items-center justify-end pt-1">
                      <Button type="submit" size="sm" disabled={!canSubmitCloudAuth}>
                        {cloudAuthBusy ? (
                          <Spinner className="size-3.5" />
                        ) : (
                          <CloudIcon aria-hidden />
                        )}
                        {cloudAuthMode === "register" ? (
                          <T>Create account &amp; connect</T>
                        ) : (
                          <T>Sign in &amp; connect</T>
                        )}
                      </Button>
                    </div>
                    {!canWriteAccess ? (
                      <p className="text-xs text-muted-foreground">
                        <T>This session does not have permission to connect Korus Cloud.</T>
                      </p>
                    ) : null}
                  </form>
                ) : isKorusEndpoint && korusEndpoint !== null ? (
                  renderRedeemedOrQr(korusEndpoint, false, true)
                ) : (
                  <div className="flex flex-col items-start gap-3 rounded-2xl border border-border/60 bg-muted/15 p-4">
                    <p className="text-sm text-foreground">
                      {gt`Signed in as ${{ email: savedKorusCloudConfig.email }}. Connect to Korus Cloud so your phone can find this computer.`}
                    </p>
                    {quickTunnelStatus?.state === "running" &&
                    quickTunnelStatus.activeProvider !== "korus-cloud" ? (
                      <p className="text-xs text-muted-foreground">
                        <T>This will switch from the currently active tunnel to Korus Cloud.</T>
                      </p>
                    ) : null}
                    {quickTunnelStatus?.lastError ? (
                      <p className="text-xs text-destructive">{quickTunnelStatus.lastError}</p>
                    ) : null}
                    <div className="flex flex-wrap items-center gap-2">
                      <Button
                        size="sm"
                        disabled={!canWriteAccess || busyTunnel !== null}
                        onClick={() => void handleStartTunnel("korus-cloud")}
                      >
                        {busyTunnel === "korus-cloud" ? (
                          <Spinner size="sm" />
                        ) : (
                          <PlayIcon aria-hidden />
                        )}
                        {busyTunnel === "korus-cloud" ? (
                          <T>Connecting…</T>
                        ) : (
                          <T>Connect via Korus Cloud</T>
                        )}
                      </Button>
                    </div>
                  </div>
                )}
              </section>

              <details className="group rounded-xl border border-border/60 bg-muted/10">
                <summary className="flex min-h-11 cursor-pointer list-none items-center justify-between gap-3 rounded-xl px-3.5 py-2.5 text-sm font-medium text-foreground outline-none transition-colors hover:bg-muted/30 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring [&::-webkit-details-marker]:hidden">
                  <span>
                    <T>Other connection methods</T>
                    <span className="ml-2 text-xs font-normal text-muted-foreground">
                      <T>Wi-Fi, Tailscale, or temporary tunnel</T>
                    </span>
                  </span>
                  <ChevronRightIcon
                    aria-hidden
                    className="size-4 shrink-0 text-muted-foreground transition-transform duration-150 group-open:rotate-90"
                  />
                </summary>
                <div className="space-y-4 border-t border-border/60 p-3.5">
                  <div
                    className="flex flex-wrap gap-2"
                    role="tablist"
                    aria-label={gt`Connection method`}
                  >
                    <Button
                      size="sm"
                      variant={activeAdvancedTab === "lan" ? "secondary" : "outline"}
                      role="tab"
                      aria-selected={activeAdvancedTab === "lan"}
                      onClick={() => setAdvancedTab("lan")}
                    >
                      <WifiIcon aria-hidden />
                      <T>Local network</T>
                    </Button>
                    <Button
                      size="sm"
                      variant={activeAdvancedTab === "tailscale" ? "secondary" : "outline"}
                      role="tab"
                      aria-selected={activeAdvancedTab === "tailscale"}
                      onClick={() => setAdvancedTab("tailscale")}
                    >
                      <NetworkIcon aria-hidden />
                      <T>Tailscale</T>
                    </Button>
                    <Button
                      size="sm"
                      variant={activeAdvancedTab === "cloudflared" ? "secondary" : "outline"}
                      role="tab"
                      aria-selected={activeAdvancedTab === "cloudflared"}
                      onClick={() => setAdvancedTab("cloudflared")}
                    >
                      <GlobeIcon aria-hidden />
                      <T>Quick Tunnel</T>
                    </Button>
                  </div>

                  <div className="rounded-lg border border-border/60 bg-muted/30 px-3 py-2 text-xs text-muted-foreground">
                    {activeAdvancedTab === "cloudflared" ? (
                      <T>
                        Creates a temporary HTTPS URL with no account required. Restarting the
                        tunnel generates a new address, so scan again after restarting.
                      </T>
                    ) : activeAdvancedTab === "tailscale" ? (
                      <T>
                        Uses your stable Tailscale HTTPS hostname. Works from anywhere and supports
                        live device video streams.
                      </T>
                    ) : (
                      <T>
                        Fastest and keeps traffic on your local Wi-Fi. Both devices must be on the
                        same network.
                      </T>
                    )}
                  </div>

                  {advancedEndpoint === null ? (
                    <div className="flex flex-col items-start gap-3 rounded-xl border border-border/60 bg-muted/20 p-4">
                      {activeAdvancedTab === "lan" ? (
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
                      ) : activeAdvancedTab === "tailscale" ? (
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
                          {cloudflareProvider?.installed ||
                          cloudflareProvider?.autoInstallSupported ? (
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
                            <p className="text-xs text-destructive">
                              {quickTunnelStatus.lastError}
                            </p>
                          ) : null}
                        </>
                      )}
                    </div>
                  ) : (
                    <>
                      {renderRedeemedOrQr(advancedEndpoint, activeAdvancedTab === "cloudflared")}
                      {activeTunnelForAdvanced && canWriteAccess ? (
                        <div className="flex justify-end">
                          <Button
                            size="sm"
                            variant="ghost"
                            disabled={busyTunnel !== null}
                            onClick={() => void handleStopTunnel()}
                          >
                            {busyTunnel === "stop" ? (
                              <Spinner size="sm" />
                            ) : (
                              <SquareIcon aria-hidden />
                            )}
                            <T>Stop tunnel</T>
                          </Button>
                        </div>
                      ) : null}
                    </>
                  )}
                </div>
              </details>
            </div>
          </DialogPanel>

          <DialogFooter variant="bare">
            <Button variant="outline" onClick={() => handleDialogOpenChange(false)}>
              <T>Done</T>
            </Button>
          </DialogFooter>
        </DialogPopup>
      </Dialog>
      <KorusCloudDialog
        open={accountDialogOpen}
        onOpenChange={setAccountDialogOpen}
        environmentId={environmentId}
        status={quickTunnelStatus}
        canManage={canWriteAccess}
        onUpdated={onQuickTunnelRefresh}
      />
    </>
  );
}

function activeTabHasVisibleQrEndpoint(
  tab: AdvancedTab,
  endpoints: ReadonlyArray<AdvertisedEndpoint>,
): AdvertisedEndpoint | null {
  const endpoint = findEndpointForAdvancedTab(tab, endpoints);
  return endpoint && isQrShareableEndpoint(endpoint) ? endpoint : null;
}
