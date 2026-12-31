import { RegistryContext, useAtomValue } from "@effect/atom-react";
import {
  applyGuestStreamEvent,
  decideJoinedGroupApproval,
  isJoinedGroupClientError,
  type JoinedGroupConnectionStatus,
  leaveJoinedGroupRoom,
  redeemGroupInvite,
  sendJoinedGroupMessage,
  subscribeJoinedGroupRoom,
} from "@t3tools/client-runtime/groups/guest-room-client";
import {
  formatGroupHostLabel,
  type JoinedGroupRoom,
} from "@t3tools/client-runtime/groups/joined-rooms";
import { AsyncResult } from "effect/reactivity";
import {
  AuthAccessWriteScope,
  AuthOrchestrationOperateScope,
  type GroupApprovalDecision,
  type GroupGuestView,
  type GroupId,
  type GroupInviteCreateResult,
  type GroupLiveProgress,
  type GroupMessage,
  type GroupParticipantDraft,
  type GroupThread,
  type GroupThreadSubscribeEvent,
  type ProjectId,
  type ProviderDriverKind,
  type ProviderInstanceId,
} from "@t3tools/contracts";
import {
  buildGroupInviteUrl,
  normalizeGroupHandleInput,
  parseGroupInviteUrl,
} from "@t3tools/shared/groupInviteUrl";
import { CameraView, useCameraPermissions } from "expo-camera";
import * as Clipboard from "expo-clipboard";
import { msg, T, useGT, useMessages, Var } from "gt-react-native";
import { useContext, useEffect, useMemo, useRef, useState } from "react";
import { Platform, Pressable, Share, TextInput, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import * as Dialog from "../../components/ui/Dialog";
import { ListActionRow } from "../../components/ui/ListActionRow";
import { ScreenScrollView } from "../../components/ui/ScreenScrollView";
import { useProjects } from "../../state/entities";
import { environmentPresentations } from "../../state/presentation";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { useEnvironmentsWithScope } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
import { useSettingsEnvironmentMenu } from "../settings/components/SettingsEnvironmentFilterHeader";
import { SettingsScreen } from "../settings/components/SettingsScreen";
import { SettingsSection } from "../settings/components/SettingsSection";
import {
  useSettingsEnvironmentFilter,
  type SettingsTarget,
} from "../settings/settings-environment-filter";
import { GroupQrCode } from "./GroupQrCode";
import {
  deleteMobileJoinedGroupRoom,
  loadMobileGroupShareBaseUrl,
  loadMobileJoinedGroupRooms,
  patchMobileJoinedGroupRoom,
  saveMobileGroupShareBaseUrl,
  saveMobileJoinedGroupRoom,
} from "./joinedGroupStorage";

export function GroupChatRouteScreen() {
  const gt = useGT();
  const environmentMenu = useSettingsEnvironmentMenu();
  const { selectedTargets } = useSettingsEnvironmentFilter();
  const permitted = useEnvironmentsWithScope(selectedTargets, AuthOrchestrationOperateScope);
  const canInvite = useEnvironmentsWithScope(selectedTargets, AuthAccessWriteScope);
  const insets = useSafeAreaInsets();

  const [joinedRooms, setJoinedRooms] = useState<ReadonlyArray<JoinedGroupRoom>>([]);
  const [selectedJoinedKey, setSelectedJoinedKey] = useState<string | null>(null);
  const [initialJoinedView, setInitialJoinedView] = useState<{
    readonly roomKey: string;
    readonly group: GroupGuestView;
    readonly intent?: MobileJoinIntent;
  } | null>(null);
  const [joinFormOpen, setJoinFormOpen] = useState(false);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- hydrate joined group rooms persisted in SecureStore on mount
  useEffect(() => {
    let active = true;
    void loadMobileJoinedGroupRooms().then((rooms) => {
      if (active) setJoinedRooms(rooms);
    });
    return () => {
      active = false;
    };
  }, []);

  const activeJoinedRoom =
    selectedJoinedKey !== null
      ? (joinedRooms.find((r) => r.roomKey === selectedJoinedKey) ?? null)
      : null;

  return (
    <SettingsScreen title={gt`Agent Groups`} menus={[environmentMenu]}>
      <ScreenScrollView
        className="flex-1"
        contentInsetAdjustmentBehavior="automatic"
        contentContainerClassName="gap-6 px-5 pt-4"
        contentContainerStyle={{ paddingBottom: Math.max(insets.bottom, 18) + 18 }}
      >
        <SettingsSection title={gt`Joined Groups`}>
          <View className="gap-2">
            {joinedRooms.map((room) => (
              <ListActionRow
                key={room.roomKey}
                label={room.title}
                description={`${formatGroupHostLabel(room.hostBaseUrl)} · @${room.myHandle}`}
                onPress={() => setSelectedJoinedKey(room.roomKey)}
              />
            ))}
            <Button
              label={joinFormOpen ? gt`Close join form` : gt`Join group (scan QR or paste link)`}
              onPress={() => setJoinFormOpen((v) => !v)}
            />
          </View>
        </SettingsSection>

        {joinFormOpen ? (
          <JoinGroupCard
            onJoined={(room, group, intent) => {
              void saveMobileJoinedGroupRoom(joinedRooms, room).then((next) => {
                setJoinedRooms(next);
                setInitialJoinedView({
                  roomKey: room.roomKey,
                  group,
                  ...(intent ? { intent } : {}),
                });
                setSelectedJoinedKey(room.roomKey);
                setJoinFormOpen(false);
              });
            }}
          />
        ) : null}

        {activeJoinedRoom !== null ? (
          <JoinedGroupDetailSection
            key={activeJoinedRoom.roomKey}
            room={activeJoinedRoom}
            localEnvironment={selectedTargets[0] ?? null}
            initialGroup={
              initialJoinedView?.roomKey === activeJoinedRoom.roomKey
                ? initialJoinedView.group
                : null
            }
            initialIntent={
              initialJoinedView?.roomKey === activeJoinedRoom.roomKey
                ? initialJoinedView.intent
                : undefined
            }
            onMetaUpdate={(patch) => {
              void patchMobileJoinedGroupRoom(joinedRooms, activeJoinedRoom.roomKey, patch).then(
                setJoinedRooms,
              );
            }}
            onRemoved={(roomKey) => {
              void deleteMobileJoinedGroupRoom(joinedRooms, roomKey).then((next) => {
                setJoinedRooms(next);
                setSelectedJoinedKey(null);
              });
            }}
          />
        ) : null}

        {selectedTargets.length === 0 ? (
          joinedRooms.length === 0 ? (
            <Text className="text-foreground-muted">
              <T>Select a connected environment to host groups, or join one with an invite link.</T>
            </Text>
          ) : null
        ) : (
          selectedTargets.map((environment) => (
            <EnvironmentGroupSection
              key={environment.environmentId}
              environment={environment}
              readOnly={!permitted.has(environment.environmentId)}
              canInvite={canInvite.has(environment.environmentId)}
            />
          ))
        )}
      </ScreenScrollView>
    </SettingsScreen>
  );
}

type MobileRedeemOutcome =
  | { readonly ok: true; readonly room: JoinedGroupRoom; readonly group: GroupGuestView }
  | { readonly ok: false; readonly message: string };

async function redeemMobileGroupInvite(input: {
  readonly baseUrl: string;
  readonly inviteId: string;
  readonly token: string;
  readonly label?: string;
  readonly handle?: string;
  readonly fallbackError: string;
}): Promise<MobileRedeemOutcome> {
  try {
    const result = await redeemGroupInvite({
      baseUrl: input.baseUrl,
      inviteId: input.inviteId,
      token: input.token,
      ...(input.label ? { label: input.label } : {}),
      ...(input.handle ? { handle: input.handle } : {}),
    });
    return { ok: true, room: result.room, group: result.group };
  } catch (err) {
    return {
      ok: false,
      message: isJoinedGroupClientError(err) ? err.message : input.fallbackError,
    };
  }
}

type MobileSendOutcome =
  | { readonly ok: true }
  | { readonly ok: false; readonly revoked: boolean; readonly message: string };

async function sendMobileJoinedMessage(
  room: JoinedGroupRoom,
  text: string,
  fallbackError: string,
): Promise<MobileSendOutcome> {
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

interface MobileJoinIntent {
  readonly action?: "share-agent";
  readonly suggestedAgentHandle?: string;
  readonly suggestedRolePrompt?: string;
}

function JoinGroupCard({
  onJoined,
}: {
  readonly onJoined: (
    room: JoinedGroupRoom,
    group: GroupGuestView,
    intent?: MobileJoinIntent,
  ) => void;
}) {
  const gt = useGT();
  const [inviteUrl, setInviteUrl] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [handleDraft, setHandleDraft] = useState("");
  const [joining, setJoining] = useState(false);
  const [scanning, setScanning] = useState(false);
  const [scannerLocked, setScannerLocked] = useState(false);
  const [cameraPermission, requestCameraPermission] = useCameraPermissions();

  const parsed = parseGroupInviteUrl(inviteUrl);

  const handleOpenScanner = async () => {
    if (scanning) {
      setScanning(false);
      return;
    }
    const perm = cameraPermission?.granted ? cameraPermission : await requestCameraPermission();
    if (!perm.granted) {
      Dialog.alert(
        gt`Camera access needed`,
        gt`Allow camera permission in Settings to scan a group invite QR code.`,
      );
      return;
    }
    setScannerLocked(false);
    setScanning(true);
  };

  const handleJoin = async () => {
    if (!parsed || joining) return;
    setJoining(true);
    const cleanedHandle = normalizeGroupHandleInput(handleDraft);
    const trimmedName = displayName.trim();
    const outcome = await redeemMobileGroupInvite({
      baseUrl: parsed.baseUrl,
      inviteId: parsed.inviteId,
      token: parsed.token,
      ...(trimmedName ? { label: trimmedName } : {}),
      ...(cleanedHandle ? { handle: cleanedHandle } : {}),
      fallbackError: gt`Could not connect to the host server.`,
    });
    setJoining(false);
    if (!outcome.ok) {
      Dialog.alert(gt`Could not join group`, outcome.message);
      return;
    }
    setInviteUrl("");
    setDisplayName("");
    setHandleDraft("");
    const intent: MobileJoinIntent | undefined =
      parsed.action === "share-agent"
        ? {
            action: "share-agent",
            ...(parsed.suggestedAgentHandle
              ? { suggestedAgentHandle: parsed.suggestedAgentHandle }
              : {}),
            ...(parsed.suggestedRolePrompt
              ? { suggestedRolePrompt: parsed.suggestedRolePrompt }
              : {}),
          }
        : undefined;
    onJoined(outcome.room, outcome.group, intent);
  };

  return (
    <View className="gap-3 rounded-2xl border border-border bg-card p-3.5">
      <Text className="text-sm font-semibold text-foreground">
        <T>Join another host&apos;s group</T>
      </Text>
      <Text className="text-xs text-foreground-muted">
        <T>
          Scan the host&apos;s group invite QR code or paste the full invite URL. Access is scoped
          only to that single group.
        </T>
      </Text>

      <Button
        label={scanning ? gt`Close QR scanner` : gt`Scan invite QR code`}
        onPress={() => void handleOpenScanner()}
      />

      {scanning ? (
        <View className="h-56 overflow-hidden rounded-xl border border-border bg-black">
          <CameraView
            style={{ flex: 1 }}
            barcodeScannerSettings={{ barcodeTypes: ["qr"] }}
            onBarcodeScanned={
              scannerLocked
                ? undefined
                : ({ data }) => {
                    const candidate = parseGroupInviteUrl(data);
                    if (!candidate) return;
                    setScannerLocked(true);
                    setInviteUrl(data.trim());
                    setScanning(false);
                  }
            }
          />
        </View>
      ) : null}

      <TextInput
        value={inviteUrl}
        onChangeText={setInviteUrl}
        autoCapitalize="none"
        autoCorrect={false}
        placeholder="https://host.example/group-guest?invite=...#token=..."
        className="rounded-xl border border-input-border bg-input px-3 py-2 text-sm text-foreground"
      />
      {parsed ? (
        <View className="gap-1">
          <Text className="text-xs text-foreground-muted">
            <T>
              Host: <Var>{formatGroupHostLabel(parsed.baseUrl)}</Var>
            </T>
          </Text>
          {parsed.action === "share-agent" ? (
            <Text className="text-xs font-medium text-foreground">
              <T>Agent pull invite: prompts you to share your local agent after joining.</T>
            </Text>
          ) : null}
        </View>
      ) : null}

      <TextInput
        value={displayName}
        onChangeText={setDisplayName}
        placeholder={gt`Display name (optional, e.g. Alice)`}
        className="rounded-xl border border-input-border bg-input px-3 py-2 text-sm text-foreground"
      />
      <TextInput
        value={handleDraft}
        onChangeText={setHandleDraft}
        autoCapitalize="none"
        autoCorrect={false}
        placeholder={gt`@handle (optional, e.g. alice)`}
        className="rounded-xl border border-input-border bg-input px-3 py-2 text-sm text-foreground"
      />

      <Button
        label={joining ? gt`Joining...` : gt`Join group`}
        tone="primary"
        disabled={joining || !parsed}
        onPress={() => void handleJoin()}
      />
    </View>
  );
}

async function decideMobileApproval(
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

function JoinedGroupDetailSection({
  room,
  localEnvironment,
  initialGroup,
  initialIntent,
  onMetaUpdate,
  onRemoved,
}: {
  readonly room: JoinedGroupRoom;
  readonly localEnvironment: SettingsTarget | null;
  readonly initialGroup: GroupGuestView | null;
  readonly initialIntent?: MobileJoinIntent | undefined;
  readonly onMetaUpdate: (patch: {
    readonly title?: string;
    readonly myHandle?: JoinedGroupRoom["myHandle"];
    readonly myLabel?: string;
    readonly allowAgentBridge?: boolean;
  }) => void;
  readonly onRemoved: (roomKey: string) => void;
}) {
  const gt = useGT();
  const [group, setGroup] = useState<GroupGuestView | null>(initialGroup);
  const [liveProgressByHandle, setLiveProgressByHandle] = useState<
    ReadonlyMap<string, GroupLiveProgress>
  >(() => new Map());
  const [status, setStatus] = useState<JoinedGroupConnectionStatus>("connecting");
  const [revokedReason, setRevokedReason] = useState<string | null>(null);
  const [draft, setDraft] = useState("");
  const [sending, setSending] = useState(false);
  const [decidingApprovalId, setDecidingApprovalId] = useState<string | null>(null);
  const [shareOpen, setShareOpen] = useState(() =>
    Boolean(initialIntent?.action === "share-agent" && room.allowAgentBridge),
  );
  const onMetaUpdateRef = useRef(onMetaUpdate);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keep latest metadata callback without restarting SSE subscription
  useEffect(() => {
    onMetaUpdateRef.current = onMetaUpdate;
  }, [onMetaUpdate]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- subscribe to remote group host SSE stream
  useEffect(() => {
    return subscribeJoinedGroupRoom({
      room,
      onStatusChange: setStatus,
      onEvent: (event) => {
        if (event.type === "revoked") {
          setRevokedReason(event.reason);
          setStatus("revoked");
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

  const handleDecideApproval = async (approvalId: string, decision: GroupApprovalDecision) => {
    if (decidingApprovalId !== null) return;
    setDecidingApprovalId(approvalId);
    const outcome = await decideMobileApproval(
      room,
      approvalId,
      decision,
      gt`Could not submit approval decision.`,
    );
    setDecidingApprovalId(null);
    if (!outcome.ok) {
      Dialog.alert(gt`Approval failed`, outcome.message);
    }
  };

  const handleSend = async () => {
    const text = draft.trim();
    if (!text || sending || revokedReason !== null) return;
    setSending(true);
    const outcome = await sendMobileJoinedMessage(room, text, gt`Could not reach host server.`);
    setSending(false);
    if (outcome.ok) {
      setDraft("");
      return;
    }
    if (outcome.revoked) {
      setRevokedReason(outcome.message);
      setStatus("revoked");
      return;
    }
    Dialog.alert(gt`Failed to send message`, outcome.message);
  };

  const handleLeave = () => {
    Dialog.confirm({
      title: gt`Leave group`,
      message: gt`Leave "${group?.title ?? room.title}"? You will need a new invite link to rejoin.`,
      confirmText: gt`Leave`,
      destructive: true,
      onConfirm: () => {
        void leaveJoinedGroupRoom({ room })
          .catch(() => {})
          .finally(() => onRemoved(room.roomKey));
      },
    });
  };

  return (
    <SettingsSection
      title={`${group?.title ?? room.title} · ${formatGroupHostLabel(room.hostBaseUrl)}`}
    >
      <View className="gap-3">
        <View className="flex-row flex-wrap items-center gap-1.5">
          <View className="rounded-full border border-border bg-card px-2.5 py-1">
            <Text className="text-xs text-foreground-muted">
              @{room.myHandle} · {status}
            </Text>
          </View>
          {group?.participants.map((p) => (
            <Pressable
              key={p.handle}
              onPress={() => setDraft((prev) => `${prev ? `${prev} ` : ""}@${p.handle} `)}
              className="rounded-full border border-border bg-card px-2.5 py-1"
            >
              <Text className="text-xs font-medium text-foreground">
                @{p.handle}
                {p.kind === "remote-bridge" ? (p.bridgeStatus === "online" ? " ●" : " ○") : ""}
              </Text>
            </Pressable>
          ))}
          {room.allowAgentBridge && revokedReason === null ? (
            <Pressable
              onPress={() => setShareOpen((v) => !v)}
              className="rounded-full border border-border bg-card px-2.5 py-1"
            >
              <Text className="text-xs font-medium text-foreground">
                {shareOpen ? gt`Hide share agent` : gt`Share my agent`}
              </Text>
            </Pressable>
          ) : null}
          <Pressable
            onPress={revokedReason !== null ? () => onRemoved(room.roomKey) : handleLeave}
            className="ml-auto rounded-full border border-danger/40 px-2.5 py-1"
          >
            <Text className="text-xs text-danger-foreground">
              {revokedReason !== null ? gt`Remove` : gt`Leave`}
            </Text>
          </Pressable>
        </View>

        {shareOpen ? (
          localEnvironment !== null ? (
            <MobileShareLocalAgentCard
              environment={localEnvironment}
              room={room}
              initialHandle={initialIntent?.suggestedAgentHandle}
              initialRolePrompt={initialIntent?.suggestedRolePrompt}
            />
          ) : (
            <View className="gap-1.5 rounded-2xl border border-border bg-card p-3">
              <Text className="text-xs font-semibold text-foreground">
                <T>No local host connected</T>
              </Text>
              <Text className="text-xs text-foreground-muted">
                <T>
                  Connect your own Korus host in Settings first, then tap Share my agent to bridge
                  your local agent into this group.
                </T>
              </Text>
            </View>
          )
        ) : null}

        {revokedReason !== null ? (
          <View className="rounded-2xl border border-danger/40 bg-card px-3 py-2.5">
            <Text className="text-xs text-danger-foreground">{revokedReason}</Text>
          </View>
        ) : null}

        {(group?.pendingApprovals ?? []).map((approval) => {
          const isOwner = approval.ownerMemberId === room.memberId;
          const deciding = decidingApprovalId === approval.approvalId;
          return (
            <View
              key={approval.approvalId}
              className="gap-2 rounded-2xl border border-warning/50 bg-card p-3"
            >
              <Text className="text-xs font-semibold text-foreground">
                @{approval.participantHandle} · {gt`Approval required`}
              </Text>
              <Text className="text-sm text-foreground">{approval.title}</Text>
              {approval.detail ? (
                <Text className="text-xs text-foreground-muted">{approval.detail}</Text>
              ) : null}
              {isOwner ? (
                <View className="flex-row gap-2">
                  <View className="flex-1">
                    <Button
                      label={gt`Approve`}
                      tone="primary"
                      fullWidth
                      disabled={deciding}
                      onPress={() => void handleDecideApproval(approval.approvalId, "accept")}
                    />
                  </View>
                  <View className="flex-1">
                    <Button
                      label={gt`Decline`}
                      fullWidth
                      disabled={deciding}
                      onPress={() => void handleDecideApproval(approval.approvalId, "decline")}
                    />
                  </View>
                </View>
              ) : (
                <Text className="text-xs text-foreground-muted">
                  <T>Waiting for agent owner to approve.</T>
                </Text>
              )}
            </View>
          );
        })}

        {[...liveProgressByHandle.values()].map((item) => (
          <View
            key={item.dispatchId}
            className="gap-1 rounded-2xl border border-border bg-muted/30 px-3 py-2"
          >
            <Text className="text-xs font-semibold text-foreground">
              @{item.handle}
              {item.activity ? ` · ${item.activity}` : ""}
            </Text>
            {item.text ? (
              <Text numberOfLines={4} className="text-xs text-foreground-muted">
                {item.text}
              </Text>
            ) : null}
          </View>
        ))}

        <View className="gap-2">
          {group === null ? (
            <Text className="text-xs text-foreground-muted">
              <T>Connecting to remote group...</T>
            </Text>
          ) : group.messages.length === 0 ? (
            <Text className="text-xs text-foreground-muted">
              <T>No messages yet. Say hi or @mention an agent.</T>
            </Text>
          ) : (
            group.messages.map((message) => (
              <View
                key={message.id}
                className={`gap-1 rounded-2xl border border-border px-3 py-2.5 ${
                  message.senderKind === "system" ? "bg-muted/40" : "bg-card"
                }`}
              >
                <Text className="text-xs font-semibold text-foreground">
                  {message.senderLabel} (@{message.senderHandle})
                </Text>
                <Text className="text-sm text-foreground">{message.text}</Text>
                {message.diffSummary ? (
                  <Text className="text-xs text-foreground-muted">
                    {gt`${{ files: message.diffSummary.filesChanged }} files changed`} · +
                    {message.diffSummary.insertions} / -{message.diffSummary.deletions}
                  </Text>
                ) : null}
              </View>
            ))
          )}
        </View>

        {revokedReason === null ? (
          <View className="gap-2">
            <TextInput
              multiline
              value={draft}
              onChangeText={setDraft}
              placeholder={gt`Message group (@handle)...`}
              className="min-h-16 rounded-xl border border-input-border bg-input px-3 py-2 text-sm text-foreground"
            />
            <Button
              label={sending ? gt`Sending...` : gt`Send to group`}
              tone="primary"
              disabled={sending || !draft.trim()}
              onPress={() => void handleSend()}
            />
          </View>
        ) : null}
      </View>
    </SettingsSection>
  );
}

function MobileShareLocalAgentCard({
  environment,
  room,
  initialHandle,
  initialRolePrompt,
}: {
  readonly environment: SettingsTarget;
  readonly room: JoinedGroupRoom;
  readonly initialHandle?: string | undefined;
  readonly initialRolePrompt?: string | undefined;
}) {
  const gt = useGT();
  const allProjects = useProjects();
  const providersByEnv = useAtomValue(environmentPresentations.providersByEnvironmentAtom);
  const envProjects = allProjects.filter(
    (project) => project.environmentId === environment.environmentId && !project.isScratch,
  );
  const envProviders = (providersByEnv.get(environment.environmentId) ?? []).filter(
    (p) => p.enabled,
  );
  const bridgesQuery = useEnvironmentQuery(
    serverEnvironment.groupBridges({ environmentId: environment.environmentId, input: {} }),
  );
  const attachBridge = useAtomCommand(serverEnvironment.groupBridgesAttach);
  const pauseBridge = useAtomCommand(serverEnvironment.groupBridgesPause);
  const resumeBridge = useAtomCommand(serverEnvironment.groupBridgesResume);
  const detachBridge = useAtomCommand(serverEnvironment.groupBridgesDetach);

  const [handleDraft, setHandleDraft] = useState(
    () => initialHandle?.trim() || `${room.myHandle}-local`,
  );
  const [submitting, setSubmitting] = useState(false);

  const roomBridges = (bridgesQuery.data?.bridges ?? []).filter(
    (b) => b.groupId === room.groupId && b.hostBaseUrl === room.hostBaseUrl,
  );

  const handleAttach = async () => {
    const project = envProjects[0];
    const provider = envProviders[0];
    const cleaned = normalizeGroupHandleInput(handleDraft);
    if (!project || !cleaned) {
      Dialog.alert(gt`Missing info`, gt`Ensure a project exists and enter a valid agent handle.`);
      return;
    }
    setSubmitting(true);
    const res = await attachBridge({
      environmentId: environment.environmentId,
      input: {
        hostBaseUrl: room.hostBaseUrl,
        memberToken: room.memberToken,
        groupId: room.groupId,
        groupTitle: room.title,
        handle: cleaned,
        label: gt`${{ name: room.myLabel }} Local`,
        projectId: project.id as ProjectId,
        cwd: project.workspaceRoot,
        driverKind: (provider?.driver ?? "claudeAgent") as ProviderDriverKind,
        providerInstanceId: (provider?.instanceId ?? "claudeAgent") as ProviderInstanceId,
        model: provider?.models[0]?.slug ?? "claude-sonnet-4-6",
        runtimeMode: "approval-required",
        ...(initialRolePrompt?.trim() ? { rolePrompt: initialRolePrompt.trim() } : {}),
      },
    });
    setSubmitting(false);
    if (res._tag !== "Success") {
      Dialog.alert(
        gt`Could not share local agent`,
        gt`Check that your host environment is online.`,
      );
    }
  };

  return (
    <View className="gap-2.5 rounded-2xl border border-border bg-card p-3">
      <Text className="text-xs font-semibold text-foreground">
        <T>
          Share local agent from <Var>{environment.label}</Var>
        </T>
      </Text>
      <TextInput
        value={handleDraft}
        onChangeText={setHandleDraft}
        autoCapitalize="none"
        autoCorrect={false}
        placeholder={gt`Handle (e.g. alice-local)`}
        className="rounded-xl border border-input-border bg-input px-3 py-2 text-sm text-foreground"
      />
      <Button
        label={submitting ? gt`Attaching...` : gt`Share local agent`}
        tone="primary"
        disabled={submitting || envProjects.length === 0}
        onPress={() => void handleAttach()}
      />
      {roomBridges.map((bridge) => (
        <View
          key={bridge.bridgeId}
          className="flex-row items-center justify-between gap-2 border-t border-border pt-2"
        >
          <Text className="text-xs text-foreground">
            @{bridge.handle} · {bridge.status}
          </Text>
          <View className="flex-row gap-1.5">
            <Pressable
              onPress={() =>
                void (bridge.paused
                  ? resumeBridge({
                      environmentId: environment.environmentId,
                      input: { bridgeId: bridge.bridgeId },
                    })
                  : pauseBridge({
                      environmentId: environment.environmentId,
                      input: { bridgeId: bridge.bridgeId },
                    }))
              }
              className="rounded-full border border-border px-2.5 py-0.5"
            >
              <Text className="text-xs text-foreground">
                {bridge.paused ? gt`Resume` : gt`Pause`}
              </Text>
            </Pressable>
            <Pressable
              onPress={() =>
                void detachBridge({
                  environmentId: environment.environmentId,
                  input: { bridgeId: bridge.bridgeId },
                })
              }
              className="rounded-full border border-danger/40 px-2.5 py-0.5"
            >
              <Text className="text-xs text-danger-foreground">
                <T>Detach</T>
              </Text>
            </Pressable>
          </View>
        </View>
      ))}
    </View>
  );
}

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

function EnvironmentGroupSection({
  environment,
  readOnly,
  canInvite,
}: {
  readonly environment: SettingsTarget;
  readonly readOnly: boolean;
  readonly canInvite: boolean;
}) {
  const gt = useGT();
  const m = useMessages();
  const allProjects = useProjects();
  const providersByEnv = useAtomValue(environmentPresentations.providersByEnvironmentAtom);
  const envProjects = allProjects.filter(
    (project) => project.environmentId === environment.environmentId && !project.isScratch,
  );
  const envProviders = (providersByEnv.get(environment.environmentId) ?? []).filter(
    (p) => p.enabled,
  );

  const groupsQuery = useEnvironmentQuery(
    serverEnvironment.groupThreads({ environmentId: environment.environmentId, input: {} }),
  );
  const quickTunnelQuery = useEnvironmentQuery(
    serverEnvironment.quickTunnelStatus({ environmentId: environment.environmentId, input: {} }),
  );
  const createGroup = useAtomCommand(serverEnvironment.groupThreadsCreate);
  const sendGroup = useAtomCommand(serverEnvironment.groupThreadsSend);
  const deleteGroup = useAtomCommand(serverEnvironment.groupThreadsDelete);
  const createInvite = useAtomCommand(serverEnvironment.groupThreadsInviteCreate);
  const revokeInvite = useAtomCommand(serverEnvironment.groupThreadsInviteRevoke);
  const removeMember = useAtomCommand(serverEnvironment.groupThreadsMemberRemove);
  const decideHostApproval = useAtomCommand(serverEnvironment.groupThreadsApprovalDecide);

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
  const [invitePanelOpen, setInvitePanelOpen] = useState(false);
  const [shareBaseUrl, setShareBaseUrl] = useState("");
  const [inviteLabelDraft, setInviteLabelDraft] = useState("");
  const [invitePurpose, setInvitePurpose] = useState<"chat" | "share-agent">("chat");
  const [inviteAgentHandleDraft, setInviteAgentHandleDraft] = useState("");
  const [inviteMaxUses, setInviteMaxUses] = useState<1 | 5>(1);
  const [latestInvite, setLatestInvite] = useState<{
    readonly result: GroupInviteCreateResult;
    readonly action?: "share-agent";
    readonly agentHandle?: string;
  } | null>(null);
  const [decidingApprovalId, setDecidingApprovalId] = useState<string | null>(null);
  const [titleDraft, setTitleDraft] = useState("");
  const [messageDraft, setMessageDraft] = useState("");
  const [submitting, setSubmitting] = useState(false);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- restore last used share base URL (e.g. VPS domain)
  useEffect(() => {
    let active = true;
    void loadMobileGroupShareBaseUrl().then((saved) => {
      if (active && saved) setShareBaseUrl(saved);
    });
    return () => {
      active = false;
    };
  }, []);

  const groups = useMemo(() => {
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
      const seenIds = new Set(group.messages.map((item) => item.id));
      const newOnes = extra.filter((item) => !seenIds.has(item.id));
      if (newOnes.length === 0) {
        merged.push(group);
        continue;
      }
      const lastNew = newOnes[newOnes.length - 1]!;
      merged.push({
        ...group,
        messages: [...group.messages, ...newOnes].slice(-200),
        updatedAt:
          Date.parse(lastNew.createdAt) > Date.parse(group.updatedAt)
            ? lastNew.createdAt
            : group.updatedAt,
      });
    }
    return [...merged].sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt));
  }, [appendedMessages, baseGroups, deletedGroupIds, overlayGroups]);

  const activeGroup: GroupThread | null =
    groups.length === 0
      ? null
      : selectedGroupId
        ? (groups.find((g) => g.groupId === selectedGroupId) ?? groups[0] ?? null)
        : (groups[0] ?? null);

  const registry = useContext(RegistryContext);
  const refreshGroups = groupsQuery.refresh;
  const knownGroupIdsRef = useRef<ReadonlySet<GroupId>>(new Set());
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- track known group IDs to decide when incremental push requires a full list fetch
  useEffect(() => {
    knownGroupIdsRef.current = new Set(groups.map((g) => g.groupId));
  }, [groups]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- subscribe to WebSocket group push stream and apply incremental deltas
  useEffect(() => {
    const atom = serverEnvironment.groupThreadsSubscribe({
      environmentId: environment.environmentId,
      input: {},
    });
    const applyPush = (result: AsyncResult.AsyncResult<GroupThreadSubscribeEvent, unknown>) => {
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
          if (existing.some((item) => item.id === message.id)) return prev;
          const next = new Map(prev);
          next.set(groupId, [...existing, message].slice(-200));
          return next;
        });
      }
    };
    return registry.subscribe(atom, applyPush, { immediate: true });
  }, [environment.environmentId, refreshGroups, registry]);

  const effectiveShareBaseUrl =
    shareBaseUrl.trim() ||
    latestInvite?.result.recommendedBaseUrl ||
    quickTunnelQuery.data?.publicUrl?.trim() ||
    "";

  const latestInviteUrl =
    latestInvite && effectiveShareBaseUrl && /^https?:\/\//i.test(effectiveShareBaseUrl)
      ? buildGroupInviteUrl(
          effectiveShareBaseUrl,
          latestInvite.result.invite.inviteId,
          latestInvite.result.inviteToken,
          {
            ...(latestInvite.action ? { action: latestInvite.action } : {}),
            ...(latestInvite.agentHandle ? { agentHandle: latestInvite.agentHandle } : {}),
          },
        )
      : null;

  const handleQuickCreate = async () => {
    const title = titleDraft.trim();
    const project = envProjects[0];
    if (!title || !project) {
      Dialog.alert(gt`Missing info`, gt`Enter a group title and ensure a project exists.`);
      return;
    }
    const p1 = envProviders[0];
    const p2 = envProviders[1] ?? p1;
    const architectLabel = m(msg("Architect"));
    const coderLabel = m(msg("Coder"));
    const architectRole = m(msg("Review design and coordinate next actions."));
    const coderRole = m(msg("Implement focused code changes."));
    const participants: Array<GroupParticipantDraft> = [
      {
        handle: "architect",
        label: p1?.displayName ? `${p1.displayName} ${architectLabel}` : architectLabel,
        driverKind: (p1?.driver ?? "claudeAgent") as ProviderDriverKind,
        providerInstanceId: (p1?.instanceId ?? "claudeAgent") as ProviderInstanceId,
        model: p1?.models[0]?.slug ?? "claude-sonnet-4-6",
        rolePrompt: architectRole,
      },
      {
        handle: "coder",
        label: p2?.displayName ? `${p2.displayName} ${coderLabel}` : coderLabel,
        driverKind: (p2?.driver ?? "codex") as ProviderDriverKind,
        providerInstanceId: (p2?.instanceId ?? "codex") as ProviderInstanceId,
        model: p2?.models[0]?.slug ?? "gpt-5.4",
        rolePrompt: coderRole,
      },
    ];
    setSubmitting(true);
    const res = await createGroup({
      environmentId: environment.environmentId,
      input: {
        title,
        projectId: project.id as ProjectId,
        cwd: project.workspaceRoot,
        participants,
        maxAutoTurns: 3,
        allowPeerMentions: true,
        requireExplicitMention: true,
      },
    });
    setSubmitting(false);
    if (res._tag === "Success") {
      setCreating(false);
      setTitleDraft("");
      setSelectedGroupId(res.value.groupId);
      setOverlayGroups((prev) => new Map(prev).set(res.value.groupId, res.value));
    } else {
      Dialog.alert(gt`Failed to create group`, gt`Could not create the multi-agent group.`);
    }
  };

  const handleCreateInvite = async () => {
    if (!activeGroup || submitting) return;
    setSubmitting(true);
    const trimmedLabel = inviteLabelDraft.trim();
    const cleanedAgentHandle = normalizeGroupHandleInput(inviteAgentHandleDraft);
    const isAgentPull = invitePurpose === "share-agent";
    const res = await createInvite({
      environmentId: environment.environmentId,
      input: {
        groupId: activeGroup.groupId,
        ...(trimmedLabel ? { presetLabel: trimmedLabel } : {}),
        allowAgentBridge: true,
        maxUses: isAgentPull ? 1 : inviteMaxUses,
      },
    });
    setSubmitting(false);
    if (res._tag === "Success") {
      setOverlayGroups((prev) => new Map(prev).set(res.value.group.groupId, res.value.group));
      setLatestInvite({
        result: res.value,
        ...(isAgentPull ? { action: "share-agent" as const } : {}),
        ...(isAgentPull && cleanedAgentHandle ? { agentHandle: cleanedAgentHandle } : {}),
      });
      setInviteLabelDraft("");
      setInviteAgentHandleDraft("");
      const resolvedBase =
        shareBaseUrl.trim() ||
        res.value.recommendedBaseUrl ||
        quickTunnelQuery.data?.publicUrl?.trim() ||
        "";
      if (resolvedBase && !shareBaseUrl.trim()) {
        setShareBaseUrl(resolvedBase);
      }
      if (resolvedBase && /^https?:\/\//i.test(resolvedBase)) {
        const fullUrl = buildGroupInviteUrl(
          resolvedBase,
          res.value.invite.inviteId,
          res.value.inviteToken,
          {
            ...(isAgentPull ? { action: "share-agent" as const } : {}),
            ...(isAgentPull && cleanedAgentHandle ? { agentHandle: cleanedAgentHandle } : {}),
          },
        );
        await Clipboard.setStringAsync(fullUrl);
      }
    } else {
      Dialog.alert(gt`Failed to create invite`, gt`Could not create a group invite link.`);
    }
  };

  const handleHostApproval = async (approvalId: string, decision: GroupApprovalDecision) => {
    if (!activeGroup || decidingApprovalId !== null) return;
    setDecidingApprovalId(approvalId);
    const res = await decideHostApproval({
      environmentId: environment.environmentId,
      input: { groupId: activeGroup.groupId, approvalId, decision },
    });
    setDecidingApprovalId(null);
    if (res._tag !== "Success") {
      Dialog.alert(gt`Approval failed`, gt`Could not submit approval decision.`);
    }
  };

  const handleRevokeInvite = async (inviteId: string) => {
    if (!activeGroup || submitting) return;
    setSubmitting(true);
    const res = await revokeInvite({
      environmentId: environment.environmentId,
      input: { groupId: activeGroup.groupId, inviteId },
    });
    setSubmitting(false);
    if (res._tag === "Success") {
      setOverlayGroups((prev) => new Map(prev).set(res.value.groupId, res.value));
      if (latestInvite?.result.invite.inviteId === inviteId) {
        setLatestInvite(null);
      }
    } else {
      Dialog.alert(gt`Failed to revoke invite`, gt`Could not revoke this invite link.`);
    }
  };

  const handleRemoveMember = async (input: {
    readonly memberId?: string;
    readonly participantHandle?: string;
  }) => {
    if (!activeGroup || submitting) return;
    setSubmitting(true);
    const res = await removeMember({
      environmentId: environment.environmentId,
      input: {
        groupId: activeGroup.groupId,
        ...(input.memberId ? { memberId: input.memberId } : {}),
        ...(input.participantHandle ? { participantHandle: input.participantHandle } : {}),
      },
    });
    setSubmitting(false);
    if (res._tag === "Success") {
      setOverlayGroups((prev) => new Map(prev).set(res.value.groupId, res.value));
    } else {
      Dialog.alert(gt`Failed to remove`, gt`Could not remove this member or agent.`);
    }
  };

  const handleSend = async () => {
    if (!activeGroup) return;
    const text = messageDraft.trim();
    if (!text || submitting) return;
    setSubmitting(true);
    const res = await sendGroup({
      environmentId: environment.environmentId,
      input: { groupId: activeGroup.groupId, text },
    });
    setSubmitting(false);
    if (res._tag === "Success") {
      setMessageDraft("");
      setOverlayGroups((prev) => new Map(prev).set(res.value.group.groupId, res.value.group));
      setAppendedMessages((prev) =>
        retainUnknownMessages(prev, res.value.group.groupId, res.value.group.messages),
      );
    } else {
      Dialog.alert(gt`Failed to send message`, gt`Could not send message to this group.`);
    }
  };

  const shareInviteUrl = (url: string) => {
    Share.share(Platform.OS === "ios" ? { url } : { message: url }).catch(() => {
      Dialog.alert(gt`Could not share`, gt`Copy the invite link instead.`);
    });
  };

  const activeInvites = activeGroup?.invites.filter((inv) => inv.revokedAt === undefined) ?? [];

  return (
    <View className="gap-4">
      <SettingsSection title={environment.label}>
        <View className="gap-2">
          {groups.map((group) => (
            <ListActionRow
              key={group.groupId}
              label={group.title}
              description={group.participants.map((p) => `@${p.handle}`).join(" · ")}
              onPress={() => {
                setSelectedGroupId(group.groupId);
                setLatestInvite(null);
              }}
            />
          ))}
          {!readOnly ? (
            <Button
              label={creating ? gt`Close creator` : gt`New multi-agent group`}
              onPress={() => setCreating((v) => !v)}
            />
          ) : null}
        </View>
      </SettingsSection>

      {creating && !readOnly ? (
        <View className="gap-3 rounded-2xl border border-border bg-card p-3.5">
          <Text className="text-sm font-semibold text-foreground">
            <T>New Group (@architect + @coder)</T>
          </Text>
          <TextInput
            value={titleDraft}
            onChangeText={setTitleDraft}
            placeholder={gt`Group title...`}
            className="rounded-xl border border-input-border bg-input px-3 py-2 text-sm text-foreground"
          />
          <Button
            label={submitting ? gt`Creating...` : gt`Create group`}
            tone="primary"
            disabled={submitting || !titleDraft.trim()}
            onPress={() => void handleQuickCreate()}
          />
        </View>
      ) : null}

      {activeGroup !== null ? (
        <SettingsSection title={activeGroup.title}>
          <View className="gap-3">
            <View className="flex-row flex-wrap gap-1.5">
              {activeGroup.participants.map((p) => (
                <Pressable
                  key={p.handle}
                  onPress={() =>
                    setMessageDraft((prev) => `${prev ? `${prev} ` : ""}@${p.handle} `)
                  }
                  className="rounded-full border border-border bg-card px-2.5 py-1"
                >
                  <Text className="text-xs font-medium text-foreground">
                    @{p.handle}
                    {p.kind === "remote-bridge" ? (p.bridgeStatus === "online" ? " ●" : " ○") : ""}
                  </Text>
                </Pressable>
              ))}
              {canInvite ? (
                <Pressable
                  onPress={() => setInvitePanelOpen((v) => !v)}
                  className="rounded-full border border-border bg-card px-2.5 py-1"
                >
                  <Text className="text-xs font-medium text-foreground">
                    {invitePanelOpen ? gt`Hide invites` : gt`Invite & members`}
                  </Text>
                </Pressable>
              ) : null}
              {!readOnly ? (
                <Pressable
                  onPress={() => {
                    Dialog.confirm({
                      title: gt`Delete group`,
                      message: gt`Delete "${activeGroup.title}" and its message history?`,
                      confirmText: gt`Delete`,
                      destructive: true,
                      onConfirm: () => {
                        void deleteGroup({
                          environmentId: environment.environmentId,
                          input: { groupId: activeGroup.groupId },
                        }).then((res) => {
                          if (res._tag === "Success") {
                            setDeletedGroupIds((prev) => new Set(prev).add(activeGroup.groupId));
                            if (selectedGroupId === activeGroup.groupId) {
                              setSelectedGroupId(null);
                            }
                          } else {
                            Dialog.alert(
                              gt`Failed to delete group`,
                              gt`Could not delete this group.`,
                            );
                          }
                        });
                      },
                    });
                  }}
                  className="ml-auto rounded-full border border-danger/40 px-2.5 py-1"
                >
                  <Text className="text-xs text-danger-foreground">
                    <T>Delete</T>
                  </Text>
                </Pressable>
              ) : null}
            </View>

            {invitePanelOpen && canInvite ? (
              <View className="gap-3 rounded-2xl border border-border bg-card p-3.5">
                <Text className="text-sm font-semibold text-foreground">
                  <T>Invite teammates &amp; manage members</T>
                </Text>
                <TextInput
                  value={effectiveShareBaseUrl}
                  onChangeText={(next) => {
                    setShareBaseUrl(next);
                    void saveMobileGroupShareBaseUrl(next);
                  }}
                  autoCapitalize="none"
                  autoCorrect={false}
                  placeholder="https://your-vps.example.com"
                  className="rounded-xl border border-input-border bg-input px-3 py-2 text-sm text-foreground"
                />
                <View className="flex-row gap-2">
                  <Pressable
                    onPress={() => setInvitePurpose("chat")}
                    className={`rounded-full border px-3 py-1 ${
                      invitePurpose === "chat"
                        ? "border-primary bg-primary/15"
                        : "border-border bg-card"
                    }`}
                  >
                    <Text className="text-xs font-medium text-foreground">
                      <T>Invite person</T>
                    </Text>
                  </Pressable>
                  <Pressable
                    onPress={() => setInvitePurpose("share-agent")}
                    className={`rounded-full border px-3 py-1 ${
                      invitePurpose === "share-agent"
                        ? "border-primary bg-primary/15"
                        : "border-border bg-card"
                    }`}
                  >
                    <Text className="text-xs font-medium text-foreground">
                      <T>Pull teammate&apos;s agent</T>
                    </Text>
                  </Pressable>
                </View>
                <TextInput
                  value={inviteLabelDraft}
                  onChangeText={setInviteLabelDraft}
                  placeholder={gt`Friend's name (optional, e.g. Alice)`}
                  className="rounded-xl border border-input-border bg-input px-3 py-2 text-sm text-foreground"
                />
                {invitePurpose === "share-agent" ? (
                  <TextInput
                    value={inviteAgentHandleDraft}
                    onChangeText={setInviteAgentHandleDraft}
                    autoCapitalize="none"
                    autoCorrect={false}
                    placeholder={gt`Suggested agent @handle (e.g. alice-backend)`}
                    className="rounded-xl border border-input-border bg-input px-3 py-2 text-sm text-foreground"
                  />
                ) : (
                  <View className="flex-row gap-2">
                    <Pressable
                      onPress={() => setInviteMaxUses(1)}
                      className={`rounded-full border px-3 py-1 ${
                        inviteMaxUses === 1
                          ? "border-primary bg-primary/15"
                          : "border-border bg-card"
                      }`}
                    >
                      <Text className="text-xs font-medium text-foreground">
                        <T>Single-use (1 person)</T>
                      </Text>
                    </Pressable>
                    <Pressable
                      onPress={() => setInviteMaxUses(5)}
                      className={`rounded-full border px-3 py-1 ${
                        inviteMaxUses === 5
                          ? "border-primary bg-primary/15"
                          : "border-border bg-card"
                      }`}
                    >
                      <Text className="text-xs font-medium text-foreground">
                        <T>Multi-use (5 people)</T>
                      </Text>
                    </Pressable>
                  </View>
                )}
                <Button
                  label={
                    submitting
                      ? gt`Creating...`
                      : invitePurpose === "share-agent"
                        ? gt`Create agent pull link`
                        : gt`Create invite link`
                  }
                  tone="primary"
                  disabled={submitting}
                  onPress={() => void handleCreateInvite()}
                />

                {latestInvite ? (
                  <View className="gap-2.5 rounded-xl border border-primary/40 bg-input p-3">
                    {latestInviteUrl ? (
                      <>
                        <GroupQrCode value={latestInviteUrl} size={156} />
                        <Text selectable numberOfLines={3} className="text-xs text-foreground">
                          {latestInviteUrl}
                        </Text>
                        <View className="flex-row gap-2">
                          <View className="flex-1">
                            <Button
                              label={gt`Copy link`}
                              fullWidth
                              onPress={() => {
                                void Clipboard.setStringAsync(latestInviteUrl);
                                Dialog.alert(gt`Copied`, gt`Invite link copied to clipboard.`);
                              }}
                            />
                          </View>
                          <View className="flex-1">
                            <Button
                              label={gt`Share`}
                              tone="primary"
                              fullWidth
                              onPress={() => shareInviteUrl(latestInviteUrl)}
                            />
                          </View>
                        </View>
                      </>
                    ) : (
                      <Text className="text-xs text-foreground-muted">
                        <T>
                          Enter your reachable HTTPS host URL above (e.g. https://korus.example.com)
                          to generate the QR code and full share link.
                        </T>
                      </Text>
                    )}
                  </View>
                ) : null}

                {activeGroup.members.length > 0 ? (
                  <View className="gap-1.5 border-t border-border pt-2">
                    <Text className="text-xs font-semibold text-foreground-muted">
                      <T>
                        Members (<Var>{activeGroup.members.length}</Var>)
                      </T>
                    </Text>
                    {activeGroup.members.map((member) => (
                      <View
                        key={member.memberId}
                        className="flex-row items-center justify-between gap-2 py-1"
                      >
                        <Text className="text-xs text-foreground">
                          {member.label} (@{member.handle}){" "}
                          {member.role === "owner" ? `· ${gt`Host`}` : ""}
                        </Text>
                        {member.role !== "owner" ? (
                          <Pressable
                            onPress={() => void handleRemoveMember({ memberId: member.memberId })}
                            className="rounded-full border border-danger/40 px-2.5 py-0.5"
                          >
                            <Text className="text-xs text-danger-foreground">
                              <T>Remove</T>
                            </Text>
                          </Pressable>
                        ) : null}
                      </View>
                    ))}
                  </View>
                ) : null}

                {activeInvites.length > 0 ? (
                  <View className="gap-1.5 border-t border-border pt-2">
                    <Text className="text-xs font-semibold text-foreground-muted">
                      <T>
                        Active invites (<Var>{activeInvites.length}</Var>)
                      </T>
                    </Text>
                    {activeInvites.map((inv) => (
                      <View
                        key={inv.inviteId}
                        className="flex-row items-center justify-between gap-2 py-1"
                      >
                        <Text className="text-xs text-foreground">
                          {inv.presetLabel ?? inv.presetHandle ?? inv.inviteId} ·{" "}
                          {inv.redeemedCount}/{inv.maxUses}
                        </Text>
                        <Pressable
                          onPress={() => void handleRevokeInvite(inv.inviteId)}
                          className="rounded-full border border-danger/40 px-2.5 py-0.5"
                        >
                          <Text className="text-xs text-danger-foreground">
                            <T>Revoke</T>
                          </Text>
                        </Pressable>
                      </View>
                    ))}
                  </View>
                ) : null}
              </View>
            ) : null}

            <View className="gap-2">
              {activeGroup.messages.length === 0 ? (
                <Text className="text-xs text-foreground-muted">
                  <T>Send a message with @handle to begin.</T>
                </Text>
              ) : (
                activeGroup.messages.map((message) => (
                  <View
                    key={message.id}
                    className={`gap-1 rounded-2xl border border-border px-3 py-2.5 ${
                      message.senderKind === "system" ? "bg-muted/40" : "bg-card"
                    }`}
                  >
                    <Text className="text-xs font-semibold text-foreground">
                      {message.senderLabel} (@{message.senderHandle})
                    </Text>
                    <Text className="text-sm text-foreground">{message.text}</Text>
                    {message.diffSummary ? (
                      <Text className="text-xs text-foreground-muted">
                        {gt`${{ files: message.diffSummary.filesChanged }} files changed`} · +
                        {message.diffSummary.insertions} / -{message.diffSummary.deletions}
                      </Text>
                    ) : null}
                  </View>
                ))
              )}
            </View>
            {activeGroup.pendingApprovals.map((approval) => {
              const isHostOwned = approval.ownerMemberId === "owner" && !readOnly;
              const deciding = decidingApprovalId === approval.approvalId;
              return (
                <View
                  key={approval.approvalId}
                  className="gap-2 rounded-2xl border border-warning/40 bg-card px-3 py-2.5"
                >
                  <Text className="text-xs font-semibold text-foreground">
                    @{approval.participantHandle} ·{" "}
                    {isHostOwned ? gt`Approval required` : gt`Waiting for agent owner`}
                  </Text>
                  <Text className="text-xs text-foreground-muted">{approval.title}</Text>
                  {isHostOwned ? (
                    <View className="flex-row gap-2">
                      <View className="flex-1">
                        <Button
                          label={gt`Approve`}
                          tone="primary"
                          fullWidth
                          disabled={deciding}
                          onPress={() => void handleHostApproval(approval.approvalId, "accept")}
                        />
                      </View>
                      <View className="flex-1">
                        <Button
                          label={gt`Decline`}
                          fullWidth
                          disabled={deciding}
                          onPress={() => void handleHostApproval(approval.approvalId, "decline")}
                        />
                      </View>
                    </View>
                  ) : null}
                </View>
              );
            })}

            {!readOnly ? (
              <View className="gap-2">
                <TextInput
                  multiline
                  value={messageDraft}
                  onChangeText={setMessageDraft}
                  placeholder={gt`Message group (@handle or @all)...`}
                  className="min-h-16 rounded-xl border border-input-border bg-input px-3 py-2 text-sm text-foreground"
                />
                <Button
                  label={submitting ? gt`Sending...` : gt`Send to group`}
                  tone="primary"
                  disabled={submitting || !messageDraft.trim()}
                  onPress={() => void handleSend()}
                />
              </View>
            ) : null}
          </View>
        </SettingsSection>
      ) : null}
    </View>
  );
}
