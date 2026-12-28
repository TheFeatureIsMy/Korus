import { type EnvironmentId, type ProviderInstanceId } from "@t3tools/contracts";
import { isAtomCommandInterrupted } from "@t3tools/client-runtime/state/runtime";
import { Link } from "@tanstack/react-router";
import { T, useGT, useMessages } from "gt-react";
import {
  ActivityIcon,
  AlertTriangleIcon,
  ArrowUpRightIcon,
  CheckIcon,
  ChevronDownIcon,
  CopyIcon,
  FolderKeyIcon,
  PlayIcon,
  RefreshCwIcon,
  SquareIcon,
  Trash2Icon,
} from "lucide-react";
import { useState } from "react";

import {
  useEnvironmentSettings,
  usePersistEnvironmentProviderInstanceMutation,
} from "../../hooks/useSettings";
import { cn } from "~/lib/utils";
import { useEnvironmentProviders } from "../../state/environments";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { PillNav } from "../reactbits/PillNav";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Switch } from "../ui/switch";
import { toastManager } from "../ui/toast";
import {
  EndpointRow,
  nativeSeatFromProvider,
  PRESET_DESCRIPTIONS,
  ROUTING_STRATEGIES,
} from "./GatewaySettingsHelpers";
import { SettingsRow, SettingsSection } from "./settingsLayout";
import { useSearchableSetting } from "./settingsSearch";

export function GatewaySettingsSection({
  environmentId,
  readOnly,
}: {
  readonly environmentId: EnvironmentId;
  readonly readOnly: boolean;
}) {
  const gt = useGT();
  const m = useMessages();
  const searchableSetting = useSearchableSetting();
  const statusQuery = useEnvironmentQuery(
    serverEnvironment.gatewayStatus({ environmentId, input: {} }),
  );
  const updateConfig = useAtomCommand(serverEnvironment.gatewayUpdateConfig);
  const restartGateway = useAtomCommand(serverEnvironment.gatewayRestart);
  const stopGateway = useAtomCommand(serverEnvironment.gatewayStop);
  const setClientBinding = useAtomCommand(serverEnvironment.gatewaySetClientBinding);
  const toggleSeat = useAtomCommand(serverEnvironment.gatewayToggleSeat);
  const removeSeat = useAtomCommand(serverEnvironment.gatewayRemoveSeat);
  const settings = useEnvironmentSettings(environmentId);
  const persistProviderInstance = usePersistEnvironmentProviderInstanceMutation(environmentId);
  const providersByEnvironment = useEnvironmentProviders();

  const [now] = useState(() => Date.now());
  const [portDraft, setPortDraft] = useState<string | null>(null);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const status = statusQuery.data;
  const effectivePort = portDraft ?? (status ? String(status.port) : "8317");
  const isRunning = status?.state === "running";
  const accounts = status?.accounts ?? [];
  const reportedById = new Map(accounts.map((account) => [account.id, account]));
  const providers = providersByEnvironment.get(environmentId) ?? [];
  const nativeSeats = providers.flatMap((provider) => {
    if (provider.driver === "replay") return [];
    if (provider.auth.status === "unauthenticated") return [];
    if (provider.auth.status !== "authenticated" && !(provider.enabled && provider.installed)) {
      return [];
    }
    const instance = settings.providerInstances[provider.instanceId];
    return [
      nativeSeatFromProvider(
        provider,
        instance?.shareWithGateway !== false,
        reportedById.get(`native:${provider.instanceId}`),
        now,
      ),
    ];
  });
  const nativeIds = new Set(nativeSeats.map((seat) => seat.id));
  const listedAccounts = [
    ...nativeSeats,
    ...accounts.filter(
      (account) => !nativeIds.has(account.id) && !account.id.startsWith("native:"),
    ),
  ];
  const sharedReadyCount = listedAccounts.filter(
    (account) =>
      account.shared !== false && account.status === "healthy" && account.proxyReady !== false,
  ).length;
  const presets = status?.presets ?? [];
  const sessionLatency =
    status?.stats?.avgLatencyMs === null || status?.stats?.avgLatencyMs === undefined
      ? "-"
      : `${status.stats.avgLatencyMs} ms`;

  const handleToggleSeat = async (seatId: string, disabled: boolean) => {
    setBusyAction(`seat:${seatId}`);
    const result = await toggleSeat({
      environmentId,
      input: { seatId, disabled },
    }).finally(() => setBusyAction(null));
    if (result._tag === "Failure") {
      toastManager.add({
        type: "error",
        title: gt`Failed to update seat`,
        description: String(result.cause),
      });
    }
  };

  const handleToggleNativeShare = async (seatId: string, nextShared: boolean) => {
    const instanceId = seatId.slice("native:".length) as ProviderInstanceId;
    const provider = (providersByEnvironment.get(environmentId) ?? []).find(
      (entry) => entry.instanceId === instanceId,
    );
    const existing = settings.providerInstances[instanceId];
    const driver = existing?.driver ?? provider?.driver;
    if (!driver) {
      toastManager.add({
        type: "error",
        title: gt`Could not update gateway sharing`,
      });
      return;
    }
    setBusyAction(`share:${seatId}`);
    const result = await persistProviderInstance({
      operation: "upsert",
      instanceId,
      instance: {
        ...(existing ?? { driver }),
        driver,
        shareWithGateway: nextShared,
      },
    }).finally(() => setBusyAction(null));
    if (result._tag === "Failure") {
      if (!isAtomCommandInterrupted(result)) {
        toastManager.add({
          type: "error",
          title: gt`Could not update gateway sharing`,
        });
      }
      return;
    }
    statusQuery.refresh();
    toastManager.add({
      type: "success",
      title: nextShared
        ? gt`Shared this seat with the external gateway`
        : gt`Stopped sharing this seat outside Korus`,
    });
  };

  const handleRemoveSeat = async (seatId: string) => {
    setBusyAction(`remove:${seatId}`);
    const result = await removeSeat({
      environmentId,
      input: { seatId },
    }).finally(() => setBusyAction(null));
    if (result._tag === "Failure") {
      toastManager.add({
        type: "error",
        title: gt`Failed to remove account`,
        description: String(result.cause),
      });
      return;
    }
    toastManager.add({ type: "success", title: gt`Account removed from pool` });
  };

  const copyText = (id: string, text: string, label: string) => {
    void navigator.clipboard.writeText(text).then(
      () => {
        setCopiedId(id);
        setTimeout(() => setCopiedId((curr) => (curr === id ? null : curr)), 1600);
        toastManager.add({ type: "success", title: gt`Copied ${{ label }}` });
      },
      () => {
        toastManager.add({ type: "error", title: gt`Could not copy to clipboard` });
      },
    );
  };

  const applyPatch = async (
    actionKey: string,
    patch: Parameters<typeof updateConfig>[0]["input"],
  ) => {
    setBusyAction(actionKey);
    const res = await updateConfig({ environmentId, input: patch });
    setBusyAction(null);
    if (res._tag === "Success") {
      statusQuery.refresh();
    }
  };

  const handlePortSave = async () => {
    const parsed = Number.parseInt(effectivePort.trim(), 10);
    if (!Number.isInteger(parsed) || parsed < 1024 || parsed > 65535) {
      toastManager.add({
        type: "error",
        title: gt`Gateway port must be between 1024 and 65535.`,
      });
      return;
    }
    setPortDraft(null);
    await applyPatch("port", { port: parsed });
  };

  const handleRestart = async () => {
    setBusyAction("restart");
    const res = await restartGateway({ environmentId, input: {} });
    setBusyAction(null);
    if (res._tag === "Success") {
      statusQuery.refresh();
      toastManager.add({ type: "success", title: gt`Local API gateway restarted` });
    }
  };

  const handleStop = async () => {
    setBusyAction("stop");
    const res = await stopGateway({ environmentId, input: {} });
    setBusyAction(null);
    if (res._tag === "Success") {
      statusQuery.refresh();
      toastManager.add({ type: "info", title: gt`Local API gateway stopped` });
    }
  };

  const handleToggleClientBinding = async (presetId: string, name: string, enabled: boolean) => {
    setBusyAction(`bind:${presetId}`);
    const res = await setClientBinding({ environmentId, input: { presetId, enabled } });
    setBusyAction(null);
    if (res._tag === "Success") {
      statusQuery.refresh();
      toastManager.add({
        type: "success",
        title: enabled
          ? gt`Connected ${{ name }} to local account pool`
          : gt`Restored original configuration for ${{ name }}`,
      });
    }
  };

  const stateDotClass =
    status?.state === "running"
      ? "bg-success"
      : status?.state === "error" || status?.state === "missing_binary"
        ? "bg-destructive"
        : status?.state === "starting"
          ? "bg-warning"
          : "bg-muted-foreground/50";

  const activeStrategy =
    ROUTING_STRATEGIES.find((strategy) => strategy.value === status?.routingStrategy) ??
    ROUTING_STRATEGIES[0]!;

  return (
    <div {...searchableSetting("gateway-sidecar")} className="space-y-6">
      {/* 1. Auto-Managed Header + 3 Odometer KPI Cards */}
      <SettingsSection
        id="gateway-local-proxy"
        title={gt`External shared gateway`}
        description={gt`Share the healthy seats you already signed in under Agents & accounts with Claude Code, Codex CLI, Cursor, or Zed through the local HTTP proxy. No second sign-in.`}
        variant="plain"
        headerAction={
          status ? (
            <div className="flex flex-wrap items-center justify-end gap-2">
              <label className="inline-flex cursor-pointer items-center gap-2 text-xs font-medium text-foreground">
                {!readOnly ? (
                  <Switch
                    aria-label={gt`Enable local gateway`}
                    checked={status.enabled}
                    disabled={busyAction !== null}
                    onCheckedChange={(checked) => void applyPatch("enabled", { enabled: checked })}
                  />
                ) : (
                  <span className={cn("size-1.5 rounded-full", stateDotClass)} aria-hidden />
                )}
                <span>
                  {status.state === "running"
                    ? gt`Local proxy running (127.0.0.1:${{ port: String(status.port) }})`
                    : gt`Local proxy stopped`}
                </span>
              </label>
              <Button size="xs" variant="ghost" render={<Link to="/settings/account-pool" />}>
                <T>Manage or add source accounts</T>
                <ArrowUpRightIcon className="size-3" aria-hidden />
              </Button>
            </div>
          ) : null
        }
      >
        {statusQuery.error ? (
          <div className="rounded-2xl border border-destructive/30 bg-destructive/6 px-4 py-3 text-xs text-foreground">
            {statusQuery.error}
          </div>
        ) : null}

        {status && (status.state === "missing_binary" || status.lastError) ? (
          <div className="mb-3 flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-destructive/30 bg-destructive/6 px-4 py-3 text-xs text-foreground">
            <div className="flex min-w-0 flex-1 items-start gap-2.5">
              <AlertTriangleIcon className="mt-0.5 size-4 shrink-0 text-destructive" aria-hidden />
              <div className="min-w-0 space-y-0.5">
                <p className="font-medium">
                  {status.state === "missing_binary" ? (
                    <T>Gateway binary not found on this machine</T>
                  ) : (
                    <T>Gateway reported an error</T>
                  )}
                </p>
                {status.lastError ? (
                  <p className="text-muted-foreground">{status.lastError}</p>
                ) : null}
              </div>
            </div>
            {!readOnly && status.enabled ? (
              <Button
                size="xs"
                variant="outline"
                disabled={busyAction !== null}
                onClick={() => void handleRestart()}
              >
                <RefreshCwIcon className="size-3" aria-hidden />
                <T>Retry start</T>
              </Button>
            ) : null}
          </div>
        ) : null}
      </SettingsSection>

      {status ? (
        <>
          {/* 2. Synced Shared Account Pool (Single Source of Truth from Agents & Accounts) */}
          <SettingsSection
            id="gateway-account-pool"
            title={gt`Synced shared seats`}
            description={gt`Live from Agents & accounts. Adding, pausing, or a quota cooldown shows up here, and the same switch decides whether the local proxy reuses that sign-in.`}
            headerAction={
              <div className="flex items-center gap-2">
                <span className="text-xs text-muted-foreground tabular-nums">
                  {gt`${{ ready: String(sharedReadyCount) }} / ${{ total: String(listedAccounts.length) }} seats available externally`}
                </span>
                <Button
                  size="xs"
                  variant="ghost"
                  disabled={statusQuery.isPending}
                  onClick={() => statusQuery.refresh()}
                >
                  <RefreshCwIcon className="size-3" aria-hidden />
                  <T>Refresh</T>
                </Button>
              </div>
            }
          >
            {listedAccounts.length === 0 ? (
              <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-5 sm:px-5">
                <div className="space-y-0.5">
                  <div className="text-sm font-medium text-foreground">
                    <T>No shared accounts yet</T>
                  </div>
                  <p className="text-xs text-muted-foreground">
                    <T>
                      Sign in on Agents &amp; accounts. Each signed-in seat is listed here until you
                      turn sharing off.
                    </T>
                  </p>
                </div>
                <Button size="xs" variant="outline" render={<Link to="/settings/account-pool" />}>
                  <T>Open Agents &amp; accounts</T>
                  <ArrowUpRightIcon className="size-3" aria-hidden />
                </Button>
              </div>
            ) : (
              listedAccounts.map((account) => {
                const statusText =
                  account.status === "healthy"
                    ? gt`Healthy`
                    : account.status === "cooling"
                      ? gt`Cooling · auto failover`
                      : account.status === "disabled"
                        ? gt`Paused at the source`
                        : gt`Connected`;
                const isNativeBridged = account.id.startsWith("native:");
                const sharedOut = account.shared !== false;
                return (
                  <SettingsRow
                    key={account.id}
                    title={
                      <span className="inline-flex min-w-0 flex-wrap items-baseline gap-x-2">
                        <span>
                          {account.provider} {account.label}
                        </span>
                        {account.email ? (
                          <span className="font-normal text-muted-foreground">{account.email}</span>
                        ) : null}
                      </span>
                    }
                    description={[
                      statusText,
                      isNativeBridged && sharedOut && account.proxyReady === false
                        ? gt`CLI credential is not on this machine yet`
                        : null,
                    ]
                      .filter(Boolean)
                      .join(" · ")}
                    control={
                      <div className="flex items-center gap-2">
                        <span className="text-xs text-muted-foreground">
                          {sharedOut ? <T>Shared out</T> : <T>Internal only</T>}
                        </span>
                        {isNativeBridged ? (
                          <Switch
                            aria-label={gt`Share this account with the external gateway`}
                            checked={sharedOut}
                            disabled={readOnly || busyAction !== null}
                            onCheckedChange={(checked) =>
                              void handleToggleNativeShare(account.id, Boolean(checked))
                            }
                          />
                        ) : null}
                        {!readOnly && !isNativeBridged ? (
                          <>
                            <Switch
                              aria-label={gt`Toggle account seat`}
                              checked={account.status !== "disabled"}
                              disabled={busyAction !== null}
                              onCheckedChange={(checked) =>
                                void handleToggleSeat(account.id, !checked)
                              }
                            />
                            <Button
                              size="xs"
                              variant="ghost"
                              aria-label={gt`Remove account`}
                              disabled={busyAction !== null}
                              onClick={() => void handleRemoveSeat(account.id)}
                            >
                              <Trash2Icon className="size-3.5 text-muted-foreground" aria-hidden />
                            </Button>
                          </>
                        ) : null}
                      </div>
                    }
                  />
                );
              })
            )}
          </SettingsSection>

          {/* 3. 1-Click Local Client Auto-Takeover */}
          <SettingsSection
            id="gateway-client-presets"
            title={gt`One-click external tools`}
            description={gt`Turn a client on to point it at this proxy, and turn it off to restore the original config. Cursor and Zed only need the copied setup.`}
          >
            {presets.map((preset) => {
              const isBound = preset.bound === true;
              const isBusy = busyAction === `bind:${preset.id}`;
              const envSnippet = Object.entries(preset.envVars)
                .map(([key, value]) => `export ${key}="${value}"`)
                .join("\n");
              const localizedDescription = PRESET_DESCRIPTIONS[preset.id]
                ? m(PRESET_DESCRIPTIONS[preset.id]!)
                : preset.description;
              return (
                <SettingsRow
                  key={preset.id}
                  title={preset.name}
                  description={
                    preset.configPath
                      ? `${localizedDescription} (${preset.configPath})`
                      : localizedDescription
                  }
                  control={
                    preset.autoBindSupported ? (
                      <Switch
                        aria-label={preset.name}
                        checked={isBound}
                        disabled={readOnly || busyAction !== null || isBusy}
                        onCheckedChange={(checked) =>
                          void handleToggleClientBinding(preset.id, preset.name, checked)
                        }
                      />
                    ) : (
                      <Button
                        size="xs"
                        variant="outline"
                        onClick={() => copyText(preset.id, envSnippet, preset.name)}
                      >
                        {copiedId === preset.id ? (
                          <CheckIcon className="size-3" aria-hidden />
                        ) : (
                          <CopyIcon className="size-3" aria-hidden />
                        )}
                        {copiedId === preset.id ? <T>Copied</T> : <T>Copy setup</T>}
                      </Button>
                    )
                  }
                />
              );
            })}
          </SettingsSection>

          <details className="group rounded-2xl border border-border/75 bg-card/85 shadow-xs">
            <summary className="flex cursor-pointer list-none items-center justify-between gap-2 px-4 py-3 text-xs font-medium text-muted-foreground transition-colors hover:text-foreground sm:px-5">
              <span>
                <T>Advanced proxy settings: port, routing, API key, and stats</T>
              </span>
              <ChevronDownIcon
                className="size-4 shrink-0 transition-transform duration-200 group-open:rotate-180"
                aria-hidden
              />
            </summary>
            <div className="divide-y divide-border/55 border-t border-border/60">
              <SettingsRow
                title={gt`Routing strategy`}
                description={m(activeStrategy.description)}
                control={
                  <PillNav
                    ariaLabel={gt`Routing strategy`}
                    value={status.routingStrategy}
                    onChange={(routingStrategy) => {
                      if (
                        routingStrategy !== status.routingStrategy &&
                        !readOnly &&
                        busyAction === null
                      ) {
                        void applyPatch("routingStrategy", { routingStrategy });
                      }
                    }}
                    items={ROUTING_STRATEGIES.map((strategy) => ({
                      value: strategy.value,
                      label: m(strategy.label),
                      disabled: readOnly || busyAction !== null,
                    }))}
                  />
                }
              />
              <SettingsRow
                title={gt`Local OpenAI / Anthropic endpoint`}
                description={
                  <code className="font-mono text-2xs text-foreground/80">
                    {status.openaiBaseUrl}
                  </code>
                }
                control={
                  <Button
                    size="xs"
                    variant="outline"
                    onClick={() =>
                      copyText("endpoint-openai", status.openaiBaseUrl, gt`OpenAI URL`)
                    }
                  >
                    {copiedId === "endpoint-openai" ? (
                      <CheckIcon className="size-3" aria-hidden />
                    ) : (
                      <CopyIcon className="size-3" aria-hidden />
                    )}
                    {copiedId === "endpoint-openai" ? <T>Copied</T> : <T>Copy</T>}
                  </Button>
                }
              />
              <SettingsRow
                title={gt`This session`}
                description={
                  status.stats && status.stats.totalRequests > 0
                    ? gt`Forwarded ${{ requests: String(status.stats.totalRequests) }} requests, avoided limits ${{ failovers: String(status.stats.failovers) }} times, average latency ${{ latency: sessionLatency }}.`
                    : gt`No requests forwarded in this session yet.`
                }
                control={
                  <Button size="xs" variant="ghost" render={<Link to="/usage" />}>
                    <ActivityIcon className="size-3" aria-hidden />
                    <T>Open Usage</T>
                  </Button>
                }
              />
              <SettingsRow
                title={gt`Sync quota to Usage`}
                description={gt`Publish pooled account quota windows into Usage and automatically switch seats when limits are reached.`}
                control={
                  <Switch
                    checked={status.autoRegisterUsageSource}
                    disabled={readOnly || busyAction !== null}
                    onCheckedChange={(checked) =>
                      void applyPatch("autoRegisterUsageSource", {
                        autoRegisterUsageSource: checked,
                      })
                    }
                  />
                }
              />
              <SettingsRow
                title={gt`Listen port`}
                description={gt`Local address http://${{ host: status.host }}:${{ port: String(status.port) }}`}
                control={
                  <div className="flex items-center gap-2">
                    <Input
                      size="sm"
                      className="w-24"
                      value={effectivePort}
                      disabled={readOnly}
                      onChange={(event) => setPortDraft(event.target.value)}
                    />
                    {portDraft !== null && portDraft !== String(status.port) ? (
                      <Button
                        size="xs"
                        disabled={readOnly || busyAction !== null}
                        onClick={() => void handlePortSave()}
                      >
                        <T>Apply</T>
                      </Button>
                    ) : null}
                  </div>
                }
              />
              {!readOnly ? (
                <SettingsRow
                  title={gt`Gateway process`}
                  description={
                    status.binaryPath && status.binaryPath !== "builtin" ? (
                      <code className="break-all font-mono text-2xs text-foreground/80">
                        {status.binaryPath}
                      </code>
                    ) : (
                      gt`Managed automatically in the background.`
                    )
                  }
                  control={
                    <div className="flex items-center gap-2">
                      {isRunning ? (
                        <Button
                          size="xs"
                          variant="outline"
                          disabled={busyAction !== null}
                          onClick={() => void handleStop()}
                        >
                          <SquareIcon className="size-3" aria-hidden />
                          <T>Stop</T>
                        </Button>
                      ) : null}
                      <Button
                        size="xs"
                        variant="outline"
                        disabled={busyAction !== null || !status.enabled}
                        onClick={() => void handleRestart()}
                      >
                        {isRunning ? (
                          <RefreshCwIcon className="size-3" aria-hidden />
                        ) : (
                          <PlayIcon className="size-3" aria-hidden />
                        )}
                        {isRunning ? <T>Restart</T> : <T>Start</T>}
                      </Button>
                    </div>
                  }
                />
              ) : null}
              <SettingsRow
                title={gt`Local token vault`}
                description={
                  <code className="break-all font-mono text-2xs text-foreground/80">
                    {status.authDir}
                  </code>
                }
                control={
                  <Button
                    size="xs"
                    variant="outline"
                    onClick={() => copyText("authDir", status.authDir, gt`token directory`)}
                  >
                    {copiedId === "authDir" ? (
                      <CheckIcon className="size-3" aria-hidden />
                    ) : (
                      <FolderKeyIcon className="size-3" aria-hidden />
                    )}
                    {copiedId === "authDir" ? <T>Copied</T> : <T>Copy path</T>}
                  </Button>
                }
              />
              {status.apiKey ? (
                <SettingsRow
                  title={gt`Local API key`}
                  description={gt`Used by local clients authenticating against this gateway.`}
                  control={
                    <Button
                      size="xs"
                      variant="outline"
                      onClick={() => copyText("apiKey", status.apiKey, gt`API key`)}
                    >
                      {copiedId === "apiKey" ? (
                        <CheckIcon className="size-3" aria-hidden />
                      ) : (
                        <CopyIcon className="size-3" aria-hidden />
                      )}
                      {copiedId === "apiKey" ? <T>Copied</T> : <T>Copy key</T>}
                    </Button>
                  }
                />
              ) : null}
              <div className="grid grid-cols-1 gap-2 px-4 py-3 sm:grid-cols-3 sm:px-5">
                <EndpointRow
                  id="endpoint-gateway"
                  label={gt`Gateway`}
                  url={status.baseUrl}
                  copiedId={copiedId}
                  onCopy={() => copyText("endpoint-gateway", status.baseUrl, gt`gateway URL`)}
                />
                <EndpointRow
                  id="endpoint-openai"
                  label={gt`OpenAI API`}
                  url={status.openaiBaseUrl}
                  copiedId={copiedId}
                  onCopy={() => copyText("endpoint-openai", status.openaiBaseUrl, gt`OpenAI URL`)}
                />
                <EndpointRow
                  id="endpoint-anthropic"
                  label={gt`Anthropic API`}
                  url={status.anthropicBaseUrl}
                  copiedId={copiedId}
                  onCopy={() =>
                    copyText("endpoint-anthropic", status.anthropicBaseUrl, gt`Anthropic URL`)
                  }
                />
              </div>
            </div>
          </details>
        </>
      ) : null}
    </div>
  );
}
