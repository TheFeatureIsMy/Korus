import { useAtomValue } from "@effect/atom-react";
import {
  applyGuestStreamEvent,
  decideJoinedGroupApproval,
  isJoinedGroupClientError,
  leaveJoinedGroupRoom,
  redeemGroupInvite,
  sendJoinedGroupMessage,
  subscribeJoinedGroupRoom,
} from "@t3tools/client-runtime/groups/guest-room-client";
import {
  formatGroupHostLabel,
  type JoinedGroupRoom,
  parseStoredJoinedGroupRooms,
  removeJoinedGroupRoom,
  updateJoinedGroupRoomMeta,
  upsertJoinedGroupRoom,
} from "@t3tools/client-runtime/groups/joined-rooms";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import {
  AuthAccessWriteScope,
  AuthOrchestrationOperateScope,
  type GroupGuestView,
  type GroupId,
} from "@t3tools/contracts";
import {
  buildGroupInviteUrl,
  normalizeGroupHandleInput,
  parseGroupInviteUrl,
} from "@t3tools/shared/groupInviteUrl";
import { AsyncResult } from "effect/reactivity";
import { msg } from "gt-i18n";
import { useEffect, useRef, useState } from "react";

import { useMessages } from "../../i18n/messages.ts";
import { copyText, t3Platform } from "../../platform/native.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { serverEnvironment, useEnvironmentScope } from "../../state/server.ts";
import { GroupedRow, GroupedSection } from "../../ui/Grouped.tsx";
import { showAlert } from "../../ui/uikit.ts";
import { ActionRow, FieldRow, Note, SettingsPage, TextBlock } from "./controls.tsx";
import { type SettingsTarget, settingsTargetsAtom } from "./EnvironmentPicker.tsx";

const NITRO_JOINED_ROOMS_KEY = "korus.joinedGroupRooms.v1";
const NITRO_SHARE_BASE_URL_KEY = "korus.groupShareBaseUrl.v1";

function loadNitroJoinedRooms(): ReadonlyArray<JoinedGroupRoom> {
  try {
    return parseStoredJoinedGroupRooms(t3Platform().getSecureItem(NITRO_JOINED_ROOMS_KEY) ?? null);
  } catch {
    return [];
  }
}

function saveNitroJoinedRooms(rooms: ReadonlyArray<JoinedGroupRoom>): void {
  try {
    t3Platform().setSecureItem(NITRO_JOINED_ROOMS_KEY, JSON.stringify(rooms));
  } catch {}
}

function loadNitroShareBaseUrl(): string {
  try {
    return t3Platform().getSecureItem(NITRO_SHARE_BASE_URL_KEY)?.trim() ?? "";
  } catch {
    return "";
  }
}

function saveNitroShareBaseUrl(baseUrl: string): void {
  const trimmed = baseUrl.trim().replace(/\/+$/u, "");
  try {
    t3Platform().setSecureItem(NITRO_SHARE_BASE_URL_KEY, trimmed);
  } catch {}
}

export function GroupChatScreen() {
  const m = useMessages();
  const targets = useAtomValue(settingsTargetsAtom);
  const [joinedRooms, setJoinedRooms] =
    useState<ReadonlyArray<JoinedGroupRoom>>(loadNitroJoinedRooms);
  const [selectedJoinedKey, setSelectedJoinedKey] = useState<string | null>(null);
  const [inviteUrlDraft, setInviteUrlDraft] = useState("");
  const [displayNameDraft, setDisplayNameDraft] = useState("");
  const [handleDraft, setHandleDraft] = useState("");
  const [joinFormResetKey, setJoinFormResetKey] = useState(0);
  const [joining, setJoining] = useState(false);

  const selectedJoined =
    joinedRooms.find((room) => room.roomKey === selectedJoinedKey) ?? joinedRooms[0] ?? null;
  const parsedInvite = parseGroupInviteUrl(inviteUrlDraft);

  const handleJoin = async () => {
    if (!parsedInvite || joining) return;
    setJoining(true);
    try {
      const cleanedHandle = normalizeGroupHandleInput(handleDraft);
      const trimmedName = displayNameDraft.trim();
      const result = await redeemGroupInvite({
        baseUrl: parsedInvite.baseUrl,
        inviteId: parsedInvite.inviteId,
        token: parsedInvite.token,
        ...(trimmedName ? { label: trimmedName } : {}),
        ...(cleanedHandle ? { handle: cleanedHandle } : {}),
      });
      const next = upsertJoinedGroupRoom(joinedRooms, result.room);
      saveNitroJoinedRooms(next);
      setJoinedRooms(next);
      setSelectedJoinedKey(result.room.roomKey);
      setInviteUrlDraft("");
      setDisplayNameDraft("");
      setHandleDraft("");
      setJoinFormResetKey((n) => n + 1);
    } catch (err) {
      const message = isJoinedGroupClientError(err)
        ? err.message
        : m(msg("Could not connect to the host server."));
      await showAlert(m(msg("Could not join group")), message, [{ title: m(msg("Done")) }]);
    } finally {
      setJoining(false);
    }
  };

  return (
    <SettingsPage>
      <GroupedSection
        title={m(msg("Joined groups"))}
        footer={m(msg("Paste an invite link to join another host's collaborative group."))}
      >
        {joinedRooms.length === 0 ? (
          <GroupedRow title={m(msg("No joined groups yet"))} />
        ) : (
          joinedRooms.map((room) => (
            <GroupedRow
              key={room.roomKey}
              title={room.title}
              detail={`${formatGroupHostLabel(room.hostBaseUrl)} · @${room.myHandle}`}
              onPress={() => setSelectedJoinedKey(room.roomKey)}
            />
          ))
        )}
        <FieldRow
          key={`invite-url-${joinFormResetKey}`}
          placeholder="https://host.example/group-guest?invite=...#token=..."
          defaultValue={inviteUrlDraft}
          onChange={setInviteUrlDraft}
        />
        <FieldRow
          key={`display-name-${joinFormResetKey}`}
          placeholder={m(msg("Display name (optional)"))}
          defaultValue={displayNameDraft}
          onChange={setDisplayNameDraft}
        />
        <FieldRow
          key={`handle-${joinFormResetKey}`}
          placeholder={m(msg("@handle (optional)"))}
          defaultValue={handleDraft}
          onChange={setHandleDraft}
        />
        <ActionRow
          icon="link.badge.plus"
          title={m(msg("Join group"))}
          busy={joining}
          disabled={!parsedInvite}
          onPress={() => void handleJoin()}
        />
      </GroupedSection>

      {selectedJoined ? (
        <NitroJoinedGroupSection
          key={selectedJoined.roomKey}
          room={selectedJoined}
          onMetaUpdate={(patch) => {
            const next = updateJoinedGroupRoomMeta(joinedRooms, selectedJoined.roomKey, patch);
            if (next !== joinedRooms) {
              saveNitroJoinedRooms(next);
              setJoinedRooms(next);
            }
          }}
          onRemoved={(roomKey) => {
            const next = removeJoinedGroupRoom(joinedRooms, roomKey);
            saveNitroJoinedRooms(next);
            setJoinedRooms(next);
            setSelectedJoinedKey(null);
          }}
        />
      ) : null}

      {targets.length === 0 ? <Note>{m(msg("Select a connected environment."))}</Note> : null}
      {targets.map((target) => (
        <EnvironmentGroupsSection key={target.environmentId} target={target} />
      ))}
    </SettingsPage>
  );
}

function NitroJoinedGroupSection(props: {
  readonly room: JoinedGroupRoom;
  readonly onMetaUpdate: (patch: {
    readonly title?: string;
    readonly myHandle?: JoinedGroupRoom["myHandle"];
    readonly myLabel?: string;
    readonly allowAgentBridge?: boolean;
  }) => void;
  readonly onRemoved: (roomKey: string) => void;
}) {
  const { room, onMetaUpdate, onRemoved } = props;
  const m = useMessages();
  const [group, setGroup] = useState<GroupGuestView | null>(null);
  const [revokedReason, setRevokedReason] = useState<string | null>(null);
  const [draft, setDraft] = useState("");
  const [draftResetKey, setDraftResetKey] = useState(0);
  const [sending, setSending] = useState(false);
  const onMetaUpdateRef = useRef(onMetaUpdate);
  useEffect(() => {
    onMetaUpdateRef.current = onMetaUpdate;
  }, [onMetaUpdate]);

  useEffect(() => {
    return subscribeJoinedGroupRoom({
      room,
      onEvent: (event) => {
        if (event.type === "revoked") {
          setRevokedReason(event.reason);
          return;
        }
        setRevokedReason(null);
        if (event.type === "snapshot") {
          onMetaUpdateRef.current({
            title: event.group.title,
            myHandle: event.member.handle,
            myLabel: event.member.label,
            allowAgentBridge: event.allowAgentBridge,
          });
        } else if (event.type === "updated") {
          onMetaUpdateRef.current({ title: event.group.title });
        }
        setGroup((prev) => applyGuestStreamEvent(prev, event));
      },
    });
  }, [room]);

  const sendMessage = async () => {
    const text = draft.trim();
    if (!text || sending || revokedReason !== null) return;
    setSending(true);
    try {
      await sendJoinedGroupMessage({ room, text });
      setDraft("");
      setDraftResetKey((n) => n + 1);
    } catch (err) {
      if (
        isJoinedGroupClientError(err) &&
        (err.status === 401 || err.status === 403 || err.status === 404)
      ) {
        setRevokedReason(err.message);
      }
    } finally {
      setSending(false);
    }
  };

  const leaveGroup = async () => {
    await leaveJoinedGroupRoom({ room }).catch(() => {});
    onRemoved(room.roomKey);
  };

  return (
    <GroupedSection title={`${group?.title ?? room.title} · @${room.myHandle}`}>
      {revokedReason !== null ? <Note tone="danger">{revokedReason}</Note> : null}
      {(group?.pendingApprovals ?? []).map((approval) => {
        const isOwner = approval.ownerMemberId === room.memberId;
        return (
          <TextBlock
            key={approval.approvalId}
            title={`@${approval.participantHandle} · ${
              isOwner ? m(msg("Approval required")) : m(msg("Waiting for agent owner"))
            }`}
            lines={[approval.title]}
          />
        );
      })}
      {(group?.pendingApprovals ?? []).flatMap((approval) =>
        approval.ownerMemberId === room.memberId
          ? [
              <ActionRow
                key={`${approval.approvalId}:accept`}
                icon="checkmark.circle"
                title={m(msg`Approve @${{ handle: approval.participantHandle }}`)}
                onPress={() =>
                  void decideJoinedGroupApproval({
                    room,
                    approvalId: approval.approvalId,
                    decision: "accept",
                  }).catch(() => {})
                }
              />,
              <ActionRow
                key={`${approval.approvalId}:decline`}
                icon="xmark.circle"
                title={m(msg`Decline @${{ handle: approval.participantHandle }}`)}
                onPress={() =>
                  void decideJoinedGroupApproval({
                    room,
                    approvalId: approval.approvalId,
                    decision: "decline",
                  }).catch(() => {})
                }
              />,
            ]
          : [],
      )}
      {(group?.messages ?? []).slice(-10).map((message) => (
        <TextBlock
          key={message.id}
          title={`${message.senderLabel} (@${message.senderHandle})`}
          lines={[
            message.text,
            ...(message.diffSummary
              ? [
                  `${message.diffSummary.filesChanged} files · +${message.diffSummary.insertions} / -${message.diffSummary.deletions}`,
                ]
              : []),
          ]}
        />
      ))}
      {revokedReason === null ? (
        <>
          <FieldRow
            key={`joined-draft-${draftResetKey}`}
            placeholder={m(msg("Message group (use @handle)…"))}
            defaultValue={draft}
            onChange={setDraft}
          />
          <ActionRow
            icon="paperplane"
            title={m(msg("Send message"))}
            busy={sending}
            disabled={draft.trim().length === 0}
            onPress={() => void sendMessage()}
          />
        </>
      ) : null}
      <ActionRow
        icon="rectangle.portrait.and.arrow.right"
        title={revokedReason !== null ? m(msg("Remove from list")) : m(msg("Leave group"))}
        onPress={() => void leaveGroup()}
      />
    </GroupedSection>
  );
}

function EnvironmentGroupsSection(props: { readonly target: SettingsTarget }) {
  const { target } = props;
  const m = useMessages();
  const canWrite = useEnvironmentScope(target.environmentId, AuthOrchestrationOperateScope);
  const canInvite = useEnvironmentScope(target.environmentId, AuthAccessWriteScope);
  const groupsResult = useAtomValue(
    serverEnvironment.groupThreads({ environmentId: target.environmentId, input: {} }),
  );
  const tunnelResult = useAtomValue(
    serverEnvironment.quickTunnelStatus({ environmentId: target.environmentId, input: {} }),
  );
  const groups = AsyncResult.getOrElse(groupsResult, () => undefined)?.groups ?? [];
  const tunnelPublicUrl = AsyncResult.getOrElse(tunnelResult, () => undefined)?.publicUrl ?? "";
  const [selectedGroupId, setSelectedGroupId] = useState<GroupId | null>(null);
  const [shareBaseUrl, setShareBaseUrl] = useState(loadNitroShareBaseUrl);
  const [draft, setDraft] = useState("");
  const [sending, setSending] = useState(false);
  const [inviting, setInviting] = useState(false);

  const selected = groups.find((group) => group.groupId === selectedGroupId) ?? groups[0] ?? null;
  const effectiveBaseUrl = shareBaseUrl.trim() || tunnelPublicUrl.trim();

  const createInvite = async (action?: "share-agent") => {
    if (!selected || inviting) return;
    setInviting(true);
    try {
      const res = await runAtomCommand(
        appAtomRegistry,
        serverEnvironment.groupThreadsInviteCreate,
        {
          environmentId: target.environmentId,
          input: { groupId: selected.groupId, allowAgentBridge: true, maxUses: 1 },
        },
      );
      if (res._tag === "Success") {
        const resolvedBase = effectiveBaseUrl || res.value.recommendedBaseUrl?.trim() || "";
        if (resolvedBase && /^https?:\/\//i.test(resolvedBase)) {
          const fullUrl = buildGroupInviteUrl(
            resolvedBase,
            res.value.invite.inviteId,
            res.value.inviteToken,
            action ? { action } : undefined,
          );
          copyText(fullUrl);
          await showAlert(
            action === "share-agent"
              ? m(msg("Agent pull link copied"))
              : m(msg("Group invite copied")),
            fullUrl,
            [{ title: m(msg("Done")) }],
          );
        } else {
          await showAlert(
            m(msg("Set reachable host URL")),
            m(
              msg(
                "Enter your reachable HTTPS host URL (for example https://korus.example.com) first so the invite link includes your domain.",
              ),
            ),
            [{ title: m(msg("Done")) }],
          );
        }
      }
    } finally {
      setInviting(false);
    }
  };

  const decideHostApproval = async (approvalId: string, decision: "accept" | "decline") => {
    if (!selected) return;
    await runAtomCommand(appAtomRegistry, serverEnvironment.groupThreadsApprovalDecide, {
      environmentId: target.environmentId,
      input: { groupId: selected.groupId, approvalId, decision },
    });
  };

  const revokeInvite = async (inviteId: string) => {
    if (!selected) return;
    await runAtomCommand(appAtomRegistry, serverEnvironment.groupThreadsInviteRevoke, {
      environmentId: target.environmentId,
      input: { groupId: selected.groupId, inviteId },
    });
  };

  const removeMember = async (memberId: string) => {
    if (!selected) return;
    await runAtomCommand(appAtomRegistry, serverEnvironment.groupThreadsMemberRemove, {
      environmentId: target.environmentId,
      input: { groupId: selected.groupId, memberId },
    });
  };

  const sendMessage = async () => {
    const text = draft.trim();
    if (!selected || !text || sending) return;
    setSending(true);
    try {
      await runAtomCommand(appAtomRegistry, serverEnvironment.groupThreadsSend, {
        environmentId: target.environmentId,
        input: { groupId: selected.groupId, text },
      });
      setDraft("");
    } finally {
      setSending(false);
    }
  };

  const activeInvites = selected?.invites.filter((inv) => inv.revokedAt === undefined) ?? [];

  return (
    <>
      <GroupedSection
        title={m(msg`Agent groups · ${{ label: target.label }}`)}
        footer={m(msg("Multi-agent group conversations synced with your environment."))}
      >
        {groups.length === 0 ? (
          <GroupedRow title={m(msg("No groups yet"))} />
        ) : (
          groups.map((group) => (
            <GroupedRow
              key={group.groupId}
              title={group.title}
              detail={`${group.members.length} · ${group.participants.length} · ${group.messages.length}`}
              onPress={() => setSelectedGroupId(group.groupId)}
            />
          ))
        )}
      </GroupedSection>
      {selected ? (
        <GroupedSection title={selected.title}>
          {selected.pendingApprovals.map((approval) => (
            <TextBlock
              key={approval.approvalId}
              title={`@${approval.participantHandle} · ${
                approval.ownerMemberId === "owner"
                  ? m(msg("Approval required"))
                  : m(msg("Waiting for agent owner"))
              }`}
              lines={[approval.title]}
            />
          ))}
          {canWrite
            ? selected.pendingApprovals.flatMap((approval) =>
                approval.ownerMemberId === "owner"
                  ? [
                      <ActionRow
                        key={`${approval.approvalId}:accept`}
                        icon="checkmark.circle"
                        title={m(msg`Approve @${{ handle: approval.participantHandle }}`)}
                        onPress={() => void decideHostApproval(approval.approvalId, "accept")}
                      />,
                      <ActionRow
                        key={`${approval.approvalId}:decline`}
                        icon="xmark.circle"
                        title={m(msg`Decline @${{ handle: approval.participantHandle }}`)}
                        onPress={() => void decideHostApproval(approval.approvalId, "decline")}
                      />,
                    ]
                  : [],
              )
            : null}
          {selected.messages.slice(-8).map((message) => (
            <TextBlock key={message.id} title={message.senderLabel} lines={[message.text]} />
          ))}
          {canWrite ? (
            <>
              <FieldRow
                placeholder={m(msg("Message group (use @handle)…"))}
                defaultValue={draft}
                onChange={setDraft}
              />
              <ActionRow
                icon="paperplane"
                title={m(msg("Send message"))}
                busy={sending}
                disabled={draft.trim().length === 0}
                onPress={() => void sendMessage()}
              />
            </>
          ) : null}
          {canInvite ? (
            <>
              <FieldRow
                placeholder="https://your-vps.example.com"
                defaultValue={effectiveBaseUrl}
                onChange={(next) => {
                  setShareBaseUrl(next);
                  saveNitroShareBaseUrl(next);
                }}
              />
              <ActionRow
                icon="person.badge.plus"
                title={m(msg("Create single-use invite link"))}
                busy={inviting}
                onPress={() => void createInvite()}
              />
              <ActionRow
                icon="cpu"
                title={m(msg("Create teammate agent pull link"))}
                busy={inviting}
                onPress={() => void createInvite("share-agent")}
              />
              {selected.members
                .filter((member) => member.role !== "owner")
                .map((member) => (
                  <ActionRow
                    key={member.memberId}
                    icon="person.badge.minus"
                    title={m(msg`Remove ${{ name: `${member.label} (@${member.handle})` }}`)}
                    onPress={() => void removeMember(member.memberId)}
                  />
                ))}
              {activeInvites.map((inv) => (
                <ActionRow
                  key={inv.inviteId}
                  icon="xmark.circle"
                  title={m(
                    msg`Revoke invite ${{ label: `${inv.presetLabel ?? inv.inviteId} (${inv.redeemedCount}/${inv.maxUses})` }}`,
                  )}
                  onPress={() => void revokeInvite(inv.inviteId)}
                />
              ))}
            </>
          ) : null}
        </GroupedSection>
      ) : null}
    </>
  );
}
