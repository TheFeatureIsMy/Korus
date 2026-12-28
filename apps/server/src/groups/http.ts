import {
  GROUP_GUEST_INVITE_PARAM,
  GROUP_GUEST_ROUTE_PREFIX,
  GroupApprovalDecideInput,
  GroupBridgeApprovalRequestInput,
  GroupBridgeApprovalResolvedInput,
  GroupBridgeDispatchEvent,
  GroupBridgeProgressInput,
  GroupBridgeRegisterInput,
  GroupBridgeRegisterResult,
  GroupBridgeResultInput,
  GroupGuestLeaveResult,
  GroupGuestRedeemInput,
  GroupGuestRedeemResult,
  GroupGuestSendInput,
  GroupGuestSnapshotResult,
  GroupGuestStreamEvent,
  GroupPendingApproval,
  GroupPushRegisterInput,
  groupGuestSessionCookieName,
} from "@t3tools/contracts";
import * as ByteSize from "effect/ByteSize";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";
import * as HttpIncomingMessage from "effect/http/HttpIncomingMessage";

import { eventStreamResponse } from "../eventStreamResponse.ts";
import {
  GroupAccessError,
  GroupTurnCoordinator,
} from "../orchestration-v2/GroupTurnCoordinator.ts";

const NO_STORE = { "cache-control": "no-store" };
const JSON_MAX_BODY_BYTES = 128 * 1024;
const REDEEM_RATE_WINDOW_MS = 5 * 60 * 1_000;
const REDEEM_RATE_MAX_ATTEMPTS = 20;
const REDEEM_RATE_MAX_KEYS = 2_000;

const redeemAttemptsByClient = new Map<string, Array<number>>();

const checkRedeemRateLimit = (clientKey: string, nowMs: number): boolean => {
  if (redeemAttemptsByClient.size > REDEEM_RATE_MAX_KEYS) {
    for (const [key, stamps] of redeemAttemptsByClient) {
      if (stamps.every((ts) => nowMs - ts > REDEEM_RATE_WINDOW_MS)) {
        redeemAttemptsByClient.delete(key);
      }
    }
  }
  const existing = redeemAttemptsByClient.get(clientKey) ?? [];
  const recent = existing.filter((ts) => nowMs - ts <= REDEEM_RATE_WINDOW_MS);
  if (recent.length >= REDEEM_RATE_MAX_ATTEMPTS) {
    redeemAttemptsByClient.set(clientKey, recent);
    return false;
  }
  recent.push(nowMs);
  redeemAttemptsByClient.set(clientKey, recent);
  return true;
};

const clientIpKey = (request: HttpServerRequest.HttpServerRequest): string => {
  const forwarded = request.headers["x-forwarded-for"];
  if (typeof forwarded === "string" && forwarded.trim()) {
    return forwarded.split(",")[0]?.trim() || "unknown";
  }
  const realIp = request.headers["x-real-ip"];
  if (typeof realIp === "string" && realIp.trim()) {
    return realIp.trim();
  }
  return "local";
};

const decodeRedeem = Schema.decodeUnknownEffect(GroupGuestRedeemInput);
const decodeSend = Schema.decodeUnknownEffect(GroupGuestSendInput);
const decodeBridgeRegister = Schema.decodeUnknownEffect(GroupBridgeRegisterInput);
const decodeBridgeProgress = Schema.decodeUnknownEffect(GroupBridgeProgressInput);
const decodeBridgeApprovalRequest = Schema.decodeUnknownEffect(GroupBridgeApprovalRequestInput);
const decodeBridgeApprovalResolved = Schema.decodeUnknownEffect(GroupBridgeApprovalResolvedInput);
const decodeApprovalDecide = Schema.decodeUnknownEffect(GroupApprovalDecideInput);
const decodePushRegister = Schema.decodeUnknownEffect(GroupPushRegisterInput);
const decodeBridgeResult = Schema.decodeUnknownEffect(GroupBridgeResultInput);

const encodeGuestStreamEvent = Schema.encodeEffect(Schema.fromJsonString(GroupGuestStreamEvent));
const encodeGuestRedeemResult = Schema.encodeEffect(GroupGuestRedeemResult);
const encodeGuestSnapshotResult = Schema.encodeEffect(GroupGuestSnapshotResult);
const encodeGuestLeaveResult = Schema.encodeEffect(GroupGuestLeaveResult);
const encodePendingApproval = Schema.encodeEffect(GroupPendingApproval);
const encodeBridgeDispatchEvent = Schema.encodeEffect(
  Schema.fromJsonString(GroupBridgeDispatchEvent),
);
const encodeBridgeRegisterResult = Schema.encodeEffect(GroupBridgeRegisterResult);

const badRequest = (message = "The request was not valid.") =>
  HttpServerResponse.json({ reason: "invalid", message }, { status: 400, headers: NO_STORE });

const accessErrorResponse = (error: GroupAccessError) =>
  HttpServerResponse.json(
    { reason: error.reason, message: error.message },
    {
      status:
        error.reason === "not_found"
          ? 404
          : error.reason === "conflict"
            ? 409
            : error.reason === "invalid" ||
                error.reason === "revoked" ||
                error.reason === "expired" ||
                error.reason === "forbidden"
              ? 403
              : 400,
      headers: NO_STORE,
    },
  );

const groupErrorResponse = (error: { readonly message: string }) =>
  HttpServerResponse.json(
    { reason: "error", message: error.message },
    { status: 500, headers: NO_STORE },
  );

const readJson = Effect.gen(function* () {
  const request = yield* HttpServerRequest.HttpServerRequest;
  if (Number(request.headers["content-length"] ?? "0") > JSON_MAX_BODY_BYTES) {
    return yield* new GroupAccessError({
      reason: "invalid",
      detail: "Request body exceeds size limit.",
    });
  }
  return yield* request.json.pipe(
    Effect.provideService(HttpIncomingMessage.MaxBodySize, ByteSize.bytes(JSON_MAX_BODY_BYTES)),
  );
});

const requestedInviteId = (request: HttpServerRequest.HttpServerRequest) =>
  new URLSearchParams(request.url.split("?", 2)[1] ?? "").get(GROUP_GUEST_INVITE_PARAM)?.trim() ??
  "";

const readGuestCookie = (request: HttpServerRequest.HttpServerRequest, inviteId: string) =>
  inviteId ? (request.cookies[groupGuestSessionCookieName(inviteId)] ?? "") : "";

const isHttpsRequest = (request: HttpServerRequest.HttpServerRequest): boolean => {
  const forwarded = request.headers["x-forwarded-proto"];
  if (typeof forwarded === "string") {
    return forwarded.split(",")[0]?.trim().toLowerCase() === "https";
  }
  return request.url.startsWith("https://");
};

const readBearerToken = (request: HttpServerRequest.HttpServerRequest): string => {
  const auth = request.headers.authorization;
  if (typeof auth !== "string") return "";
  const match = /^Bearer\s+(.+)$/i.exec(auth.trim());
  return match?.[1]?.trim() ?? "";
};

const resolveGuestCredentials = (
  request: HttpServerRequest.HttpServerRequest,
): { readonly inviteId: string; readonly token: string; readonly usedCookie: boolean } | null => {
  const bearer = readBearerToken(request);
  if (bearer) {
    return { inviteId: requestedInviteId(request), token: bearer, usedCookie: false };
  }
  const inviteId = requestedInviteId(request);
  const cookieToken = readGuestCookie(request, inviteId);
  if (inviteId && cookieToken) {
    return { inviteId, token: cookieToken, usedCookie: true };
  }
  return null;
};

const redeemRoute = HttpRouter.add(
  "POST",
  `${GROUP_GUEST_ROUTE_PREFIX}/redeem`,
  Effect.gen(function* () {
    const request = yield* HttpServerRequest.HttpServerRequest;
    const nowMs = yield* Effect.clockWith((clock) => clock.currentTimeMillis);
    if (!checkRedeemRateLimit(clientIpKey(request), nowMs)) {
      return yield* HttpServerResponse.json(
        { reason: "rate_limited", message: "Too many invite attempts. Please wait a few minutes." },
        { status: 429, headers: NO_STORE },
      );
    }
    const body = yield* readJson.pipe(Effect.flatMap(decodeRedeem), Effect.option);
    if (body._tag === "None") return yield* badRequest("Invalid invite redeem payload.");
    const coordinator = yield* GroupTurnCoordinator;
    return yield* coordinator.redeemGuestInvite(body.value).pipe(
      Effect.flatMap((result) =>
        encodeGuestRedeemResult({
          group: result.group,
          member: result.member,
          allowAgentBridge: result.allowAgentBridge,
          memberToken: result.memberToken,
          inviteId: result.inviteId,
          expiresAt: result.expiresAt,
        }).pipe(
          Effect.flatMap((encoded) =>
            HttpServerResponse.json(encoded, { status: 200, headers: NO_STORE }),
          ),
          Effect.orDie,
          Effect.map((response) =>
            HttpServerResponse.setCookieUnsafe(
              response,
              groupGuestSessionCookieName(result.inviteId),
              result.sessionToken,
              {
                httpOnly: true,
                secure: isHttpsRequest(request),
                sameSite: "lax",
                path: GROUP_GUEST_ROUTE_PREFIX,
                maxAge: Duration.millis(result.ttlMs),
              },
            ),
          ),
        ),
      ),
      Effect.catchTags({
        GroupAccessError: accessErrorResponse,
        GroupThreadError: groupErrorResponse,
      }),
    );
  }),
);

const snapshotRoute = HttpRouter.add(
  "GET",
  `${GROUP_GUEST_ROUTE_PREFIX}/snapshot`,
  Effect.gen(function* () {
    const request = yield* HttpServerRequest.HttpServerRequest;
    const creds = resolveGuestCredentials(request);
    if (!creds) {
      return yield* accessErrorResponse(
        new GroupAccessError({
          reason: "invalid",
          detail: "Join the group with your invite link first.",
        }),
      );
    }
    const coordinator = yield* GroupTurnCoordinator;
    return yield* coordinator.getGuestSnapshot(creds.inviteId, creds.token).pipe(
      Effect.flatMap((snapshot) =>
        encodeGuestSnapshotResult(snapshot).pipe(
          Effect.flatMap((encoded) =>
            HttpServerResponse.json(encoded, { status: 200, headers: NO_STORE }),
          ),
          Effect.orDie,
        ),
      ),
      Effect.catchTags({ GroupAccessError: accessErrorResponse }),
    );
  }),
);

const streamRoute = HttpRouter.add(
  "GET",
  `${GROUP_GUEST_ROUTE_PREFIX}/stream`,
  Effect.gen(function* () {
    const request = yield* HttpServerRequest.HttpServerRequest;
    const creds = resolveGuestCredentials(request);
    if (!creds) {
      return yield* accessErrorResponse(
        new GroupAccessError({
          reason: "invalid",
          detail: "Join the group with your invite link first.",
        }),
      );
    }
    const coordinator = yield* GroupTurnCoordinator;
    return yield* coordinator.streamGuestEvents(creds.inviteId, creds.token).pipe(
      Effect.map((stream) => eventStreamResponse(stream, encodeGuestStreamEvent)),
      Effect.catchTags({ GroupAccessError: accessErrorResponse }),
    );
  }),
);

const sendRoute = HttpRouter.add(
  "POST",
  `${GROUP_GUEST_ROUTE_PREFIX}/send`,
  Effect.gen(function* () {
    const request = yield* HttpServerRequest.HttpServerRequest;
    const creds = resolveGuestCredentials(request);
    if (!creds) {
      return yield* accessErrorResponse(
        new GroupAccessError({
          reason: "invalid",
          detail: "Join the group with your invite link first.",
        }),
      );
    }
    const body = yield* readJson.pipe(Effect.flatMap(decodeSend), Effect.option);
    if (body._tag === "None") return yield* badRequest("Message text is required.");
    const coordinator = yield* GroupTurnCoordinator;
    return yield* coordinator.sendAsGuest(creds.inviteId, creds.token, body.value.text).pipe(
      Effect.flatMap((result) =>
        HttpServerResponse.json(result, { status: 200, headers: NO_STORE }),
      ),
      Effect.catchTags({
        GroupAccessError: accessErrorResponse,
        GroupThreadError: groupErrorResponse,
      }),
    );
  }),
);

const leaveRoute = HttpRouter.add(
  "POST",
  `${GROUP_GUEST_ROUTE_PREFIX}/leave`,
  Effect.gen(function* () {
    const request = yield* HttpServerRequest.HttpServerRequest;
    const creds = resolveGuestCredentials(request);
    if (!creds) {
      return yield* accessErrorResponse(
        new GroupAccessError({
          reason: "invalid",
          detail: "Join the group with your invite link first.",
        }),
      );
    }
    const coordinator = yield* GroupTurnCoordinator;
    return yield* coordinator.leaveAsGuest(creds.inviteId, creds.token).pipe(
      Effect.flatMap((result) =>
        encodeGuestLeaveResult(result).pipe(
          Effect.flatMap((encoded) =>
            HttpServerResponse.json(encoded, { status: 200, headers: NO_STORE }),
          ),
          Effect.orDie,
          Effect.map((response) =>
            creds.usedCookie && creds.inviteId
              ? HttpServerResponse.setCookieUnsafe(
                  response,
                  groupGuestSessionCookieName(creds.inviteId),
                  "",
                  {
                    httpOnly: true,
                    secure: isHttpsRequest(request),
                    sameSite: "lax",
                    path: GROUP_GUEST_ROUTE_PREFIX,
                    maxAge: Duration.zero,
                  },
                )
              : response,
          ),
        ),
      ),
      Effect.catchTags({
        GroupAccessError: accessErrorResponse,
        GroupThreadError: groupErrorResponse,
      }),
    );
  }),
);

const bridgeRegisterRoute = HttpRouter.add(
  "POST",
  `${GROUP_GUEST_ROUTE_PREFIX}/bridge/register`,
  Effect.gen(function* () {
    const request = yield* HttpServerRequest.HttpServerRequest;
    const bearer = readBearerToken(request) || undefined;
    const body = yield* readJson.pipe(Effect.flatMap(decodeBridgeRegister), Effect.option);
    if (body._tag === "None") return yield* badRequest("Invalid bridge registration payload.");
    const coordinator = yield* GroupTurnCoordinator;
    return yield* coordinator.registerBridge(body.value, bearer).pipe(
      Effect.flatMap((result) =>
        encodeBridgeRegisterResult(result).pipe(
          Effect.flatMap((encoded) =>
            HttpServerResponse.json(encoded, { status: 200, headers: NO_STORE }),
          ),
          Effect.orDie,
        ),
      ),
      Effect.catchTags({
        GroupAccessError: accessErrorResponse,
        GroupThreadError: groupErrorResponse,
      }),
    );
  }),
);

const bridgeProgressRoute = HttpRouter.add(
  "POST",
  `${GROUP_GUEST_ROUTE_PREFIX}/bridge/progress`,
  Effect.gen(function* () {
    const request = yield* HttpServerRequest.HttpServerRequest;
    const token = readBearerToken(request);
    if (!token) {
      return yield* accessErrorResponse(
        new GroupAccessError({
          reason: "invalid",
          detail: "Missing bridge authorization token.",
        }),
      );
    }
    const body = yield* readJson.pipe(Effect.flatMap(decodeBridgeProgress), Effect.option);
    if (body._tag === "None") return yield* badRequest("Invalid bridge progress payload.");
    const coordinator = yield* GroupTurnCoordinator;
    return yield* coordinator.submitBridgeProgress(token, body.value).pipe(
      Effect.flatMap((result) =>
        HttpServerResponse.json(result, { status: 200, headers: NO_STORE }),
      ),
      Effect.catchTags({ GroupAccessError: accessErrorResponse }),
    );
  }),
);

const bridgeApprovalRequestRoute = HttpRouter.add(
  "POST",
  `${GROUP_GUEST_ROUTE_PREFIX}/bridge/approval-request`,
  Effect.gen(function* () {
    const request = yield* HttpServerRequest.HttpServerRequest;
    const token = readBearerToken(request);
    if (!token) {
      return yield* accessErrorResponse(
        new GroupAccessError({
          reason: "invalid",
          detail: "Missing bridge authorization token.",
        }),
      );
    }
    const body = yield* readJson.pipe(Effect.flatMap(decodeBridgeApprovalRequest), Effect.option);
    if (body._tag === "None") return yield* badRequest("Invalid bridge approval payload.");
    const coordinator = yield* GroupTurnCoordinator;
    return yield* coordinator.requestBridgeApproval(token, body.value).pipe(
      Effect.flatMap((approval) =>
        encodePendingApproval(approval).pipe(
          Effect.flatMap((encoded) =>
            HttpServerResponse.json(encoded, { status: 200, headers: NO_STORE }),
          ),
          Effect.orDie,
        ),
      ),
      Effect.catchTags({ GroupAccessError: accessErrorResponse }),
    );
  }),
);

const bridgeApprovalResolvedRoute = HttpRouter.add(
  "POST",
  `${GROUP_GUEST_ROUTE_PREFIX}/bridge/approval-resolved`,
  Effect.gen(function* () {
    const request = yield* HttpServerRequest.HttpServerRequest;
    const token = readBearerToken(request);
    if (!token) {
      return yield* accessErrorResponse(
        new GroupAccessError({
          reason: "invalid",
          detail: "Missing bridge authorization token.",
        }),
      );
    }
    const body = yield* readJson.pipe(Effect.flatMap(decodeBridgeApprovalResolved), Effect.option);
    if (body._tag === "None") {
      return yield* badRequest("Invalid bridge approval resolution payload.");
    }
    const coordinator = yield* GroupTurnCoordinator;
    return yield* coordinator.reportBridgeApprovalResolved(token, body.value).pipe(
      Effect.flatMap((result) =>
        HttpServerResponse.json(result, { status: 200, headers: NO_STORE }),
      ),
      Effect.catchTags({ GroupAccessError: accessErrorResponse }),
    );
  }),
);

const approvalDecideRoute = HttpRouter.add(
  "POST",
  `${GROUP_GUEST_ROUTE_PREFIX}/approvals/:approvalId/decide`,
  Effect.gen(function* () {
    const request = yield* HttpServerRequest.HttpServerRequest;
    const params = yield* HttpRouter.params;
    const approvalId = params["approvalId"]?.trim() ?? "";
    const creds = resolveGuestCredentials(request);
    if (!creds || !approvalId) {
      return yield* accessErrorResponse(
        new GroupAccessError({
          reason: "invalid",
          detail: "Missing authorization or approval ID.",
        }),
      );
    }
    const body = yield* readJson.pipe(Effect.flatMap(decodeApprovalDecide), Effect.option);
    if (body._tag === "None") return yield* badRequest("Invalid approval decision payload.");
    const coordinator = yield* GroupTurnCoordinator;
    return yield* coordinator
      .decideGroupApproval(creds.inviteId, creds.token, approvalId, body.value)
      .pipe(
        Effect.flatMap((result) =>
          HttpServerResponse.json(result, { status: 200, headers: NO_STORE }),
        ),
        Effect.catchTags({ GroupAccessError: accessErrorResponse }),
      );
  }),
);

const pushRegisterRoute = HttpRouter.add(
  "POST",
  `${GROUP_GUEST_ROUTE_PREFIX}/push/register`,
  Effect.gen(function* () {
    const request = yield* HttpServerRequest.HttpServerRequest;
    const creds = resolveGuestCredentials(request);
    if (!creds) {
      return yield* accessErrorResponse(
        new GroupAccessError({ reason: "invalid", detail: "Join the group first." }),
      );
    }
    const body = yield* readJson.pipe(Effect.flatMap(decodePushRegister), Effect.option);
    if (body._tag === "None") return yield* badRequest("Invalid push token payload.");
    const coordinator = yield* GroupTurnCoordinator;
    return yield* coordinator
      .registerGuestPushToken(creds.inviteId, creds.token, body.value.expoPushToken)
      .pipe(
        Effect.flatMap((result) =>
          HttpServerResponse.json(result, { status: 200, headers: NO_STORE }),
        ),
        Effect.catchTags({ GroupAccessError: accessErrorResponse }),
      );
  }),
);

const pushUnregisterRoute = HttpRouter.add(
  "DELETE",
  `${GROUP_GUEST_ROUTE_PREFIX}/push/register`,
  Effect.gen(function* () {
    const request = yield* HttpServerRequest.HttpServerRequest;
    const creds = resolveGuestCredentials(request);
    if (!creds) {
      return yield* accessErrorResponse(
        new GroupAccessError({ reason: "invalid", detail: "Join the group first." }),
      );
    }
    const body = yield* readJson.pipe(Effect.flatMap(decodePushRegister), Effect.option);
    if (body._tag === "None") return yield* badRequest("Invalid push token payload.");
    const coordinator = yield* GroupTurnCoordinator;
    return yield* coordinator
      .unregisterGuestPushToken(creds.inviteId, creds.token, body.value.expoPushToken)
      .pipe(
        Effect.flatMap((result) =>
          HttpServerResponse.json(result, { status: 200, headers: NO_STORE }),
        ),
        Effect.catchTags({ GroupAccessError: accessErrorResponse }),
      );
  }),
);

const bridgeEventsRoute = HttpRouter.add(
  "GET",
  `${GROUP_GUEST_ROUTE_PREFIX}/bridge/events`,
  Effect.gen(function* () {
    const request = yield* HttpServerRequest.HttpServerRequest;
    const token = readBearerToken(request);
    if (!token) {
      return yield* accessErrorResponse(
        new GroupAccessError({
          reason: "invalid",
          detail: "Missing bridge authorization token.",
        }),
      );
    }
    const coordinator = yield* GroupTurnCoordinator;
    return yield* coordinator.streamBridgeDispatches(token).pipe(
      Effect.map((stream) => eventStreamResponse(stream, encodeBridgeDispatchEvent)),
      Effect.catchTags({ GroupAccessError: accessErrorResponse }),
    );
  }),
);

const bridgeResultRoute = HttpRouter.add(
  "POST",
  `${GROUP_GUEST_ROUTE_PREFIX}/bridge/result`,
  Effect.gen(function* () {
    const request = yield* HttpServerRequest.HttpServerRequest;
    const token = readBearerToken(request);
    if (!token) {
      return yield* accessErrorResponse(
        new GroupAccessError({
          reason: "invalid",
          detail: "Missing bridge authorization token.",
        }),
      );
    }
    const body = yield* readJson.pipe(Effect.flatMap(decodeBridgeResult), Effect.option);
    if (body._tag === "None") return yield* badRequest("Invalid bridge result payload.");
    const coordinator = yield* GroupTurnCoordinator;
    return yield* coordinator.submitBridgeResult(token, body.value).pipe(
      Effect.flatMap((result) =>
        HttpServerResponse.json(result, { status: 200, headers: NO_STORE }),
      ),
      Effect.catchTags({
        GroupAccessError: accessErrorResponse,
        GroupThreadError: groupErrorResponse,
      }),
    );
  }),
);

export const layer = Layer.mergeAll(
  redeemRoute,
  snapshotRoute,
  streamRoute,
  sendRoute,
  leaveRoute,
  approvalDecideRoute,
  pushRegisterRoute,
  pushUnregisterRoute,
  bridgeRegisterRoute,
  bridgeProgressRoute,
  bridgeApprovalRequestRoute,
  bridgeApprovalResolvedRoute,
  bridgeEventsRoute,
  bridgeResultRoute,
);
