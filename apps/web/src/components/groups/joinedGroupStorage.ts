import {
  type JoinedGroupRoom,
  parseStoredJoinedGroupRooms,
  removeJoinedGroupRoom,
  updateJoinedGroupRoomMeta,
  upsertJoinedGroupRoom,
} from "@t3tools/client-runtime/groups/joined-rooms";
import type { GroupParticipantHandle } from "@t3tools/contracts";

const JOINED_ROOMS_STORAGE_KEY = "korus.joinedGroupRooms.v1";
const SHARE_BASE_URL_STORAGE_KEY = "korus.groupShareBaseUrl.v1";

type Listener = () => void;
const listeners = new Set<Listener>();

function notifyListeners(): void {
  for (const listener of listeners) {
    listener();
  }
}

export function subscribeJoinedGroupRooms(listener: Listener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function readJoinedGroupRooms(): ReadonlyArray<JoinedGroupRoom> {
  if (typeof window === "undefined") return [];
  try {
    return parseStoredJoinedGroupRooms(window.localStorage.getItem(JOINED_ROOMS_STORAGE_KEY));
  } catch {
    return [];
  }
}

function writeJoinedGroupRooms(rooms: ReadonlyArray<JoinedGroupRoom>): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(JOINED_ROOMS_STORAGE_KEY, JSON.stringify(rooms));
  } catch {}
  notifyListeners();
}

export function saveJoinedGroupRoom(room: JoinedGroupRoom): ReadonlyArray<JoinedGroupRoom> {
  const next = upsertJoinedGroupRoom(readJoinedGroupRooms(), room);
  writeJoinedGroupRooms(next);
  return next;
}

export function deleteJoinedGroupRoom(roomKey: string): ReadonlyArray<JoinedGroupRoom> {
  const next = removeJoinedGroupRoom(readJoinedGroupRooms(), roomKey);
  writeJoinedGroupRooms(next);
  return next;
}

export function patchJoinedGroupRoomMeta(
  roomKey: string,
  patch: {
    readonly title?: string;
    readonly myHandle?: GroupParticipantHandle;
    readonly myLabel?: string;
    readonly allowAgentBridge?: boolean;
  },
): ReadonlyArray<JoinedGroupRoom> {
  const prev = readJoinedGroupRooms();
  const next = updateJoinedGroupRoomMeta(prev, roomKey, patch);
  if (next !== prev) {
    writeJoinedGroupRooms(next);
  }
  return next;
}

export function readRememberedShareBaseUrl(): string {
  if (typeof window === "undefined") return "";
  try {
    return window.localStorage.getItem(SHARE_BASE_URL_STORAGE_KEY)?.trim() ?? "";
  } catch {
    return "";
  }
}

export function saveRememberedShareBaseUrl(baseUrl: string): void {
  if (typeof window === "undefined") return;
  const trimmed = baseUrl.trim().replace(/\/+$/u, "");
  try {
    if (trimmed) {
      window.localStorage.setItem(SHARE_BASE_URL_STORAGE_KEY, trimmed);
    } else {
      window.localStorage.removeItem(SHARE_BASE_URL_STORAGE_KEY);
    }
  } catch {}
}
