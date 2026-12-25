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

export const GroupId = TrimmedNonEmptyString.check(
  Schema.isMaxLength(128),
  Schema.isPattern(/^[a-zA-Z0-9][a-zA-Z0-9._-]*$/),
);
export type GroupId = typeof GroupId.Type;

export const GroupParticipantHandle = TrimmedNonEmptyString.check(
  Schema.isMaxLength(48),
  Schema.isPattern(/^[a-z0-9][a-z0-9_-]*$/),
);
export type GroupParticipantHandle = typeof GroupParticipantHandle.Type;

export const GroupParticipant = Schema.Struct({
  handle: GroupParticipantHandle,
  label: TrimmedNonEmptyString,
  driverKind: ProviderDriverKind,
  providerInstanceId: ProviderInstanceId,
  model: TrimmedNonEmptyString,
  rolePrompt: Schema.String,
  threadId: ThreadId,
});
export type GroupParticipant = typeof GroupParticipant.Type;

export const GroupParticipantDraft = Schema.Struct({
  handle: GroupParticipantHandle,
  label: TrimmedNonEmptyString,
  driverKind: ProviderDriverKind,
  providerInstanceId: ProviderInstanceId,
  model: TrimmedNonEmptyString,
  rolePrompt: Schema.String.pipe(Schema.withDecodingDefault(Effect.succeed(""))),
  threadId: Schema.optional(ThreadId),
  branch: Schema.optional(Schema.NullOr(TrimmedNonEmptyString)),
  worktreePath: Schema.optional(Schema.NullOr(TrimmedNonEmptyString)),
});
export type GroupParticipantDraft = typeof GroupParticipantDraft.Type;

export const GroupMessage = Schema.Struct({
  id: TrimmedNonEmptyString,
  senderKind: Schema.Literals(["user", "agent", "system"]),
  senderHandle: Schema.String,
  senderLabel: Schema.String,
  text: Schema.String,
  mentions: Schema.Array(Schema.String),
  hopDepth: NonNegativeInt,
  createdAt: IsoDateTime,
});
export type GroupMessage = typeof GroupMessage.Type;

export const GroupThread = Schema.Struct({
  groupId: GroupId,
  title: TrimmedNonEmptyString,
  projectId: ProjectId,
  cwd: Schema.String,
  participants: Schema.Array(GroupParticipant),
  maxAutoTurns: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 8 })).pipe(
    Schema.withDecodingDefault(Effect.succeed(3)),
  ),
  allowPeerMentions: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(true))),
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
  maxAutoTurns: Schema.optional(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 8 }))),
  allowPeerMentions: Schema.optional(Schema.Boolean),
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
    type: Schema.Literal("deleted"),
    groupId: GroupId,
  }),
]);
export type GroupThreadSubscribeEvent = typeof GroupThreadSubscribeEvent.Type;

export class GroupThreadError extends Schema.TaggedError<GroupThreadError>()("GroupThreadError", {
  detail: Schema.String,
  cause: Schema.optionalKey(Schema.Defect()),
}) {
  override get message(): string {
    return this.detail;
  }
}
