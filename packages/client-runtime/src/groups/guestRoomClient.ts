// @effect-diagnostics globalFetch:off globalTimers:off -- Cross-platform guest room HTTP/SSE transport runs in web and native clients outside an Effect runtime.
import {
  GROUP_GUEST_ROUTE_PREFIX,
  type GroupApprovalDecision,
  GroupGuestLeaveResult,
  GroupGuestRedeemResult,
  GroupGuestSnapshotResult,
  GroupGuestStreamEvent,
  type GroupGuestView,
  type GroupHumanMember,
  type GroupMessage,
} from "@t3tools/contracts";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import {
  type JoinedGroupRoom,
  makeJoinedGroupRoomKey,
  normalizeGroupHostBaseUrl,
} from "./joinedRooms.ts";

const MAX_GUEST_MESSAGES = 200;
const RECONNECT_DELAYS_MS = [1000, 2000, 5000, 10_000] as const;
const POLL_FALLBACK_INTERVAL_MS = 3000;

const decodeRedeemResult = Schema.decodeUnknownOption(GroupGuestRedeemResult);
const decodeSnapshotResult = Schema.decodeUnknownOption(GroupGuestSnapshotResult);
const decodeLeaveResult = Schema.decodeUnknownOption(GroupGuestLeaveResult);
const decodeStreamEvent = Schema.decodeUnknownOption(GroupGuestStreamEvent);

export type JoinedGroupConnectionStatus = "connecting" | "connected" | "reconnecting" | "revoked";

export class JoinedGroupClientError extends Schema.TaggedError<JoinedGroupClientError>()(
  "JoinedGroupClientError",
  {
    detail: Schema.String,
    status: Schema.Number,
    reason: Schema.optional(Schema.String),
  },
) {
  override get message(): string {
    return this.detail;
  }
}

export const isJoinedGroupClientError = Schema.is(JoinedGroupClientError);

interface ErrorPayload {
  readonly reason?: string;
  readonly message?: string;
}

async function readErrorPayload(response: Response): Promise<ErrorPayload> {
  try {
    const parsed = (await response.json()) as ErrorPayload;
    return typeof parsed === "object" && parsed !== null ? parsed : {};
  } catch {
    return {};
  }
}

function buildGuestUrl(hostBaseUrl: string, suffix: string): string {
  return `${normalizeGroupHostBaseUrl(hostBaseUrl)}${GROUP_GUEST_ROUTE_PREFIX}${suffix}`;
}

export async function redeemGroupInvite(input: {
  readonly baseUrl: string;
  readonly inviteId: string;
  readonly token: string;
  readonly label?: string;
  readonly handle?: string;
  readonly signal?: AbortSignal;
}): Promise<{
  readonly room: JoinedGroupRoom;
  readonly group: GroupGuestView;
  readonly member: GroupHumanMember;
}> {
  const hostBaseUrl = normalizeGroupHostBaseUrl(input.baseUrl);
  const response = await fetch(buildGuestUrl(hostBaseUrl, "/redeem"), {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      inviteId: input.inviteId,
      token: input.token,
      ...(input.label?.trim() ? { label: input.label.trim() } : {}),
      ...(input.handle?.trim() ? { handle: input.handle.trim() } : {}),
    }),
    ...(input.signal ? { signal: input.signal } : {}),
  });

  if (!response.ok) {
    const err = await readErrorPayload(response);
    throw new JoinedGroupClientError({
      detail: err.message ?? `Could not join group (${response.status}).`,
      status: response.status,
      ...(err.reason !== undefined ? { reason: err.reason } : {}),
    });
  }

  const raw: unknown = await response.json();
  const decoded = decodeRedeemResult(raw);
  if (Option.isNone(decoded)) {
    throw new JoinedGroupClientError({
      detail: "Unexpected response from host server.",
      status: response.status,
    });
  }
  const result = decoded.value;
  const room: JoinedGroupRoom = {
    roomKey: makeJoinedGroupRoomKey(hostBaseUrl, result.group.groupId, result.member.memberId),
    groupId: result.group.groupId,
    inviteId: result.inviteId,
    hostBaseUrl,
    memberToken: result.memberToken,
    memberId: result.member.memberId,
    myHandle: result.member.handle,
    myLabel: result.member.label,
    title: result.group.title,
    allowAgentBridge: result.allowAgentBridge,
    joinedAt: result.member.joinedAt,
    expiresAt: result.expiresAt,
  };
  return {
    room,
    group: result.group,
    member: result.member,
  };
}

export async function fetchJoinedGroupSnapshot(input: {
  readonly room: JoinedGroupRoom;
  readonly signal?: AbortSignal;
}): Promise<GroupGuestSnapshotResult> {
  const response = await fetch(buildGuestUrl(input.room.hostBaseUrl, "/snapshot"), {
    method: "GET",
    headers: {
      authorization: `Bearer ${input.room.memberToken}`,
      accept: "application/json",
    },
    ...(input.signal ? { signal: input.signal } : {}),
  });
  if (!response.ok) {
    const err = await readErrorPayload(response);
    throw new JoinedGroupClientError({
      detail: err.message ?? `Could not load group (${response.status}).`,
      status: response.status,
      ...(err.reason !== undefined ? { reason: err.reason } : {}),
    });
  }
  const raw: unknown = await response.json();
  const decoded = decodeSnapshotResult(raw);
  if (Option.isNone(decoded)) {
    throw new JoinedGroupClientError({
      detail: "Unexpected group snapshot payload.",
      status: response.status,
    });
  }
  return decoded.value;
}

export async function sendJoinedGroupMessage(input: {
  readonly room: JoinedGroupRoom;
  readonly text: string;
  readonly signal?: AbortSignal;
}): Promise<{
  readonly message: GroupMessage;
  readonly dispatchedHandles: ReadonlyArray<string>;
}> {
  const response = await fetch(buildGuestUrl(input.room.hostBaseUrl, "/send"), {
    method: "POST",
    headers: {
      authorization: `Bearer ${input.room.memberToken}`,
      "content-type": "application/json",
    },
    body: JSON.stringify({ text: input.text }),
    ...(input.signal ? { signal: input.signal } : {}),
  });
  if (!response.ok) {
    const err = await readErrorPayload(response);
    throw new JoinedGroupClientError({
      detail: err.message ?? `Could not send message (${response.status}).`,
      status: response.status,
      ...(err.reason !== undefined ? { reason: err.reason } : {}),
    });
  }
  return (await response.json()) as {
    readonly message: GroupMessage;
    readonly dispatchedHandles: ReadonlyArray<string>;
  };
}

export async function leaveJoinedGroupRoom(input: {
  readonly room: JoinedGroupRoom;
  readonly signal?: AbortSignal;
}): Promise<GroupGuestLeaveResult> {
  const response = await fetch(buildGuestUrl(input.room.hostBaseUrl, "/leave"), {
    method: "POST",
    headers: {
      authorization: `Bearer ${input.room.memberToken}`,
      "content-type": "application/json",
    },
    ...(input.signal ? { signal: input.signal } : {}),
  });
  if (!response.ok) {
    const err = await readErrorPayload(response);
    throw new JoinedGroupClientError({
      detail: err.message ?? `Could not leave group (${response.status}).`,
      status: response.status,
      ...(err.reason !== undefined ? { reason: err.reason } : {}),
    });
  }
  const raw: unknown = await response.json();
  const decoded = decodeLeaveResult(raw);
  if (Option.isNone(decoded)) {
    return { left: true, groupId: input.room.groupId };
  }
  return decoded.value;
}

export async function decideJoinedGroupApproval(input: {
  readonly room: JoinedGroupRoom;
  readonly approvalId: string;
  readonly decision: GroupApprovalDecision;
  readonly feedback?: string;
  readonly signal?: AbortSignal;
}): Promise<{ readonly decided: boolean; readonly approvalId: string }> {
  const response = await fetch(
    buildGuestUrl(
      input.room.hostBaseUrl,
      `/approvals/${encodeURIComponent(input.approvalId)}/decide`,
    ),
    {
      method: "POST",
      headers: {
        authorization: `Bearer ${input.room.memberToken}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        decision: input.decision,
        ...(input.feedback?.trim() ? { feedback: input.feedback.trim() } : {}),
      }),
      ...(input.signal ? { signal: input.signal } : {}),
    },
  );
  if (!response.ok) {
    const err = await readErrorPayload(response);
    throw new JoinedGroupClientError({
      detail: err.message ?? `Could not submit approval decision (${response.status}).`,
      status: response.status,
      ...(err.reason !== undefined ? { reason: err.reason } : {}),
    });
  }
  return (await response.json()) as { readonly decided: boolean; readonly approvalId: string };
}

export async function registerJoinedGroupPushToken(input: {
  readonly room: JoinedGroupRoom;
  readonly expoPushToken: string;
  readonly signal?: AbortSignal;
}): Promise<void> {
  const response = await fetch(buildGuestUrl(input.room.hostBaseUrl, "/push/register"), {
    method: "POST",
    headers: {
      authorization: `Bearer ${input.room.memberToken}`,
      "content-type": "application/json",
    },
    body: JSON.stringify({ expoPushToken: input.expoPushToken }),
    ...(input.signal ? { signal: input.signal } : {}),
  });
  if (!response.ok) {
    const err = await readErrorPayload(response);
    throw new JoinedGroupClientError({
      detail: err.message ?? `Could not register push token (${response.status}).`,
      status: response.status,
      ...(err.reason !== undefined ? { reason: err.reason } : {}),
    });
  }
}

export function applyGuestStreamEvent(
  prev: GroupGuestView | null,
  event: GroupGuestStreamEvent,
): GroupGuestView | null {
  if (event.type === "snapshot" || event.type === "updated") {
    return event.group;
  }
  if (event.type === "messageAdded") {
    if (!prev || prev.groupId !== event.groupId) return prev;
    if (prev.messages.some((m) => m.id === event.message.id)) return prev;
    return {
      ...prev,
      messages: [...prev.messages, event.message].slice(-MAX_GUEST_MESSAGES),
      updatedAt: event.updatedAt,
    };
  }
  if (event.type === "approvalRequested") {
    if (!prev || prev.groupId !== event.groupId) return prev;
    const filtered = prev.pendingApprovals.filter(
      (item) => item.approvalId !== event.approval.approvalId,
    );
    return {
      ...prev,
      pendingApprovals: [...filtered, event.approval],
    };
  }
  if (event.type === "approvalResolved") {
    if (!prev || prev.groupId !== event.groupId) return prev;
    return {
      ...prev,
      pendingApprovals: prev.pendingApprovals.filter(
        (item) => item.approvalId !== event.approvalId,
      ),
    };
  }
  return prev;
}

function parseSseDataBlocks(buffer: string): {
  readonly events: ReadonlyArray<string>;
  readonly remainder: string;
} {
  const normalized = buffer.replace(/\r\n/g, "\n");
  const blocks = normalized.split("\n\n");
  const remainder = blocks.pop() ?? "";
  const events: Array<string> = [];
  for (const block of blocks) {
    const dataLines: Array<string> = [];
    for (const line of block.split("\n")) {
      if (line.startsWith(":")) continue;
      if (line.startsWith("data:")) {
        const value = line.slice(5);
        dataLines.push(value.startsWith(" ") ? value.slice(1) : value);
      }
    }
    if (dataLines.length > 0) {
      events.push(dataLines.join("\n"));
    }
  }
  return { events, remainder };
}

function sleepAbortable(ms: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) return Promise.resolve();
  return new Promise((resolve) => {
    const onAbort = () => {
      clearTimeout(timer);
      resolve();
    };
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

/**
 * Subscribes to a joined group's live SSE stream using `Authorization: Bearer`.
 * Automatically reconnects on transient errors, falls back to polling if streaming
 * `ReadableStream` is unavailable in the runtime, and stops permanently if revoked.
 */
export function subscribeJoinedGroupRoom(input: {
  readonly room: JoinedGroupRoom;
  readonly onEvent: (event: GroupGuestStreamEvent) => void;
  readonly onStatusChange?: (status: JoinedGroupConnectionStatus) => void;
}): () => void {
  const controller = new AbortController();
  const { signal } = controller;

  const runPollingLoop = async () => {
    let first = true;
    while (!signal.aborted) {
      try {
        const snapshot = await fetchJoinedGroupSnapshot({ room: input.room, signal });
        if (signal.aborted) return;
        input.onStatusChange?.("connected");
        if (first) {
          first = false;
          input.onEvent({
            type: "snapshot",
            group: snapshot.group,
            member: snapshot.member,
            allowAgentBridge: snapshot.allowAgentBridge,
          });
        } else {
          input.onEvent({ type: "updated", group: snapshot.group });
        }
      } catch (err) {
        if (signal.aborted) return;
        if (
          isJoinedGroupClientError(err) &&
          (err.status === 401 || err.status === 403 || err.status === 404)
        ) {
          input.onStatusChange?.("revoked");
          input.onEvent({ type: "revoked", reason: err.message });
          return;
        }
        input.onStatusChange?.("reconnecting");
      }
      await sleepAbortable(POLL_FALLBACK_INTERVAL_MS, signal);
    }
  };

  const runStreamLoop = async () => {
    let attempt = 0;
    input.onStatusChange?.("connecting");

    while (!signal.aborted) {
      try {
        const response = await fetch(buildGuestUrl(input.room.hostBaseUrl, "/stream"), {
          method: "GET",
          headers: {
            authorization: `Bearer ${input.room.memberToken}`,
            accept: "text/event-stream",
          },
          signal,
        });

        if (response.status === 401 || response.status === 403 || response.status === 404) {
          const err = await readErrorPayload(response);
          input.onStatusChange?.("revoked");
          input.onEvent({
            type: "revoked",
            reason: err.message ?? "Your access to this group was revoked.",
          });
          return;
        }

        if (!response.ok) {
          throw new Error(`HTTP ${response.status}`);
        }

        if (!response.body || typeof response.body.getReader !== "function") {
          await runPollingLoop();
          return;
        }

        attempt = 0;
        input.onStatusChange?.("connected");

        const reader = response.body.getReader();
        const decoder = new TextDecoder();
        let buffer = "";

        while (!signal.aborted) {
          const chunk = await reader.read();
          if (chunk.done) break;
          buffer += decoder.decode(chunk.value, { stream: true });
          const { events, remainder } = parseSseDataBlocks(buffer);
          buffer = remainder;
          for (const rawData of events) {
            let json: unknown;
            try {
              json = JSON.parse(rawData);
            } catch {
              continue;
            }
            const decoded = decodeStreamEvent(json);
            if (Option.isNone(decoded)) continue;
            const event = decoded.value;
            input.onEvent(event);
            if (event.type === "revoked") {
              input.onStatusChange?.("revoked");
              await reader.cancel().catch(() => {});
              return;
            }
          }
        }
      } catch {
        if (signal.aborted) return;
      }

      if (signal.aborted) return;
      input.onStatusChange?.("reconnecting");
      const delay = RECONNECT_DELAYS_MS[Math.min(attempt, RECONNECT_DELAYS_MS.length - 1)]!;
      attempt += 1;
      await sleepAbortable(delay, signal);
    }
  };

  void runStreamLoop();
  return () => {
    controller.abort();
  };
}
