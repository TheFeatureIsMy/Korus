import { RegistryContext } from "@effect/atom-react";
import { AsyncResult } from "effect/reactivity";
import {
  type EnvironmentId,
  type GroupId,
  type GroupMessage,
  type GroupParticipantDraft,
  type GroupThread,
  type GroupThreadSubscribeEvent,
  type ProjectId,
  type ProviderDriverKind,
  type ProviderInstanceId,
} from "@t3tools/contracts";
import { msg, T, useGT, useMessages, Var } from "gt-react";
import {
  PanelLeftIcon,
  PlusIcon,
  RefreshCwIcon,
  SendIcon,
  Trash2Icon,
  UsersIcon,
} from "lucide-react";
import { useContext, useEffect, useRef, useState } from "react";

import { requestConfirmDialog } from "~/confirmDialog";
import { isElectron } from "~/env";
import {
  useEnvironmentProviders,
  useEnvironments,
  usePrimaryEnvironmentId,
} from "../../state/environments";
import { useProjects } from "../../state/entities";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { AnimatedContent } from "../reactbits/AnimatedContent";
import { ClickSpark } from "../reactbits/ClickSpark";
import { Input } from "../ui/input";
import { SidebarInset } from "../ui/sidebar";
import { Textarea } from "../ui/textarea";
import { toastManager } from "../ui/toast";
import {
  WorkspaceBreadcrumb,
  WorkspaceBreadcrumbItem,
  WorkspaceBreadcrumbText,
} from "../WorkspaceBreadcrumb";
import { WorkspacePageHeader } from "../WorkspacePageHeader";

const MAX_GROUP_MESSAGES_UI = 200;

function retainUnknownMessages(
  appended: ReadonlyMap<GroupId, ReadonlyArray<GroupMessage>>,
  groupId: GroupId,
  knownMessages: ReadonlyArray<GroupMessage>,
): ReadonlyMap<GroupId, ReadonlyArray<GroupMessage>> {
  const extra = appended.get(groupId);
  if (!extra || extra.length === 0) return appended;
  const seen = new Set(knownMessages.map((message) => message.id));
  const kept = extra.filter((message) => !seen.has(message.id));
  if (kept.length === extra.length) return appended;
  const next = new Map(appended);
  if (kept.length === 0) next.delete(groupId);
  else next.set(groupId, kept);
  return next;
}

function mergeGroupThreads(
  baseGroups: ReadonlyArray<GroupThread>,
  overlayGroups: ReadonlyMap<GroupId, GroupThread>,
  appendedMessages: ReadonlyMap<GroupId, ReadonlyArray<GroupMessage>>,
  deletedGroupIds: ReadonlySet<GroupId>,
): Array<GroupThread> {
  const byId = new Map<GroupId, GroupThread>();
  for (const group of baseGroups) {
    if (!deletedGroupIds.has(group.groupId)) {
      byId.set(group.groupId, group);
    }
  }
  for (const [groupId, group] of overlayGroups) {
    if (!deletedGroupIds.has(groupId)) {
      byId.set(groupId, group);
    }
  }
  const merged: Array<GroupThread> = [];
  for (const group of byId.values()) {
    const extra = appendedMessages.get(group.groupId);
    if (!extra || extra.length === 0) {
      merged.push(group);
      continue;
    }
    const seenIds = new Set(group.messages.map((m) => m.id));
    const newOnes = extra.filter((m) => !seenIds.has(m.id));
    if (newOnes.length === 0) {
      merged.push(group);
      continue;
    }
    const lastNew = newOnes[newOnes.length - 1]!;
    merged.push({
      ...group,
      messages: [...group.messages, ...newOnes].slice(-MAX_GROUP_MESSAGES_UI),
      updatedAt:
        Date.parse(lastNew.createdAt) > Date.parse(group.updatedAt)
          ? lastNew.createdAt
          : group.updatedAt,
    });
  }
  return merged.toSorted((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt));
}

interface ParticipantFormRow {
  id: string;
  handle: string;
  label: string;
  providerInstanceId: string;
  driverKind: string;
  model: string;
  rolePrompt: string;
}

const DEFAULT_ARCHITECT_ROLE = msg(
  "Analyze design & architecture tradeoffs before implementation.",
);
const DEFAULT_CODER_ROLE = msg("Implement focused code changes and verify tests.");
const DEFAULT_ARCHITECT_LABEL = msg("Architect");
const DEFAULT_CODER_LABEL = msg("Coder");
const DEFAULT_PARTICIPANT_LABEL = msg("Agent");

export function GroupChatPanel() {
  const gt = useGT();
  const { environments } = useEnvironments();
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const [selectedEnvId, setSelectedEnvId] = useState<EnvironmentId | null>(null);

  const activeEnvId =
    selectedEnvId && environments.some((env) => env.environmentId === selectedEnvId)
      ? selectedEnvId
      : (primaryEnvironmentId ?? environments[0]?.environmentId ?? null);

  return (
    <SidebarInset className="h-dvh min-h-0 overflow-hidden overscroll-y-none">
      <div className="flex min-h-0 min-w-0 flex-1 flex-col bg-background">
        <WorkspacePageHeader electron={isElectron} className="border-b">
          <WorkspaceBreadcrumb ariaLabel={gt`Groups breadcrumb`} className="flex-1">
            <WorkspaceBreadcrumbItem current>
              <WorkspaceBreadcrumbText>
                <span className="inline-flex items-center gap-1.5">
                  <UsersIcon className="size-4" />
                  <T>Agent Groups</T>
                </span>
              </WorkspaceBreadcrumbText>
            </WorkspaceBreadcrumbItem>
          </WorkspaceBreadcrumb>
          {environments.length > 1 && activeEnvId ? (
            <select
              aria-label={gt`Environment`}
              className="h-8 rounded-md border border-border bg-background px-2 text-xs text-foreground"
              value={activeEnvId}
              onChange={(event) => setSelectedEnvId(event.currentTarget.value as EnvironmentId)}
            >
              {environments.map((env) => (
                <option key={env.environmentId} value={env.environmentId}>
                  {env.label}
                </option>
              ))}
            </select>
          ) : null}
        </WorkspacePageHeader>

        {activeEnvId === null ? (
          <div className="flex flex-1 items-center justify-center p-6 text-sm text-muted-foreground">
            <T>Connect an environment to orchestrate multi-agent group chats.</T>
          </div>
        ) : (
          <EnvironmentGroupWorkspace key={activeEnvId} environmentId={activeEnvId} />
        )}
      </div>
    </SidebarInset>
  );
}

function EnvironmentGroupWorkspace({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const gt = useGT();
  const m = useMessages();
  const allProjects = useProjects();
  const providersByEnv = useEnvironmentProviders();
  const envProjects = allProjects.filter(
    (project) => project.environmentId === environmentId && !project.isScratch,
  );
  const envProviders = (providersByEnv.get(environmentId) ?? []).filter(
    (provider) => provider.enabled,
  );

  const groupsQuery = useEnvironmentQuery(
    serverEnvironment.groupThreads({ environmentId, input: {} }),
  );
  const createGroup = useAtomCommand(serverEnvironment.groupThreadsCreate);
  const sendGroup = useAtomCommand(serverEnvironment.groupThreadsSend);
  const deleteGroup = useAtomCommand(serverEnvironment.groupThreadsDelete);

  const baseGroups = groupsQuery.data?.groups ?? [];
  const [overlayGroups, setOverlayGroups] = useState<ReadonlyMap<GroupId, GroupThread>>(
    () => new Map(),
  );
  const [appendedMessages, setAppendedMessages] = useState<
    ReadonlyMap<GroupId, ReadonlyArray<GroupMessage>>
  >(() => new Map());
  const [deletedGroupIds, setDeletedGroupIds] = useState<ReadonlySet<GroupId>>(() => new Set());
  const [selectedGroupId, setSelectedGroupId] = useState<GroupId | null>(null);
  const [creating, setCreating] = useState(false);
  const [mobileRoomsOpen, setMobileRoomsOpen] = useState(false);
  const messagesEndRef = useRef<HTMLDivElement | null>(null);

  const groups = mergeGroupThreads(baseGroups, overlayGroups, appendedMessages, deletedGroupIds);

  const activeGroup: GroupThread | null =
    groups.length === 0
      ? null
      : selectedGroupId
        ? (groups.find((g) => g.groupId === selectedGroupId) ?? groups[0] ?? null)
        : (groups[0] ?? null);

  const [titleDraft, setTitleDraft] = useState("");
  const [projectIdDraft, setProjectIdDraft] = useState<string>("");
  const [maxAutoTurnsDraft, setMaxAutoTurnsDraft] = useState(3);
  const [allowPeerMentionsDraft, setAllowPeerMentionsDraft] = useState(true);
  const [rows, setRows] = useState<Array<ParticipantFormRow>>([]);
  const [submittingCreate, setSubmittingCreate] = useState(false);

  const [messageDraft, setMessageDraft] = useState("");
  const [sendingMessage, setSendingMessage] = useState(false);

  const registry = useContext(RegistryContext);
  const refreshGroups = groupsQuery.refresh;
  const knownGroupIdsRef = useRef<ReadonlySet<GroupId>>(new Set());
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- track known group IDs to decide when an incremental push requires a full list fetch
  useEffect(() => {
    knownGroupIdsRef.current = new Set(
      mergeGroupThreads(baseGroups, overlayGroups, appendedMessages, deletedGroupIds).map(
        (g) => g.groupId,
      ),
    );
  }, [appendedMessages, baseGroups, deletedGroupIds, overlayGroups]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- subscribe to WebSocket group push stream and apply incremental deltas
  useEffect(() => {
    const atom = serverEnvironment.groupThreadsSubscribe({ environmentId, input: {} });
    return registry.subscribe(
      atom,
      (result: AsyncResult.AsyncResult<GroupThreadSubscribeEvent, unknown>) => {
        if (!AsyncResult.isSuccess(result)) return;
        const livePush = result.value;
        if (livePush.type === "deleted") {
          const deletedId = livePush.groupId;
          setDeletedGroupIds((prev) => new Set(prev).add(deletedId));
          setOverlayGroups((prev) => {
            if (!prev.has(deletedId)) return prev;
            const next = new Map(prev);
            next.delete(deletedId);
            return next;
          });
          setAppendedMessages((prev) => {
            if (!prev.has(deletedId)) return prev;
            const next = new Map(prev);
            next.delete(deletedId);
            return next;
          });
          return;
        }
        if (livePush.type === "updated") {
          const updated = livePush.group;
          setDeletedGroupIds((prev) => {
            if (!prev.has(updated.groupId)) return prev;
            const next = new Set(prev);
            next.delete(updated.groupId);
            return next;
          });
          setOverlayGroups((prev) => new Map(prev).set(updated.groupId, updated));
          setAppendedMessages((prev) =>
            retainUnknownMessages(prev, updated.groupId, updated.messages),
          );
          return;
        }
        if (livePush.type === "messageAdded") {
          const { groupId, message } = livePush;
          if (!knownGroupIdsRef.current.has(groupId)) {
            refreshGroups();
            return;
          }
          setAppendedMessages((prev) => {
            const existing = prev.get(groupId) ?? [];
            if (existing.some((m) => m.id === message.id)) return prev;
            const next = new Map(prev);
            next.set(groupId, [...existing, message].slice(-MAX_GROUP_MESSAGES_UI));
            return next;
          });
        }
      },
      { immediate: true },
    );
  }, [environmentId, refreshGroups, registry]);

  const activeGroupId = activeGroup?.groupId ?? null;
  const activeMessageCount = activeGroup?.messages.length ?? 0;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keep viewport anchored to newest group message
  useEffect(() => {
    if (!activeGroupId || activeMessageCount === 0) return;
    const reduceMotion = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;
    messagesEndRef.current?.scrollIntoView({
      behavior: reduceMotion ? "auto" : "smooth",
      block: "end",
    });
  }, [activeGroupId, activeMessageCount]);

  const openCreator = () => {
    const p1 = envProviders[0];
    const p2 = envProviders[1] ?? p1;
    setTitleDraft("");
    setProjectIdDraft(envProjects[0]?.id ?? "");
    setMaxAutoTurnsDraft(3);
    setAllowPeerMentionsDraft(true);
    setRows([
      {
        id: "architect",
        handle: "architect",
        label: p1?.displayName
          ? `${p1.displayName} ${m(DEFAULT_ARCHITECT_LABEL)}`
          : m(DEFAULT_ARCHITECT_LABEL),
        providerInstanceId: p1?.instanceId ?? "claudeAgent",
        driverKind: p1?.driver ?? "claudeAgent",
        model: p1?.models[0]?.slug ?? "claude-sonnet-4-6",
        rolePrompt: m(DEFAULT_ARCHITECT_ROLE),
      },
      {
        id: "coder",
        handle: "coder",
        label: p2?.displayName
          ? `${p2.displayName} ${m(DEFAULT_CODER_LABEL)}`
          : m(DEFAULT_CODER_LABEL),
        providerInstanceId: p2?.instanceId ?? "codex",
        driverKind: p2?.driver ?? "codex",
        model: p2?.models[0]?.slug ?? "gpt-5.4",
        rolePrompt: m(DEFAULT_CODER_ROLE),
      },
    ]);
    setCreating(true);
    setMobileRoomsOpen(false);
  };

  const handleCreateGroup = async () => {
    const title = titleDraft.trim();
    const project = envProjects.find((p) => p.id === projectIdDraft) ?? envProjects[0];
    if (!title || !project) {
      toastManager.add({
        type: "error",
        title: gt`Provide a group title and select a project.`,
      });
      return;
    }
    const validParticipants: Array<GroupParticipantDraft> = rows
      .filter((r) => r.handle.trim() && r.model.trim())
      .map((r) => ({
        handle: r.handle.trim().toLowerCase(),
        label: r.label.trim() || r.handle.trim(),
        driverKind: r.driverKind as ProviderDriverKind,
        providerInstanceId: r.providerInstanceId as ProviderInstanceId,
        model: r.model.trim(),
        rolePrompt: r.rolePrompt,
      }));
    if (validParticipants.length === 0) {
      toastManager.add({ type: "error", title: gt`Add at least one participant agent.` });
      return;
    }
    setSubmittingCreate(true);
    const res = await createGroup({
      environmentId,
      input: {
        title,
        projectId: project.id as ProjectId,
        cwd: project.workspaceRoot,
        participants: validParticipants,
        maxAutoTurns: maxAutoTurnsDraft,
        allowPeerMentions: allowPeerMentionsDraft,
      },
    });
    setSubmittingCreate(false);
    if (res._tag === "Success") {
      setCreating(false);
      setSelectedGroupId(res.value.groupId);
      setOverlayGroups((prev) => new Map(prev).set(res.value.groupId, res.value));
      toastManager.add({ type: "success", title: gt`Group created.` });
    } else {
      toastManager.add({
        type: "error",
        title: gt`Failed to create group.`,
      });
    }
  };

  const handleSend = async () => {
    if (!activeGroup) return;
    const text = messageDraft.trim();
    if (!text || sendingMessage) return;
    setSendingMessage(true);
    const res = await sendGroup({
      environmentId,
      input: {
        groupId: activeGroup.groupId,
        text,
      },
    });
    setSendingMessage(false);
    if (res._tag === "Success") {
      setMessageDraft("");
      setOverlayGroups((prev) => new Map(prev).set(res.value.group.groupId, res.value.group));
      setAppendedMessages((prev) =>
        retainUnknownMessages(prev, res.value.group.groupId, res.value.group.messages),
      );
    } else {
      toastManager.add({
        type: "error",
        title: gt`Failed to send message.`,
      });
    }
  };

  const handleDeleteGroup = async (group: GroupThread) => {
    const confirmed =
      (await requestConfirmDialog(
        gt`Delete group "${{ title: group.title }}"? This removes the room and its message history.`,
        { variant: "destructive", initialFocus: "cancel" },
      )) ?? false;
    if (!confirmed) return;
    const res = await deleteGroup({
      environmentId,
      input: { groupId: group.groupId },
    });
    if (res._tag === "Success") {
      setDeletedGroupIds((prev) => new Set(prev).add(group.groupId));
      if (selectedGroupId === group.groupId) {
        setSelectedGroupId(null);
      }
    } else {
      toastManager.add({
        type: "error",
        title: gt`Failed to delete group.`,
      });
    }
  };

  return (
    <div className="flex min-h-0 flex-1 overflow-hidden">
      <aside
        className={`${
          mobileRoomsOpen ? "flex w-full md:w-72" : "hidden md:flex md:w-72"
        } shrink-0 flex-col border-r border-border bg-muted/10`}
      >
        <div className="flex items-center justify-between border-b border-border px-3 py-2.5">
          <span className="font-medium text-xs uppercase tracking-wide text-muted-foreground">
            <T>Rooms</T>
          </span>
          <ClickSpark>
            <Button size="xs" onClick={openCreator}>
              <PlusIcon className="size-3.5" />
              <T>New group</T>
            </Button>
          </ClickSpark>
        </div>
        <div className="flex-1 space-y-1 overflow-y-auto p-2">
          {groups.length === 0 ? (
            <p className="px-2 py-4 text-xs text-muted-foreground">
              <T>No groups yet. Create one to coordinate multiple agents with @mentions.</T>
            </p>
          ) : (
            groups.map((group) => {
              const isSelected = !creating && activeGroup?.groupId === group.groupId;
              return (
                <button
                  key={group.groupId}
                  type="button"
                  onClick={() => {
                    setCreating(false);
                    setSelectedGroupId(group.groupId);
                    setMobileRoomsOpen(false);
                  }}
                  className={`w-full rounded-lg border px-3 py-2 text-left transition-colors ${
                    isSelected
                      ? "border-primary/40 bg-accent text-foreground"
                      : "border-transparent hover:bg-muted/50 text-muted-foreground"
                  }`}
                >
                  <div className="truncate font-medium text-sm text-foreground">{group.title}</div>
                  <div className="mt-1 flex flex-wrap gap-1">
                    {group.participants.map((p) => (
                      <Badge key={p.handle} size="sm" variant="outline">
                        @{p.handle}
                      </Badge>
                    ))}
                  </div>
                </button>
              );
            })
          )}
        </div>
      </aside>

      <main className={`${mobileRoomsOpen ? "hidden md:flex" : "flex"} min-w-0 flex-1 flex-col overflow-hidden`}>
        <AnimatedContent
          key={creating ? "create-group" : (activeGroup?.groupId ?? "empty-group")}
          distancePx={8}
          className="flex min-h-0 flex-1 flex-col overflow-hidden"
        >
          {creating ? (
          <div className="flex-1 overflow-y-auto scrollbar-gutter-both p-6">
            <div className="mx-auto max-w-2xl space-y-5">
              <div className="flex items-center justify-between">
                <h2 className="font-semibold text-base">
                  <T>Create Multi-Agent Group</T>
                </h2>
                <Button size="xs" variant="ghost" onClick={() => setCreating(false)}>
                  <T>Cancel</T>
                </Button>
              </div>
              <div className="space-y-3 rounded-xl border border-border bg-card p-4">
                <div className="space-y-1">
                  <label className="font-medium text-xs">
                    <T>Group title</T>
                  </label>
                  <Input
                    value={titleDraft}
                    placeholder={gt`e.g. Architecture + Implementation`}
                    onChange={(event) => setTitleDraft(event.currentTarget.value)}
                  />
                </div>
                <div className="space-y-1">
                  <label className="font-medium text-xs">
                    <T>Project workspace</T>
                  </label>
                  <select
                    className="h-9 w-full rounded-md border border-border bg-background px-2.5 text-sm"
                    value={projectIdDraft}
                    onChange={(event) => setProjectIdDraft(event.currentTarget.value)}
                  >
                    {envProjects.map((project) => (
                      <option key={project.id} value={project.id}>
                        {project.title} ({project.workspaceRoot})
                      </option>
                    ))}
                  </select>
                </div>
                <div className="flex flex-wrap items-center gap-4 pt-1 text-xs">
                  <label className="flex items-center gap-2">
                    <span className="font-medium">
                      <T>Max peer hops</T>
                    </span>
                    <Input
                      type="number"
                      min={1}
                      max={8}
                      size="sm"
                      className="w-16"
                      value={String(maxAutoTurnsDraft)}
                      onChange={(event) => {
                        const n = Number.parseInt(event.currentTarget.value, 10);
                        if (!Number.isNaN(n)) setMaxAutoTurnsDraft(Math.min(8, Math.max(1, n)));
                      }}
                    />
                  </label>
                  <label className="flex cursor-pointer items-center gap-2">
                    <input
                      type="checkbox"
                      checked={allowPeerMentionsDraft}
                      onChange={(event) => setAllowPeerMentionsDraft(event.currentTarget.checked)}
                    />
                    <span>
                      <T>Allow agents to @mention each other</T>
                    </span>
                  </label>
                </div>
              </div>

              <div className="space-y-3">
                <div className="flex items-center justify-between">
                  <h3 className="font-medium text-sm">
                    <T>Participants</T>
                  </h3>
                  <Button
                    size="xs"
                    variant="outline"
                    onClick={() => {
                      const p = envProviders[0];
                      setRows((prev) => [
                        ...prev,
                        {
                          id: `agent-${Date.now()}-${prev.length + 1}`,
                          handle: `agent${prev.length + 1}`,
                          label: `${m(DEFAULT_PARTICIPANT_LABEL)} ${prev.length + 1}`,
                          providerInstanceId: p?.instanceId ?? "codex",
                          driverKind: p?.driver ?? "codex",
                          model: p?.models[0]?.slug ?? "gpt-5.4",
                          rolePrompt: "",
                        },
                      ]);
                    }}
                  >
                    <PlusIcon className="size-3.5" />
                    <T>Add participant</T>
                  </Button>
                </div>
                {rows.map((row, idx) => (
                  <div
                    key={row.id}
                    className="grid gap-2 rounded-xl border border-border bg-card p-3 sm:grid-cols-2"
                  >
                    <Input
                      value={row.handle}
                      placeholder={gt`handle (lowercase, no spaces)`}
                      onChange={(event) => {
                        const value = event.currentTarget.value;
                        setRows((prev) =>
                          prev.map((item, i) => (i === idx ? { ...item, handle: value } : item)),
                        );
                      }}
                    />
                    <Input
                      value={row.label}
                      placeholder={gt`Display name`}
                      onChange={(event) => {
                        const value = event.currentTarget.value;
                        setRows((prev) =>
                          prev.map((item, i) => (i === idx ? { ...item, label: value } : item)),
                        );
                      }}
                    />
                    <select
                      className="h-9 rounded-md border border-border bg-background px-2 text-xs"
                      value={row.providerInstanceId}
                      onChange={(event) => {
                        const instId = event.currentTarget.value;
                        const matched = envProviders.find((p) => p.instanceId === instId);
                        setRows((prev) =>
                          prev.map((item, i) =>
                            i === idx
                              ? {
                                  ...item,
                                  providerInstanceId: instId,
                                  driverKind: matched?.driver ?? item.driverKind,
                                  model: matched?.models[0]?.slug ?? item.model,
                                }
                              : item,
                          ),
                        );
                      }}
                    >
                      {envProviders.map((provider) => (
                        <option key={provider.instanceId} value={provider.instanceId}>
                          {provider.displayName ?? provider.driver} ({provider.instanceId})
                        </option>
                      ))}
                    </select>
                    <Input
                      value={row.model}
                      placeholder={gt`Model slug`}
                      onChange={(event) => {
                        const value = event.currentTarget.value;
                        setRows((prev) =>
                          prev.map((item, i) => (i === idx ? { ...item, model: value } : item)),
                        );
                      }}
                    />
                    <Textarea
                      className="sm:col-span-2"
                      rows={2}
                      value={row.rolePrompt}
                      placeholder={gt`Role instructions for @${row.handle}...`}
                      onChange={(event) => {
                        const value = event.currentTarget.value;
                        setRows((prev) =>
                          prev.map((item, i) =>
                            i === idx ? { ...item, rolePrompt: value } : item,
                          ),
                        );
                      }}
                    />
                  </div>
                ))}
              </div>
              <Button disabled={submittingCreate} onClick={() => void handleCreateGroup()}>
                {submittingCreate ? gt`Creating...` : gt`Create group`}
              </Button>
            </div>
          </div>
        ) : activeGroup === null ? (
          <div className="flex flex-1 flex-col items-center justify-center gap-3 p-6 text-center">
            <UsersIcon className="size-8 text-muted-foreground" />
            <p className="max-w-md text-sm text-muted-foreground">
              <T>
                Launch a shared multi-agent room where Claude, Codex, Qoder, and other agents
                collaborate via @mentions within your hop budget.
              </T>
            </p>
            <Button onClick={openCreator}>
              <PlusIcon className="size-4" />
              <T>Create first group</T>
            </Button>
          </div>
        ) : (
          <>
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border px-4 py-2.5">
              <div className="flex min-w-0 items-center gap-2">
                <Button
                  size="xs"
                  variant="ghost"
                  className="md:hidden"
                  aria-label={gt`Toggle rooms`}
                  onClick={() => setMobileRoomsOpen(true)}
                >
                  <PanelLeftIcon className="size-4" />
                </Button>
                <div className="min-w-0">
                  <h2 className="truncate font-medium text-sm">{activeGroup.title}</h2>
                  <div className="mt-1 flex flex-wrap gap-1.5">
                    {activeGroup.participants.map((p) => (
                      <Badge key={p.handle} size="sm" variant="secondary">
                        @{p.handle} · {p.model}
                      </Badge>
                    ))}
                    <Badge size="sm" variant="outline">
                      <Var>{`max ${activeGroup.maxAutoTurns} hops`}</Var>
                    </Badge>
                  </div>
                </div>
              </div>
              <div className="flex items-center gap-1.5">
                <Button size="xs" variant="outline" onClick={refreshGroups}>
                  <RefreshCwIcon className="size-3.5" />
                  <T>Refresh</T>
                </Button>
                <Button
                  size="xs"
                  variant="ghost"
                  aria-label={gt`Delete group`}
                  onClick={() => void handleDeleteGroup(activeGroup)}
                >
                  <Trash2Icon className="size-3.5" />
                </Button>
              </div>
            </div>

            <div className="flex-1 space-y-3 overflow-y-auto p-4">
              {activeGroup.messages.length === 0 ? (
                <p className="text-sm text-muted-foreground">
                  <T>
                    Type a message and mention @handle (or send directly to the lead agent) to start
                    collaborating.
                  </T>
                </p>
              ) : (
                activeGroup.messages.map((message) => (
                  <div
                    key={message.id}
                    className={`min-w-0 rounded-xl border px-3.5 py-2.5 text-sm ${
                      message.senderKind === "user"
                        ? "border-primary/30 bg-primary/5"
                        : "border-border bg-card"
                    }`}
                  >
                    <div className="mb-1 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                      <span className="font-semibold text-foreground">{message.senderLabel}</span>
                      <span>@{message.senderHandle}</span>
                      {message.mentions.length > 0 ? (
                        <Badge size="sm" variant="outline">
                          <Var>{`-> @${message.mentions.join(", @")}`}</Var>
                        </Badge>
                      ) : null}
                      {message.hopDepth > 0 ? (
                        <span className="ml-auto text-3xs">
                          <T>
                            hop <Var>{message.hopDepth}</Var>
                          </T>
                        </span>
                      ) : null}
                    </div>
                    <div className="whitespace-pre-wrap break-words [overflow-wrap:anywhere] text-foreground">
                      {message.text}
                    </div>
                  </div>
                ))
              )}
              <div ref={messagesEndRef} />
            </div>

            <div className="border-t border-border p-3">
              <div className="mb-2 flex flex-wrap gap-1.5">
                {activeGroup.participants.map((p) => (
                  <button
                    key={p.handle}
                    type="button"
                    onClick={() =>
                      setMessageDraft((prev) => `${prev ? `${prev} ` : ""}@${p.handle} `)
                    }
                    className="rounded-md border border-border bg-muted/40 px-2 py-0.5 text-xs text-foreground hover:bg-muted"
                  >
                    @{p.handle}
                  </button>
                ))}
                <button
                  type="button"
                  onClick={() => setMessageDraft((prev) => `${prev ? `${prev} ` : ""}@all `)}
                  className="rounded-md border border-border bg-muted/40 px-2 py-0.5 text-xs text-foreground hover:bg-muted"
                >
                  @all
                </button>
              </div>
              <div className="flex gap-2">
                <Textarea
                  rows={2}
                  value={messageDraft}
                  placeholder={gt`Message the group (use @handle or @all)...`}
                  onChange={(event) => setMessageDraft(event.currentTarget.value)}
                  onKeyDown={(event) => {
                    if (
                      event.key === "Enter" &&
                      !event.shiftKey &&
                      !event.nativeEvent.isComposing &&
                      event.keyCode !== 229
                    ) {
                      event.preventDefault();
                      void handleSend();
                    }
                  }}
                />
                <ClickSpark>
                  <Button
                    disabled={sendingMessage || !messageDraft.trim()}
                    onClick={() => void handleSend()}
                  >
                    <SendIcon className="size-4" />
                  </Button>
                </ClickSpark>
              </div>
            </div>
          </>
        )}
        </AnimatedContent>
      </main>
    </div>
  );
}
