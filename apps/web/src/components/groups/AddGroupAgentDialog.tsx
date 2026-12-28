import { useAtomValue } from "@effect/atom-react";
import { AsyncResult } from "effect/reactivity";
import {
  type AdvertisedEndpoint,
  type EnvironmentId,
  type GroupInviteCreateResult,
  type GroupParticipantRuntimeMode,
  type GroupThread,
  type ProjectId,
  type ProviderDriverKind,
  type ProviderInstanceId,
} from "@t3tools/contracts";
import { buildGroupInviteUrl, normalizeGroupHandleInput } from "@t3tools/shared/groupInviteUrl";
import { T, useGT, useMessages } from "gt-react";
import {
  BotIcon,
  CheckIcon,
  CopyIcon,
  LaptopIcon,
  LinkIcon,
  ServerIcon,
  TerminalIcon,
  UserPlusIcon,
} from "lucide-react";
import { useState } from "react";

import { useCopyToClipboard } from "~/hooks/useCopyToClipboard";
import { desktopNetworkAccessStateAtom } from "~/state/desktopNetworkAccess";
import { useProjects } from "~/state/entities";
import { useEnvironmentProviders, useEnvironments } from "~/state/environments";
import { useEnvironmentQuery } from "~/state/query";
import { serverEnvironment } from "~/state/server";
import { useAtomCommand } from "~/state/use-atom-command";
import {
  isQrShareableEndpoint,
  mergeQuickTunnelAdvertisedEndpoint,
} from "../settings/ConnectionsSettings.logic";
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
import { Textarea } from "../ui/textarea";
import { toastManager } from "../ui/toast";
import { buildBridgeCliCommand } from "./GroupChatShared";
import { readRememberedShareBaseUrl, saveRememberedShareBaseUrl } from "./joinedGroupStorage";

type AddAgentTab = "host" | "teammate" | "connected";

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

export function AddGroupAgentDialog({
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
  const { environments } = useEnvironments();
  const allProjects = useProjects();
  const providersByEnv = useEnvironmentProviders();
  const otherEnvironments = environments.filter((env) => env.environmentId !== environmentId);
  const hostProviders = (providersByEnv.get(environmentId) ?? []).filter((p) => p.enabled);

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

  const addParticipant = useAtomCommand(serverEnvironment.groupThreadsParticipantAdd);
  const createInvite = useAtomCommand(serverEnvironment.groupThreadsInviteCreate);
  const revokeInvite = useAtomCommand(serverEnvironment.groupThreadsInviteRevoke);
  const attachBridge = useAtomCommand(serverEnvironment.groupBridgesAttach);

  const [activeTab, setActiveTab] = useState<AddAgentTab>("host");
  const [baseUrlOverride, setBaseUrlOverride] = useState<string>(readRememberedShareBaseUrl);

  // Tab 1: Host agent state
  const [hostHandle, setHostHandle] = useState("");
  const [hostLabel, setHostLabel] = useState("");
  const [hostProviderId, setHostProviderId] = useState(hostProviders[0]?.instanceId ?? "");
  const [hostModel, setHostModel] = useState(hostProviders[0]?.models[0]?.slug ?? "");
  const effectiveHostProvider =
    hostProviders.find((p) => p.instanceId === hostProviderId) ?? hostProviders[0];
  const effectiveHostProviderId = effectiveHostProvider?.instanceId ?? hostProviderId;
  const effectiveHostModel = hostModel.trim() || effectiveHostProvider?.models[0]?.slug || "";
  const [hostMode, setHostMode] = useState<GroupParticipantRuntimeMode>("approval-required");
  const [hostRole, setHostRole] = useState("");
  const [addingHost, setAddingHost] = useState(false);

  // Tab 2: Pull teammate's agent state
  const [teammateName, setTeammateName] = useState("");
  const [teammateAgentHandle, setTeammateAgentHandle] = useState("");
  const [teammateRole, setTeammateRole] = useState("");
  const [creatingPullInvite, setCreatingPullInvite] = useState(false);
  const [pullInvite, setPullInvite] = useState<{
    readonly result: GroupInviteCreateResult;
    readonly agentHandle: string;
    readonly rolePrompt: string;
  } | null>(null);
  const [copiedKey, setCopiedKey] = useState<"url" | "cli" | null>(null);

  // Tab 3: Pull from another connected environment
  const [remoteEnvId, setRemoteEnvId] = useState<EnvironmentId | null>(
    otherEnvironments[0]?.environmentId ?? null,
  );
  const effectiveRemoteEnvId =
    remoteEnvId && otherEnvironments.some((e) => e.environmentId === remoteEnvId)
      ? remoteEnvId
      : (otherEnvironments[0]?.environmentId ?? null);
  const remoteProjects = effectiveRemoteEnvId
    ? allProjects.filter((p) => p.environmentId === effectiveRemoteEnvId && !p.isScratch)
    : [];
  const remoteProviders = effectiveRemoteEnvId
    ? (providersByEnv.get(effectiveRemoteEnvId) ?? []).filter((p) => p.enabled)
    : [];
  const [remoteProjectId, setRemoteProjectId] = useState("");
  const [remoteProviderId, setRemoteProviderId] = useState("");
  const [remoteModel, setRemoteModel] = useState("");
  const [remoteHandle, setRemoteHandle] = useState("");
  const [remoteLabel, setRemoteLabel] = useState("");
  const [remoteRole, setRemoteRole] = useState("");
  const [remoteMode, setRemoteMode] = useState<GroupParticipantRuntimeMode>("approval-required");
  const [pullingRemote, setPullingRemote] = useState(false);

  const effectiveBaseUrl =
    baseUrlOverride.trim() || pullInvite?.result.recommendedBaseUrl || defaultBaseUrl;

  const updateBaseUrl = (next: string) => {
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

  const handleAddHostAgent = async () => {
    if (addingHost) return;
    const cleanedHandle = normalizeGroupHandleInput(hostHandle);
    if (!cleanedHandle || !effectiveHostModel) {
      toastManager.add({
        type: "error",
        title: gt`Enter a valid agent handle and model.`,
      });
      return;
    }
    setAddingHost(true);
    const res = await addParticipant({
      environmentId,
      input: {
        groupId: group.groupId,
        participant: {
          handle: cleanedHandle,
          label: hostLabel.trim() || cleanedHandle,
          driverKind: (effectiveHostProvider?.driver ?? "codex") as ProviderDriverKind,
          providerInstanceId: (effectiveHostProviderId || "codex") as ProviderInstanceId,
          model: effectiveHostModel,
          runtimeMode: hostMode,
          rolePrompt: hostRole,
        },
      },
    });
    setAddingHost(false);
    if (res._tag === "Success") {
      onGroupUpdated(res.value);
      setHostHandle("");
      setHostLabel("");
      setHostRole("");
      toastManager.add({ type: "success", title: gt`Agent added to group.` });
      onOpenChange(false);
    } else {
      toastManager.add({ type: "error", title: gt`Could not add agent.` });
    }
  };

  const handleCreatePullInvite = async () => {
    if (creatingPullInvite) return;
    const trimmedName = teammateName.trim();
    const cleanedPersonHandle = normalizeGroupHandleInput(trimmedName);
    const cleanedAgentHandle =
      normalizeGroupHandleInput(teammateAgentHandle) ||
      (cleanedPersonHandle ? `${cleanedPersonHandle}-local` : "teammate-local");
    setCreatingPullInvite(true);
    const res = await createInvite({
      environmentId,
      input: {
        groupId: group.groupId,
        ...(trimmedName ? { presetLabel: trimmedName } : {}),
        ...(cleanedPersonHandle ? { presetHandle: cleanedPersonHandle } : {}),
        allowAgentBridge: true,
        maxUses: 1,
      },
    });
    setCreatingPullInvite(false);
    if (res._tag === "Success") {
      onGroupUpdated(res.value.group);
      setPullInvite({
        result: res.value,
        agentHandle: cleanedAgentHandle,
        rolePrompt: teammateRole.trim(),
      });
      toastManager.add({ type: "success", title: gt`Agent invite link created` });
    } else {
      toastManager.add({ type: "error", title: gt`Could not create invite link` });
    }
  };

  const handlePullConnectedMachine = async () => {
    if (!effectiveRemoteEnvId || pullingRemote) return;
    const remoteEnv = otherEnvironments.find((e) => e.environmentId === effectiveRemoteEnvId);
    const project = remoteProjects.find((p) => p.id === remoteProjectId) ?? remoteProjects[0];
    const provider =
      remoteProviders.find((p) => p.instanceId === remoteProviderId) ?? remoteProviders[0];
    const effectiveModel = remoteModel.trim() || provider?.models[0]?.slug || "";
    const cleanedHandle =
      normalizeGroupHandleInput(remoteHandle) ||
      normalizeGroupHandleInput(`${remoteEnv?.label ?? "remote"}-agent`) ||
      "remote-agent";

    if (!project || !provider || !effectiveModel) {
      toastManager.add({
        type: "error",
        title: gt`Select a remote project, provider, and model.`,
      });
      return;
    }

    setPullingRemote(true);
    const inviteRes = await createInvite({
      environmentId,
      input: {
        groupId: group.groupId,
        presetLabel: remoteEnv?.label ?? cleanedHandle,
        allowAgentBridge: true,
        maxUses: 1,
      },
    });
    if (inviteRes._tag !== "Success") {
      setPullingRemote(false);
      toastManager.add({ type: "error", title: gt`Could not authorize remote agent bridge.` });
      return;
    }
    onGroupUpdated(inviteRes.value.group);
    const targetBaseUrl =
      baseUrlOverride.trim() || inviteRes.value.recommendedBaseUrl || defaultBaseUrl;

    const attachRes = await attachBridge({
      environmentId: effectiveRemoteEnvId,
      input: {
        hostBaseUrl: targetBaseUrl,
        inviteId: inviteRes.value.invite.inviteId,
        inviteToken: inviteRes.value.inviteToken,
        groupId: group.groupId,
        groupTitle: group.title,
        handle: cleanedHandle,
        label: remoteLabel.trim() || gt`${{ name: remoteEnv?.label ?? gt`Remote` }} Agent`,
        projectId: project.id as ProjectId,
        cwd: project.workspaceRoot,
        driverKind: provider.driver as ProviderDriverKind,
        providerInstanceId: provider.instanceId as ProviderInstanceId,
        model: effectiveModel,
        runtimeMode: remoteMode,
        rolePrompt: remoteRole,
      },
    });
    setPullingRemote(false);
    if (attachRes._tag === "Success") {
      toastManager.add({
        type: "success",
        title: gt`Remote agent pulled into group`,
        description: `@${attachRes.value.handle}`,
      });
      setRemoteHandle("");
      setRemoteLabel("");
      setRemoteRole("");
      onOpenChange(false);
    } else {
      const revokedRes = await revokeInvite({
        environmentId,
        input: {
          groupId: group.groupId,
          inviteId: inviteRes.value.invite.inviteId,
        },
      });
      if (revokedRes._tag === "Success") {
        onGroupUpdated(revokedRes.value);
      }
      toastManager.add({
        type: "error",
        title: gt`Could not connect remote machine to host URL`,
        description: targetBaseUrl,
      });
    }
  };

  const pullInviteUrl = pullInvite
    ? buildGroupInviteUrl(
        effectiveBaseUrl,
        pullInvite.result.invite.inviteId,
        pullInvite.result.inviteToken,
        {
          action: "share-agent",
          agentHandle: pullInvite.agentHandle,
          rolePrompt: pullInvite.rolePrompt,
        },
      )
    : null;

  const pullCliCmd =
    pullInvite && pullInviteUrl
      ? buildBridgeCliCommand({
          inviteUrl: pullInviteUrl,
          handle: pullInvite.agentHandle,
        })
      : null;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogPopup className="max-w-xl">
        <DialogHeader>
          <DialogTitle>
            <span className="flex items-center gap-2">
              <BotIcon className="size-4" />
              <T>Add or pull an agent into this group</T>
            </span>
          </DialogTitle>
          <DialogDescription>
            <T>
              Add an agent from this host, invite a teammate to attach their local agent, or pull an
              agent directly from another connected machine.
            </T>
          </DialogDescription>
        </DialogHeader>

        <DialogPanel>
          <div className="space-y-4">
            <div className="grid grid-cols-3 gap-1.5 rounded-xl border border-border bg-muted/20 p-1 text-xs">
              <button
                type="button"
                onClick={() => setActiveTab("host")}
                className={`flex items-center justify-center gap-1.5 rounded-lg px-2 py-1.5 font-medium transition-colors ${
                  activeTab === "host"
                    ? "bg-background text-foreground shadow-xs"
                    : "text-muted-foreground hover:text-foreground"
                }`}
              >
                <BotIcon className="size-3.5" />
                <T>This host</T>
              </button>
              <button
                type="button"
                onClick={() => setActiveTab("teammate")}
                className={`flex items-center justify-center gap-1.5 rounded-lg px-2 py-1.5 font-medium transition-colors ${
                  activeTab === "teammate"
                    ? "bg-background text-foreground shadow-xs"
                    : "text-muted-foreground hover:text-foreground"
                }`}
              >
                <UserPlusIcon className="size-3.5" />
                <T>Teammate&apos;s agent</T>
              </button>
              <button
                type="button"
                onClick={() => setActiveTab("connected")}
                className={`flex items-center justify-center gap-1.5 rounded-lg px-2 py-1.5 font-medium transition-colors ${
                  activeTab === "connected"
                    ? "bg-background text-foreground shadow-xs"
                    : "text-muted-foreground hover:text-foreground"
                }`}
              >
                <ServerIcon className="size-3.5" />
                <T>Other machine</T>
                {otherEnvironments.length > 0 ? (
                  <Badge size="sm" variant="secondary">
                    {otherEnvironments.length}
                  </Badge>
                ) : null}
              </button>
            </div>

            {activeTab === "host" ? (
              <div className="space-y-3">
                <div className="grid gap-2 sm:grid-cols-2">
                  <Input
                    value={hostHandle}
                    placeholder={gt`Handle (e.g. reviewer)`}
                    onChange={(event) => setHostHandle(event.currentTarget.value)}
                  />
                  <Input
                    value={hostLabel}
                    placeholder={gt`Display name`}
                    onChange={(event) => setHostLabel(event.currentTarget.value)}
                  />
                </div>
                <div className="grid gap-2 sm:grid-cols-2">
                  <select
                    aria-label={gt`Agent provider`}
                    className="h-9 rounded-md border border-border bg-background px-2 text-xs"
                    value={effectiveHostProviderId}
                    onChange={(event) => {
                      const instId = event.currentTarget.value;
                      const matched = hostProviders.find((p) => p.instanceId === instId);
                      setHostProviderId(instId);
                      if (matched?.models[0]?.slug) setHostModel(matched.models[0].slug);
                    }}
                  >
                    {hostProviders.map((provider) => (
                      <option key={provider.instanceId} value={provider.instanceId}>
                        {provider.displayName ?? provider.driver} ({provider.instanceId})
                      </option>
                    ))}
                  </select>
                  <Input
                    value={hostModel || effectiveHostModel}
                    placeholder={gt`Model slug`}
                    onChange={(event) => setHostModel(event.currentTarget.value)}
                  />
                </div>
                <select
                  aria-label={gt`Agent approval policy`}
                  className="h-9 w-full rounded-md border border-border bg-background px-2 text-xs"
                  value={hostMode}
                  onChange={(event) =>
                    setHostMode(event.currentTarget.value as GroupParticipantRuntimeMode)
                  }
                >
                  <option value="approval-required">
                    {gt`Approval required (confirm actions on host)`}
                  </option>
                  <option value="full-access">{gt`Full access (auto-run tasks)`}</option>
                </select>
                <Textarea
                  rows={2}
                  value={hostRole}
                  placeholder={gt`Role instructions (optional)...`}
                  onChange={(event) => setHostRole(event.currentTarget.value)}
                />
                <Button disabled={addingHost} onClick={() => void handleAddHostAgent()}>
                  {addingHost ? <Spinner size="sm" /> : <BotIcon className="size-3.5" />}
                  <T>Add host agent</T>
                </Button>
              </div>
            ) : null}

            {activeTab === "teammate" ? (
              <div className="space-y-3">
                <p className="text-xs text-muted-foreground">
                  <T>
                    Generate a single-use agent invite link. When your teammate opens it in Korus
                    (or scans the QR code), it automatically prompts them to pick a local project
                    and attach their agent, with no public IP required on their side.
                  </T>
                </p>
                <div className="space-y-1.5">
                  <label className="text-xs font-medium text-foreground">
                    <T>Reachable host address</T>
                  </label>
                  {shareableEndpoints.length > 0 ? (
                    <div className="flex flex-wrap gap-1.5">
                      {shareableEndpoints.map((ep) => {
                        const origin = ep.httpBaseUrl.replace(/\/+$/u, "");
                        return (
                          <button
                            key={ep.id}
                            type="button"
                            onClick={() => updateBaseUrl(origin)}
                            className={`rounded-md border px-2 py-0.5 text-2xs transition-colors ${
                              effectiveBaseUrl === origin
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
                    placeholder="https://your-vps.example.com"
                    onChange={(event) => updateBaseUrl(event.currentTarget.value)}
                  />
                </div>
                <div className="grid gap-2 sm:grid-cols-2">
                  <Input
                    value={teammateName}
                    placeholder={gt`Teammate's name (e.g. Alice)`}
                    onChange={(event) => setTeammateName(event.currentTarget.value)}
                  />
                  <Input
                    value={teammateAgentHandle}
                    placeholder={gt`Suggested @handle (e.g. alice-backend)`}
                    onChange={(event) => setTeammateAgentHandle(event.currentTarget.value)}
                  />
                </div>
                <Textarea
                  rows={2}
                  value={teammateRole}
                  placeholder={gt`Expected role for their agent (optional, e.g. Debug backend API)...`}
                  onChange={(event) => setTeammateRole(event.currentTarget.value)}
                />
                <Button disabled={creatingPullInvite} onClick={() => void handleCreatePullInvite()}>
                  {creatingPullInvite ? <Spinner size="sm" /> : <LinkIcon className="size-3.5" />}
                  <T>Create agent pull link</T>
                </Button>

                {pullInvite && pullInviteUrl ? (
                  <div className="space-y-3 rounded-xl border border-primary/30 bg-primary/5 p-3.5">
                    <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
                      <div className="w-fit shrink-0 self-center rounded-lg bg-white p-2">
                        <QRCodeSvg
                          value={pullInviteUrl}
                          size={112}
                          level="M"
                          marginSize={1}
                          title={gt`Teammate agent invite QR code`}
                        />
                      </div>
                      <div className="min-w-0 flex-1 space-y-2">
                        <p className="text-xs font-medium text-foreground">
                          <T>1. Send to teammate (opens 1-click Share Agent in Korus App)</T>
                        </p>
                        <div className="flex items-center gap-1.5 rounded-lg border border-border bg-background px-2 py-1">
                          <code className="min-w-0 flex-1 truncate font-mono text-2xs text-muted-foreground">
                            {pullInviteUrl}
                          </code>
                          <Button
                            size="xs"
                            variant="ghost"
                            onClick={() => copyToClipboard(pullInviteUrl, { kind: "url" })}
                          >
                            {copiedKey === "url" ? (
                              <CheckIcon className="size-3.5" />
                            ) : (
                              <CopyIcon className="size-3.5" />
                            )}
                            <T>Copy</T>
                          </Button>
                        </div>
                        {pullCliCmd ? (
                          <>
                            <p className="pt-1 text-xs font-medium text-foreground">
                              <T>2. Or run on a headless machine via CLI</T>
                            </p>
                            <div className="flex items-center gap-1.5 rounded-lg border border-border bg-background px-2 py-1">
                              <TerminalIcon className="size-3.5 shrink-0 text-muted-foreground" />
                              <code className="min-w-0 flex-1 truncate font-mono text-2xs text-muted-foreground">
                                {pullCliCmd}
                              </code>
                              <Button
                                size="xs"
                                variant="ghost"
                                onClick={() => copyToClipboard(pullCliCmd, { kind: "cli" })}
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
              </div>
            ) : null}

            {activeTab === "connected" ? (
              otherEnvironments.length === 0 ? (
                <div className="space-y-2 rounded-xl border border-border bg-muted/20 p-4 text-xs text-muted-foreground">
                  <p className="font-medium text-foreground">
                    <T>No other connected machines found</T>
                  </p>
                  <p>
                    <T>
                      Connect another host (such as your Aliyun VPS or a second Mac) in Settings to
                      pull its agents directly into this group in one click, or switch to the
                      Teammate&apos;s agent tab to send an invite link.
                    </T>
                  </p>
                </div>
              ) : (
                <div className="space-y-3">
                  <p className="text-xs text-muted-foreground">
                    <T>
                      Pull an agent directly from another machine connected to this app. It connects
                      back to this host over your reachable address and routes approvals to you.
                    </T>
                  </p>
                  <div className="space-y-1">
                    <label className="text-xs font-medium text-foreground">
                      <T>Source machine</T>
                    </label>
                    <select
                      aria-label={gt`Source machine`}
                      className="h-9 w-full rounded-md border border-border bg-background px-2 text-xs"
                      value={effectiveRemoteEnvId ?? ""}
                      onChange={(event) => {
                        setRemoteEnvId(event.currentTarget.value as EnvironmentId);
                        setRemoteProjectId("");
                        setRemoteProviderId("");
                        setRemoteModel("");
                      }}
                    >
                      {otherEnvironments.map((env) => (
                        <option key={env.environmentId} value={env.environmentId}>
                          {env.label}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div className="space-y-1">
                    <label className="text-xs font-medium text-foreground">
                      <T>Project on source machine</T>
                    </label>
                    <select
                      aria-label={gt`Project on source machine`}
                      className="h-9 w-full rounded-md border border-border bg-background px-2 text-xs"
                      value={remoteProjectId || remoteProjects[0]?.id || ""}
                      onChange={(event) => setRemoteProjectId(event.currentTarget.value)}
                    >
                      {remoteProjects.map((project) => (
                        <option key={project.id} value={project.id}>
                          {project.title} ({project.workspaceRoot})
                        </option>
                      ))}
                    </select>
                  </div>
                  <div className="grid gap-2 sm:grid-cols-2">
                    <select
                      aria-label={gt`Remote agent provider`}
                      className="h-9 rounded-md border border-border bg-background px-2 text-xs"
                      value={remoteProviderId || remoteProviders[0]?.instanceId || ""}
                      onChange={(event) => {
                        const nextId = event.currentTarget.value;
                        const matched = remoteProviders.find((p) => p.instanceId === nextId);
                        setRemoteProviderId(nextId);
                        if (matched?.models[0]?.slug) setRemoteModel(matched.models[0].slug);
                      }}
                    >
                      {remoteProviders.map((provider) => (
                        <option key={provider.instanceId} value={provider.instanceId}>
                          {provider.displayName ?? provider.driver} ({provider.instanceId})
                        </option>
                      ))}
                    </select>
                    <Input
                      value={remoteModel || remoteProviders[0]?.models[0]?.slug || ""}
                      placeholder={gt`Model slug`}
                      onChange={(event) => setRemoteModel(event.currentTarget.value)}
                    />
                  </div>
                  <div className="grid gap-2 sm:grid-cols-2">
                    <Input
                      value={remoteHandle}
                      placeholder={gt`Handle (e.g. vps-coder)`}
                      onChange={(event) => setRemoteHandle(event.currentTarget.value)}
                    />
                    <Input
                      value={remoteLabel}
                      placeholder={gt`Display name (optional)`}
                      onChange={(event) => setRemoteLabel(event.currentTarget.value)}
                    />
                  </div>
                  <div className="space-y-1">
                    <label className="text-xs font-medium text-foreground">
                      <T>This host&apos;s reachable address (for reverse bridge callback)</T>
                    </label>
                    <Input
                      value={effectiveBaseUrl}
                      placeholder="https://your-vps.example.com"
                      onChange={(event) => updateBaseUrl(event.currentTarget.value)}
                    />
                  </div>
                  <select
                    aria-label={gt`Remote approval policy`}
                    className="h-9 w-full rounded-md border border-border bg-background px-2 text-xs"
                    value={remoteMode}
                    onChange={(event) =>
                      setRemoteMode(event.currentTarget.value as GroupParticipantRuntimeMode)
                    }
                  >
                    <option value="approval-required">
                      {gt`Approval required (approve actions in this group)`}
                    </option>
                    <option value="full-access">{gt`Full access (auto-run tasks)`}</option>
                  </select>
                  <Textarea
                    rows={2}
                    value={remoteRole}
                    placeholder={gt`Role instructions (optional)...`}
                    onChange={(event) => setRemoteRole(event.currentTarget.value)}
                  />
                  <Button
                    disabled={pullingRemote || remoteProjects.length === 0}
                    onClick={() => void handlePullConnectedMachine()}
                  >
                    {pullingRemote ? <Spinner size="sm" /> : <LaptopIcon className="size-3.5" />}
                    <T>Pull agent into group</T>
                  </Button>
                </div>
              )
            ) : null}
          </div>
        </DialogPanel>

        <DialogFooter variant="bare">
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            <T>Done</T>
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
