import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import {
  IsoDateTime,
  NonNegativeInt,
  ProjectId,
  ThreadId,
  TrimmedNonEmptyString,
} from "./baseSchemas.ts";
import { ProviderDriverKind, ProviderInstanceId } from "./providerInstance.ts";

export const GROUP_GUEST_ROUTE_PREFIX = "/api/group-guest";
export const GROUP_GUEST_PAGE_PATH = "/group-guest";
export const GROUP_GUEST_INVITE_PARAM = "invite";
export const GROUP_GUEST_DEFAULT_INVITE_TTL_MS = 7 * 24 * 60 * 60 * 1_000;

export const groupGuestSessionCookieName = (inviteId: string) => `t3_grp_guest_${inviteId}`;

export const GroupId = TrimmedNonEmptyString.check(
  Schema.isMaxLength(128),
  Schema.isPattern(/^[a-zA-Z0-9][a-zA-Z0-9._-]*$/),
);
export type GroupId = typeof GroupId.Type;

export const GroupInviteId = TrimmedNonEmptyString.check(
  Schema.isMaxLength(64),
  Schema.isPattern(/^[a-zA-Z0-9][a-zA-Z0-9_-]*$/),
);
export type GroupInviteId = typeof GroupInviteId.Type;

export const GroupMemberId = TrimmedNonEmptyString.check(
  Schema.isMaxLength(64),
  Schema.isPattern(/^[a-zA-Z0-9][a-zA-Z0-9._:-]*$/),
);
export type GroupMemberId = typeof GroupMemberId.Type;

export const GroupParticipantHandle = TrimmedNonEmptyString.check(
  Schema.isMaxLength(48),
  Schema.isPattern(/^[a-z0-9][a-z0-9_-]*$/),
);
export type GroupParticipantHandle = typeof GroupParticipantHandle.Type;

export const GroupParticipantKind = Schema.Literals(["local", "remote-bridge"]);
export type GroupParticipantKind = typeof GroupParticipantKind.Type;

export const GroupParticipantRuntimeMode = Schema.Literals(["approval-required", "full-access"]);
export type GroupParticipantRuntimeMode = typeof GroupParticipantRuntimeMode.Type;

export const GroupBridgeStatus = Schema.Literals(["online", "offline"]);
export type GroupBridgeStatus = typeof GroupBridgeStatus.Type;

export const GroupApprovalDecision = Schema.Literals(["accept", "decline"]);
export type GroupApprovalDecision = typeof GroupApprovalDecision.Type;

export const GroupDiffSummary = Schema.Struct({
  filesChanged: NonNegativeInt,
  insertions: NonNegativeInt,
  deletions: NonNegativeInt,
  files: Schema.Array(Schema.String).check(Schema.isMaxLength(40)),
});
export type GroupDiffSummary = typeof GroupDiffSummary.Type;

export const GroupPendingApproval = Schema.Struct({
  approvalId: TrimmedNonEmptyString,
  dispatchId: TrimmedNonEmptyString,
  groupId: GroupId,
  participantHandle: GroupParticipantHandle,
  ownerMemberId: GroupMemberId,
  title: Schema.String,
  detail: Schema.optional(Schema.String),
  requestKind: Schema.optional(Schema.String),
  createdAt: IsoDateTime,
});
export type GroupPendingApproval = typeof GroupPendingApproval.Type;

export const GroupLiveProgress = Schema.Struct({
  dispatchId: TrimmedNonEmptyString,
  handle: GroupParticipantHandle,
  text: Schema.optional(Schema.String),
  activity: Schema.optional(Schema.String),
  updatedAt: IsoDateTime,
});
export type GroupLiveProgress = typeof GroupLiveProgress.Type;

export const GroupParticipant = Schema.Struct({
  handle: GroupParticipantHandle,
  label: TrimmedNonEmptyString,
  kind: GroupParticipantKind.pipe(Schema.withDecodingDefault(Effect.succeed("local" as const))),
  driverKind: ProviderDriverKind,
  providerInstanceId: ProviderInstanceId,
  model: TrimmedNonEmptyString,
  rolePrompt: Schema.String,
  threadId: ThreadId,
  runtimeMode: GroupParticipantRuntimeMode.pipe(
    Schema.withDecodingDefault(Effect.succeed("approval-required" as const)),
  ),
  ownerMemberId: Schema.optional(GroupMemberId),
  ownerHandle: Schema.optional(Schema.String),
  ownerLabel: Schema.optional(Schema.String),
  bridgeInviteId: Schema.optional(GroupInviteId),
  bridgeStatus: Schema.optional(GroupBridgeStatus),
  bridgeCwd: Schema.optional(Schema.String),
});
export type GroupParticipant = typeof GroupParticipant.Type;

export const GroupParticipantDraft = Schema.Struct({
  handle: GroupParticipantHandle,
  label: TrimmedNonEmptyString,
  driverKind: ProviderDriverKind,
  providerInstanceId: ProviderInstanceId,
  model: TrimmedNonEmptyString,
  rolePrompt: Schema.String.pipe(Schema.withDecodingDefault(Effect.succeed(""))),
  runtimeMode: Schema.optional(GroupParticipantRuntimeMode),
  threadId: Schema.optional(ThreadId),
  branch: Schema.optional(Schema.NullOr(TrimmedNonEmptyString)),
  worktreePath: Schema.optional(Schema.NullOr(TrimmedNonEmptyString)),
});
export type GroupParticipantDraft = typeof GroupParticipantDraft.Type;

export const GroupHumanMember = Schema.Struct({
  memberId: GroupMemberId,
  handle: GroupParticipantHandle,
  label: TrimmedNonEmptyString,
  role: Schema.Literals(["owner", "member"]),
  inviteId: Schema.optional(GroupInviteId),
  allowAgentBridge: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(false))),
  joinedAt: IsoDateTime,
});
export type GroupHumanMember = typeof GroupHumanMember.Type;

export const GroupInviteSummary = Schema.Struct({
  inviteId: GroupInviteId,
  presetHandle: Schema.optional(GroupParticipantHandle),
  presetLabel: Schema.optional(TrimmedNonEmptyString),
  allowAgentBridge: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(true))),
  maxUses: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 100 })).pipe(
    Schema.withDecodingDefault(Effect.succeed(1)),
  ),
  redeemedCount: NonNegativeInt.pipe(Schema.withDecodingDefault(Effect.succeed(0))),
  createdAt: IsoDateTime,
  expiresAt: IsoDateTime,
  revokedAt: Schema.optional(IsoDateTime),
  redeemedByMemberId: Schema.optional(GroupMemberId),
});
export type GroupInviteSummary = typeof GroupInviteSummary.Type;

export const GroupMessage = Schema.Struct({
  id: TrimmedNonEmptyString,
  senderKind: Schema.Literals(["user", "agent", "system"]),
  senderHandle: Schema.String,
  senderLabel: Schema.String,
  senderMemberId: Schema.optional(GroupMemberId),
  text: Schema.String,
  mentions: Schema.Array(Schema.String),
  humanMentions: Schema.Array(Schema.String).pipe(Schema.withDecodingDefault(Effect.succeed([]))),
  hopDepth: NonNegativeInt,
  diffSummary: Schema.optional(GroupDiffSummary),
  createdAt: IsoDateTime,
});
export type GroupMessage = typeof GroupMessage.Type;

export const GroupThread = Schema.Struct({
  groupId: GroupId,
  title: TrimmedNonEmptyString,
  projectId: ProjectId,
  cwd: Schema.String,
  participants: Schema.Array(GroupParticipant),
  members: Schema.Array(GroupHumanMember).pipe(Schema.withDecodingDefault(Effect.succeed([]))),
  invites: Schema.Array(GroupInviteSummary).pipe(Schema.withDecodingDefault(Effect.succeed([]))),
  busyHandles: Schema.Array(Schema.String).pipe(Schema.withDecodingDefault(Effect.succeed([]))),
  pendingApprovals: Schema.Array(GroupPendingApproval).pipe(
    Schema.withDecodingDefault(Effect.succeed([])),
  ),
  maxAutoTurns: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 8 })).pipe(
    Schema.withDecodingDefault(Effect.succeed(3)),
  ),
  allowPeerMentions: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(true))),
  requireExplicitMention: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(false))),
  messages: Schema.Array(GroupMessage),
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
});
export type GroupThread = typeof GroupThread.Type;

export const GroupThreadCreateInput = Schema.Struct({
  title: TrimmedNonEmptyString,
  projectId: ProjectId,
  cwd: TrimmedNonEmptyString,
  participants: Schema.Array(GroupParticipantDraft).check(
    Schema.isMinLength(1),
    Schema.isMaxLength(12),
  ),
  ownerHandle: Schema.optional(GroupParticipantHandle),
  ownerLabel: Schema.optional(TrimmedNonEmptyString),
  maxAutoTurns: Schema.optional(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 8 }))),
  allowPeerMentions: Schema.optional(Schema.Boolean),
  requireExplicitMention: Schema.optional(Schema.Boolean),
});
export type GroupThreadCreateInput = typeof GroupThreadCreateInput.Type;

export const GroupThreadGetInput = Schema.Struct({
  groupId: GroupId,
});
export type GroupThreadGetInput = typeof GroupThreadGetInput.Type;

export const GroupThreadSendInput = Schema.Struct({
  groupId: GroupId,
  text: TrimmedNonEmptyString.check(Schema.isMaxLength(32_000)),
  senderHandle: Schema.optional(Schema.String),
  senderLabel: Schema.optional(Schema.String),
});
export type GroupThreadSendInput = typeof GroupThreadSendInput.Type;

export const GroupThreadSendResult = Schema.Struct({
  group: GroupThread,
  dispatchedHandles: Schema.Array(Schema.String),
});
export type GroupThreadSendResult = typeof GroupThreadSendResult.Type;

export const GroupThreadDeleteInput = Schema.Struct({
  groupId: GroupId,
});
export type GroupThreadDeleteInput = typeof GroupThreadDeleteInput.Type;

export const GroupInviteCreateInput = Schema.Struct({
  groupId: GroupId,
  presetHandle: Schema.optional(GroupParticipantHandle),
  presetLabel: Schema.optional(TrimmedNonEmptyString),
  allowAgentBridge: Schema.optional(Schema.Boolean),
  maxUses: Schema.optional(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 100 }))),
  ttlMs: Schema.optional(
    Schema.Int.check(Schema.isBetween({ minimum: 60_000, maximum: 30 * 24 * 60 * 60 * 1_000 })),
  ),
});
export type GroupInviteCreateInput = typeof GroupInviteCreateInput.Type;

export const GroupInviteCreateResult = Schema.Struct({
  group: GroupThread,
  invite: GroupInviteSummary,
  /** Raw signed invite secret — returned only at creation time. */
  inviteToken: TrimmedNonEmptyString,
  /** Best reachable host origin known to the server (e.g. active VPS relay / quick tunnel). */
  recommendedBaseUrl: Schema.optional(TrimmedNonEmptyString),
});
export type GroupInviteCreateResult = typeof GroupInviteCreateResult.Type;

export const GroupParticipantAddInput = Schema.Struct({
  groupId: GroupId,
  participant: GroupParticipantDraft,
});
export type GroupParticipantAddInput = typeof GroupParticipantAddInput.Type;

export const GroupInviteRevokeInput = Schema.Struct({
  groupId: GroupId,
  inviteId: GroupInviteId,
});
export type GroupInviteRevokeInput = typeof GroupInviteRevokeInput.Type;

export const GroupMemberRemoveInput = Schema.Struct({
  groupId: GroupId,
  memberId: Schema.optional(GroupMemberId),
  participantHandle: Schema.optional(GroupParticipantHandle),
});
export type GroupMemberRemoveInput = typeof GroupMemberRemoveInput.Type;

export const GroupUpdateSettingsInput = Schema.Struct({
  groupId: GroupId,
  requireExplicitMention: Schema.optional(Schema.Boolean),
  allowPeerMentions: Schema.optional(Schema.Boolean),
  maxAutoTurns: Schema.optional(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 8 }))),
  ownerHandle: Schema.optional(GroupParticipantHandle),
  ownerLabel: Schema.optional(TrimmedNonEmptyString),
});
export type GroupUpdateSettingsInput = typeof GroupUpdateSettingsInput.Type;

/** Redacted view of a group exposed to an invited single-group guest. */
export const GroupGuestView = Schema.Struct({
  groupId: GroupId,
  title: TrimmedNonEmptyString,
  participants: Schema.Array(
    Schema.Struct({
      handle: GroupParticipantHandle,
      label: TrimmedNonEmptyString,
      kind: GroupParticipantKind,
      model: TrimmedNonEmptyString,
      rolePrompt: Schema.String,
      runtimeMode: GroupParticipantRuntimeMode,
      ownerMemberId: Schema.optional(GroupMemberId),
      ownerHandle: Schema.optional(Schema.String),
      ownerLabel: Schema.optional(Schema.String),
      bridgeStatus: Schema.optional(GroupBridgeStatus),
    }),
  ),
  members: Schema.Array(
    Schema.Struct({
      memberId: GroupMemberId,
      handle: GroupParticipantHandle,
      label: TrimmedNonEmptyString,
      role: Schema.Literals(["owner", "member"]),
      joinedAt: IsoDateTime,
    }),
  ),
  busyHandles: Schema.Array(Schema.String),
  pendingApprovals: Schema.Array(GroupPendingApproval).pipe(
    Schema.withDecodingDefault(Effect.succeed([])),
  ),
  allowPeerMentions: Schema.Boolean,
  requireExplicitMention: Schema.Boolean,
  maxAutoTurns: Schema.Int,
  messages: Schema.Array(GroupMessage),
  updatedAt: IsoDateTime,
});
export type GroupGuestView = typeof GroupGuestView.Type;

export const GroupGuestRedeemInput = Schema.Struct({
  inviteId: GroupInviteId,
  token: TrimmedNonEmptyString,
  handle: Schema.optional(GroupParticipantHandle),
  label: Schema.optional(TrimmedNonEmptyString),
});
export type GroupGuestRedeemInput = typeof GroupGuestRedeemInput.Type;

export const GroupGuestRedeemResult = Schema.Struct({
  group: GroupGuestView,
  member: GroupHumanMember,
  allowAgentBridge: Schema.Boolean,
  memberToken: TrimmedNonEmptyString,
  inviteId: GroupInviteId,
  expiresAt: IsoDateTime,
});
export type GroupGuestRedeemResult = typeof GroupGuestRedeemResult.Type;

export const GroupGuestSnapshotResult = Schema.Struct({
  group: GroupGuestView,
  member: GroupHumanMember,
  allowAgentBridge: Schema.Boolean,
});
export type GroupGuestSnapshotResult = typeof GroupGuestSnapshotResult.Type;

export const GroupGuestLeaveResult = Schema.Struct({
  left: Schema.Boolean,
  groupId: GroupId,
});
export type GroupGuestLeaveResult = typeof GroupGuestLeaveResult.Type;

export const GroupGuestSendInput = Schema.Struct({
  text: TrimmedNonEmptyString.check(Schema.isMaxLength(32_000)),
});
export type GroupGuestSendInput = typeof GroupGuestSendInput.Type;

export const GroupGuestStreamEvent = Schema.Union([
  Schema.Struct({
    type: Schema.Literal("snapshot"),
    group: GroupGuestView,
    member: GroupHumanMember,
    allowAgentBridge: Schema.Boolean,
  }),
  Schema.Struct({
    type: Schema.Literal("updated"),
    group: GroupGuestView,
  }),
  Schema.Struct({
    type: Schema.Literal("messageAdded"),
    groupId: GroupId,
    message: GroupMessage,
    updatedAt: IsoDateTime,
  }),
  Schema.Struct({
    type: Schema.Literal("agentProgress"),
    groupId: GroupId,
    progress: GroupLiveProgress,
  }),
  Schema.Struct({
    type: Schema.Literal("approvalRequested"),
    groupId: GroupId,
    approval: GroupPendingApproval,
  }),
  Schema.Struct({
    type: Schema.Literal("approvalResolved"),
    groupId: GroupId,
    approvalId: TrimmedNonEmptyString,
    decision: GroupApprovalDecision,
  }),
  Schema.Struct({
    type: Schema.Literal("revoked"),
    reason: Schema.String,
  }),
]);
export type GroupGuestStreamEvent = typeof GroupGuestStreamEvent.Type;

export const GroupBridgeRegisterInput = Schema.Struct({
  inviteId: Schema.optional(GroupInviteId),
  token: Schema.optional(TrimmedNonEmptyString),
  handle: GroupParticipantHandle,
  label: TrimmedNonEmptyString,
  model: Schema.optional(TrimmedNonEmptyString),
  rolePrompt: Schema.optional(Schema.String),
  cwd: Schema.optional(Schema.String),
  ownerHandle: Schema.optional(GroupParticipantHandle),
  ownerLabel: Schema.optional(TrimmedNonEmptyString),
});
export type GroupBridgeRegisterInput = typeof GroupBridgeRegisterInput.Type;

export const GroupBridgeRegisterResult = Schema.Struct({
  groupId: GroupId,
  groupTitle: TrimmedNonEmptyString,
  bridgeToken: TrimmedNonEmptyString,
  participant: GroupParticipant,
});
export type GroupBridgeRegisterResult = typeof GroupBridgeRegisterResult.Type;

export const GroupBridgeDispatchEvent = Schema.Union([
  Schema.Struct({
    type: Schema.Literal("ready"),
    groupId: GroupId,
    groupTitle: TrimmedNonEmptyString,
    handle: GroupParticipantHandle,
  }),
  Schema.Struct({
    type: Schema.Literal("dispatch"),
    dispatchId: TrimmedNonEmptyString,
    groupId: GroupId,
    targetHandle: GroupParticipantHandle,
    prompt: Schema.String,
    incoming: GroupMessage,
    hopDepth: NonNegativeInt,
  }),
  Schema.Struct({
    type: Schema.Literal("approval_decision"),
    dispatchId: TrimmedNonEmptyString,
    approvalId: TrimmedNonEmptyString,
    decision: GroupApprovalDecision,
    feedback: Schema.optional(Schema.String),
  }),
  Schema.Struct({
    type: Schema.Literal("revoked"),
    reason: Schema.String,
  }),
]);
export type GroupBridgeDispatchEvent = typeof GroupBridgeDispatchEvent.Type;

export const GroupBridgeProgressInput = Schema.Struct({
  dispatchId: TrimmedNonEmptyString,
  text: Schema.optional(Schema.String.check(Schema.isMaxLength(32_000))),
  activity: Schema.optional(Schema.String.check(Schema.isMaxLength(512))),
});
export type GroupBridgeProgressInput = typeof GroupBridgeProgressInput.Type;

export const GroupBridgeApprovalRequestInput = Schema.Struct({
  dispatchId: TrimmedNonEmptyString,
  approvalId: TrimmedNonEmptyString,
  title: Schema.String.check(Schema.isMaxLength(512)),
  detail: Schema.optional(Schema.String.check(Schema.isMaxLength(4_096))),
  requestKind: Schema.optional(Schema.String.check(Schema.isMaxLength(128))),
});
export type GroupBridgeApprovalRequestInput = typeof GroupBridgeApprovalRequestInput.Type;

export const GroupBridgeApprovalResolvedInput = Schema.Struct({
  dispatchId: TrimmedNonEmptyString,
  approvalId: TrimmedNonEmptyString,
  decision: GroupApprovalDecision,
});
export type GroupBridgeApprovalResolvedInput = typeof GroupBridgeApprovalResolvedInput.Type;

export const GroupApprovalDecideInput = Schema.Struct({
  decision: GroupApprovalDecision,
  feedback: Schema.optional(Schema.String.check(Schema.isMaxLength(1_024))),
});
export type GroupApprovalDecideInput = typeof GroupApprovalDecideInput.Type;

export const GroupPushRegisterInput = Schema.Struct({
  expoPushToken: TrimmedNonEmptyString.check(Schema.isMaxLength(512)),
});
export type GroupPushRegisterInput = typeof GroupPushRegisterInput.Type;

export const GroupBridgeResultInput = Schema.Struct({
  dispatchId: TrimmedNonEmptyString,
  text: Schema.optional(Schema.String),
  error: Schema.optional(Schema.String),
  diffSummary: Schema.optional(GroupDiffSummary),
});
export type GroupBridgeResultInput = typeof GroupBridgeResultInput.Type;

export const GroupThreadSubscribeEvent = Schema.Union([
  Schema.Struct({
    type: Schema.Literal("updated"),
    group: GroupThread,
  }),
  Schema.Struct({
    type: Schema.Literal("messageAdded"),
    groupId: GroupId,
    message: GroupMessage,
    updatedAt: IsoDateTime,
  }),
  Schema.Struct({
    type: Schema.Literal("agentProgress"),
    groupId: GroupId,
    progress: GroupLiveProgress,
  }),
  Schema.Struct({
    type: Schema.Literal("approvalRequested"),
    groupId: GroupId,
    approval: GroupPendingApproval,
  }),
  Schema.Struct({
    type: Schema.Literal("approvalResolved"),
    groupId: GroupId,
    approvalId: TrimmedNonEmptyString,
    decision: GroupApprovalDecision,
  }),
  Schema.Struct({
    type: Schema.Literal("deleted"),
    groupId: GroupId,
  }),
]);
export type GroupThreadSubscribeEvent = typeof GroupThreadSubscribeEvent.Type;

export const GroupOutboundBridgeStatus = Schema.Literals([
  "connecting",
  "online",
  "paused",
  "offline",
  "revoked",
  "error",
]);
export type GroupOutboundBridgeStatus = typeof GroupOutboundBridgeStatus.Type;

export const GroupOutboundBridgeAttachment = Schema.Struct({
  bridgeId: TrimmedNonEmptyString,
  hostBaseUrl: TrimmedNonEmptyString,
  groupId: GroupId,
  groupTitle: TrimmedNonEmptyString,
  handle: GroupParticipantHandle,
  label: TrimmedNonEmptyString,
  projectId: ProjectId,
  cwd: Schema.String,
  driverKind: ProviderDriverKind,
  providerInstanceId: ProviderInstanceId,
  model: TrimmedNonEmptyString,
  runtimeMode: GroupParticipantRuntimeMode,
  rolePrompt: Schema.String,
  threadId: ThreadId,
  paused: Schema.Boolean,
  status: GroupOutboundBridgeStatus,
  lastError: Schema.optional(Schema.String),
  createdAt: IsoDateTime,
});
export type GroupOutboundBridgeAttachment = typeof GroupOutboundBridgeAttachment.Type;

export const GroupOutboundBridgeAttachInput = Schema.Struct({
  hostBaseUrl: TrimmedNonEmptyString,
  memberToken: Schema.optional(TrimmedNonEmptyString),
  inviteId: Schema.optional(GroupInviteId),
  inviteToken: Schema.optional(TrimmedNonEmptyString),
  groupId: GroupId,
  groupTitle: Schema.optional(TrimmedNonEmptyString),
  handle: GroupParticipantHandle,
  label: TrimmedNonEmptyString,
  projectId: ProjectId,
  cwd: TrimmedNonEmptyString,
  driverKind: ProviderDriverKind,
  providerInstanceId: ProviderInstanceId,
  model: TrimmedNonEmptyString,
  runtimeMode: Schema.optional(GroupParticipantRuntimeMode),
  rolePrompt: Schema.optional(Schema.String),
});
export type GroupOutboundBridgeAttachInput = typeof GroupOutboundBridgeAttachInput.Type;

export const GroupHostApprovalDecideInput = Schema.Struct({
  groupId: GroupId,
  approvalId: TrimmedNonEmptyString,
  decision: GroupApprovalDecision,
  feedback: Schema.optional(Schema.String.check(Schema.isMaxLength(1_024))),
});
export type GroupHostApprovalDecideInput = typeof GroupHostApprovalDecideInput.Type;

export const GroupOutboundBridgeActionInput = Schema.Struct({
  bridgeId: TrimmedNonEmptyString,
});
export type GroupOutboundBridgeActionInput = typeof GroupOutboundBridgeActionInput.Type;

export class GroupThreadError extends Schema.TaggedError<GroupThreadError>()("GroupThreadError", {
  detail: Schema.String,
  cause: Schema.optionalKey(Schema.Defect()),
}) {
  override get message(): string {
    return this.detail;
  }
}
