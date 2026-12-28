import {
  type JoinedGroupRoom,
  parseStoredJoinedGroupRoomMetas,
  removeJoinedGroupRoom,
  stripJoinedGroupRoomToken,
  updateJoinedGroupRoomMeta,
  upsertJoinedGroupRoom,
} from "@t3tools/client-runtime/groups/joined-rooms";
import type { GroupParticipantHandle } from "@t3tools/contracts";
import * as SecureStore from "expo-secure-store";

const JOINED_ROOMS_META_KEY = "korus.joinedGroupRooms.meta.v1";
const SHARE_BASE_URL_KEY = "korus.groupShareBaseUrl.v1";
const DEVICE_ONLY = { keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY };

function tokenStorageKey(roomKey: string): string {
  // SecureStore keys allow [a-zA-Z0-9._-]; FNV-1a hash keeps keys short and valid.
  let hash = 2166136261;
  for (let i = 0; i < roomKey.length; i += 1) {
    hash ^= roomKey.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return `korus.grpTok.${(hash >>> 0).toString(36)}`;
}

export async function loadMobileJoinedGroupRooms(): Promise<ReadonlyArray<JoinedGroupRoom>> {
  try {
    const raw = await SecureStore.getItemAsync(JOINED_ROOMS_META_KEY, DEVICE_ONLY);
    const metas = parseStoredJoinedGroupRoomMetas(raw);
    const hydrated: Array<JoinedGroupRoom> = [];
    for (const meta of metas) {
      const token = await SecureStore.getItemAsync(tokenStorageKey(meta.roomKey), DEVICE_ONLY);
      if (token) {
        hydrated.push({ ...meta, memberToken: token });
      }
    }
    return hydrated;
  } catch {
    return [];
  }
}

async function persistMobileJoinedGroupRooms(rooms: ReadonlyArray<JoinedGroupRoom>): Promise<void> {
  const metas = rooms.map(stripJoinedGroupRoomToken);
  await SecureStore.setItemAsync(JOINED_ROOMS_META_KEY, JSON.stringify(metas), DEVICE_ONLY).catch(
    () => {},
  );
  for (const room of rooms) {
    await SecureStore.setItemAsync(
      tokenStorageKey(room.roomKey),
      room.memberToken,
      DEVICE_ONLY,
    ).catch(() => {});
  }
}

export async function saveMobileJoinedGroupRoom(
  current: ReadonlyArray<JoinedGroupRoom>,
  nextRoom: JoinedGroupRoom,
): Promise<ReadonlyArray<JoinedGroupRoom>> {
  const next = upsertJoinedGroupRoom(current, nextRoom);
  await persistMobileJoinedGroupRooms(next);
  return next;
}

export async function deleteMobileJoinedGroupRoom(
  current: ReadonlyArray<JoinedGroupRoom>,
  roomKey: string,
): Promise<ReadonlyArray<JoinedGroupRoom>> {
  const next = removeJoinedGroupRoom(current, roomKey);
  await persistMobileJoinedGroupRooms(next);
  await SecureStore.deleteItemAsync(tokenStorageKey(roomKey), DEVICE_ONLY).catch(() => {});
  return next;
}

export async function patchMobileJoinedGroupRoom(
  current: ReadonlyArray<JoinedGroupRoom>,
  roomKey: string,
  patch: {
    readonly title?: string;
    readonly myHandle?: GroupParticipantHandle;
    readonly myLabel?: string;
    readonly allowAgentBridge?: boolean;
  },
): Promise<ReadonlyArray<JoinedGroupRoom>> {
  const next = updateJoinedGroupRoomMeta(current, roomKey, patch);
  if (next !== current) {
    await persistMobileJoinedGroupRooms(next);
  }
  return next;
}

export async function loadMobileGroupShareBaseUrl(): Promise<string> {
  try {
    return (await SecureStore.getItemAsync(SHARE_BASE_URL_KEY, DEVICE_ONLY))?.trim() ?? "";
  } catch {
    return "";
  }
}

export async function saveMobileGroupShareBaseUrl(baseUrl: string): Promise<void> {
  const trimmed = baseUrl.trim().replace(/\/+$/u, "");
  try {
    if (trimmed) {
      await SecureStore.setItemAsync(SHARE_BASE_URL_KEY, trimmed, DEVICE_ONLY);
    } else {
      await SecureStore.deleteItemAsync(SHARE_BASE_URL_KEY, DEVICE_ONLY);
    }
  } catch {}
}
