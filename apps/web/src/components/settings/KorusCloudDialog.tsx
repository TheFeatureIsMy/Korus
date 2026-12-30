import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId, KorusCloudAuthMode, QuickTunnelStatus } from "@t3tools/contracts";
import { T, useGT } from "gt-react";
import { CloudIcon, PlayIcon, Trash2Icon } from "lucide-react";
import { useState } from "react";

import { defaultKorusCloudUrl, shouldEditKorusCloudUrl } from "~/cloud/defaultKorusCloudUrl";
import { m as resolveMessage } from "~/i18n/messages";
import { serverEnvironment } from "~/state/server";
import { useAtomCommand } from "~/state/use-atom-command";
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
import { Spinner } from "../ui/spinner";
import { toastManager } from "../ui/toast";

export function KorusCloudDialog({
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
  const connectCloud = useAtomCommand(serverEnvironment.quickTunnelKorusCloudConnect);
  const disconnectCloud = useAtomCommand(serverEnvironment.quickTunnelKorusCloudDisconnect);
  const saved = status?.korusCloudConfig ?? null;
  const configuredCloudUrl = defaultKorusCloudUrl();

  const [mode, setMode] = useState<KorusCloudAuthMode>("login");
  const [cloudUrl, setCloudUrl] = useState(() => saved?.cloudUrl || configuredCloudUrl || "");
  const [customUrl, setCustomUrl] = useState(() =>
    shouldEditKorusCloudUrl(saved?.cloudUrl ?? "", configuredCloudUrl),
  );
  const [email, setEmail] = useState(() => saved?.email ?? "");
  const [password, setPassword] = useState("");
  const [label, setLabel] = useState(() => saved?.label ?? "");
  const [inviteCode, setInviteCode] = useState("");
  const [busy, setBusy] = useState<"connect" | "disconnect" | null>(null);
  const [error, setError] = useState<string | null>(null);

  const canSubmit =
    canManage &&
    busy === null &&
    cloudUrl.trim().length > 0 &&
    email.trim().length > 0 &&
    password.length >= 8;

  const handleConnect = async () => {
    if (!canSubmit) return;
    setBusy("connect");
    setError(null);
    const res = await connectCloud({
      environmentId,
      input: {
        cloudUrl: cloudUrl.trim(),
        email: email.trim(),
        password,
        mode,
        ...(label.trim() ? { label: label.trim() } : {}),
        ...(mode === "register" && inviteCode.trim() ? { inviteCode: inviteCode.trim() } : {}),
        autoStart: true,
      },
    });
    setBusy(null);
    if (res._tag === "Success") {
      setPassword("");
      onUpdated();
      toastManager.add({
        type: "success",
        title: gt`Korus Cloud connected`,
      });
      onOpenChange(false);
    } else if (!isAtomCommandInterrupted(res)) {
      const failure = squashAtomCommandFailure(res);
      const detail =
        failure instanceof Error
          ? (thrownErrorMessage(failure, resolveMessage) ?? failure.message)
          : gt`Could not connect to Korus Cloud.`;
      setError(detail);
    }
  };

  const handleDisconnect = async () => {
    if (!canManage || busy !== null) return;
    setBusy("disconnect");
    setError(null);
    const res = await disconnectCloud({ environmentId, input: {} });
    setBusy(null);
    if (res._tag === "Success") {
      onUpdated();
      toastManager.add({
        type: "success",
        title: gt`Disconnected from Korus Cloud`,
      });
      onOpenChange(false);
    } else if (!isAtomCommandInterrupted(res)) {
      const failure = squashAtomCommandFailure(res);
      const detail =
        failure instanceof Error
          ? (thrownErrorMessage(failure, resolveMessage) ?? failure.message)
          : gt`Could not disconnect from Korus Cloud.`;
      setError(detail);
    }
  };

  const handleOpenChange = (next: boolean) => {
    if (next) {
      const savedUrl = saved?.cloudUrl ?? "";
      setCloudUrl(savedUrl || configuredCloudUrl || "");
      setCustomUrl(shouldEditKorusCloudUrl(savedUrl, configuredCloudUrl));
    }
    onOpenChange(next);
  };

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogPopup className="max-w-lg">
        <DialogHeader>
          <DialogTitle>
            <span className="flex items-center gap-2">
              <CloudIcon className="size-4 text-primary" aria-hidden />
              <T>Korus Cloud</T>
            </span>
          </DialogTitle>
          <DialogDescription>
            <T>
              Sign in to Korus Cloud so your phone and other devices can find and connect to this
              computer from anywhere.
            </T>
          </DialogDescription>
        </DialogHeader>

        <DialogPanel>
          <div className="space-y-4">
            <div className="flex items-center gap-2">
              <Button
                size="sm"
                variant={mode === "login" ? "default" : "outline"}
                disabled={busy !== null}
                onClick={() => setMode("login")}
              >
                <T>Sign in</T>
              </Button>
              <Button
                size="sm"
                variant={mode === "register" ? "default" : "outline"}
                disabled={busy !== null}
                onClick={() => setMode("register")}
              >
                <T>Create account</T>
              </Button>
            </div>

            <div className="space-y-3">
              <div className="space-y-1">
                <span className="text-xs font-medium text-muted-foreground">
                  <T>Korus Cloud URL</T>
                </span>
                {customUrl ? (
                  <Input
                    value={cloudUrl}
                    placeholder="https://cloud.example.com"
                    disabled={busy !== null}
                    onChange={(event) => setCloudUrl(event.target.value)}
                  />
                ) : (
                  <div className="flex items-center justify-between gap-3">
                    <p className="min-w-0 truncate text-sm">{cloudUrl}</p>
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={busy !== null}
                      onClick={() => setCustomUrl(true)}
                    >
                      <T>Use a different server</T>
                    </Button>
                  </div>
                )}
              </div>

              <label className="block space-y-1">
                <span className="text-xs font-medium text-muted-foreground">
                  <T>Email</T>
                </span>
                <Input
                  type="email"
                  value={email}
                  placeholder="you@example.com"
                  disabled={busy !== null}
                  onChange={(event) => setEmail(event.target.value)}
                />
              </label>

              <label className="block space-y-1">
                <span className="text-xs font-medium text-muted-foreground">
                  <T>Password</T>
                </span>
                <Input
                  type="password"
                  value={password}
                  placeholder={gt`At least 8 characters`}
                  disabled={busy !== null}
                  onChange={(event) => setPassword(event.target.value)}
                />
              </label>

              <label className="block space-y-1">
                <span className="text-xs font-medium text-muted-foreground">
                  <T>Machine name (optional)</T>
                </span>
                <Input
                  value={label}
                  placeholder={gt`e.g. MacBook Pro`}
                  disabled={busy !== null}
                  onChange={(event) => setLabel(event.target.value)}
                />
              </label>

              {mode === "register" ? (
                <label className="block space-y-1">
                  <span className="text-xs font-medium text-muted-foreground">
                    <T>Invite code (optional)</T>
                  </span>
                  <Input
                    value={inviteCode}
                    placeholder={gt`Required only if your server enables invite codes`}
                    disabled={busy !== null}
                    onChange={(event) => setInviteCode(event.target.value)}
                  />
                </label>
              ) : null}
            </div>

            {saved ? (
              <div className="space-y-1 rounded-md border border-border/70 bg-muted/40 px-3 py-2 text-xs text-muted-foreground">
                <div>
                  <T>Machine name:</T>{" "}
                  <span className="font-medium text-foreground">{saved.label}</span>
                </div>
                <div>
                  <T>Account:</T> {saved.email}
                </div>
              </div>
            ) : null}

            {error ? (
              <div className="rounded-md border border-destructive/25 bg-destructive/10 px-3 py-2 text-xs text-destructive">
                {error}
              </div>
            ) : null}
          </div>
        </DialogPanel>

        <DialogFooter>
          <div className="flex w-full items-center justify-between gap-2">
            <div>
              {saved ? (
                <Button
                  size="sm"
                  variant="outline"
                  disabled={!canManage || busy !== null}
                  onClick={() => void handleDisconnect()}
                >
                  {busy === "disconnect" ? (
                    <Spinner className="size-3.5" />
                  ) : (
                    <Trash2Icon aria-hidden />
                  )}
                  <T>Disconnect</T>
                </Button>
              ) : null}
            </div>
            <div className="flex items-center gap-2">
              <Button
                size="sm"
                variant="ghost"
                disabled={busy !== null}
                onClick={() => onOpenChange(false)}
              >
                <T>Cancel</T>
              </Button>
              <Button size="sm" disabled={!canSubmit} onClick={() => void handleConnect()}>
                {busy === "connect" ? <Spinner className="size-3.5" /> : <PlayIcon aria-hidden />}
                {mode === "register" ? (
                  <T>Create account &amp; connect</T>
                ) : (
                  <T>Sign in &amp; connect</T>
                )}
              </Button>
            </div>
          </div>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
