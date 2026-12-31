// @effect-diagnostics nodeBuiltinImport:off globalDate:off globalTimers:off -- Standalone zero-dependency Node 24 service.
import * as NodeHttp from "node:http";
import type * as NodeNet from "node:net";

import {
  decodeTunnelFrame,
  decodeTunnelJson,
  decodeTunnelText,
  encodeTunnelFrame,
  encodeTunnelJsonFrame,
  encodeTunnelTextFrame,
  KORUS_TUNNEL_CONNECT_PATH,
  KORUS_TUNNEL_MAX_CONCURRENT_STREAMS,
  serializeRawHeaders,
  TunnelFrameType,
  type TunnelHttpRequestHead,
  type TunnelHttpResponseHead,
  type TunnelWsUpgradeRequest,
  type TunnelWsUpgradeResponse,
} from "../../../packages/shared/src/korusTunnelProtocol.ts";
import type { DeviceApprovalPublicJwk } from "../../../packages/shared/src/korusDeviceApproval.ts";
import {
  hashOpaqueToken,
  hashPassword,
  loadOrCreateAuthKeys,
  randomOpaqueToken,
  signKorusJwt,
  verifyKorusJwt,
  verifyPassword,
  type KorusJwtPayload,
} from "./auth.ts";
import {
  createKorusPushDispatcher,
  type KorusPushConfig,
  type KorusPushDispatcher,
} from "./push.ts";
import {
  openKorusCloudStore,
  type KorusDeviceApprovalRow,
  type KorusEnvironmentRow,
} from "./store.ts";
import { acceptWebSocketUpgrade, type RawWsConnection } from "./wsServer.ts";

const USER_ACCESS_AUD = "korus-cloud";
const DEVICE_APPROVAL_TTL_MS = 3 * 60 * 1000;
const MAX_SEALED_CREDENTIAL_CHARS = 8_000;
const TUNNEL_AUD = "korus-tunnel";
const USER_ACCESS_TTL_SECONDS = 15 * 60;
const REFRESH_TOKEN_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const TUNNEL_TOKEN_TTL_SECONDS = 12 * 60 * 60;
const MAX_CONTROL_JSON_BYTES = 1024 * 1024;
const HEARTBEAT_INTERVAL_MS = 25_000;

export interface KorusCloudServerOptions {
  readonly host?: string;
  readonly port?: number;
  readonly dataDir: string;
  /** Public origin of this Korus Cloud server (e.g. https://cloud.korus.example). */
  readonly publicUrl?: string;
  /** Optional wildcard relay domain (e.g. relay.korus.example -> <slug>.relay.korus.example). */
  readonly relayBaseDomain?: string;
  /** Optional invite code to restrict public user registration on private deployments. */
  readonly inviteCode?: string;
  /** Optional APNs / FCM credentials for mobile push delivery. */
  readonly pushConfig?: KorusPushConfig;
  /** Optional custom push dispatcher (primarily for testing). */
  readonly pushDispatcher?: KorusPushDispatcher;
}

export interface KorusCloudServerHandle {
  readonly server: NodeHttp.Server;
  readonly origin: string;
  readonly port: number;
  readonly activeTunnelCount: () => number;
  readonly close: () => Promise<void>;
}

interface PendingHttpStream {
  readonly kind: "http";
  readonly res: NodeHttp.ServerResponse;
  headersSent: boolean;
}

interface PendingWsStream {
  readonly kind: "ws";
  readonly socket: NodeNet.Socket;
  upgraded: boolean;
  closeTimer?: ReturnType<typeof setTimeout>;
}

type ActiveStream = PendingHttpStream | PendingWsStream;

interface LiveTunnelSession {
  readonly slug: string;
  readonly environmentId: string;
  readonly userId: string;
  readonly ws: RawWsConnection;
  readonly streams: Map<number, ActiveStream>;
  nextStreamId: number;
  readonly heartbeat: ReturnType<typeof setInterval>;
}

function sendJson(res: NodeHttp.ServerResponse, status: number, body: unknown): void {
  if (res.writableEnded || res.destroyed) return;
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
    "content-length": Buffer.byteLength(payload),
  });
  res.end(payload);
}

function readJsonBody<T>(req: NodeHttp.IncomingMessage): Promise<T | null> {
  return new Promise((resolve) => {
    const chunks: Buffer[] = [];
    let total = 0;
    req.on("data", (chunk: Buffer) => {
      total += chunk.length;
      if (total > MAX_CONTROL_JSON_BYTES) {
        req.destroy();
        resolve(null);
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      if (total === 0) {
        resolve({} as T);
        return;
      }
      try {
        resolve(JSON.parse(Buffer.concat(chunks, total).toString("utf8")) as T);
      } catch {
        resolve(null);
      }
    });
    req.on("error", () => resolve(null));
  });
}

function extractBearerToken(req: NodeHttp.IncomingMessage): string | null {
  const header = req.headers.authorization;
  if (typeof header !== "string") return null;
  const match = /^Bearer\s+(.+)$/i.exec(header.trim());
  return match?.[1]?.trim() || null;
}

function resolveTunnelRoute(
  req: NodeHttp.IncomingMessage,
  relayBaseDomain: string | undefined,
): {
  readonly slug: string;
  readonly forwardPath: string;
  readonly forwardPrefix: string;
} | null {
  const rawUrl = req.url ?? "/";
  if (relayBaseDomain) {
    const hostHeader = (req.headers.host ?? "").split(":")[0]?.toLowerCase() ?? "";
    const suffix = `.${relayBaseDomain.toLowerCase()}`;
    if (hostHeader.endsWith(suffix) && hostHeader.length > suffix.length) {
      const slug = hostHeader.slice(0, -suffix.length);
      if (/^[a-z0-9-]+$/i.test(slug)) {
        return { slug, forwardPath: rawUrl, forwardPrefix: "" };
      }
    }
  }

  const pathMatch = /^\/((?:k|e)\/)([a-z0-9-]+)(\/.*|\?.*)?$/i.exec(rawUrl);
  if (pathMatch?.[1] && pathMatch[2]) {
    const rest = pathMatch[3] ?? "/";
    const forwardPath = rest.startsWith("?") ? `/${rest}` : rest || "/";
    return {
      slug: pathMatch[2],
      forwardPath,
      forwardPrefix: `/${pathMatch[1]}${pathMatch[2]}`,
    };
  }
  return null;
}

function buildTunnelForwardHeaders(
  rawHeaders: ReadonlyArray<string>,
  req: NodeHttp.IncomingMessage,
  forwardPrefix: string,
  defaultProto: string,
  options?: { readonly preserveUpgrade?: boolean },
): Array<readonly [string, string]> {
  const stripped = serializeRawHeaders(rawHeaders, options).filter(([name]) => {
    const lower = name.toLowerCase();
    return (
      lower !== "x-forwarded-host" &&
      lower !== "x-forwarded-proto" &&
      lower !== "x-forwarded-prefix"
    );
  });
  const protoHeader = req.headers["x-forwarded-proto"];
  const protoRaw = (typeof protoHeader === "string" ? protoHeader.split(",")[0]?.trim() : "") ?? "";
  const proto = protoRaw === "https" || protoRaw === "http" ? protoRaw : defaultProto;
  const host = req.headers.host?.trim() || "localhost";
  stripped.push(["x-forwarded-host", host], ["x-forwarded-proto", proto]);
  if (forwardPrefix !== "") {
    stripped.push(["x-forwarded-prefix", forwardPrefix]);
  }
  return stripped;
}

// Local copy so the zero-dependency container never loads korusDeviceApproval.ts's @noble imports at runtime.
function isDeviceApprovalPublicJwk(value: unknown): value is DeviceApprovalPublicJwk {
  if (typeof value !== "object" || value === null) return false;
  const jwk = value as Partial<DeviceApprovalPublicJwk> & { readonly d?: unknown };
  return (
    jwk.kty === "EC" &&
    jwk.crv === "P-256" &&
    typeof jwk.x === "string" &&
    jwk.x.length > 0 &&
    typeof jwk.y === "string" &&
    jwk.y.length > 0 &&
    jwk.d === undefined
  );
}

function summarizeDeviceApproval(row: KorusDeviceApprovalRow) {
  return {
    requestId: row.id,
    deviceLabel: row.deviceLabel,
    verificationCode: row.verificationCode,
    createdAt: row.createdAt,
    expiresAt: row.expiresAt,
  };
}

function presentDeviceApproval(row: KorusDeviceApprovalRow) {
  const expired = row.status === "pending" && row.expiresAt <= new Date().toISOString();
  let publicJwk: unknown = null;
  try {
    publicJwk = JSON.parse(row.publicJwk);
  } catch {
    publicJwk = null;
  }
  return {
    ...summarizeDeviceApproval(row),
    status: expired ? "expired" : row.status,
    publicJwk,
    sealedCredential: expired ? null : row.sealedCredential,
  };
}

function isThreadDeepLink(value: string): boolean {
  if (value.includes("?") || value.includes("#") || value.startsWith("//")) return false;
  const parts = value.split("/");
  return (
    parts.length === 4 && parts[0] === "" && parts[1] === "threads" && !!parts[2] && !!parts[3]
  );
}

/** Phone-facing thread link. Incomplete pairs are dropped; a bad deep link is rejected. */
function activityLinkFromBody(body: {
  readonly localEnvironmentId?: string;
  readonly threadId?: string;
  readonly deepLink?: string;
}):
  | { readonly error: string }
  | {
      readonly localEnvironmentId?: string;
      readonly threadId?: string;
      readonly deepLink?: string;
    } {
  const localEnvironmentId = body.localEnvironmentId?.trim() ?? "";
  const threadId = body.threadId?.trim() ?? "";
  const requestedDeepLink = body.deepLink?.trim() ?? "";
  if (localEnvironmentId.length > 200 || threadId.length > 200 || requestedDeepLink.length > 512) {
    return { error: "Activity link is too large." };
  }
  if (requestedDeepLink && !isThreadDeepLink(requestedDeepLink)) {
    return { error: "deepLink must be a thread path." };
  }
  if (!localEnvironmentId || !threadId) return {};
  return {
    localEnvironmentId,
    threadId,
    deepLink:
      requestedDeepLink ||
      `/threads/${encodeURIComponent(localEnvironmentId)}/${encodeURIComponent(threadId)}`,
  };
}

function formatPublicEnvironmentUrl(
  env: KorusEnvironmentRow,
  origin: string,
  relayBaseDomain: string | undefined,
): string {
  if (relayBaseDomain) {
    const scheme = origin.startsWith("https://") ? "https" : "http";
    return `${scheme}://${env.slug}.${relayBaseDomain}`;
  }
  return `${origin.replace(/\/+$/, "")}/k/${env.slug}`;
}

export async function createKorusCloudServer(
  options: KorusCloudServerOptions,
): Promise<KorusCloudServerHandle> {
  const host = options.host ?? "127.0.0.1";
  const requestedPort = options.port ?? 0;
  const relayBaseDomain = options.relayBaseDomain?.trim().replace(/^\.+|\.+$/g, "") || undefined;
  const inviteCode = options.inviteCode?.trim() || undefined;
  const store = openKorusCloudStore(options.dataDir);
  const pushDispatcher =
    options.pushDispatcher ?? createKorusPushDispatcher(options.pushConfig ?? {});
  const liveTunnels = new Map<string, LiveTunnelSession>();

  let resolvedOrigin = options.publicUrl?.trim().replace(/\/+$/, "") || "";

  const teardownSession = (session: LiveTunnelSession) => {
    clearInterval(session.heartbeat);
    if (liveTunnels.get(session.slug) === session) {
      liveTunnels.delete(session.slug);
    }
    for (const stream of session.streams.values()) {
      if (stream.kind === "http") {
        if (!stream.headersSent && !stream.res.writableEnded) {
          sendJson(stream.res, 502, { error: "Tunnel disconnected." });
        } else if (!stream.res.writableEnded) {
          stream.res.end();
        }
      } else if (!stream.socket.destroyed) {
        stream.socket.destroy();
      }
    }
    session.streams.clear();
  };

  const allocateStreamId = (session: LiveTunnelSession): number | null => {
    if (session.streams.size >= KORUS_TUNNEL_MAX_CONCURRENT_STREAMS) return null;
    for (let attempt = 0; attempt < KORUS_TUNNEL_MAX_CONCURRENT_STREAMS * 2; attempt++) {
      const id = session.nextStreamId;
      session.nextStreamId = session.nextStreamId >= 0x7fffffff ? 1 : session.nextStreamId + 1;
      if (!session.streams.has(id)) return id;
    }
    return null;
  };

  const handleTunnelFrame = (session: LiveTunnelSession, raw: Uint8Array) => {
    const frame = decodeTunnelFrame(raw);
    if (!frame) return;

    if (frame.type === TunnelFrameType.PING) {
      session.ws.sendBinary(encodeTunnelFrame(TunnelFrameType.PONG, 0, frame.payload));
      return;
    }
    if (frame.type === TunnelFrameType.PONG) {
      return;
    }

    const stream = session.streams.get(frame.streamId);
    if (!stream) return;

    if (stream.kind === "http") {
      switch (frame.type) {
        case TunnelFrameType.HTTP_RES_HEAD: {
          const head = decodeTunnelJson<TunnelHttpResponseHead>(frame.payload);
          if (!head || stream.headersSent) return;
          stream.headersSent = true;
          const headersObj: Record<string, string | string[]> = {};
          for (const [k, v] of head.headers) {
            const lower = k.toLowerCase();
            const existing = headersObj[lower];
            if (existing === undefined) headersObj[lower] = v;
            else if (Array.isArray(existing)) existing.push(v);
            else headersObj[lower] = [existing, v];
          }
          stream.res.writeHead(head.statusCode, head.statusMessage, headersObj);
          return;
        }
        case TunnelFrameType.HTTP_RES_BODY: {
          if (!stream.res.writableEnded && !stream.res.destroyed) {
            stream.res.write(frame.payload);
          }
          return;
        }
        case TunnelFrameType.HTTP_RES_END: {
          session.streams.delete(frame.streamId);
          if (!stream.res.writableEnded && !stream.res.destroyed) {
            stream.res.end();
          }
          return;
        }
        case TunnelFrameType.STREAM_ABORT: {
          session.streams.delete(frame.streamId);
          const reason = decodeTunnelText(frame.payload) || "Upstream tunnel error.";
          if (!stream.headersSent && !stream.res.writableEnded) {
            sendJson(stream.res, 502, { error: reason });
          } else if (!stream.res.writableEnded) {
            stream.res.end();
          }
          return;
        }
      }
      return;
    }

    // WebSocket tunnel stream
    switch (frame.type) {
      case TunnelFrameType.WS_UPGRADE_RES: {
        const resHead = decodeTunnelJson<TunnelWsUpgradeResponse>(frame.payload);
        if (!resHead || stream.upgraded) return;
        const headerLines = resHead.headers.map(([k, v]) => `${k}: ${v}`);
        const rawResponse = [
          `HTTP/1.1 ${resHead.statusCode} ${resHead.statusMessage}`,
          ...headerLines,
          "",
          "",
        ].join("\r\n");
        stream.upgraded = true;
        if (!stream.socket.destroyed) {
          stream.socket.write(rawResponse);
        }
        if (resHead.statusCode !== 101) {
          // Non-101 body follows as WS_DATA until WS_CLOSE; fallback timer covers older tunnel clients.
          stream.closeTimer = setTimeout(() => {
            if (session.streams.get(frame.streamId) === stream) {
              session.streams.delete(frame.streamId);
              if (!stream.socket.destroyed) stream.socket.end();
            }
          }, 10_000);
          stream.closeTimer.unref();
        }
        return;
      }
      case TunnelFrameType.WS_DATA: {
        if (!stream.socket.destroyed) {
          stream.socket.write(frame.payload);
        }
        return;
      }
      case TunnelFrameType.WS_CLOSE:
      case TunnelFrameType.STREAM_ABORT: {
        session.streams.delete(frame.streamId);
        if (stream.closeTimer) clearTimeout(stream.closeTimer);
        if (!stream.socket.destroyed) {
          stream.socket.end();
        }
        return;
      }
    }
  };

  const proxyHttpToTunnel = (
    session: LiveTunnelSession,
    forwardPath: string,
    forwardPrefix: string,
    req: NodeHttp.IncomingMessage,
    res: NodeHttp.ServerResponse,
  ) => {
    const streamId = allocateStreamId(session);
    if (streamId === null) {
      sendJson(res, 503, { error: "Tunnel stream capacity exceeded." });
      return;
    }

    const method = req.method ?? "GET";
    const hasBody = method !== "GET" && method !== "HEAD";
    const defaultProto = resolvedOrigin.startsWith("https:") ? "https" : "http";
    const headers = buildTunnelForwardHeaders(req.rawHeaders, req, forwardPrefix, defaultProto);
    session.streams.set(streamId, { kind: "http", res, headersSent: false });

    const head: TunnelHttpRequestHead = {
      method,
      path: forwardPath,
      headers,
      hasBody,
    };
    session.ws.sendBinary(encodeTunnelJsonFrame(TunnelFrameType.HTTP_REQ_HEAD, streamId, head));

    if (hasBody) {
      req.on("data", (chunk: Buffer) => {
        if (!session.ws.isOpen() || !session.streams.has(streamId)) return;
        session.ws.sendBinary(encodeTunnelFrame(TunnelFrameType.HTTP_REQ_BODY, streamId, chunk));
      });
      req.on("end", () => {
        if (!session.ws.isOpen() || !session.streams.has(streamId)) return;
        session.ws.sendBinary(encodeTunnelFrame(TunnelFrameType.HTTP_REQ_END, streamId));
      });
      req.on("error", () => {
        if (session.streams.delete(streamId) && session.ws.isOpen()) {
          session.ws.sendBinary(
            encodeTunnelTextFrame(TunnelFrameType.STREAM_ABORT, streamId, "Client request error"),
          );
        }
      });
    } else {
      session.ws.sendBinary(encodeTunnelFrame(TunnelFrameType.HTTP_REQ_END, streamId));
    }

    res.on("close", () => {
      if (!res.writableEnded && session.streams.delete(streamId) && session.ws.isOpen()) {
        session.ws.sendBinary(
          encodeTunnelTextFrame(TunnelFrameType.STREAM_ABORT, streamId, "Client disconnected"),
        );
      }
    });
  };

  let authKeys = loadOrCreateAuthKeys(options.dataDir, resolvedOrigin || "https://korus.local");

  const requireUser = (
    req: NodeHttp.IncomingMessage,
    res: NodeHttp.ServerResponse,
  ): KorusJwtPayload | null => {
    const token = extractBearerToken(req);
    if (!token) {
      sendJson(res, 401, { error: "Missing Bearer token." });
      return null;
    }
    const payload = verifyKorusJwt(authKeys, token, USER_ACCESS_AUD);
    if (!payload) {
      sendJson(res, 401, { error: "Invalid or expired access token." });
      return null;
    }
    return payload;
  };

  const issueUserSession = (userId: string, email: string) => {
    const accessToken = signKorusJwt(
      authKeys,
      { sub: userId, aud: USER_ACCESS_AUD, email },
      USER_ACCESS_TTL_SECONDS,
    );
    const refreshToken = randomOpaqueToken(32);
    store.saveRefreshToken({
      tokenHash: hashOpaqueToken(refreshToken),
      userId,
      expiresAt: new Date(Date.now() + REFRESH_TOKEN_TTL_MS).toISOString(),
    });
    return {
      accessToken,
      refreshToken,
      expiresIn: USER_ACCESS_TTL_SECONDS,
    };
  };

  const issueTunnelToken = (env: KorusEnvironmentRow) =>
    signKorusJwt(
      authKeys,
      {
        sub: env.userId,
        aud: TUNNEL_AUD,
        envId: env.environmentId,
        slug: env.slug,
        scope: "tunnel:connect",
      },
      TUNNEL_TOKEN_TTL_SECONDS,
    );

  const server = NodeHttp.createServer(async (req, res) => {
    res.setHeader("access-control-allow-origin", "*");
    res.setHeader("access-control-allow-methods", "GET, POST, PUT, DELETE, OPTIONS");
    res.setHeader("access-control-allow-headers", "authorization, content-type, dpop");
    const tunnelRoute = resolveTunnelRoute(req, relayBaseDomain);
    if (tunnelRoute) {
      const session = liveTunnels.get(tunnelRoute.slug);
      if (!session || !session.ws.isOpen()) {
        sendJson(res, 502, {
          error: "Environment is offline.",
          slug: tunnelRoute.slug,
        });
        return;
      }
      proxyHttpToTunnel(session, tunnelRoute.forwardPath, tunnelRoute.forwardPrefix, req, res);
      return;
    }

    if (req.method === "OPTIONS") {
      res.writeHead(204);
      res.end();
      return;
    }

    const url = new URL(req.url ?? "/", resolvedOrigin || "http://127.0.0.1");
    const pathname = url.pathname;
    const method = req.method ?? "GET";

    if (method === "GET" && pathname === "/healthz") {
      sendJson(res, 200, {
        ok: true,
        service: "korus-cloud",
        activeTunnels: liveTunnels.size,
      });
      return;
    }

    if (method === "GET" && pathname === "/.well-known/jwks.json") {
      sendJson(res, 200, authKeys.jwks);
      return;
    }

    if (method === "POST" && pathname === "/v1/auth/register") {
      const body = await readJsonBody<{
        readonly email?: string;
        readonly password?: string;
        readonly displayName?: string;
        readonly inviteCode?: string;
      }>(req);
      if (!body) {
        sendJson(res, 400, { error: "Invalid JSON body." });
        return;
      }
      if (inviteCode && body.inviteCode !== inviteCode) {
        sendJson(res, 403, { error: "Invalid invite code." });
        return;
      }
      const email = body.email?.trim() ?? "";
      const password = body.password ?? "";
      if (!email.includes("@") || password.length < 8) {
        sendJson(res, 400, {
          error: "Valid email and password (at least 8 characters) are required.",
        });
        return;
      }
      const user = store.createUser({
        email,
        passwordHash: hashPassword(password),
        displayName: body.displayName ?? email.split("@")[0] ?? email,
      });
      if (!user) {
        sendJson(res, 409, { error: "Account already exists." });
        return;
      }
      sendJson(res, 201, {
        user: { id: user.id, email: user.email, displayName: user.displayName },
        ...issueUserSession(user.id, user.email),
      });
      return;
    }

    if (method === "POST" && pathname === "/v1/auth/login") {
      const body = await readJsonBody<{ readonly email?: string; readonly password?: string }>(req);
      if (!body?.email || !body?.password) {
        sendJson(res, 400, { error: "Email and password are required." });
        return;
      }
      const user = store.findUserByEmail(body.email);
      if (!user || !verifyPassword(body.password, user.passwordHash)) {
        sendJson(res, 401, { error: "Invalid email or password." });
        return;
      }
      sendJson(res, 200, {
        user: { id: user.id, email: user.email, displayName: user.displayName },
        ...issueUserSession(user.id, user.email),
      });
      return;
    }

    if (method === "POST" && pathname === "/v1/auth/refresh") {
      const body = await readJsonBody<{ readonly refreshToken?: string }>(req);
      if (!body?.refreshToken) {
        sendJson(res, 400, { error: "refreshToken is required." });
        return;
      }
      const consumed = store.consumeRefreshToken(hashOpaqueToken(body.refreshToken));
      if (!consumed) {
        sendJson(res, 401, { error: "Invalid or expired refresh token." });
        return;
      }
      const user = store.findUserById(consumed.userId);
      if (!user) {
        sendJson(res, 401, { error: "Account not found." });
        return;
      }
      sendJson(res, 200, {
        user: { id: user.id, email: user.email, displayName: user.displayName },
        ...issueUserSession(user.id, user.email),
      });
      return;
    }

    if (method === "GET" && pathname === "/v1/auth/me") {
      const claims = requireUser(req, res);
      if (!claims) return;
      const user = store.findUserById(claims.sub);
      if (!user) {
        sendJson(res, 404, { error: "Account not found." });
        return;
      }
      sendJson(res, 200, {
        user: { id: user.id, email: user.email, displayName: user.displayName },
      });
      return;
    }

    if (method === "POST" && pathname === "/v1/environments/link") {
      const claims = requireUser(req, res);
      if (!claims) return;
      const body = await readJsonBody<{
        readonly environmentId?: string;
        readonly label?: string;
        readonly publicKey?: string;
        readonly directHttpUrl?: string | null;
      }>(req);
      if (!body?.environmentId?.trim() || !body?.publicKey?.trim()) {
        sendJson(res, 400, { error: "environmentId and publicKey are required." });
        return;
      }
      const env = store.upsertEnvironment({
        userId: claims.sub,
        environmentId: body.environmentId.trim(),
        label: body.label?.trim() || "Korus Host",
        publicKey: body.publicKey.trim(),
        directHttpUrl: body.directHttpUrl ?? null,
      });
      const publicUrl = formatPublicEnvironmentUrl(env, resolvedOrigin, relayBaseDomain);
      const tunnelToken = issueTunnelToken(env);
      const tunnelWsUrl = `${resolvedOrigin.replace(/^http/, "ws")}${KORUS_TUNNEL_CONNECT_PATH}`;
      sendJson(res, 200, {
        environment: {
          environmentId: env.environmentId,
          label: env.label,
          slug: env.slug,
          publicUrl,
          wsUrl: publicUrl.replace(/^http/, "ws"),
          directHttpUrl: env.directHttpUrl,
          online: liveTunnels.has(env.slug),
        },
        tunnelToken,
        tunnelWsUrl,
      });
      return;
    }

    if (method === "GET" && pathname === "/v1/environments") {
      const claims = requireUser(req, res);
      if (!claims) return;
      const rows = store.listUserEnvironments(claims.sub);
      sendJson(res, 200, {
        environments: rows.map((env) => {
          const publicUrl = formatPublicEnvironmentUrl(env, resolvedOrigin, relayBaseDomain);
          return {
            environmentId: env.environmentId,
            label: env.label,
            slug: env.slug,
            publicUrl,
            wsUrl: publicUrl.replace(/^http/, "ws"),
            directHttpUrl: env.directHttpUrl,
            online: liveTunnels.has(env.slug),
            updatedAt: env.updatedAt,
          };
        }),
      });
      return;
    }

    const envTokenMatch = /^\/v1\/environments\/([^/]+)\/tunnel-token$/.exec(pathname);
    if (method === "POST" && envTokenMatch?.[1]) {
      const claims = requireUser(req, res);
      if (!claims) return;
      const env = store.findEnvironmentById(claims.sub, decodeURIComponent(envTokenMatch[1]));
      if (!env) {
        sendJson(res, 404, { error: "Environment not found." });
        return;
      }
      const publicUrl = formatPublicEnvironmentUrl(env, resolvedOrigin, relayBaseDomain);
      sendJson(res, 200, {
        tunnelToken: issueTunnelToken(env),
        tunnelWsUrl: `${resolvedOrigin.replace(/^http/, "ws")}${KORUS_TUNNEL_CONNECT_PATH}`,
        publicUrl,
        slug: env.slug,
      });
      return;
    }

    const envDeleteMatch = /^\/v1\/environments\/([^/]+)$/.exec(pathname);
    if (method === "DELETE" && envDeleteMatch?.[1]) {
      const claims = requireUser(req, res);
      if (!claims) return;
      const envId = decodeURIComponent(envDeleteMatch[1]);
      const existing = store.findEnvironmentById(claims.sub, envId);
      if (!existing) {
        sendJson(res, 404, { error: "Environment not found." });
        return;
      }
      store.revokeEnvironment(claims.sub, envId);
      const live = liveTunnels.get(existing.slug);
      if (live) {
        live.ws.close(1000, "Environment unlinked");
        teardownSession(live);
      }
      sendJson(res, 200, { ok: true });
      return;
    }

    if (method === "GET" && pathname === "/v1/mobile/devices") {
      const claims = requireUser(req, res);
      if (!claims) return;
      const devices = store.listMobileDevices(claims.sub).map((device) => ({
        deviceId: device.deviceId,
        platform: device.platform,
        bundleId: device.bundleId,
        hasPushToken: Boolean(device.pushToken),
        updatedAt: device.updatedAt,
      }));
      sendJson(res, 200, {
        devices,
        pushConfigured: {
          ios: pushDispatcher.isConfiguredFor("ios"),
          android: pushDispatcher.isConfiguredFor("android"),
        },
      });
      return;
    }

    const mobileDeviceMatch = /^\/v1\/mobile\/devices\/([^/]+)$/.exec(pathname);
    if (mobileDeviceMatch?.[1] && (method === "PUT" || method === "DELETE")) {
      const claims = requireUser(req, res);
      if (!claims) return;
      const deviceId = decodeURIComponent(mobileDeviceMatch[1]);
      if (method === "DELETE") {
        store.deleteMobileDevice(claims.sub, deviceId);
        sendJson(res, 200, { ok: true });
        return;
      }
      const body = await readJsonBody<{
        readonly platform?: "ios" | "android";
        readonly bundleId?: string | null;
        readonly pushToken?: string | null;
        readonly preferences?: Record<string, unknown>;
      }>(req);
      if (!body || (body.platform !== "ios" && body.platform !== "android")) {
        sendJson(res, 400, { error: "platform ('ios' | 'android') is required." });
        return;
      }
      const device = store.upsertMobileDevice({
        userId: claims.sub,
        deviceId,
        platform: body.platform,
        bundleId: body.bundleId ?? null,
        pushToken: body.pushToken ?? null,
        preferencesJson: JSON.stringify(body.preferences ?? {}),
      });
      sendJson(res, 200, { device });
      return;
    }

    const approvalCollectionMatch = /^\/v1\/environments\/([^/]+)\/device-approvals$/.exec(
      pathname,
    );
    if (approvalCollectionMatch?.[1] && (method === "GET" || method === "POST")) {
      const claims = requireUser(req, res);
      if (!claims) return;
      const envId = decodeURIComponent(approvalCollectionMatch[1]);
      const env = store.findEnvironmentById(claims.sub, envId);
      if (!env) {
        sendJson(res, 404, { error: "Environment not found." });
        return;
      }
      if (method === "GET") {
        const requests = store
          .listPendingDeviceApprovals(claims.sub, envId, new Date().toISOString())
          .map(summarizeDeviceApproval);
        sendJson(res, 200, { requests });
        return;
      }
      if (!liveTunnels.has(env.slug)) {
        sendJson(res, 409, { error: "That machine is offline." });
        return;
      }
      const body = await readJsonBody<{
        readonly deviceLabel?: string;
        readonly verificationCode?: string;
        readonly publicJwk?: unknown;
      }>(req);
      const deviceLabel = body?.deviceLabel?.trim() ?? "";
      const verificationCode = body?.verificationCode?.trim() ?? "";
      if (!deviceLabel || deviceLabel.length > 80 || !/^\d{6}$/.test(verificationCode)) {
        sendJson(res, 400, { error: "deviceLabel and a 6-digit verificationCode are required." });
        return;
      }
      if (!isDeviceApprovalPublicJwk(body?.publicJwk)) {
        sendJson(res, 400, { error: "publicJwk must be a P-256 public key." });
        return;
      }
      const created = store.createDeviceApproval({
        userId: claims.sub,
        environmentId: envId,
        deviceLabel,
        verificationCode,
        publicJwk: JSON.stringify(body.publicJwk),
        expiresAt: new Date(Date.now() + DEVICE_APPROVAL_TTL_MS).toISOString(),
      });
      if (!created) {
        sendJson(res, 429, { error: "Too many approval requests are already waiting." });
        return;
      }
      sendJson(res, 201, { request: presentDeviceApproval(created) });
      return;
    }

    const approvalDecisionMatch =
      /^\/v1\/environments\/([^/]+)\/device-approvals\/([^/]+)\/decision$/.exec(pathname);
    if (method === "POST" && approvalDecisionMatch?.[1] && approvalDecisionMatch[2]) {
      const claims = requireUser(req, res);
      if (!claims) return;
      const envId = decodeURIComponent(approvalDecisionMatch[1]);
      const requestId = decodeURIComponent(approvalDecisionMatch[2]);
      if (!store.findEnvironmentById(claims.sub, envId)) {
        sendJson(res, 404, { error: "Environment not found." });
        return;
      }
      const body = await readJsonBody<{
        readonly decision?: string;
        readonly sealedCredential?: string;
      }>(req);
      if (body?.decision !== "approve" && body?.decision !== "deny") {
        sendJson(res, 400, { error: "decision must be approve or deny." });
        return;
      }
      const sealedCredential = body.sealedCredential?.trim() || null;
      if (body.decision === "approve" && !sealedCredential) {
        sendJson(res, 400, { error: "sealedCredential is required to approve." });
        return;
      }
      if (sealedCredential && sealedCredential.length > MAX_SEALED_CREDENTIAL_CHARS) {
        sendJson(res, 400, { error: "sealedCredential is too large." });
        return;
      }
      const decided = store.decideDeviceApproval({
        userId: claims.sub,
        environmentId: envId,
        requestId,
        status: body.decision === "approve" ? "approved" : "denied",
        sealedCredential: body.decision === "approve" ? sealedCredential : null,
        now: new Date().toISOString(),
      });
      if (!decided) {
        sendJson(res, 409, { error: "Approval request is unknown, expired, or already decided." });
        return;
      }
      sendJson(res, 200, { request: presentDeviceApproval(decided) });
      return;
    }

    const approvalItemMatch = /^\/v1\/environments\/([^/]+)\/device-approvals\/([^/]+)$/.exec(
      pathname,
    );
    if (method === "GET" && approvalItemMatch?.[1] && approvalItemMatch[2]) {
      const claims = requireUser(req, res);
      if (!claims) return;
      const envId = decodeURIComponent(approvalItemMatch[1]);
      const requestId = decodeURIComponent(approvalItemMatch[2]);
      const row = store.findDeviceApproval(claims.sub, envId, requestId);
      if (!row) {
        sendJson(res, 404, { error: "Approval request not found." });
        return;
      }
      sendJson(res, 200, { request: presentDeviceApproval(row) });
      return;
    }

    const activityMatch = /^\/v1\/environments\/([^/]+)\/activity$/.exec(pathname);
    if (method === "POST" && activityMatch?.[1]) {
      const claims = requireUser(req, res);
      if (!claims) return;
      const envId = decodeURIComponent(activityMatch[1]);
      const env = store.findEnvironmentById(claims.sub, envId);
      if (!env) {
        sendJson(res, 404, { error: "Environment not found." });
        return;
      }
      const body = await readJsonBody<{
        readonly encryptedPayload?: string;
        readonly title?: string;
        readonly body?: string;
        readonly pushType?: "alert" | "liveactivity";
        readonly liveActivityContentState?: Record<string, unknown>;
        readonly localEnvironmentId?: string;
        readonly threadId?: string;
        readonly deepLink?: string;
      }>(req);
      if (!body?.encryptedPayload) {
        sendJson(res, 400, { error: "encryptedPayload is required." });
        return;
      }
      const title = body.title?.trim() ?? "";
      const text = body.body?.trim() ?? "";
      if (title.length > 180 || text.length > 400) {
        sendJson(res, 400, { error: "Activity title or body is too large." });
        return;
      }
      const link = activityLinkFromBody(body);
      if ("error" in link) {
        sendJson(res, 400, { error: link.error });
        return;
      }
      const recorded = store.recordAgentActivity({
        userId: claims.sub,
        environmentId: envId,
        encryptedPayload: body.encryptedPayload,
      });
      const devices = store.listMobileDevices(claims.sub).filter((device) => {
        if (!device.pushToken) return false;
        try {
          const prefs = JSON.parse(device.preferencesJson) as {
            readonly notificationsEnabled?: boolean;
          };
          if (prefs.notificationsEnabled === false) return false;
        } catch {}
        return true;
      });

      let deliveredCount = 0;
      let skippedCount = 0;
      let failedCount = 0;
      let prunedCount = 0;

      if (devices.length > 0) {
        const outcomes = await Promise.all(
          devices.map(async (device) => ({
            device,
            outcome: await pushDispatcher.send(device, {
              environmentId: env.environmentId,
              environmentLabel: env.label,
              encryptedPayload: body.encryptedPayload!,
              ...(title ? { title } : {}),
              ...(text ? { body: text } : {}),
              ...(body.pushType ? { pushType: body.pushType } : {}),
              ...(body.liveActivityContentState
                ? { liveActivityContentState: body.liveActivityContentState }
                : {}),
              ...(link.localEnvironmentId ? { localEnvironmentId: link.localEnvironmentId } : {}),
              ...(link.threadId ? { threadId: link.threadId } : {}),
              ...(link.deepLink ? { deepLink: link.deepLink } : {}),
            }),
          })),
        );
        for (const { device, outcome } of outcomes) {
          if (outcome.delivered) {
            deliveredCount += 1;
          } else if (outcome.skipped) {
            skippedCount += 1;
          } else {
            failedCount += 1;
            if (outcome.invalidToken) {
              store.deleteMobileDevice(claims.sub, device.deviceId);
              prunedCount += 1;
            }
          }
        }
      }

      sendJson(res, 202, {
        accepted: true,
        activityId: recorded.id,
        targetDeviceCount: devices.length,
        deliveredCount,
        skippedCount,
        failedCount,
        prunedCount,
      });
      return;
    }

    sendJson(res, 404, { error: "Not found." });
  });

  server.on("upgrade", (req, socket: NodeNet.Socket, head) => {
    const url = new URL(req.url ?? "/", resolvedOrigin || "http://127.0.0.1");

    // 1. Outbound tunnel control connection from a local Korus server.
    if (url.pathname === KORUS_TUNNEL_CONNECT_PATH) {
      const token = extractBearerToken(req) ?? url.searchParams.get("token")?.trim() ?? null;
      if (!token) {
        socket.write("HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n");
        socket.destroy();
        return;
      }
      const claims = verifyKorusJwt(authKeys, token, TUNNEL_AUD);
      if (!claims?.envId || !claims?.slug) {
        socket.write("HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n");
        socket.destroy();
        return;
      }
      const env = store.findEnvironmentById(claims.sub, claims.envId);
      if (!env || env.slug !== claims.slug) {
        socket.write("HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n");
        socket.destroy();
        return;
      }

      const ws = acceptWebSocketUpgrade(req, socket, head);
      if (!ws) return;

      const previous = liveTunnels.get(env.slug);
      if (previous) {
        previous.ws.close(1000, "Replaced by newer tunnel connection");
        teardownSession(previous);
      }

      const session: LiveTunnelSession = {
        slug: env.slug,
        environmentId: env.environmentId,
        userId: env.userId,
        ws,
        streams: new Map(),
        nextStreamId: 1,
        heartbeat: setInterval(() => {
          if (ws.isOpen()) ws.sendPing();
        }, HEARTBEAT_INTERVAL_MS),
      };
      session.heartbeat.unref();
      liveTunnels.set(env.slug, session);

      ws.onBinary((frameBytes) => handleTunnelFrame(session, frameBytes));
      ws.onClose(() => teardownSession(session));
      return;
    }

    // 2. Public client WebSocket upgrade routed through a live tunnel.
    const tunnelRoute = resolveTunnelRoute(req, relayBaseDomain);
    if (!tunnelRoute) {
      socket.write("HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n");
      socket.destroy();
      return;
    }
    const session = liveTunnels.get(tunnelRoute.slug);
    if (!session || !session.ws.isOpen()) {
      socket.write("HTTP/1.1 502 Bad Gateway\r\nConnection: close\r\n\r\n");
      socket.destroy();
      return;
    }

    const streamId = allocateStreamId(session);
    if (streamId === null) {
      socket.write("HTTP/1.1 503 Service Unavailable\r\nConnection: close\r\n\r\n");
      socket.destroy();
      return;
    }

    socket.setNoDelay(true);
    session.streams.set(streamId, { kind: "ws", socket, upgraded: false });

    const upgradeReq: TunnelWsUpgradeRequest = {
      path: tunnelRoute.forwardPath,
      headers: buildTunnelForwardHeaders(
        req.rawHeaders,
        req,
        tunnelRoute.forwardPrefix,
        resolvedOrigin.startsWith("https:") ? "https" : "http",
        { preserveUpgrade: true },
      ),
    };
    session.ws.sendBinary(
      encodeTunnelJsonFrame(TunnelFrameType.WS_UPGRADE_REQ, streamId, upgradeReq),
    );
    if (head.length > 0) {
      session.ws.sendBinary(encodeTunnelFrame(TunnelFrameType.WS_DATA, streamId, head));
    }

    socket.on("data", (chunk: Buffer) => {
      if (!session.ws.isOpen() || !session.streams.has(streamId)) return;
      session.ws.sendBinary(encodeTunnelFrame(TunnelFrameType.WS_DATA, streamId, chunk));
    });
    const closeStream = () => {
      if (session.streams.delete(streamId) && session.ws.isOpen()) {
        session.ws.sendBinary(encodeTunnelFrame(TunnelFrameType.WS_CLOSE, streamId));
      }
    };
    socket.on("close", closeStream);
    socket.on("end", closeStream);
    socket.on("error", closeStream);
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(requestedPort, host, () => {
      server.off("error", reject);
      resolve();
    });
  });

  const address = server.address();
  const actualPort = typeof address === "object" && address !== null ? address.port : requestedPort;
  if (!resolvedOrigin) {
    resolvedOrigin = `http://${host === "0.0.0.0" ? "127.0.0.1" : host}:${actualPort}`;
    authKeys = loadOrCreateAuthKeys(options.dataDir, resolvedOrigin);
  }

  return {
    server,
    origin: resolvedOrigin,
    port: actualPort,
    activeTunnelCount: () => liveTunnels.size,
    close: async () => {
      for (const session of Array.from(liveTunnels.values())) {
        session.ws.close(1001, "Server shutting down");
        teardownSession(session);
      }
      await new Promise<void>((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections?.();
      });
      store.close();
    },
  };
}
