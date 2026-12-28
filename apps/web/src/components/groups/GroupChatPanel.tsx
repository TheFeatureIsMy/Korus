import { RegistryContext } from "@effect/atom-react";
import {
  formatGroupHostLabel,
  type JoinedGroupRoom,
} from "@t3tools/client-runtime/groups/joined-rooms";
import { AsyncResult } from "effect/reactivity";
import {
  type EnvironmentId,
  type GroupApprovalDecision,
  type GroupGuestView,
  type GroupId,
  type GroupLiveProgress,
  type GroupMessage,
  type GroupParticipantDraft,
  type GroupParticipantRuntimeMode,
  type GroupPendingApproval,
  type GroupThread,
  type GroupThreadSubscribeEvent,
  type ProjectId,
  type ProviderDriverKind,
  type ProviderInstanceId,
} from "@t3tools/contracts";
import { msg, T, useGT, useMessages, Var } from "gt-react";
import {
  BotIcon,
  GlobeIcon,
  Link2Icon,
  PanelLeftIcon,
  PlusIcon,
  RefreshCwIcon,
  Trash2Icon,
  UserPlusIcon,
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
import { AnimatedContent } from "../reactbits/AnimatedContent";
import { ClickSpark } from "../reactbits/ClickSpark";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Checkbox } from "../ui/checkbox";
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
import { AddGroupAgentDialog } from "./AddGroupAgentDialog";
import { GroupMentionComposer, GroupMessageList, GroupParticipantPill } from "./GroupChatShared";
import { GroupInviteDialog } from "./GroupInviteDialog";
import { JoinedGroupView } from "./JoinedGroupView";
import { readJoinedGroupRooms, subscribeJoinedGroupRooms } from "./joinedGroupStorage";
import { JoinGroupDialog, type JoinGroupIntent } from "./JoinGroupDialog";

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
  runtimeMode: GroupParticipantRuntimeMode;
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
  const [joinedRooms, setJoinedRooms] =
    useState<ReadonlyArray<JoinedGroupRoom>>(readJoinedGroupRooms);
  const [joinDialogOpen, setJoinDialogOpen] = useState(false);
  const [pendingJoinedSelection, setPendingJoinedSelection] = useState<{
    readonly roomKey: string;
    readonly initialGroup: GroupGuestView;
    readonly intent?: JoinGroupIntent;
  } | null>(null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keep joined group rooms synced with local storage updates
  useEffect(() => {
    return subscribeJoinedGroupRooms(() => {
      setJoinedRooms(readJoinedGroupRooms());
    });
  }, []);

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
          <div className="flex items-center gap-2">
            <Button size="xs" variant="outline" onClick={() => setJoinDialogOpen(true)}>
              <Link2Icon className="size-3.5" />
              <T>Join group</T>
            </Button>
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
          </div>
        </WorkspacePageHeader>

        {activeEnvId === null ? (
          <JoinedOnlyGroupWorkspace
            joinedRooms={joinedRooms}
            pendingJoinedSelection={pendingJoinedSelection}
            onOpenJoinDialog={() => setJoinDialogOpen(true)}
          />
        ) : (
          <EnvironmentGroupWorkspace
            key={activeEnvId}
            environmentId={activeEnvId}
            joinedRooms={joinedRooms}
            pendingJoinedSelection={pendingJoinedSelection}
            onClearPendingJoined={() => setPendingJoinedSelection(null)}
            onOpenJoinDialog={() => setJoinDialogOpen(true)}
          />
        )}
      </div>

      <JoinGroupDialog
        open={joinDialogOpen}
        onOpenChange={setJoinDialogOpen}
        onJoined={(room, initialGroup, intent) => {
          setPendingJoinedSelection({
            roomKey: room.roomKey,
            initialGroup,
            ...(intent !== undefined ? { intent } : {}),
          });
        }}
      />
    </SidebarInset>
  );
}

function JoinedOnlyGroupWorkspace({
  joinedRooms,
  pendingJoinedSelection,
  onOpenJoinDialog,
}: {
  readonly joinedRooms: ReadonlyArray<JoinedGroupRoom>;
  readonly pendingJoinedSelection: {
    readonly roomKey: string;
    readonly initialGroup: GroupGuestView;
    readonly intent?: JoinGroupIntent;
  } | null;
  readonly onOpenJoinDialog: () => void;
}) {
  const [selectedRoomKey, setSelectedRoomKey] = useState<string | null>(null);
  const [mobileRoomsOpen, setMobileRoomsOpen] = useState(false);

  const effectiveKey =
    (selectedRoomKey && joinedRooms.some((r) => r.roomKey === selectedRoomKey)
      ? selectedRoomKey
      : null) ??
    (pendingJoinedSelection && joinedRooms.some((r) => r.roomKey === pendingJoinedSelection.roomKey)
      ? pendingJoinedSelection.roomKey
      : null) ??
    joinedRooms[0]?.roomKey ??
    null;

  const activeJoinedRoom = joinedRooms.find((r) => r.roomKey === effectiveKey) ?? null;

  if (joinedRooms.length === 0) {
    return (
      <div className="flex flex-1 flex-col items-center justify-center gap-3 p-6 text-center text-sm text-muted-foreground">
        <UsersIcon className="size-8 text-muted-foreground" />
        <p className="max-w-md">
          <T>
            Connect an environment to host multi-agent group chats, or join another host&apos;s
            group using an invite link.
          </T>
        </p>
        <Button size="sm" onClick={onOpenJoinDialog}>
          <Link2Icon className="size-4" />
          <T>Join with invite link</T>
        </Button>
      </div>
    );
  }

  return (
    <div className="flex min-h-0 flex-1 overflow-hidden">
      <aside
        className={`${
          mobileRoomsOpen ? "flex w-full md:w-72" : "hidden md:flex md:w-72"
        } shrink-0 flex-col border-r border-border bg-muted/10`}
      >
        <div className="flex items-center justify-between border-b border-border px-3 py-2.5">
          <span className="font-medium text-xs uppercase tracking-wide text-muted-foreground">
            <T>Joined Rooms</T>
          </span>
          <Button size="xs" variant="outline" onClick={onOpenJoinDialog}>
            <Link2Icon className="size-3.5" />
            <T>Join</T>
          </Button>
        </div>
        <div className="flex-1 space-y-1 overflow-y-auto p-2">
          {joinedRooms.map((room) => {
            const isSelected = activeJoinedRoom?.roomKey === room.roomKey;
            return (
              <button
                key={room.roomKey}
                type="button"
                onClick={() => {
                  setSelectedRoomKey(room.roomKey);
                  setMobileRoomsOpen(false);
                }}
                className={`w-full rounded-lg border px-3 py-2 text-left transition-colors ${
                  isSelected
                    ? "border-primary/40 bg-accent text-foreground"
                    : "border-transparent text-muted-foreground hover:bg-muted/50"
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="truncate font-medium text-sm text-foreground">{room.title}</span>
                  <Badge size="sm" variant="outline">
                    <Var>{`@${room.myHandle}`}</Var>
                  </Badge>
                </div>
                <div className="mt-1 flex items-center gap-1 text-2xs text-muted-foreground">
                  <GlobeIcon className="size-3 shrink-0" />
                  <span className="truncate">{formatGroupHostLabel(room.hostBaseUrl)}</span>
                </div>
              </button>
            );
          })}
        </div>
      </aside>
      <main
        className={`${mobileRoomsOpen ? "hidden md:flex" : "flex"} min-w-0 flex-1 flex-col overflow-hidden`}
      >
        {activeJoinedRoom ? (
          <JoinedGroupView
            key={activeJoinedRoom.roomKey}
            room={activeJoinedRoom}
            initialGroup={
              pendingJoinedSelection?.roomKey === activeJoinedRoom.roomKey
                ? pendingJoinedSelection.initialGroup
                : null
            }
            initialIntent={
              pendingJoinedSelection?.roomKey === activeJoinedRoom.roomKey
                ? pendingJoinedSelection.intent
                : undefined
            }
            onOpenMobileRooms={() => setMobileRoomsOpen(true)}
            onRemoved={(removedKey) => {
              if (selectedRoomKey === removedKey) setSelectedRoomKey(null);
            }}
          />
        ) : null}
      </main>
    </div>
  );
}

function EnvironmentGroupWorkspace({
  environmentId,
  joinedRooms,
  pendingJoinedSelection,
  onClearPendingJoined,
  onOpenJoinDialog,
}: {
  readonly environmentId: EnvironmentId;
  readonly joinedRooms: ReadonlyArray<JoinedGroupRoom>;
  readonly pendingJoinedSelection: {
    readonly roomKey: string;
    readonly initialGroup: GroupGuestView;
    readonly intent?: JoinGroupIntent;
  } | null;
  readonly onClearPendingJoined: () => void;
  readonly onOpenJoinDialog: () => void;
}) {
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
  const updateGroupSettings = useAtomCommand(serverEnvironment.groupThreadsUpdateSettings);
  const decideHostApproval = useAtomCommand(serverEnvironment.groupThreadsApprovalDecide);

  const baseGroups = groupsQuery.data?.groups ?? [];
  const [overlayGroups, setOverlayGroups] = useState<ReadonlyMap<GroupId, GroupThread>>(
    () => new Map(),
  );
  const [appendedMessages, setAppendedMessages] = useState<
    ReadonlyMap<GroupId, ReadonlyArray<GroupMessage>>
  >(() => new Map());
  const [deletedGroupIds, setDeletedGroupIds] = useState<ReadonlySet<GroupId>>(() => new Set());
  const [liveProgressByGroup, setLiveProgressByGroup] = useState<
    ReadonlyMap<GroupId, ReadonlyMap<string, GroupLiveProgress>>
  >(() => new Map());
  const [pendingApprovalsByGroup, setPendingApprovalsByGroup] = useState<
    ReadonlyMap<GroupId, ReadonlyArray<GroupPendingApproval>>
  >(() => new Map());
  const [selectedGroupId, setSelectedGroupId] = useState<GroupId | null>(null);
  const [selectedJoinedKey, setSelectedJoinedKey] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [inviteDialogOpen, setInviteDialogOpen] = useState(false);
  const [addAgentOpen, setAddAgentOpen] = useState(false);
  const [decidingHostApprovalId, setDecidingHostApprovalId] = useState<string | null>(null);
  const [mobileRoomsOpen, setMobileRoomsOpen] = useState(false);
  const messagesEndRef = useRef<HTMLDivElement | null>(null);

  const groups = mergeGroupThreads(baseGroups, overlayGroups, appendedMessages, deletedGroupIds);

  const effectiveJoinedKey = pendingJoinedSelection?.roomKey ?? selectedJoinedKey;
  const activeJoinedRoom: JoinedGroupRoom | null =
    effectiveJoinedKey !== null
      ? (joinedRooms.find((r) => r.roomKey === effectiveJoinedKey) ?? null)
      : groups.length === 0
        ? (joinedRooms[0] ?? null)
        : null;

  const isCreating = creating && pendingJoinedSelection === null;

  const activeGroup: GroupThread | null =
    isCreating || activeJoinedRoom !== null || groups.length === 0
      ? null
      : selectedGroupId
        ? (groups.find((g) => g.groupId === selectedGroupId) ?? groups[0] ?? null)
        : (groups[0] ?? null);

  const [titleDraft, setTitleDraft] = useState("");
  const [projectIdDraft, setProjectIdDraft] = useState<string>("");
  const [ownerLabelDraft, setOwnerLabelDraft] = useState("");
  const [maxAutoTurnsDraft, setMaxAutoTurnsDraft] = useState(3);
  const [allowPeerMentionsDraft, setAllowPeerMentionsDraft] = useState(true);
  const [requireExplicitMentionDraft, setRequireExplicitMentionDraft] = useState(true);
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
          setPendingApprovalsByGroup((prev) =>
            new Map(prev).set(updated.groupId, updated.pendingApprovals),
          );
          setAppendedMessages((prev) =>
            retainUnknownMessages(prev, updated.groupId, updated.messages),
          );
          return;
        }
        if (livePush.type === "agentProgress") {
          setLiveProgressByGroup((prev) => {
            const next = new Map(prev);
            const inner = new Map(next.get(livePush.groupId) ?? []);
            inner.set(livePush.progress.handle.toLowerCase(), livePush.progress);
            next.set(livePush.groupId, inner);
            return next;
          });
          return;
        }
        if (livePush.type === "approvalRequested") {
          setPendingApprovalsByGroup((prev) => {
            const next = new Map(prev);
            const list = (next.get(livePush.groupId) ?? []).filter(
              (a) => a.approvalId !== livePush.approval.approvalId,
            );
            next.set(livePush.groupId, [...list, livePush.approval]);
            return next;
          });
          return;
        }
        if (livePush.type === "approvalResolved") {
          setPendingApprovalsByGroup((prev) => {
            const list = prev.get(livePush.groupId);
            if (!list) return prev;
            const next = new Map(prev);
            next.set(
              livePush.groupId,
              list.filter((a) => a.approvalId !== livePush.approvalId),
            );
            return next;
          });
          return;
        }
        if (livePush.type === "messageAdded") {
          const { groupId, message } = livePush;
          if (message.senderKind === "agent") {
            setLiveProgressByGroup((prev) => {
              const inner = prev.get(groupId);
              const key = message.senderHandle.toLowerCase();
              if (!inner || !inner.has(key)) return prev;
              const next = new Map(prev);
              const nextInner = new Map(inner);
              nextInner.delete(key);
              next.set(groupId, nextInner);
              return next;
            });
          }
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
    setOwnerLabelDraft("");
    setMaxAutoTurnsDraft(3);
    setAllowPeerMentionsDraft(true);
    setRequireExplicitMentionDraft(true);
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
        runtimeMode: "approval-required",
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
        runtimeMode: "approval-required",
        rolePrompt: m(DEFAULT_CODER_ROLE),
      },
    ]);
    setCreating(true);
    setSelectedJoinedKey(null);
    onClearPendingJoined();
    setMobileRoomsOpen(false);
  };

  const handleHostDecideApproval = async (
    groupId: GroupId,
    approvalId: string,
    decision: GroupApprovalDecision,
  ) => {
    if (decidingHostApprovalId !== null) return;
    setDecidingHostApprovalId(approvalId);
    const res = await decideHostApproval({
      environmentId,
      input: { groupId, approvalId, decision },
    });
    setDecidingHostApprovalId(null);
    if (res._tag !== "Success") {
      toastManager.add({ type: "error", title: gt`Could not submit approval decision.` });
    }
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
        runtimeMode: r.runtimeMode,
        rolePrompt: r.rolePrompt,
      }));
    if (validParticipants.length === 0) {
      toastManager.add({ type: "error", title: gt`Add at least one participant agent.` });
      return;
    }
    setSubmittingCreate(true);
    const trimmedOwner = ownerLabelDraft.trim();
    const res = await createGroup({
      environmentId,
      input: {
        title,
        projectId: project.id as ProjectId,
        cwd: project.workspaceRoot,
        participants: validParticipants,
        ...(trimmedOwner ? { ownerLabel: trimmedOwner } : {}),
        maxAutoTurns: maxAutoTurnsDraft,
        allowPeerMentions: allowPeerMentionsDraft,
        requireExplicitMention: requireExplicitMentionDraft,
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

  const handleToggleExplicitMention = async (group: GroupThread) => {
    const res = await updateGroupSettings({
      environmentId,
      input: {
        groupId: group.groupId,
        requireExplicitMention: !group.requireExplicitMention,
      },
    });
    if (res._tag === "Success") {
      setOverlayGroups((prev) => new Map(prev).set(res.value.groupId, res.value));
    } else {
      toastManager.add({ type: "error", title: gt`Could not update group settings.` });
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

  const ownerMember = activeGroup?.members.find((member) => member.role === "owner");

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
        <div className="flex-1 space-y-3 overflow-y-auto p-2">
          <div className="space-y-1">
            {groups.length === 0 ? (
              <p className="px-2 py-3 text-xs text-muted-foreground">
                <T>No hosted groups yet. Create one or join a teammate&apos;s room.</T>
              </p>
            ) : (
              groups.map((group) => {
                const isSelected =
                  !isCreating &&
                  activeJoinedRoom === null &&
                  activeGroup?.groupId === group.groupId;
                const guestCount = Math.max(0, group.members.length - 1);
                return (
                  <button
                    key={group.groupId}
                    type="button"
                    onClick={() => {
                      setCreating(false);
                      setSelectedJoinedKey(null);
                      onClearPendingJoined();
                      setSelectedGroupId(group.groupId);
                      setMobileRoomsOpen(false);
                    }}
                    className={`w-full rounded-lg border px-3 py-2 text-left transition-colors ${
                      isSelected
                        ? "border-primary/40 bg-accent text-foreground"
                        : "border-transparent text-muted-foreground hover:bg-muted/50"
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="truncate font-medium text-sm text-foreground">
                        {group.title}
                      </span>
                      {guestCount > 0 ? (
                        <Badge size="sm" variant="secondary">
                          <Var>{`+${guestCount}`}</Var>
                        </Badge>
                      ) : null}
                    </div>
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

          {joinedRooms.length > 0 ? (
            <div className="space-y-1 border-t border-border/70 pt-3">
              <div className="flex items-center justify-between px-2 pb-1">
                <span className="font-medium text-2xs uppercase tracking-wide text-muted-foreground">
                  <T>Joined</T>
                </span>
                <button
                  type="button"
                  onClick={onOpenJoinDialog}
                  className="text-2xs text-primary hover:underline"
                >
                  <T>+ Join</T>
                </button>
              </div>
              {joinedRooms.map((room) => {
                const isSelected = !isCreating && activeJoinedRoom?.roomKey === room.roomKey;
                return (
                  <button
                    key={room.roomKey}
                    type="button"
                    onClick={() => {
                      setCreating(false);
                      onClearPendingJoined();
                      setSelectedJoinedKey(room.roomKey);
                      setMobileRoomsOpen(false);
                    }}
                    className={`w-full rounded-lg border px-3 py-2 text-left transition-colors ${
                      isSelected
                        ? "border-primary/40 bg-accent text-foreground"
                        : "border-transparent text-muted-foreground hover:bg-muted/50"
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="truncate font-medium text-sm text-foreground">
                        {room.title}
                      </span>
                      <Badge size="sm" variant="outline">
                        <Var>{`@${room.myHandle}`}</Var>
                      </Badge>
                    </div>
                    <div className="mt-1 flex items-center gap-1 text-2xs text-muted-foreground">
                      <GlobeIcon className="size-3 shrink-0" />
                      <span className="truncate">{formatGroupHostLabel(room.hostBaseUrl)}</span>
                    </div>
                  </button>
                );
              })}
            </div>
          ) : null}
        </div>
      </aside>

      <main
        className={`${mobileRoomsOpen ? "hidden md:flex" : "flex"} min-w-0 flex-1 flex-col overflow-hidden`}
      >
        <AnimatedContent
          key={
            isCreating
              ? "create-group"
              : (activeJoinedRoom?.roomKey ?? activeGroup?.groupId ?? "empty-group")
          }
          distancePx={8}
          className="flex min-h-0 flex-1 flex-col overflow-hidden"
        >
          {isCreating ? (
            <div className="flex-1 overflow-y-auto scrollbar-gutter-both p-6">
              <div className="mx-auto max-w-2xl space-y-5">
                <div className="flex items-center justify-between">
                  <h2 className="font-semibold text-base">
                    <T>Create Collaborative Group</T>
                  </h2>
                  <Button size="xs" variant="ghost" onClick={() => setCreating(false)}>
                    <T>Cancel</T>
                  </Button>
                </div>
                <div className="space-y-3 rounded-xl border border-border bg-card p-4">
                  <div className="grid gap-3 sm:grid-cols-2">
                    <div className="space-y-1">
                      <label className="font-medium text-xs">
                        <T>Group title</T>
                      </label>
                      <Input
                        value={titleDraft}
                        placeholder={gt`e.g. Project Launch Squad`}
                        onChange={(event) => setTitleDraft(event.currentTarget.value)}
                      />
                    </div>
                    <div className="space-y-1">
                      <label className="font-medium text-xs">
                        <T>Your display name (optional)</T>
                      </label>
                      <Input
                        value={ownerLabelDraft}
                        placeholder={gt`e.g. Host`}
                        onChange={(event) => setOwnerLabelDraft(event.currentTarget.value)}
                      />
                    </div>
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
                      <Checkbox
                        checked={requireExplicitMentionDraft}
                        onCheckedChange={(checked) =>
                          setRequireExplicitMentionDraft(checked === true)
                        }
                      />
                      <T>Only trigger agents on explicit @mention</T>
                    </label>
                    <label className="flex cursor-pointer items-center gap-2">
                      <Checkbox
                        checked={allowPeerMentionsDraft}
                        onCheckedChange={(checked) => setAllowPeerMentionsDraft(checked === true)}
                      />
                      <T>Allow agents to @mention each other</T>
                    </label>
                  </div>
                </div>

                <div className="space-y-3">
                  <div className="flex items-center justify-between">
                    <h3 className="font-medium text-sm">
                      <T>Host Agents</T>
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
                            runtimeMode: "approval-required",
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
                      <select
                        aria-label={gt`Agent approval policy`}
                        className="h-9 rounded-md border border-border bg-background px-2 text-xs sm:col-span-2"
                        value={row.runtimeMode}
                        onChange={(event) => {
                          const mode = event.currentTarget.value as GroupParticipantRuntimeMode;
                          setRows((prev) =>
                            prev.map((item, i) =>
                              i === idx ? { ...item, runtimeMode: mode } : item,
                            ),
                          );
                        }}
                      >
                        <option value="approval-required">
                          {gt`Approval required (confirm actions on host)`}
                        </option>
                        <option value="full-access">{gt`Full access (auto-run tasks)`}</option>
                      </select>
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
          ) : activeJoinedRoom !== null ? (
            <JoinedGroupView
              key={activeJoinedRoom.roomKey}
              room={activeJoinedRoom}
              initialGroup={
                pendingJoinedSelection?.roomKey === activeJoinedRoom.roomKey
                  ? pendingJoinedSelection.initialGroup
                  : null
              }
              onOpenMobileRooms={() => setMobileRoomsOpen(true)}
              onRemoved={(removedKey) => {
                if (selectedJoinedKey === removedKey) setSelectedJoinedKey(null);
                if (pendingJoinedSelection?.roomKey === removedKey) onClearPendingJoined();
              }}
            />
          ) : activeGroup === null ? (
            <div className="flex flex-1 flex-col items-center justify-center gap-3 p-6 text-center">
              <UsersIcon className="size-8 text-muted-foreground" />
              <p className="max-w-md text-sm text-muted-foreground">
                <T>
                  Launch a collaborative room where you, invited teammates, and local agents across
                  machines collaborate via @mentions.
                </T>
              </p>
              <div className="flex flex-wrap items-center justify-center gap-2">
                <Button onClick={openCreator}>
                  <PlusIcon className="size-4" />
                  <T>Create first group</T>
                </Button>
                <Button variant="outline" onClick={onOpenJoinDialog}>
                  <Link2Icon className="size-4" />
                  <T>Join with invite link</T>
                </Button>
              </div>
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
                    <div className="flex items-center gap-2">
                      <h2 className="truncate font-medium text-sm">{activeGroup.title}</h2>
                      <Badge size="sm" variant="outline">
                        <Var>{`${activeGroup.members.length} people`}</Var>
                      </Badge>
                    </div>
                    <div className="mt-1 flex flex-wrap gap-1.5">
                      {activeGroup.participants.map((p) => (
                        <GroupParticipantPill
                          key={p.handle}
                          participant={p}
                          busy={activeGroup.busyHandles.includes(p.handle)}
                        />
                      ))}
                      <button
                        type="button"
                        onClick={() => void handleToggleExplicitMention(activeGroup)}
                        className="rounded-md border border-border bg-muted/30 px-2 py-0.5 text-2xs text-muted-foreground hover:text-foreground"
                        aria-label={gt`Toggle explicit @mention mode`}
                      >
                        {activeGroup.requireExplicitMention ? gt`@mention only` : gt`auto-route`}
                      </button>
                    </div>
                  </div>
                </div>
                <div className="flex items-center gap-1.5">
                  <Button size="xs" variant="outline" onClick={() => setAddAgentOpen(true)}>
                    <BotIcon className="size-3.5" />
                    <T>Add / pull agent</T>
                  </Button>
                  <Button size="xs" variant="default" onClick={() => setInviteDialogOpen(true)}>
                    <UserPlusIcon className="size-3.5" />
                    <T>Invite</T>
                  </Button>
                  <Button size="xs" variant="outline" onClick={refreshGroups}>
                    <RefreshCwIcon className="size-3.5" />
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

              <div className="flex-1 overflow-y-auto p-4">
                <GroupMessageList
                  messages={activeGroup.messages}
                  participants={activeGroup.participants}
                  busyHandles={activeGroup.busyHandles}
                  liveProgress={[...(liveProgressByGroup.get(activeGroup.groupId)?.values() ?? [])]}
                  pendingApprovals={
                    pendingApprovalsByGroup.get(activeGroup.groupId) ?? activeGroup.pendingApprovals
                  }
                  {...(ownerMember ? { currentMemberHandle: ownerMember.handle } : {})}
                  currentMemberId={ownerMember?.memberId ?? "owner"}
                  decidingApprovalId={decidingHostApprovalId}
                  onDecideApproval={(approvalId, decision) =>
                    void handleHostDecideApproval(activeGroup.groupId, approvalId, decision)
                  }
                  requireExplicitMention={activeGroup.requireExplicitMention}
                />
                <div ref={messagesEndRef} />
              </div>

              <GroupMentionComposer
                value={messageDraft}
                onChange={setMessageDraft}
                onSend={() => void handleSend()}
                sending={sendingMessage}
                participants={activeGroup.participants}
                members={activeGroup.members}
                {...(ownerMember ? { currentMemberHandle: ownerMember.handle } : {})}
                requireExplicitMention={activeGroup.requireExplicitMention}
              />

              <GroupInviteDialog
                open={inviteDialogOpen}
                onOpenChange={setInviteDialogOpen}
                environmentId={environmentId}
                group={activeGroup}
                onGroupUpdated={(updated) => {
                  setOverlayGroups((prev) => new Map(prev).set(updated.groupId, updated));
                }}
              />

              <AddGroupAgentDialog
                open={addAgentOpen}
                onOpenChange={setAddAgentOpen}
                environmentId={environmentId}
                group={activeGroup}
                onGroupUpdated={(updated) => {
                  setOverlayGroups((prev) => new Map(prev).set(updated.groupId, updated));
                }}
              />
            </>
          )}
        </AnimatedContent>
      </main>
    </div>
  );
}
