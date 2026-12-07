import {
  type EnvironmentId,
  type GatewayOAuthProvider,
  type GatewayRoutingStrategy,
  type GatewayStartOAuthResult,
} from "@t3tools/contracts";
import {
  CheckIcon,
  CopyIcon,
  ExternalLinkIcon,
  KeyRoundIcon,
  PlayIcon,
  RefreshCwIcon,
  SquareIcon,
} from "lucide-react";
import { msg, T, useGT, useMessages, type Msg } from "gt-react";
import { useState } from "react";

import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Switch } from "../ui/switch";
import { toastManager } from "../ui/toast";
import { SettingsRow, SettingsSection } from "./settingsLayout";
import { useSearchableSetting } from "./settingsSearch";

const OAUTH_PROVIDERS: ReadonlyArray<{
  readonly id: GatewayOAuthProvider;
  readonly label: string | Msg;
}> = [
  { id: "xai", label: msg("Grok (xAI)") },
  { id: "claude", label: "Claude" },
  { id: "codex", label: "Codex" },
  { id: "antigravity", label: "Antigravity" },
  { id: "kimi", label: msg("Kimi") },
  { id: "copilot", label: msg("GitHub Copilot") },
];

const ROUTING_STRATEGIES: ReadonlyArray<{
  readonly value: GatewayRoutingStrategy;
  readonly label: string | Msg;
}> = [
  { value: "round-robin", label: msg("Round robin") },
  { value: "weighted-round-robin", label: msg("Weighted round robin") },
  { value: "fill-first", label: msg("Fill first") },
];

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
  const startOAuth = useAtomCommand(serverEnvironment.gatewayStartOAuth);

  const [portDraft, setPortDraft] = useState<string | null>(null);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [oauthResult, setOAuthResult] = useState<GatewayStartOAuthResult | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const status = statusQuery.data;
  const effectivePort = portDraft ?? (status ? String(status.port) : "8317");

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

  const handleStartOAuth = async (provider: GatewayOAuthProvider) => {
    setBusyAction(`oauth:${provider}`);
    const res = await startOAuth({ environmentId, input: { provider, noBrowser: false } });
    setBusyAction(null);
    if (res._tag === "Success") {
      setOAuthResult(res.value);
      statusQuery.refresh();
    }
  };

  const stateBadgeVariant =
    status?.state === "running"
      ? "success"
      : status?.state === "error" || status?.state === "missing_binary"
        ? "error"
        : "secondary";

  const stateLabel =
    status?.state === "running"
      ? gt`Running`
      : status?.state === "starting"
        ? gt`Starting`
        : status?.state === "missing_binary"
          ? gt`Binary missing`
          : status?.state === "error"
            ? gt`Error`
            : gt`Stopped`;

  return (
    <SettingsSection
      {...searchableSetting("gateway-sidecar")}
      title={gt`Local API Gateway & Account Pool`}
      headerAction={
        !readOnly && status ? (
          <div className="flex items-center gap-2">
            <Badge variant={stateBadgeVariant}>{stateLabel}</Badge>
            {status.state === "running" ? (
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
              {status.state === "running" ? (
                <RefreshCwIcon className="size-3" aria-hidden />
              ) : (
                <PlayIcon className="size-3" aria-hidden />
              )}
              {status.state === "running" ? <T>Restart</T> : <T>Start</T>}
            </Button>
          </div>
        ) : null
      }
    >
      {statusQuery.error ? (
        <SettingsRow title={gt`Gateway unavailable`} description={statusQuery.error} />
      ) : null}

      <SettingsRow
        title={gt`Enable local gateway`}
        description={
          status?.lastError
            ? status.lastError
            : gt`Runs CLIProxyAPI to expose OAuth subscriptions (Grok CLI, Claude, Codex, Antigravity) as local OpenAI & Anthropic API endpoints.`
        }
        control={
          <Switch
            checked={status?.enabled ?? false}
            disabled={readOnly || !status || busyAction !== null}
            onCheckedChange={(checked) => void applyPatch("enabled", { enabled: checked })}
          />
        }
      />

      {status ? (
        <>
          <SettingsRow
            title={gt`Listen port`}
            description={gt`Local endpoint at http://${{ host: status.host }}:${{ port: String(status.port) }}`}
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

          <SettingsRow
            title={gt`Routing strategy`}
            description={gt`How requests rotate across pooled OAuth accounts when multiple subscriptions are signed in.`}
            control={
              <Select
                value={status.routingStrategy}
                disabled={readOnly || busyAction !== null}
                onValueChange={(value) => {
                  if (
                    value === "round-robin" ||
                    value === "weighted-round-robin" ||
                    value === "fill-first"
                  ) {
                    void applyPatch("routingStrategy", { routingStrategy: value });
                  }
                }}
              >
                <SelectTrigger size="sm" className="w-44">
                  <SelectValue />
                </SelectTrigger>
                <SelectPopup>
                  {ROUTING_STRATEGIES.map((strategy) => (
                    <SelectItem key={strategy.value} value={strategy.value}>
                      {m(strategy.label)}
                    </SelectItem>
                  ))}
                </SelectPopup>
              </Select>
            }
          />

          <SettingsRow
            title={gt`Auto-register quota hub`}
            description={gt`Publishes pooled account usage windows into the Usage view as local-gateway.`}
            control={
              <Switch
                checked={status.autoRegisterUsageSource}
                disabled={readOnly || busyAction !== null}
                onCheckedChange={(checked) =>
                  void applyPatch("autoRegisterUsageSource", { autoRegisterUsageSource: checked })
                }
              />
            }
          />

          <SettingsRow
            title={gt`Sign in CLI subscription account`}
            description={gt`Connect OAuth accounts into the gateway pool. Tokens stay local under authDir.`}
          >
            <div className="flex flex-wrap gap-2 pt-2">
              {OAUTH_PROVIDERS.map((provider) => (
                <Button
                  key={provider.id}
                  size="xs"
                  variant="outline"
                  disabled={readOnly || busyAction !== null}
                  onClick={() => void handleStartOAuth(provider.id)}
                >
                  <KeyRoundIcon className="size-3" aria-hidden />
                  {m(provider.label)}
                </Button>
              ))}
            </div>
            {oauthResult ? (
              <div className="mt-3 rounded-md border bg-muted/30 p-3 text-xs">
                <p className="font-medium text-foreground">{oauthResult.message}</p>
                {oauthResult.deviceCode ? (
                  <div className="mt-1.5 flex items-center gap-2">
                    <span className="text-muted-foreground">
                      <T>Device code:</T>
                    </span>
                    <code className="rounded bg-background px-1.5 py-0.5 font-mono">
                      {oauthResult.deviceCode}
                    </code>
                    <Button
                      size="xs"
                      variant="ghost"
                      onClick={() =>
                        copyText("deviceCode", oauthResult.deviceCode!, gt`device code`)
                      }
                    >
                      <CopyIcon className="size-3" />
                    </Button>
                  </div>
                ) : null}
                {oauthResult.authUrl ? (
                  <div className="mt-1.5 flex flex-wrap items-center gap-2">
                    <a
                      href={oauthResult.authUrl}
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex items-center gap-1 text-primary underline break-all"
                    >
                      {oauthResult.authUrl}
                      <ExternalLinkIcon className="size-3 shrink-0" />
                    </a>
                  </div>
                ) : null}
              </div>
            ) : null}
          </SettingsRow>

          <SettingsRow
            title={gt`Desktop & CLI client presets`}
            description={gt`Copy environment variables to route Claude Code, Codex, or OpenAI-compatible desktop apps through this gateway.`}
          >
            <div className="mt-2 space-y-2">
              {status.presets.map((preset) => {
                const envSnippet = Object.entries(preset.envVars)
                  .map(([key, value]) => `export ${key}="${value}"`)
                  .join("\n");
                return (
                  <div
                    key={preset.id}
                    className="flex flex-col gap-2 rounded-md border bg-muted/20 p-3 sm:flex-row sm:items-center sm:justify-between"
                  >
                    <div className="min-w-0 space-y-0.5">
                      <div className="text-xs font-medium text-foreground">{preset.name}</div>
                      <div className="text-xs text-muted-foreground">{preset.description}</div>
                      <code className="block truncate font-mono text-2xs text-muted-foreground">
                        {preset.baseUrl}
                      </code>
                    </div>
                    <Button
                      size="xs"
                      variant="outline"
                      className="shrink-0"
                      onClick={() => copyText(preset.id, envSnippet, preset.name)}
                    >
                      {copiedId === preset.id ? (
                        <CheckIcon className="size-3" aria-hidden />
                      ) : (
                        <CopyIcon className="size-3" aria-hidden />
                      )}
                      <T>Copy env</T>
                    </Button>
                  </div>
                );
              })}
            </div>
          </SettingsRow>
        </>
      ) : null}
    </SettingsSection>
  );
}
