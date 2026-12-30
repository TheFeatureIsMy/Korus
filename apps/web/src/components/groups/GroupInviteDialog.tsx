import { useAtomValue } from "@effect/atom-react";
import { AsyncResult } from "effect/reactivity";
import {
  type AdvertisedEndpoint,
  type EnvironmentId,
  type GroupInviteCreateResult,
  type GroupThread,
} from "@t3tools/contracts";
import { normalizeGroupHandleInput } from "@t3tools/shared/groupInviteUrl";
import { T, useGT, useMessages, Var } from "gt-react";
import {
  CheckIcon,
  CloudIcon,
  CopyIcon,
  LaptopIcon,
  LinkIcon,
  TerminalIcon,
  Trash2Icon,
  UserPlusIcon,
} from "lucide-react";
import { useState } from "react";

import { useCopyToClipboard } from "~/hooks/useCopyToClipboard";
import { desktopNetworkAccessStateAtom } from "~/state/desktopNetworkAccess";
import { useEnvironmentQuery } from "~/state/query";
import { serverEnvironment } from "~/state/server";
import { useAtomCommand } from "~/state/use-atom-command";
import {
  isQrShareableEndpoint,
  mergeQuickTunnelAdvertisedEndpoint,
} from "../settings/ConnectionsSettings.logic";
import { KorusCloudDialog } from "../settings/KorusCloudDialog";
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
import { QRCodeSvg } from "../ui/qr-code";
import { Spinner } from "../ui/spinner";
import { toastManager } from "../ui/toast";
import { buildBridgeCliCommand, buildGroupInviteUrl } from "./GroupChatShared";
import { readRememberedShareBaseUrl, saveRememberedShareBaseUrl } from "./joinedGroupStorage";

function pickDefaultShareBaseUrl(endpoints: ReadonlyArray<AdvertisedEndpoint>): string {
  const shareable = endpoints.filter(isQrShareableEndpoint);
  const preferred =
    shareable.find((e) => e.provider.id === "quick-tunnel") ??
    shareable.find((e) => e.id.startsWith("tailscale-magicdns:")) ??
    shareable.find((e) => e.reachability === "public") ??
    shareable.find((e) => e.reachability === "lan") ??
    shareable[0];
  if (preferred) return preferred.httpBaseUrl.replace(/\/+$/u, "");
  if (
    typeof window !== "undefined" &&
    (window.location.protocol === "http:" || window.location.protocol === "https:")
  ) {
    return window.location.origin;
  }
  return "http://127.0.0.1:3773";
}

export function GroupInviteDialog({
  open,
  onOpenChange,
  environmentId,
  group,
  onGroupUpdated,
}: {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly environmentId: EnvironmentId;
  readonly group: GroupThread;
  readonly onGroupUpdated: (group: GroupThread) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const createInvite = useAtomCommand(serverEnvironment.groupThreadsInviteCreate);
  const revokeInvite = useAtomCommand(serverEnvironment.groupThreadsInviteRevoke);
  const removeMember = useAtomCommand(serverEnvironment.groupThreadsMemberRemove);

  const desktopNetResult = useAtomValue(desktopNetworkAccessStateAtom);
  const quickTunnelQuery = useEnvironmentQuery(
    serverEnvironment.quickTunnelStatus({ environmentId, input: {} }),
  );
  const baseEndpoints = AsyncResult.isSuccess(desktopNetResult)
    ? desktopNetResult.value.advertisedEndpoints
    : [];
  const allEndpoints = mergeQuickTunnelAdvertisedEndpoint(baseEndpoints, quickTunnelQuery.data, m);
  const shareableEndpoints = allEndpoints.filter(isQrShareableEndpoint);
  const defaultBaseUrl = pickDefaultShareBaseUrl(allEndpoints);

  const [baseUrlOverride, setBaseUrlOverride] = useState<string>(readRememberedShareBaseUrl);
  const [presetLabel, setPresetLabel] = useState("");
  const [presetHandle, setPresetHandle] = useState("");
  const [allowAgentBridge, setAllowAgentBridge] = useState(true);
  const [maxUses, setMaxUses] = useState(1);
  const [ttlDays, setTtlDays] = useState(7);
  const [creating, setCreating] = useState(false);
  const [latestInvite, setLatestInvite] = useState<GroupInviteCreateResult | null>(null);
  const [copiedKey, setCopiedKey] = useState<"url" | "cli" | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [korusCloudOpen, setKorusCloudOpen] = useState(false);

  const effectiveBaseUrl =
    baseUrlOverride.trim() || latestInvite?.recommendedBaseUrl || defaultBaseUrl;

  const updateBaseUrlOverride = (next: string) => {
    setBaseUrlOverride(next);
    saveRememberedShareBaseUrl(next);
  };

  const { copyToClipboard } = useCopyToClipboard<{ kind: "url" | "cli" }>({
    onCopy: ({ kind }) => {
      setCopiedKey(kind);
      setTimeout(() => setCopiedKey((cur) => (cur === kind ? null : cur)), 1600);
    },
    onError: (error) => {
      toastManager.add({
        type: "error",
        title: gt`Could not copy to clipboard`,
        description: error.message,
      });
    },
  });

  const handleCreateInvite = async () => {
    setCreating(true);
    const cleanedHandle = normalizeGroupHandleInput(presetHandle);
    const trimmedLabel = presetLabel.trim();
    const res = await createInvite({
      environmentId,
      input: {
        groupId: group.groupId,
        ...(trimmedLabel ? { presetLabel: trimmedLabel } : {}),
        ...(cleanedHandle ? { presetHandle: cleanedHandle } : {}),
        allowAgentBridge,
        maxUses,
        ttlMs: ttlDays * 24 * 60 * 60 * 1_000,
      },
    });
    setCreating(false);
    if (res._tag === "Success") {
      setLatestInvite(res.value);
      onGroupUpdated(res.value.group);
      setPresetLabel("");
      setPresetHandle("");
      toastManager.add({ type: "success", title: gt`Invite link created` });
    } else {
      toastManager.add({ type: "error", title: gt`Could not create invite link` });
    }
  };

  const handleRevokeInvite = async (inviteId: string) => {
    setBusyId(inviteId);
    const res = await revokeInvite({
      environmentId,
      input: { groupId: group.groupId, inviteId },
    });
    setBusyId(null);
    if (res._tag === "Success") {
      if (latestInvite?.invite.inviteId === inviteId) {
        setLatestInvite(null);
      }
      onGroupUpdated(res.value);
      toastManager.add({ type: "success", title: gt`Invite revoked` });
    } else {
      toastManager.add({ type: "error", title: gt`Could not revoke invite` });
    }
  };

  const handleRemoveMember = async (input: {
    readonly memberId?: string;
    readonly participantHandle?: string;
  }) => {
    const key = input.memberId ?? input.participantHandle ?? "";
    setBusyId(key);
    const res = await removeMember({
      environmentId,
      input: {
        groupId: group.groupId,
        ...(input.memberId ? { memberId: input.memberId } : {}),
        ...(input.participantHandle ? { participantHandle: input.participantHandle } : {}),
      },
    });
    setBusyId(null);
    if (res._tag === "Success") {
      onGroupUpdated(res.value);
      toastManager.add({ type: "success", title: gt`Removed from group` });
    } else {
      toastManager.add({ type: "error", title: gt`Could not remove member` });
    }
  };

  const latestInviteUrl = latestInvite
    ? buildGroupInviteUrl(effectiveBaseUrl, latestInvite.invite.inviteId, latestInvite.inviteToken)
    : null;
  const latestBridgeCmd =
    latestInvite && latestInviteUrl && latestInvite.invite.allowAgentBridge
      ? buildBridgeCliCommand({
          inviteUrl: latestInviteUrl,
          handle: `${latestInvite.invite.presetHandle ?? "friend"}-local`,
        })
      : null;

  const activeInvites = group.invites.filter((inv) => inv.revokedAt === undefined);
  const remoteAgents = group.participants.filter((p) => p.kind === "remote-bridge");

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogPopup className="max-w-xl">
        <DialogHeader>
          <DialogTitle>
            <span className="flex items-center gap-2">
              <UserPlusIcon className="size-4" />
              <T>Invite teammates &amp; local agents</T>
            </span>
          </DialogTitle>
          <DialogDescription>
            <T>
              Share a single-group invite link or QR code. Teammates can join directly inside the
              Korus app (mobile or desktop) or in their browser. Access is limited to this group.
            </T>
          </DialogDescription>
        </DialogHeader>

        <DialogPanel>
          <div className="space-y-5">
            <div className="space-y-2 rounded-xl border border-border bg-muted/20 p-3.5">
              <div className="space-y-1">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <label className="text-xs font-medium text-foreground">
                    <T>Reachable server address</T>
                  </label>
                  <Button size="xs" variant="outline" onClick={() => setKorusCloudOpen(true)}>
                    <CloudIcon className="size-3.5" />
                    {quickTunnelQuery.data?.activeProvider === "korus-cloud" &&
                    quickTunnelQuery.data.state === "running" ? (
                      <T>Korus Cloud connected</T>
                    ) : (
                      <T>Connect via Korus Cloud</T>
                    )}
                  </Button>
                </div>
                {shareableEndpoints.length > 0 ? (
                  <div className="flex flex-wrap gap-1.5 pb-1">
                    {shareableEndpoints.map((ep) => {
                      const origin = ep.httpBaseUrl.replace(/\/+$/u, "");
                      const active = effectiveBaseUrl === origin;
                      return (
                        <button
                          key={ep.id}
                          type="button"
                          onClick={() => updateBaseUrlOverride(origin)}
                          className={`rounded-md border px-2 py-0.5 text-2xs transition-colors ${
                            active
                              ? "border-primary/60 bg-primary/10 text-foreground"
                              : "border-border bg-background text-muted-foreground hover:text-foreground"
                          }`}
                        >
                          {ep.label}: {origin}
                        </button>
                      );
                    })}
                  </div>
                ) : null}
                <Input
                  value={effectiveBaseUrl}
                  placeholder="https://your-host.example.com"
                  onChange={(event) => updateBaseUrlOverride(event.currentTarget.value)}
                />
              </div>

              <div className="grid gap-2 pt-1 sm:grid-cols-2">
                <Input
                  value={presetLabel}
                  placeholder={gt`Friend's name (optional, e.g. Alice)`}
                  onChange={(event) => setPresetLabel(event.currentTarget.value)}
                />
                <Input
                  value={presetHandle}
                  placeholder={gt`Handle (optional, e.g. alice)`}
                  onChange={(event) => setPresetHandle(event.currentTarget.value)}
                />
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                <label className="flex cursor-pointer items-center gap-2 text-xs text-foreground">
                  <Checkbox
                    checked={allowAgentBridge}
                    onCheckedChange={(checked) => setAllowAgentBridge(checked === true)}
                  />
                  <T>Allow attaching their local agent</T>
                </label>
                <div className="flex flex-wrap items-center gap-2">
                  <select
                    aria-label={gt`Invite redemption limit`}
                    value={String(maxUses)}
                    onChange={(event) => setMaxUses(Number(event.currentTarget.value))}
                    className="h-7 rounded-md border border-border bg-background px-2 text-xs text-foreground"
                  >
                    <option value="1">{gt`Single-use (1 person)`}</option>
                    <option value="5">{gt`Up to 5 people`}</option>
                    <option value="20">{gt`Up to 20 people`}</option>
                  </select>
                  <select
                    aria-label={gt`Invite expiry`}
                    value={String(ttlDays)}
                    onChange={(event) => setTtlDays(Number(event.currentTarget.value))}
                    className="h-7 rounded-md border border-border bg-background px-2 text-xs text-foreground"
                  >
                    <option value="1">24h</option>
                    <option value="7">7d</option>
                    <option value="30">30d</option>
                  </select>
                  <Button size="xs" disabled={creating} onClick={() => void handleCreateInvite()}>
                    {creating ? <Spinner size="sm" /> : <LinkIcon className="size-3.5" />}
                    <T>Create invite link</T>
                  </Button>
                </div>
              </div>
            </div>

            {latestInvite && latestInviteUrl ? (
              <div className="space-y-3 rounded-xl border border-primary/30 bg-primary/5 p-3.5">
                <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
                  <div className="w-fit shrink-0 self-center rounded-lg bg-white p-2">
                    <QRCodeSvg
                      value={latestInviteUrl}
                      size={112}
                      level="M"
                      marginSize={1}
                      title={gt`Group invite QR code`}
                    />
                  </div>
                  <div className="min-w-0 flex-1 space-y-2">
                    <p className="text-xs font-medium text-foreground">
                      <T>1. App &amp; browser invite link (scan QR or paste in Join Group)</T>
                    </p>
                    <div className="flex items-center gap-1.5 rounded-lg border border-border bg-background px-2 py-1">
                      <code className="min-w-0 flex-1 truncate font-mono text-2xs text-muted-foreground">
                        {latestInviteUrl}
                      </code>
                      <Button
                        size="xs"
                        variant="ghost"
                        onClick={() => copyToClipboard(latestInviteUrl, { kind: "url" })}
                      >
                        {copiedKey === "url" ? (
                          <CheckIcon className="size-3.5" />
                        ) : (
                          <CopyIcon className="size-3.5" />
                        )}
                        <T>Copy</T>
                      </Button>
                    </div>
                    {latestBridgeCmd ? (
                      <>
                        <p className="pt-1 text-xs font-medium text-foreground">
                          <T>
                            2. Friend&apos;s local agent: click &quot;Share my agent&quot; in the
                            Korus app, or run CLI
                          </T>
                        </p>
                        <div className="flex items-center gap-1.5 rounded-lg border border-border bg-background px-2 py-1">
                          <TerminalIcon className="size-3.5 shrink-0 text-muted-foreground" />
                          <code className="min-w-0 flex-1 truncate font-mono text-2xs text-muted-foreground">
                            {latestBridgeCmd}
                          </code>
                          <Button
                            size="xs"
                            variant="ghost"
                            onClick={() => copyToClipboard(latestBridgeCmd, { kind: "cli" })}
                          >
                            {copiedKey === "cli" ? (
                              <CheckIcon className="size-3.5" />
                            ) : (
                              <CopyIcon className="size-3.5" />
                            )}
                            <T>Copy</T>
                          </Button>
                        </div>
                      </>
                    ) : null}
                  </div>
                </div>
              </div>
            ) : null}

            <div className="space-y-2">
              <h3 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                <T>
                  Members (<Var>{group.members.length}</Var>)
                </T>
              </h3>
              <div className="divide-y divide-border/60 rounded-xl border border-border">
                {group.members.map((member) => (
                  <div
                    key={member.memberId}
                    className="flex items-center justify-between gap-2 px-3 py-2 text-xs"
                  >
                    <div className="min-w-0">
                      <span className="font-medium text-foreground">{member.label}</span>{" "}
                      <span className="text-muted-foreground">@{member.handle}</span>
                      <Badge size="sm" variant="outline" className="ml-2">
                        {member.role === "owner" ? gt`Host` : gt`Member`}
                      </Badge>
                    </div>
                    {member.role !== "owner" ? (
                      <Button
                        size="xs"
                        variant="destructive-outline"
                        disabled={busyId === member.memberId}
                        onClick={() => void handleRemoveMember({ memberId: member.memberId })}
                      >
                        <Trash2Icon className="size-3" />
                        <T>Remove</T>
                      </Button>
                    ) : null}
                  </div>
                ))}
              </div>
            </div>

            {remoteAgents.length > 0 ? (
              <div className="space-y-2">
                <h3 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                  <T>
                    Connected local agents (<Var>{remoteAgents.length}</Var>)
                  </T>
                </h3>
                <div className="divide-y divide-border/60 rounded-xl border border-border">
                  {remoteAgents.map((agent) => (
                    <div
                      key={agent.handle}
                      className="flex items-center justify-between gap-2 px-3 py-2 text-xs"
                    >
                      <div className="flex min-w-0 items-center gap-2">
                        <span
                          className={`size-2 shrink-0 rounded-full ${
                            agent.bridgeStatus === "online"
                              ? "bg-success"
                              : "bg-muted-foreground/40"
                          }`}
                        />
                        <LaptopIcon className="size-3.5 shrink-0 text-muted-foreground" />
                        <span className="truncate font-medium text-foreground">
                          @{agent.handle}
                        </span>
                        <span className="truncate text-muted-foreground">
                          {agent.ownerLabel ?? agent.ownerHandle} · {agent.model}
                        </span>
                      </div>
                      <Button
                        size="xs"
                        variant="destructive-outline"
                        disabled={busyId === agent.handle}
                        onClick={() => void handleRemoveMember({ participantHandle: agent.handle })}
                      >
                        <Trash2Icon className="size-3" />
                        <T>Detach</T>
                      </Button>
                    </div>
                  ))}
                </div>
              </div>
            ) : null}

            {activeInvites.length > 0 ? (
              <div className="space-y-2">
                <h3 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                  <T>
                    Active invites (<Var>{activeInvites.length}</Var>)
                  </T>
                </h3>
                <div className="divide-y divide-border/60 rounded-xl border border-border">
                  {activeInvites.map((inv) => (
                    <div
                      key={inv.inviteId}
                      className="flex items-center justify-between gap-2 px-3 py-2 text-xs"
                    >
                      <div className="min-w-0">
                        <span className="font-medium text-foreground">
                          {inv.presetLabel ?? inv.presetHandle ?? inv.inviteId}
                        </span>
                        {inv.allowAgentBridge ? (
                          <Badge size="sm" variant="secondary" className="ml-2">
                            <T>Agent bridge</T>
                          </Badge>
                        ) : null}
                        <Badge size="sm" variant="outline" className="ml-1.5">
                          <Var>{`${inv.redeemedCount}/${inv.maxUses}`}</Var>
                        </Badge>
                        {inv.redeemedCount >= inv.maxUses ? (
                          <Badge size="sm" variant="secondary" className="ml-1.5">
                            <T>Redeemed</T>
                          </Badge>
                        ) : null}
                      </div>
                      <Button
                        size="xs"
                        variant="destructive-outline"
                        disabled={busyId === inv.inviteId}
                        onClick={() => void handleRevokeInvite(inv.inviteId)}
                      >
                        <T>Revoke</T>
                      </Button>
                    </div>
                  ))}
                </div>
              </div>
            ) : null}
          </div>
        </DialogPanel>

        <DialogFooter variant="bare">
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            <T>Done</T>
          </Button>
        </DialogFooter>
      </DialogPopup>
      <KorusCloudDialog
        open={korusCloudOpen}
        onOpenChange={setKorusCloudOpen}
        environmentId={environmentId}
        status={quickTunnelQuery.data}
        canManage={true}
        onUpdated={() => {
          quickTunnelQuery.refresh();
          updateBaseUrlOverride("");
        }}
      />
    </Dialog>
  );
}
