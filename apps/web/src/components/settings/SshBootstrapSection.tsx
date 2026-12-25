import type {
  EnvironmentId,
  SshBootstrapInspectResult,
  SshBootstrapRunResult,
} from "@t3tools/contracts";
import { T, useGT } from "gt-react";
import { CopyIcon, PlayIcon, SearchCheckIcon, TerminalIcon } from "lucide-react";
import { useState } from "react";

import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { toastManager } from "../ui/toast";
import { SettingsRow, SettingsSection } from "./settingsLayout";
import { useSearchableSetting } from "./settingsSearch";

export function SshBootstrapSection({
  environmentId,
}: {
  readonly environmentId: EnvironmentId;
}) {
  const gt = useGT();
  const searchableSetting = useSearchableSetting();
  const inspectHost = useAtomCommand(serverEnvironment.sshBootstrapInspect);
  const runBootstrap = useAtomCommand(serverEnvironment.sshBootstrapRun);

  const [host, setHost] = useState("");
  const [username, setUsername] = useState("");
  const [portDraft, setPortDraft] = useState("22");
  const [remotePortDraft, setRemotePortDraft] = useState("3773");
  const [busyAction, setBusyAction] = useState<"inspect" | "run" | null>(null);
  const [inspectResult, setInspectResult] = useState<SshBootstrapInspectResult | null>(null);
  const [runResult, setRunResult] = useState<SshBootstrapRunResult | null>(null);

  const buildPayload = () => {
    const trimmedHost = host.trim();
    if (!trimmedHost) {
      toastManager.add({ type: "error", title: gt`Enter an SSH host or alias first.` });
      return null;
    }
    const parsedPort = Number.parseInt(portDraft.trim() || "22", 10);
    const parsedRemotePort = Number.parseInt(remotePortDraft.trim() || "3773", 10);
    return {
      host: trimmedHost,
      ...(username.trim() ? { username: username.trim() } : {}),
      ...(Number.isInteger(parsedPort) && parsedPort >= 1 && parsedPort <= 65535
        ? { port: parsedPort }
        : {}),
      ...(Number.isInteger(parsedRemotePort) &&
      parsedRemotePort >= 1024 &&
      parsedRemotePort <= 65535
        ? { remotePort: parsedRemotePort }
        : {}),
    };
  };

  const handleInspect = async () => {
    const payload = buildPayload();
    if (!payload) return;
    setBusyAction("inspect");
    const res = await inspectHost({ environmentId, input: payload });
    setBusyAction(null);
    if (res._tag === "Success") {
      setInspectResult(res.value);
      toastManager.add({
        type: res.value.reachable ? "success" : "error",
        title: res.value.reachable
          ? gt`SSH host is reachable`
          : gt`Could not reach SSH host`,
      });
    } else {
      toastManager.add({
        type: "error",
        title: gt`SSH inspection failed`,
        description: String(res.cause),
      });
    }
  };

  const handleRunBootstrap = async () => {
    const payload = buildPayload();
    if (!payload) return;
    setBusyAction("run");
    const res = await runBootstrap({ environmentId, input: payload });
    setBusyAction(null);
    if (res._tag === "Success") {
      setRunResult(res.value);
      toastManager.add({
        type: res.value.ok ? "success" : "error",
        title: res.value.ok
          ? gt`Remote machine configured and pairing code generated`
          : gt`Remote SSH setup failed`,
      });
    } else {
      toastManager.add({
        type: "error",
        title: gt`Remote SSH setup failed`,
        description: String(res.cause),
      });
    }
  };

  const copyValue = (value: string, label: string) => {
    void navigator.clipboard.writeText(value).then(
      () => toastManager.add({ type: "success", title: gt`Copied ${{ label }}` }),
      () => toastManager.add({ type: "error", title: gt`Could not copy to clipboard` }),
    );
  };

  const fallbackOneLiner = (() => {
    const dest = username.trim() && !host.includes("@") ? `${username.trim()}@${host.trim()}` : host.trim() || "devbox";
    const sshPort = Number.parseInt(portDraft.trim() || "22", 10);
    const remotePort = Number.parseInt(remotePortDraft.trim() || "3773", 10);
    const portArg = Number.isInteger(sshPort) && sshPort !== 22 ? `-p ${sshPort} ` : "";
    const serverPort = Number.isInteger(remotePort) ? remotePort : 3773;
    return `ssh ${portArg}${dest} 'command -v t3 >/dev/null || npm i -g t3; (curl -fsS http://127.0.0.1:${serverPort}/api/health >/dev/null || nohup t3 --port ${serverPort} --host 127.0.0.1 >/tmp/t3-remote.log 2>&1 </dev/null & sleep 2); t3 auth pairing create'`;
  })();

  const displayedOneLiner =
    runResult?.oneLinerCommand ?? inspectResult?.oneLinerCommand ?? fallbackOneLiner;

  return (
    <SettingsSection
      id="ssh-bootstrap"
      title={searchableSetting("ssh-bootstrap").title}
      headerAction={
        <div className="flex items-center gap-2">
          <TerminalIcon className="size-3.5 text-muted-foreground" aria-hidden />
          <Button
            size="sm"
            variant="outline"
            disabled={busyAction !== null}
            onClick={() => copyValue(displayedOneLiner, gt`SSH one-liner`)}
          >
            <CopyIcon aria-hidden />
            <T>Copy one-liner</T>
          </Button>
        </div>
      }
    >
      <div className="space-y-3 px-3 py-3 sm:px-4">
        <p className="text-xs text-muted-foreground">
          <T>
            Inspect a remote Linux or macOS machine over SSH, install the Korus backend daemon if
            missing, and mint a one-time pairing credential.
          </T>
        </p>
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <label className="block space-y-1">
            <span className="block text-xs font-medium text-foreground">
              <T>SSH host or alias</T>
            </span>
            <Input
              value={host}
              onChange={(event) => setHost(event.target.value)}
              placeholder={gt`devbox or 10.0.0.5`}
              spellCheck={false}
            />
          </label>
          <label className="block space-y-1">
            <span className="block text-xs font-medium text-foreground">
              <T>Username (optional)</T>
            </span>
            <Input
              value={username}
              onChange={(event) => setUsername(event.target.value)}
              placeholder="ubuntu"
              spellCheck={false}
            />
          </label>
          <label className="block space-y-1">
            <span className="block text-xs font-medium text-foreground">
              <T>SSH port</T>
            </span>
            <Input
              value={portDraft}
              onChange={(event) => setPortDraft(event.target.value)}
              placeholder="22"
              inputMode="numeric"
              spellCheck={false}
            />
          </label>
          <label className="block space-y-1">
            <span className="block text-xs font-medium text-foreground">
              <T>Remote daemon port</T>
            </span>
            <Input
              value={remotePortDraft}
              onChange={(event) => setRemotePortDraft(event.target.value)}
              placeholder="3773"
              inputMode="numeric"
              spellCheck={false}
            />
          </label>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Button
            size="sm"
            variant="outline"
            disabled={busyAction !== null}
            onClick={() => void handleInspect()}
          >
            <SearchCheckIcon aria-hidden />
            {busyAction === "inspect" ? <T>Inspecting...</T> : <T>Inspect host</T>}
          </Button>
          <Button
            size="sm"
            variant="default"
            disabled={busyAction !== null}
            onClick={() => void handleRunBootstrap()}
          >
            <PlayIcon aria-hidden />
            {busyAction === "run" ? <T>Provisioning...</T> : <T>One-click setup & pair</T>}
          </Button>
        </div>
      </div>

      {inspectResult ? (
        <SettingsRow
          title={gt`Probe result for ${{ target: inspectResult.target }}`}
          description={
            inspectResult.reachable
              ? gt`OS: ${{ os: inspectResult.remoteOs ?? "unknown" }}, Node: ${{ node: inspectResult.nodeVersion ?? "missing" }}`
              : inspectResult.detail ?? gt`Host unreachable via batch SSH.`
          }
          control={
            <div className="flex flex-wrap items-center gap-1.5">
              <Badge variant={inspectResult.reachable ? "success" : "error"} size="sm">
                {inspectResult.reachable ? gt`Reachable` : gt`Unreachable`}
              </Badge>
              {inspectResult.reachable ? (
                <>
                  <Badge variant={inspectResult.serverInstalled ? "success" : "warning"} size="sm">
                    {inspectResult.serverInstalled ? gt`CLI ready` : gt`Needs install`}
                  </Badge>
                  {inspectResult.cloudflaredInstalled ? (
                    <Badge variant="outline" size="sm">
                      cloudflared
                    </Badge>
                  ) : null}
                  {inspectResult.tailscaleInstalled ? (
                    <Badge variant="outline" size="sm">
                      tailscale
                    </Badge>
                  ) : null}
                </>
              ) : null}
            </div>
          }
        />
      ) : null}

      {runResult ? (
        <div className="space-y-2 border-t border-border/60 px-3 py-3 sm:px-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <Badge variant={runResult.ok ? "success" : "error"} size="sm">
              {runResult.ok ? gt`Setup succeeded` : gt`Setup failed`}
            </Badge>
            <div className="flex flex-wrap items-center gap-2">
              {runResult.pairingCode ? (
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => copyValue(runResult.pairingCode ?? "", gt`pairing code`)}
                >
                  <CopyIcon aria-hidden />
                  {gt`Copy code: ${{ code: runResult.pairingCode }}`}
                </Button>
              ) : null}
              {runResult.pairingUrl ? (
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => copyValue(runResult.pairingUrl ?? "", gt`pairing URL`)}
                >
                  <CopyIcon aria-hidden />
                  <T>Copy pairing URL</T>
                </Button>
              ) : null}
            </div>
          </div>
          {runResult.error ? (
            <div className="rounded-md border border-destructive/25 bg-destructive/10 px-3 py-2 text-xs text-destructive">
              {runResult.error}
            </div>
          ) : null}
          {runResult.output ? (
            <pre className="max-h-40 overflow-auto rounded-md border border-border bg-muted/40 p-2.5 font-mono text-xs text-foreground">
              {runResult.output}
            </pre>
          ) : null}
        </div>
      ) : null}
    </SettingsSection>
  );
}
