import {
  applyGuestStreamEvent,
  decideJoinedGroupApproval,
  isJoinedGroupClientError,
  type JoinedGroupConnectionStatus,
  leaveJoinedGroupRoom,
  sendJoinedGroupMessage,
  subscribeJoinedGroupRoom,
} from "@t3tools/client-runtime/groups/guest-room-client";
import {
  formatGroupHostLabel,
  type JoinedGroupRoom,
} from "@t3tools/client-runtime/groups/joined-rooms";
import type { GroupApprovalDecision, GroupGuestView, GroupLiveProgress } from "@t3tools/contracts";
import { T, useGT, Var } from "gt-react";
import {
  GlobeIcon,
  LaptopIcon,
  LogOutIcon,
  PanelLeftIcon,
  ShieldAlertIcon,
  Trash2Icon,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { requestConfirmDialog } from "~/confirmDialog";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Spinner } from "../ui/spinner";
import { toastManager } from "../ui/toast";
import { GroupMentionComposer, GroupMessageList, GroupParticipantPill } from "./GroupChatShared";
import type { JoinGroupIntent } from "./JoinGroupDialog";
import { deleteJoinedGroupRoom, patchJoinedGroupRoomMeta } from "./joinedGroupStorage";
import { ShareLocalAgentDialog } from "./ShareLocalAgentDialog";

type SendOutcome =
  | { readonly ok: true }
  | { readonly ok: false; readonly revoked: boolean; readonly message: string };

async function sendJoinedMessageSafe(
  room: JoinedGroupRoom,
  text: string,
  fallbackError: string,
): Promise<SendOutcome> {
  try {
    await sendJoinedGroupMessage({ room, text });
    return { ok: true };
  } catch (err) {
    if (isJoinedGroupClientError(err)) {
      return {
        ok: false,
        revoked: err.status === 401 || err.status === 403 || err.status === 404,
        message: err.message,
      };
    }
    return { ok: false, revoked: false, message: fallbackError };
  }
}

async function leaveJoinedRoomSafe(room: JoinedGroupRoom): Promise<void> {
  try {
    await leaveJoinedGroupRoom({ room });
  } catch {
    // Still remove locally even if the host already revoked or is unreachable.
  }
}

async function decideApprovalSafe(
  room: JoinedGroupRoom,
  approvalId: string,
  decision: GroupApprovalDecision,
  fallbackError: string,
): Promise<{ readonly ok: true } | { readonly ok: false; readonly message: string }> {
  try {
    await decideJoinedGroupApproval({ room, approvalId, decision });
    return { ok: true };
  } catch (err) {
    return {
      ok: false,
      message: isJoinedGroupClientError(err) ? err.message : fallbackError,
    };
  }
}

export function JoinedGroupView({
  room,
  initialGroup,
  initialIntent,
  onOpenMobileRooms,
  onRemoved,
}: {
  readonly room: JoinedGroupRoom;
  readonly initialGroup: GroupGuestView | null;
  readonly initialIntent?: JoinGroupIntent | undefined;
  readonly onOpenMobileRooms: () => void;
  readonly onRemoved: (roomKey: string) => void;
}) {
  const gt = useGT();
  const [group, setGroup] = useState<GroupGuestView | null>(initialGroup);
  const [liveProgressByHandle, setLiveProgressByHandle] = useState<
    ReadonlyMap<string, GroupLiveProgress>
  >(() => new Map());
  const [connectionStatus, setConnectionStatus] =
    useState<JoinedGroupConnectionStatus>("connecting");
  const [revokedReason, setRevokedReason] = useState<string | null>(null);
  const [messageDraft, setMessageDraft] = useState("");
  const [sending, setSending] = useState(false);
  const [leaving, setLeaving] = useState(false);
  const [decidingApprovalId, setDecidingApprovalId] = useState<string | null>(null);
  const [shareAgentOpen, setShareAgentOpen] = useState(
    () => room.allowAgentBridge && initialIntent?.action === "share-agent",
  );
  const messagesEndRef = useRef<HTMLDivElement | null>(null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- subscribe to remote host SSE stream for this joined group room
  useEffect(() => {
    return subscribeJoinedGroupRoom({
      room,
      onStatusChange: (nextStatus) => {
        setConnectionStatus(nextStatus);
      },
      onEvent: (event) => {
        if (event.type === "revoked") {
          setRevokedReason(event.reason);
          setConnectionStatus("revoked");
          setLiveProgressByHandle(new Map());
          return;
        }
        setRevokedReason(null);
        if (event.type === "agentProgress") {
          setLiveProgressByHandle((prev) =>
            new Map(prev).set(event.progress.handle.toLowerCase(), event.progress),
          );
          return;
        }
        if (event.type === "messageAdded" && event.message.senderKind === "agent") {
          setLiveProgressByHandle((prev) => {
            const key = event.message.senderHandle.toLowerCase();
            if (!prev.has(key)) return prev;
            const next = new Map(prev);
            next.delete(key);
            return next;
          });
        }
        if (event.type === "snapshot") {
          patchJoinedGroupRoomMeta(room.roomKey, {
            title: event.group.title,
            myHandle: event.member.handle,
            myLabel: event.member.label,
            allowAgentBridge: event.allowAgentBridge,
          });
        } else if (event.type === "updated") {
          patchJoinedGroupRoomMeta(room.roomKey, { title: event.group.title });
        }
        setGroup((prev) => applyGuestStreamEvent(prev, event));
      },
    });
  }, [room]);

  const messageCount = group?.messages.length ?? 0;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keep viewport anchored to newest message in joined room
  useEffect(() => {
    if (messageCount === 0) return;
    const reduceMotion = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;
    messagesEndRef.current?.scrollIntoView({
      behavior: reduceMotion ? "auto" : "smooth",
      block: "end",
    });
  }, [messageCount]);

  const handleSend = async () => {
    const text = messageDraft.trim();
    if (!text || sending || revokedReason !== null) return;
    setSending(true);
    const outcome = await sendJoinedMessageSafe(
      room,
      text,
      gt`Could not send message to remote host.`,
    );
    setSending(false);
    if (outcome.ok) {
      setMessageDraft("");
      return;
    }
    if (outcome.revoked) {
      setRevokedReason(outcome.message);
      setConnectionStatus("revoked");
      return;
    }
    toastManager.add({
      type: "error",
      title: gt`Failed to send message.`,
      description: outcome.message,
    });
  };

  const handleLeave = async () => {
    if (leaving) return;
    const title = group?.title ?? room.title;
    const confirmed =
      (await requestConfirmDialog(
        gt`Leave group "${{ title }}"? Your invite token will no longer grant access.`,
        { variant: "destructive", initialFocus: "cancel" },
      )) ?? false;
    if (!confirmed) return;
    setLeaving(true);
    await leaveJoinedRoomSafe(room);
    deleteJoinedGroupRoom(room.roomKey);
    setLeaving(false);
    toastManager.add({ type: "success", title: gt`Left group` });
    onRemoved(room.roomKey);
  };

  const handleDecideApproval = async (approvalId: string, decision: GroupApprovalDecision) => {
    if (decidingApprovalId !== null) return;
    setDecidingApprovalId(approvalId);
    const outcome = await decideApprovalSafe(
      room,
      approvalId,
      decision,
      gt`Could not send approval decision.`,
    );
    setDecidingApprovalId(null);
    if (!outcome.ok) {
      toastManager.add({
        type: "error",
        title: gt`Approval failed`,
        description: outcome.message,
      });
    }
  };

  const handleForgetRevoked = () => {
    deleteJoinedGroupRoom(room.roomKey);
    onRemoved(room.roomKey);
  };

  const hostLabel = formatGroupHostLabel(room.hostBaseUrl);
  const displayTitle = group?.title ?? room.title;

  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border px-4 py-2.5">
        <div className="flex min-w-0 items-center gap-2">
          <Button
            size="xs"
            variant="ghost"
            className="md:hidden"
            aria-label={gt`Toggle rooms`}
            onClick={onOpenMobileRooms}
          >
            <PanelLeftIcon className="size-4" />
          </Button>
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="truncate font-medium text-sm">{displayTitle}</h2>
              <span
                className={`size-2 rounded-full ${
                  connectionStatus === "connected"
                    ? "bg-success"
                    : connectionStatus === "revoked"
                      ? "bg-destructive"
                      : "bg-warning"
                }`}
                aria-label={connectionStatus}
              />
              <Badge size="sm" variant="outline">
                <GlobeIcon className="mr-1 size-3" />
                {hostLabel}
              </Badge>
              <Badge size="sm" variant="secondary">
                <Var>{`@${room.myHandle}`}</Var>
              </Badge>
            </div>
            {group ? (
              <div className="mt-1 flex flex-wrap gap-1.5">
                {group.participants.map((p) => (
                  <GroupParticipantPill
                    key={p.handle}
                    participant={p}
                    busy={group.busyHandles.includes(p.handle)}
                  />
                ))}
              </div>
            ) : null}
          </div>
        </div>
        <div className="flex items-center gap-1.5">
          {room.allowAgentBridge && revokedReason === null ? (
            <Button size="xs" variant="outline" onClick={() => setShareAgentOpen(true)}>
              <LaptopIcon className="size-3.5" />
              <T>Share my agent</T>
            </Button>
          ) : null}
          {revokedReason !== null ? (
            <Button size="xs" variant="destructive-outline" onClick={handleForgetRevoked}>
              <Trash2Icon className="size-3.5" />
              <T>Remove from list</T>
            </Button>
          ) : (
            <Button
              size="xs"
              variant="outline"
              disabled={leaving}
              onClick={() => void handleLeave()}
            >
              {leaving ? <Spinner size="sm" /> : <LogOutIcon className="size-3.5" />}
              <T>Leave</T>
            </Button>
          )}
        </div>
      </div>

      {revokedReason !== null ? (
        <div className="flex items-center justify-between gap-3 border-b border-destructive/30 bg-destructive/10 px-4 py-2.5 text-xs text-destructive">
          <div className="flex items-center gap-2">
            <ShieldAlertIcon className="size-4 shrink-0" />
            <span>{revokedReason}</span>
          </div>
          <Button size="xs" variant="destructive-outline" onClick={handleForgetRevoked}>
            <T>Remove</T>
          </Button>
        </div>
      ) : null}

      <div className="flex-1 overflow-y-auto p-4">
        {group === null ? (
          <div className="flex h-full flex-col items-center justify-center gap-2 text-xs text-muted-foreground">
            {revokedReason === null ? (
              <>
                <Spinner />
                <p>
                  <T>Connecting to remote group...</T>
                </p>
              </>
            ) : (
              <p>{revokedReason}</p>
            )}
          </div>
        ) : (
          <>
            <GroupMessageList
              messages={group.messages}
              participants={group.participants}
              busyHandles={group.busyHandles}
              liveProgress={[...liveProgressByHandle.values()]}
              pendingApprovals={group.pendingApprovals}
              currentMemberHandle={room.myHandle}
              currentMemberId={room.memberId}
              decidingApprovalId={decidingApprovalId}
              onDecideApproval={(approvalId, decision) =>
                void handleDecideApproval(approvalId, decision)
              }
              requireExplicitMention={group.requireExplicitMention}
            />
            <div ref={messagesEndRef} />
          </>
        )}
      </div>

      {group !== null && revokedReason === null ? (
        <GroupMentionComposer
          value={messageDraft}
          onChange={setMessageDraft}
          onSend={() => void handleSend()}
          sending={sending}
          participants={group.participants}
          members={group.members}
          currentMemberHandle={room.myHandle}
          requireExplicitMention={group.requireExplicitMention}
        />
      ) : null}

      <ShareLocalAgentDialog
        open={shareAgentOpen}
        onOpenChange={setShareAgentOpen}
        room={room}
        {...(initialIntent?.suggestedAgentHandle !== undefined
          ? { suggestedHandle: initialIntent.suggestedAgentHandle }
          : {})}
        {...(initialIntent?.suggestedRolePrompt !== undefined
          ? { suggestedRolePrompt: initialIntent.suggestedRolePrompt }
          : {})}
      />
    </>
  );
}
