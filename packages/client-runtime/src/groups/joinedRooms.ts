import {
  GroupId,
  GroupInviteId,
  GroupMemberId,
  GroupParticipantHandle,
  IsoDateTime,
  TrimmedNonEmptyString,
} from "@t3tools/contracts";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

export const JoinedGroupRoom = Schema.Struct({
  roomKey: TrimmedNonEmptyString,
  groupId: GroupId,
  inviteId: GroupInviteId,
  hostBaseUrl: TrimmedNonEmptyString,
  memberToken: TrimmedNonEmptyString,
  memberId: GroupMemberId,
  myHandle: GroupParticipantHandle,
  myLabel: TrimmedNonEmptyString,
  title: TrimmedNonEmptyString,
  allowAgentBridge: Schema.Boolean,
  joinedAt: IsoDateTime,
  expiresAt: Schema.optional(IsoDateTime),
});
export type JoinedGroupRoom = typeof JoinedGroupRoom.Type;

/** Metadata stored separately from secrets on platforms with per-key secure storage limits. */
export const JoinedGroupRoomMeta = Schema.Struct({
  roomKey: TrimmedNonEmptyString,
  groupId: GroupId,
  inviteId: GroupInviteId,
  hostBaseUrl: TrimmedNonEmptyString,
  memberId: GroupMemberId,
  myHandle: GroupParticipantHandle,
  myLabel: TrimmedNonEmptyString,
  title: TrimmedNonEmptyString,
  allowAgentBridge: Schema.Boolean,
  joinedAt: IsoDateTime,
  expiresAt: Schema.optional(IsoDateTime),
});
export type JoinedGroupRoomMeta = typeof JoinedGroupRoomMeta.Type;

const decodeJoinedRoomOption = Schema.decodeUnknownOption(JoinedGroupRoom);
const decodeJoinedRoomMetaOption = Schema.decodeUnknownOption(JoinedGroupRoomMeta);

export function normalizeGroupHostBaseUrl(baseUrl: string): string {
  return baseUrl.trim().replace(/\/+$/u, "");
}

export function makeJoinedGroupRoomKey(
  hostBaseUrl: string,
  groupId: GroupId,
  memberId: GroupMemberId,
): string {
  return `${normalizeGroupHostBaseUrl(hostBaseUrl)}::${groupId}::${memberId}`;
}

export function formatGroupHostLabel(hostBaseUrl: string): string {
  try {
    return new URL(hostBaseUrl).host;
  } catch {
    return hostBaseUrl;
  }
}

export function upsertJoinedGroupRoom(
  rooms: ReadonlyArray<JoinedGroupRoom>,
  nextRoom: JoinedGroupRoom,
): ReadonlyArray<JoinedGroupRoom> {
  const normalizedHost = normalizeGroupHostBaseUrl(nextRoom.hostBaseUrl);
  const filtered = rooms.filter(
    (item) =>
      item.roomKey !== nextRoom.roomKey &&
      !(
        normalizeGroupHostBaseUrl(item.hostBaseUrl) === normalizedHost &&
        item.groupId === nextRoom.groupId
      ),
  );
  return [nextRoom, ...filtered];
}

export function removeJoinedGroupRoom(
  rooms: ReadonlyArray<JoinedGroupRoom>,
  roomKey: string,
): ReadonlyArray<JoinedGroupRoom> {
  return rooms.filter((item) => item.roomKey !== roomKey);
}

export function updateJoinedGroupRoomMeta(
  rooms: ReadonlyArray<JoinedGroupRoom>,
  roomKey: string,
  patch: {
    readonly title?: string;
    readonly myHandle?: GroupParticipantHandle;
    readonly myLabel?: string;
    readonly allowAgentBridge?: boolean;
  },
): ReadonlyArray<JoinedGroupRoom> {
  let changed = false;
  const next = rooms.map((room) => {
    if (room.roomKey !== roomKey) return room;
    const nextTitle = patch.title?.trim() || room.title;
    const nextHandle = patch.myHandle ?? room.myHandle;
    const nextLabel = patch.myLabel?.trim() || room.myLabel;
    const nextBridge = patch.allowAgentBridge ?? room.allowAgentBridge;
    if (
      nextTitle === room.title &&
      nextHandle === room.myHandle &&
      nextLabel === room.myLabel &&
      nextBridge === room.allowAgentBridge
    ) {
      return room;
    }
    changed = true;
    return {
      ...room,
      title: nextTitle,
      myHandle: nextHandle,
      myLabel: nextLabel,
      allowAgentBridge: nextBridge,
    };
  });
  return changed ? next : rooms;
}

export function parseStoredJoinedGroupRooms(raw: string | null): ReadonlyArray<JoinedGroupRoom> {
  if (!raw) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return [];
  }
  if (!Array.isArray(parsed)) return [];
  const valid: Array<JoinedGroupRoom> = [];
  for (const entry of parsed) {
    const decoded = decodeJoinedRoomOption(entry);
    if (Option.isSome(decoded)) {
      valid.push(decoded.value);
    }
  }
  return valid;
}

export function parseStoredJoinedGroupRoomMetas(
  raw: string | null,
): ReadonlyArray<JoinedGroupRoomMeta> {
  if (!raw) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return [];
  }
  if (!Array.isArray(parsed)) return [];
  const valid: Array<JoinedGroupRoomMeta> = [];
  for (const entry of parsed) {
    const decoded = decodeJoinedRoomMetaOption(entry);
    if (Option.isSome(decoded)) {
      valid.push(decoded.value);
    }
  }
  return valid;
}

export function stripJoinedGroupRoomToken(room: JoinedGroupRoom): JoinedGroupRoomMeta {
  const { memberToken: _omit, ...meta } = room;
  return meta;
}
