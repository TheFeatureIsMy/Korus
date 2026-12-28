import type { JoinedGroupRoom } from "@t3tools/client-runtime/groups/joined-rooms";
import type {
  EnvironmentId,
  GroupParticipantRuntimeMode,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
} from "@t3tools/contracts";
import { normalizeGroupHandleInput } from "@t3tools/shared/groupInviteUrl";
import { T, useGT, Var } from "gt-react";
import { LaptopIcon, PauseIcon, PlayIcon, PlusIcon, Trash2Icon } from "lucide-react";
import { useState } from "react";

import { useProjects } from "~/state/entities";
import {
  useEnvironmentProviders,
  useEnvironments,
  usePrimaryEnvironmentId,
} from "~/state/environments";
import { useEnvironmentQuery } from "~/state/query";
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
import { Input } from "../ui/input";
import { Spinner } from "../ui/spinner";
import { Textarea } from "../ui/textarea";
import { toastManager } from "../ui/toast";

export function ShareLocalAgentDialog({
  open,
  onOpenChange,
  room,
  suggestedHandle,
  suggestedRolePrompt,
}: {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly room: JoinedGroupRoom;
  readonly suggestedHandle?: string;
  readonly suggestedRolePrompt?: string;
}) {
  const { environments } = useEnvironments();
  const primaryEnvId = usePrimaryEnvironmentId();
  const [selectedEnvId, setSelectedEnvId] = useState<EnvironmentId | null>(null);

  const activeEnvId =
    selectedEnvId && environments.some((e) => e.environmentId === selectedEnvId)
      ? selectedEnvId
      : (primaryEnvId ?? environments[0]?.environmentId ?? null);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogPopup className="max-w-lg">
        <DialogHeader>
          <DialogTitle>
            <span className="flex items-center gap-2">
              <LaptopIcon className="size-4" />
              <T>Share your local agent to this group</T>
            </span>
          </DialogTitle>
          <DialogDescription>
            <T>
              Connect an agent running on your machine so teammates can @mention it. Code runs
              exclusively on your device and approvals are sent only to you.
            </T>
          </DialogDescription>
        </DialogHeader>

        <DialogPanel>
          {activeEnvId === null ? (
            <div className="space-y-2 py-2 text-xs text-muted-foreground">
              <p className="font-medium text-foreground">
                <T>No local Korus environment connected</T>
              </p>
              <p>
                <T>
                  Connect your local Korus server in Settings to attach an agent in one click, or
                  run the CLI bridge command from your terminal using the invite link.
                </T>
              </p>
            </div>
          ) : (
            <ShareLocalAgentForm
              key={activeEnvId}
              environmentId={activeEnvId}
              environments={environments}
              onSelectEnv={setSelectedEnvId}
              room={room}
              {...(suggestedHandle !== undefined ? { suggestedHandle } : {})}
              {...(suggestedRolePrompt !== undefined ? { suggestedRolePrompt } : {})}
            />
          )}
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

function ShareLocalAgentForm({
  environmentId,
  environments,
  onSelectEnv,
  room,
  suggestedHandle,
  suggestedRolePrompt,
}: {
  readonly environmentId: EnvironmentId;
  readonly environments: ReadonlyArray<{
    readonly environmentId: EnvironmentId;
    readonly label: string;
  }>;
  readonly onSelectEnv: (id: EnvironmentId) => void;
  readonly room: JoinedGroupRoom;
  readonly suggestedHandle?: string;
  readonly suggestedRolePrompt?: string;
}) {
  const gt = useGT();
  const allProjects = useProjects();
  const providersByEnv = useEnvironmentProviders();
  const envProjects = allProjects.filter((p) => p.environmentId === environmentId && !p.isScratch);
  const envProviders = (providersByEnv.get(environmentId) ?? []).filter((p) => p.enabled);

  const bridgesQuery = useEnvironmentQuery(
    serverEnvironment.groupBridges({ environmentId, input: {} }),
  );
  const attachBridge = useAtomCommand(serverEnvironment.groupBridgesAttach);
  const pauseBridge = useAtomCommand(serverEnvironment.groupBridgesPause);
  const resumeBridge = useAtomCommand(serverEnvironment.groupBridgesResume);
  const detachBridge = useAtomCommand(serverEnvironment.groupBridgesDetach);

  const roomBridges = (bridgesQuery.data?.bridges ?? []).filter(
    (b) => b.groupId === room.groupId && b.hostBaseUrl === room.hostBaseUrl,
  );

  const defaultProvider = envProviders[0];
  const [projectId, setProjectId] = useState(envProjects[0]?.id ?? "");
  const [providerInstanceId, setProviderInstanceId] = useState(defaultProvider?.instanceId ?? "");
  const [model, setModel] = useState(defaultProvider?.models[0]?.slug ?? "");
  const effectiveProvider =
    envProviders.find((p) => p.instanceId === providerInstanceId) ?? defaultProvider;
  const effectiveProviderId = effectiveProvider?.instanceId ?? providerInstanceId;
  const effectiveModel = model.trim() || effectiveProvider?.models[0]?.slug || "";
  const [handle, setHandle] = useState(suggestedHandle?.trim() || `${room.myHandle}-local`);
  const [label, setLabel] = useState(`${room.myLabel} Local`);
  const [runtimeMode, setRuntimeMode] = useState<GroupParticipantRuntimeMode>("approval-required");
  const [rolePrompt, setRolePrompt] = useState(suggestedRolePrompt ?? "");
  const [submitting, setSubmitting] = useState(false);
  const [busyBridgeId, setBusyBridgeId] = useState<string | null>(null);

  const handleAttach = async () => {
    const project = envProjects.find((p) => p.id === projectId) ?? envProjects[0];
    const cleanedHandle = normalizeGroupHandleInput(handle);
    if (!project || !cleanedHandle || !effectiveModel) {
      toastManager.add({
        type: "error",
        title: gt`Select a project and enter a valid handle and model.`,
      });
      return;
    }
    setSubmitting(true);
    const res = await attachBridge({
      environmentId,
      input: {
        hostBaseUrl: room.hostBaseUrl,
        memberToken: room.memberToken,
        groupId: room.groupId,
        groupTitle: room.title,
        handle: cleanedHandle,
        label: label.trim() || cleanedHandle,
        projectId: project.id as ProjectId,
        cwd: project.workspaceRoot,
        driverKind: (effectiveProvider?.driver ?? "claudeAgent") as ProviderDriverKind,
        providerInstanceId: (effectiveProviderId || "claudeAgent") as ProviderInstanceId,
        model: effectiveModel,
        runtimeMode,
        rolePrompt,
      },
    });
    setSubmitting(false);
    if (res._tag === "Success") {
      toastManager.add({
        type: "success",
        title: gt`Local agent attached to group`,
        description: `@${res.value.handle}`,
      });
    } else {
      toastManager.add({
        type: "error",
        title: gt`Could not share local agent`,
      });
    }
  };

  const handleTogglePause = async (bridgeId: string, paused: boolean) => {
    setBusyBridgeId(bridgeId);
    const res = paused
      ? await resumeBridge({ environmentId, input: { bridgeId } })
      : await pauseBridge({ environmentId, input: { bridgeId } });
    setBusyBridgeId(null);
    if (res._tag !== "Success") {
      toastManager.add({ type: "error", title: gt`Could not update bridge state` });
    }
  };

  const handleDetach = async (bridgeId: string) => {
    setBusyBridgeId(bridgeId);
    const res = await detachBridge({ environmentId, input: { bridgeId } });
    setBusyBridgeId(null);
    if (res._tag === "Success") {
      toastManager.add({ type: "success", title: gt`Local agent detached` });
    } else {
      toastManager.add({ type: "error", title: gt`Could not detach local agent` });
    }
  };

  return (
    <div className="space-y-4">
      {environments.length > 1 ? (
        <div className="space-y-1">
          <label className="text-xs font-medium text-foreground">
            <T>Local environment</T>
          </label>
          <select
            aria-label={gt`Local environment`}
            value={environmentId}
            onChange={(event) => onSelectEnv(event.currentTarget.value as EnvironmentId)}
            className="h-9 w-full rounded-md border border-border bg-background px-2 text-xs text-foreground"
          >
            {environments.map((env) => (
              <option key={env.environmentId} value={env.environmentId}>
                {env.label}
              </option>
            ))}
          </select>
        </div>
      ) : null}

      <div className="space-y-3 rounded-xl border border-border bg-muted/20 p-3.5">
        <div className="space-y-1">
          <label className="text-xs font-medium text-foreground">
            <T>Local project workspace</T>
          </label>
          <select
            aria-label={gt`Local project workspace`}
            value={projectId || envProjects[0]?.id || ""}
            onChange={(event) => setProjectId(event.currentTarget.value)}
            className="h-9 w-full rounded-md border border-border bg-background px-2 text-xs text-foreground"
          >
            {envProjects.map((project) => (
              <option key={project.id} value={project.id}>
                {project.title} ({project.workspaceRoot})
              </option>
            ))}
          </select>
        </div>

        <div className="grid gap-2 sm:grid-cols-2">
          <Input
            value={handle}
            placeholder={gt`Handle (e.g. alice-local)`}
            onChange={(event) => setHandle(event.currentTarget.value)}
          />
          <Input
            value={label}
            placeholder={gt`Display name`}
            onChange={(event) => setLabel(event.currentTarget.value)}
          />
        </div>

        <div className="grid gap-2 sm:grid-cols-2">
          <select
            aria-label={gt`Agent provider`}
            value={effectiveProviderId}
            onChange={(event) => {
              const nextId = event.currentTarget.value;
              const matched = envProviders.find((p) => p.instanceId === nextId);
              setProviderInstanceId(nextId);
              if (matched?.models[0]?.slug) setModel(matched.models[0].slug);
            }}
            className="h-9 rounded-md border border-border bg-background px-2 text-xs text-foreground"
          >
            {envProviders.map((provider) => (
              <option key={provider.instanceId} value={provider.instanceId}>
                {provider.displayName ?? provider.driver} ({provider.instanceId})
              </option>
            ))}
          </select>
          <Input
            value={model || effectiveModel}
            placeholder={gt`Model slug`}
            onChange={(event) => setModel(event.currentTarget.value)}
          />
        </div>

        <select
          aria-label={gt`Approval policy`}
          value={runtimeMode}
          onChange={(event) =>
            setRuntimeMode(event.currentTarget.value as GroupParticipantRuntimeMode)
          }
          className="h-9 w-full rounded-md border border-border bg-background px-2 text-xs text-foreground"
        >
          <option value="approval-required">
            {gt`Approval required (only you can approve actions)`}
          </option>
          <option value="full-access">{gt`Full access (auto-run tasks locally)`}</option>
        </select>

        <Textarea
          rows={2}
          value={rolePrompt}
          placeholder={gt`Role instructions (optional)...`}
          onChange={(event) => setRolePrompt(event.currentTarget.value)}
        />

        <Button
          size="sm"
          disabled={submitting || envProjects.length === 0}
          onClick={() => void handleAttach()}
        >
          {submitting ? <Spinner size="sm" /> : <PlusIcon className="size-3.5" />}
          <T>Share agent to group</T>
        </Button>
      </div>

      {roomBridges.length > 0 ? (
        <div className="space-y-2">
          <h3 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
            <T>
              Your shared agents in this group (<Var>{roomBridges.length}</Var>)
            </T>
          </h3>
          <div className="divide-y divide-border/60 rounded-xl border border-border">
            {roomBridges.map((bridge) => (
              <div
                key={bridge.bridgeId}
                className="flex items-center justify-between gap-2 px-3 py-2 text-xs"
              >
                <div className="min-w-0">
                  <div className="flex items-center gap-1.5">
                    <span
                      className={`size-2 shrink-0 rounded-full ${
                        bridge.status === "online"
                          ? "bg-success"
                          : bridge.status === "paused"
                            ? "bg-muted-foreground/40"
                            : "bg-warning"
                      }`}
                    />
                    <span className="truncate font-medium text-foreground">@{bridge.handle}</span>
                    <Badge size="sm" variant="outline">
                      {bridge.status}
                    </Badge>
                  </div>
                  <p className="truncate text-2xs text-muted-foreground">
                    {bridge.model} · {bridge.cwd}
                  </p>
                </div>
                <div className="flex items-center gap-1">
                  <Button
                    size="xs"
                    variant="outline"
                    disabled={busyBridgeId === bridge.bridgeId}
                    onClick={() => void handleTogglePause(bridge.bridgeId, bridge.paused)}
                  >
                    {bridge.paused ? (
                      <PlayIcon className="size-3" />
                    ) : (
                      <PauseIcon className="size-3" />
                    )}
                    {bridge.paused ? gt`Resume` : gt`Pause`}
                  </Button>
                  <Button
                    size="xs"
                    variant="destructive-outline"
                    disabled={busyBridgeId === bridge.bridgeId}
                    onClick={() => void handleDetach(bridge.bridgeId)}
                  >
                    <Trash2Icon className="size-3" />
                  </Button>
                </div>
              </div>
            ))}
          </div>
        </div>
      ) : null}
    </div>
  );
}
