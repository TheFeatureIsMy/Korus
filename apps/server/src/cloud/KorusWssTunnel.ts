// @effect-diagnostics nodeBuiltinImport:off globalTimers:off -- Dedicated Node loopback tunnel client using built-in WebSocket + http.
import {
  decodeTunnelFrame,
  decodeTunnelJson,
  encodeTunnelFrame,
  encodeTunnelJsonFrame,
  encodeTunnelTextFrame,
  KORUS_TUNNEL_MAX_FRAME_PAYLOAD_BYTES,
  serializeRawHeaders,
  TunnelFrameType,
  type TunnelHttpRequestHead,
  type TunnelHttpResponseHead,
  type TunnelWsUpgradeRequest,
  type TunnelWsUpgradeResponse,
} from "@t3tools/shared/korusTunnelProtocol";
import * as NodeHttp from "node:http";
import type * as NodeNet from "node:net";

const RECONNECT_DELAYS_MS = [1_000, 2_000, 5_000, 10_000] as const;
const HEARTBEAT_INTERVAL_MS = 25_000;
const CHUNK_SPLIT_BYTES = 1024 * 1024;

export type KorusWssTunnelState = "connecting" | "connected" | "reconnecting" | "closed";

export interface KorusWssTunnelOptions {
  /** Outbound WSS control endpoint (e.g. wss://cloud.example.com/_korus_tunnel/connect). */
  readonly tunnelWsUrl: string;
  /** Returns a valid short-lived tunnel JWT. Called on initial connect and reconnect. */
  readonly getTunnelToken: () => string | Promise<string>;
  /** Local loopback port of the Korus HTTP/WS server (strictly 127.0.0.1 only). */
  readonly localPort: number;
  readonly onStateChange?: (state: KorusWssTunnelState) => void;
}

export interface KorusWssTunnelClient {
  readonly getState: () => KorusWssTunnelState;
  readonly waitForConnected: (timeoutMs?: number) => Promise<void>;
  readonly close: () => Promise<void>;
}

interface ActiveHttpProxy {
  readonly kind: "http";
  readonly req: NodeHttp.ClientRequest;
}

interface ActiveWsProxy {
  readonly kind: "ws";
  readonly req: NodeHttp.ClientRequest;
  socket: NodeNet.Socket | null;
  pendingData: Uint8Array[];
}

type ActiveProxy = ActiveHttpProxy | ActiveWsProxy;

function toHeadersObject(
  headers: ReadonlyArray<readonly [string, string]>,
  localPort: number,
  preserveUpgrade: boolean,
): Record<string, string | string[]> {
  const out: Record<string, string | string[]> = {};
  let originalHost: string | undefined;
  for (const [name, value] of headers) {
    const lower = name.toLowerCase();
    if (lower === "host") {
      originalHost = value;
      continue;
    }
    if (!preserveUpgrade && (lower === "connection" || lower === "upgrade")) {
      continue;
    }
    const existing = out[lower];
    if (existing === undefined) out[lower] = value;
    else if (Array.isArray(existing)) existing.push(value);
    else out[lower] = [existing, value];
  }
  out.host = `127.0.0.1:${localPort}`;
  if (originalHost && out["x-forwarded-host"] === undefined) {
    out["x-forwarded-host"] = originalHost;
  }
  return out;
}

function sendChunkedData(
  ws: WebSocket,
  type: typeof TunnelFrameType.HTTP_RES_BODY | typeof TunnelFrameType.WS_DATA,
  streamId: number,
  chunk: Uint8Array,
): void {
  const maxChunk = Math.min(CHUNK_SPLIT_BYTES, KORUS_TUNNEL_MAX_FRAME_PAYLOAD_BYTES);
  for (let offset = 0; offset < chunk.byteLength; offset += maxChunk) {
    if (ws.readyState !== WebSocket.OPEN) return;
    const slice = chunk.subarray(offset, Math.min(offset + maxChunk, chunk.byteLength));
    ws.send(encodeTunnelFrame(type, streamId, slice));
  }
}

/**
 * Zero-binary outbound WSS reverse tunnel client for Korus Cloud.
 * Proxies incoming tunneled HTTP, SSE, and WebSocket upgrades strictly to 127.0.0.1:<localPort>.
 */
export function startKorusWssTunnel(options: KorusWssTunnelOptions): KorusWssTunnelClient {
  let state: KorusWssTunnelState = "connecting";
  let closed = false;
  let reconnectAttempt = 0;
  let currentWs: WebSocket | null = null;
  let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  let heartbeatTimer: ReturnType<typeof setInterval> | null = null;
  const activeProxies = new Map<number, ActiveProxy>();
  const connectedWaiters = new Set<{
    readonly resolve: () => void;
    readonly reject: (error: Error) => void;
  }>();

  const setState = (next: KorusWssTunnelState) => {
    if (state === next) return;
    state = next;
    options.onStateChange?.(next);
    if (next === "connected") {
      for (const waiter of connectedWaiters) waiter.resolve();
      connectedWaiters.clear();
    } else if (next === "closed") {
      for (const waiter of connectedWaiters) {
        waiter.reject(new Error("Korus WSS tunnel was closed before connecting."));
      }
      connectedWaiters.clear();
    }
  };

  const cleanupAllProxies = () => {
    for (const proxy of activeProxies.values()) {
      if (proxy.kind === "http") {
        proxy.req.destroy();
      } else {
        proxy.req.destroy();
        proxy.socket?.destroy();
      }
    }
    activeProxies.clear();
  };

  const stopHeartbeat = () => {
    if (heartbeatTimer !== null) {
      clearInterval(heartbeatTimer);
      heartbeatTimer = null;
    }
  };

  const handleHttpRequestHead = (ws: WebSocket, streamId: number, payload: Uint8Array) => {
    const head = decodeTunnelJson<TunnelHttpRequestHead>(payload);
    if (!head) {
      ws.send(encodeTunnelTextFrame(TunnelFrameType.STREAM_ABORT, streamId, "Invalid HTTP head"));
      return;
    }

    const req = NodeHttp.request(
      {
        hostname: "127.0.0.1",
        port: options.localPort,
        method: head.method,
        path: head.path.startsWith("/") ? head.path : `/${head.path}`,
        headers: toHeadersObject(head.headers, options.localPort, false),
      },
      (res) => {
        if (ws.readyState !== WebSocket.OPEN) {
          res.destroy();
          return;
        }
        const resHead: TunnelHttpResponseHead = {
          statusCode: res.statusCode ?? 502,
          statusMessage: res.statusMessage ?? "",
          headers: serializeRawHeaders(res.rawHeaders),
        };
        ws.send(encodeTunnelJsonFrame(TunnelFrameType.HTTP_RES_HEAD, streamId, resHead));

        res.on("data", (chunk: Buffer) => {
          sendChunkedData(ws, TunnelFrameType.HTTP_RES_BODY, streamId, chunk);
        });
        res.on("end", () => {
          activeProxies.delete(streamId);
          if (ws.readyState === WebSocket.OPEN) {
            ws.send(encodeTunnelFrame(TunnelFrameType.HTTP_RES_END, streamId));
          }
        });
        res.on("error", (error) => {
          activeProxies.delete(streamId);
          if (ws.readyState === WebSocket.OPEN) {
            ws.send(encodeTunnelTextFrame(TunnelFrameType.STREAM_ABORT, streamId, error.message));
          }
        });
      },
    );

    req.on("error", (error) => {
      activeProxies.delete(streamId);
      if (ws.readyState === WebSocket.OPEN) {
        ws.send(encodeTunnelTextFrame(TunnelFrameType.STREAM_ABORT, streamId, error.message));
      }
    });

    activeProxies.set(streamId, { kind: "http", req });
    if (!head.hasBody) {
      req.end();
    }
  };

  const handleWsUpgradeReq = (ws: WebSocket, streamId: number, payload: Uint8Array) => {
    const upgradeReq = decodeTunnelJson<TunnelWsUpgradeRequest>(payload);
    if (!upgradeReq) {
      ws.send(encodeTunnelTextFrame(TunnelFrameType.STREAM_ABORT, streamId, "Invalid WS upgrade"));
      return;
    }

    const req = NodeHttp.request({
      hostname: "127.0.0.1",
      port: options.localPort,
      method: "GET",
      path: upgradeReq.path.startsWith("/") ? upgradeReq.path : `/${upgradeReq.path}`,
      headers: toHeadersObject(upgradeReq.headers, options.localPort, true),
    });

    const proxy: ActiveWsProxy = {
      kind: "ws",
      req,
      socket: null,
      pendingData: [],
    };
    activeProxies.set(streamId, proxy);

    req.on("upgrade", (res, localSocket, head) => {
      if (ws.readyState !== WebSocket.OPEN || !activeProxies.has(streamId)) {
        localSocket.destroy();
        return;
      }
      localSocket.setNoDelay(true);
      proxy.socket = localSocket;

      const resHead: TunnelWsUpgradeResponse = {
        statusCode: res.statusCode ?? 101,
        statusMessage: res.statusMessage ?? "Switching Protocols",
        headers: serializeRawHeaders(res.rawHeaders, { preserveUpgrade: true }),
      };
      ws.send(encodeTunnelJsonFrame(TunnelFrameType.WS_UPGRADE_RES, streamId, resHead));

      if (head.length > 0) {
        sendChunkedData(ws, TunnelFrameType.WS_DATA, streamId, head);
      }
      for (const buffered of proxy.pendingData) {
        if (!localSocket.destroyed) localSocket.write(buffered);
      }
      proxy.pendingData = [];

      localSocket.on("data", (chunk: Buffer) => {
        sendChunkedData(ws, TunnelFrameType.WS_DATA, streamId, chunk);
      });
      const finish = () => {
        if (activeProxies.delete(streamId) && ws.readyState === WebSocket.OPEN) {
          ws.send(encodeTunnelFrame(TunnelFrameType.WS_CLOSE, streamId));
        }
      };
      localSocket.on("close", finish);
      localSocket.on("end", finish);
      localSocket.on("error", finish);
    });

    req.on("response", (res) => {
      proxy.pendingData = [];
      if (ws.readyState !== WebSocket.OPEN) {
        activeProxies.delete(streamId);
        res.resume();
        return;
      }
      const resHead: TunnelWsUpgradeResponse = {
        statusCode: res.statusCode ?? 400,
        statusMessage: res.statusMessage ?? "Upgrade Rejected",
        headers: serializeRawHeaders(res.rawHeaders),
      };
      ws.send(encodeTunnelJsonFrame(TunnelFrameType.WS_UPGRADE_RES, streamId, resHead));

      res.on("data", (chunk: Buffer) => {
        sendChunkedData(ws, TunnelFrameType.WS_DATA, streamId, chunk);
      });
      const finishResponse = () => {
        proxy.pendingData = [];
        if (activeProxies.delete(streamId) && ws.readyState === WebSocket.OPEN) {
          ws.send(encodeTunnelFrame(TunnelFrameType.WS_CLOSE, streamId));
        }
      };
      res.on("end", finishResponse);
      res.on("close", finishResponse);
      res.on("error", finishResponse);
    });

    req.on("error", (error) => {
      activeProxies.delete(streamId);
      if (ws.readyState === WebSocket.OPEN) {
        ws.send(encodeTunnelTextFrame(TunnelFrameType.STREAM_ABORT, streamId, error.message));
      }
    });

    req.end();
  };

  const handleFrame = (ws: WebSocket, raw: Uint8Array) => {
    const frame = decodeTunnelFrame(raw);
    if (!frame) return;

    if (frame.type === TunnelFrameType.PING) {
      ws.send(encodeTunnelFrame(TunnelFrameType.PONG, 0, frame.payload));
      return;
    }
    if (frame.type === TunnelFrameType.PONG) {
      return;
    }

    switch (frame.type) {
      case TunnelFrameType.HTTP_REQ_HEAD:
        handleHttpRequestHead(ws, frame.streamId, frame.payload);
        return;
      case TunnelFrameType.HTTP_REQ_BODY: {
        const proxy = activeProxies.get(frame.streamId);
        if (proxy?.kind === "http" && !proxy.req.writableEnded) {
          proxy.req.write(frame.payload);
        }
        return;
      }
      case TunnelFrameType.HTTP_REQ_END: {
        const proxy = activeProxies.get(frame.streamId);
        if (proxy?.kind === "http" && !proxy.req.writableEnded) {
          proxy.req.end();
        }
        return;
      }
      case TunnelFrameType.WS_UPGRADE_REQ:
        handleWsUpgradeReq(ws, frame.streamId, frame.payload);
        return;
      case TunnelFrameType.WS_DATA: {
        const proxy = activeProxies.get(frame.streamId);
        if (proxy?.kind === "ws") {
          if (proxy.socket && !proxy.socket.destroyed) {
            proxy.socket.write(frame.payload);
          } else {
            proxy.pendingData.push(frame.payload);
          }
        }
        return;
      }
      case TunnelFrameType.WS_CLOSE:
      case TunnelFrameType.STREAM_ABORT: {
        const proxy = activeProxies.get(frame.streamId);
        activeProxies.delete(frame.streamId);
        if (proxy?.kind === "http") {
          proxy.req.destroy();
        } else if (proxy?.kind === "ws") {
          proxy.req.destroy();
          proxy.socket?.end();
        }
        return;
      }
    }
  };

  const scheduleReconnect = () => {
    if (closed || reconnectTimer !== null) return;
    const delay =
      RECONNECT_DELAYS_MS[Math.min(reconnectAttempt, RECONNECT_DELAYS_MS.length - 1)] ?? 10_000;
    reconnectAttempt += 1;
    setState("reconnecting");
    reconnectTimer = setTimeout(() => {
      reconnectTimer = null;
      void connect();
    }, delay);
    reconnectTimer.unref();
  };

  const connect = async () => {
    if (closed) return;
    let token: string;
    try {
      token = await options.getTunnelToken();
    } catch {
      scheduleReconnect();
      return;
    }
    if (closed) return;

    const url = new URL(options.tunnelWsUrl);
    url.searchParams.set("token", token);

    const ws = new WebSocket(url.toString());
    ws.binaryType = "arraybuffer";
    currentWs = ws;

    ws.addEventListener("open", () => {
      if (closed || currentWs !== ws) {
        ws.close();
        return;
      }
      reconnectAttempt = 0;
      setState("connected");
      stopHeartbeat();
      heartbeatTimer = setInterval(() => {
        if (ws.readyState === WebSocket.OPEN) {
          ws.send(encodeTunnelFrame(TunnelFrameType.PING, 0));
        }
      }, HEARTBEAT_INTERVAL_MS);
      heartbeatTimer.unref();
    });

    ws.addEventListener("message", (event) => {
      if (event.data instanceof ArrayBuffer) {
        handleFrame(ws, new Uint8Array(event.data));
      } else if (ArrayBuffer.isView(event.data)) {
        handleFrame(
          ws,
          new Uint8Array(event.data.buffer, event.data.byteOffset, event.data.byteLength),
        );
      }
    });

    const onDisconnect = () => {
      if (currentWs === ws) {
        currentWs = null;
        stopHeartbeat();
        cleanupAllProxies();
        if (!closed) scheduleReconnect();
      }
    };
    ws.addEventListener("close", onDisconnect);
    ws.addEventListener("error", onDisconnect);
  };

  void connect();

  return {
    getState: () => state,
    waitForConnected: (timeoutMs = 10_000) => {
      if (state === "connected") return Promise.resolve();
      if (closed) return Promise.reject(new Error("Korus WSS tunnel is closed."));
      return new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => {
          connectedWaiters.delete(waiter);
          reject(new Error(`Korus WSS tunnel did not connect within ${timeoutMs}ms.`));
        }, timeoutMs);
        timer.unref();
        const waiter = {
          resolve: () => {
            clearTimeout(timer);
            resolve();
          },
          reject: (error: Error) => {
            clearTimeout(timer);
            reject(error);
          },
        };
        connectedWaiters.add(waiter);
      });
    },
    close: async () => {
      if (closed) return;
      closed = true;
      if (reconnectTimer !== null) {
        clearTimeout(reconnectTimer);
        reconnectTimer = null;
      }
      stopHeartbeat();
      cleanupAllProxies();
      const ws = currentWs;
      currentWs = null;
      if (ws && (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING)) {
        await new Promise<void>((resolve) => {
          const done = () => resolve();
          ws.addEventListener("close", done, { once: true });
          ws.addEventListener("error", done, { once: true });
          try {
            ws.close(1000, "Client shutdown");
          } catch {
            resolve();
          }
          setTimeout(done, 500).unref();
        });
      }
      setState("closed");
    },
  };
}
