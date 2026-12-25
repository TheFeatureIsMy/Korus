// @effect-diagnostics-next-line nodeBuiltinImport:off -- Built-in local proxy server requires Node's HTTP listener directly.
import * as NodeHttp from "node:http";
import type { GatewayRoutingStrategy, GatewayStats } from "@t3tools/contracts";

export interface BuiltinGatewaySeat {
  readonly id: string;
  readonly label: string;
  readonly provider: string;
  readonly email: string | null;
  readonly upstreamUrl: string;
  readonly authHeaderName: string;
  readonly authHeaderValue: string;
  readonly accessToken: string;
  readonly extraHeaders?: Readonly<Record<string, string>>;
  readonly weight: number;
  readonly disabled: boolean;
}

export interface BuiltinGatewayServerOptions {
  readonly host: string;
  readonly port: number;
  readonly apiKey: string;
  readonly managementKey: string;
  readonly routingStrategy: GatewayRoutingStrategy;
  readonly loadSeats: () => Promise<ReadonlyArray<BuiltinGatewaySeat>>;
  readonly onLog?: (line: string) => void;
}

export interface BuiltinGatewayServerHandle {
  readonly close: () => Promise<void>;
  readonly getStats: () => GatewayStats;
}

const COOLDOWN_MS = 60_000;
const MANAGEMENT_UPSTREAM_HOSTS = new Set([
  "api.anthropic.com",
  "chatgpt.com",
  "cli-chat-proxy.grok.com",
]);

function managementProvider(provider: string): string {
  const lower = provider.toLowerCase();
  if (lower.includes("claude") || lower.includes("anthropic")) return "claude";
  if (lower.includes("codex") || lower.includes("openai")) return "codex";
  if (lower.includes("xai") || lower.includes("grok")) return "xai";
  if (lower.includes("antigravity") || lower.includes("gemini")) return "antigravity";
  if (lower.includes("kimi")) return "kimi";
  if (lower.includes("copilot")) return "copilot";
  return provider;
}

function providerMatchesPath(provider: string, pathname: string): boolean {
  const lower = provider.toLowerCase();
  if (pathname.startsWith("/anthropic") || pathname.startsWith("/v1/messages")) {
    return lower.includes("claude") || lower.includes("anthropic");
  }
  return !lower.includes("claude") && !lower.includes("anthropic");
}

function isLoopbackRemoteAddress(address: string | undefined): boolean {
  if (!address) return false;
  return (
    address === "127.0.0.1" ||
    address === "::1" ||
    address === "::ffff:127.0.0.1" ||
    address.startsWith("127.")
  );
}

function readRequestBody(req: NodeHttp.IncomingMessage): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", reject);
  });
}

function extractBearerToken(req: NodeHttp.IncomingMessage): string | null {
  const auth = req.headers.authorization;
  if (typeof auth === "string" && auth.toLowerCase().startsWith("bearer ")) {
    return auth.slice(7).trim();
  }
  const xApiKey = req.headers["x-api-key"];
  if (typeof xApiKey === "string" && xApiKey.trim().length > 0) {
    return xApiKey.trim();
  }
  return null;
}

export function startBuiltinGatewayServer(
  options: BuiltinGatewayServerOptions,
): Promise<BuiltinGatewayServerHandle> {
  const cooldownUntilBySeatId = new Map<string, number>();
  let rrCursor = 0;
  let totalRequests = 0;
  let failovers = 0;
  let latencySumMs = 0;
  let latencySamples = 0;

  const isCooling = (seatId: string, now: number): boolean => {
    const until = cooldownUntilBySeatId.get(seatId);
    if (until === undefined) return false;
    if (until <= now) {
      cooldownUntilBySeatId.delete(seatId);
      return false;
    }
    return true;
  };

  const orderSeats = (
    seats: ReadonlyArray<BuiltinGatewaySeat>,
    now: number,
  ): BuiltinGatewaySeat[] => {
    const active = seats.filter((seat) => !seat.disabled && !isCooling(seat.id, now));
    if (active.length <= 1) return [...active];

    if (options.routingStrategy === "fill-first") {
      return [...active];
    }
    if (options.routingStrategy === "weighted-round-robin") {
      const weights = active.map((seat) => Math.max(1, Math.round(seat.weight)));
      const totalWeight = weights.reduce((sum, weight) => sum + weight, 0);
      let cursor = rrCursor % totalWeight;
      rrCursor = (rrCursor + 1) % totalWeight;
      let startIndex = 0;
      for (let i = 0; i < weights.length; i += 1) {
        if (cursor < weights[i]!) {
          startIndex = i;
          break;
        }
        cursor -= weights[i]!;
      }
      const rotated = [...active.slice(startIndex), ...active.slice(0, startIndex)];
      const [first, ...rest] = rotated;
      return first ? [first, ...rest.toSorted((a, b) => b.weight - a.weight)] : rotated;
    }
    const start = rrCursor % active.length;
    rrCursor = (rrCursor + 1) % active.length;
    return [...active.slice(start), ...active.slice(0, start)];
  };

  const server = NodeHttp.createServer((req, res) => {
    void (async () => {
      const url = new URL(req.url ?? "/", `http://${options.host}:${options.port}`);
      const pathname = url.pathname;
      const now = performance.now();

      if (pathname === "/health") {
        const seats = await options.loadSeats();
        res.writeHead(200, { "content-type": "application/json" });
        res.end(
          JSON.stringify({
            status: "ok",
            engine: "builtin",
            seats: seats.length,
          }),
        );
        return;
      }

      if (pathname.startsWith("/v0/management/") && !isLoopbackRemoteAddress(req.socket.remoteAddress)) {
        res.writeHead(403, { "content-type": "application/json" });
        res.end(JSON.stringify({ error: "management API is restricted to loopback" }));
        return;
      }

      if (pathname === "/v0/management/auth-files") {
        const token = extractBearerToken(req);
        if (options.managementKey && token !== options.managementKey) {
          res.writeHead(401, { "content-type": "application/json" });
          res.end(JSON.stringify({ error: "unauthorized" }));
          return;
        }
        const seats = await options.loadSeats();
        res.writeHead(200, { "content-type": "application/json" });
        res.end(
          JSON.stringify({
            files: seats.map((seat) => {
              const cooling = isCooling(seat.id, now);
              return {
                id: seat.id,
                auth_index: seat.id,
                name: seat.label,
                provider: managementProvider(seat.provider),
                email: seat.email,
                disabled: seat.disabled,
                cooling,
                status: seat.disabled ? "disabled" : cooling ? "cooling" : "healthy",
              };
            }),
          }),
        );
        return;
      }

      if (pathname === "/v0/management/auth-files/models") {
        const token = extractBearerToken(req);
        if (options.managementKey && token !== options.managementKey) {
          res.writeHead(401, { "content-type": "application/json" });
          res.end(JSON.stringify({ error: "unauthorized" }));
          return;
        }
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ models: [] }));
        return;
      }

      if (pathname === "/v0/management/api-call" && req.method === "POST") {
        const token = extractBearerToken(req);
        if (options.managementKey && token !== options.managementKey) {
          res.writeHead(401, { "content-type": "application/json" });
          res.end(JSON.stringify({ error: "unauthorized" }));
          return;
        }
        const payload = JSON.parse((await readRequestBody(req)).toString("utf8")) as {
          readonly auth_index?: unknown;
          readonly method?: unknown;
          readonly url?: unknown;
          readonly header?: unknown;
          readonly data?: unknown;
        };
        const target = typeof payload.url === "string" ? new URL(payload.url) : null;
        if (
          typeof payload.auth_index !== "string" ||
          (payload.method !== undefined && payload.method !== "GET" && payload.method !== "POST") ||
          target === null ||
          target.protocol !== "https:" ||
          !MANAGEMENT_UPSTREAM_HOSTS.has(target.hostname) ||
          (payload.data !== undefined && typeof payload.data !== "string")
        ) {
          res.writeHead(400, { "content-type": "application/json" });
          res.end(JSON.stringify({ error: "invalid management API call" }));
          return;
        }
        const seat = (await options.loadSeats()).find(
          (candidate) => candidate.id === payload.auth_index,
        );
        if (!seat) {
          res.writeHead(404, { "content-type": "application/json" });
          res.end(JSON.stringify({ error: "account not found" }));
          return;
        }
        const headers: Record<string, string> = {};
        if (
          payload.header &&
          typeof payload.header === "object" &&
          !Array.isArray(payload.header)
        ) {
          for (const [name, value] of Object.entries(payload.header)) {
            if (typeof value === "string") {
              headers[name] = value.replaceAll("$TOKEN$", seat.accessToken);
            }
          }
        }
        // @effect-diagnostics-next-line globalFetch:off -- Management API forwards provider quota reads without redirecting credentials.
        const upstream = await fetch(target, {
          method: payload.method ?? "GET",
          headers,
          redirect: "error",
          ...(typeof payload.data === "string" ? { body: payload.data } : {}),
        });
        const body = await upstream.text();
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ status_code: upstream.status, body }));
        return;
      }

      // Proxy API requests with automatic 429/529 failover across pooled seats.
      const token = extractBearerToken(req);
      if (options.apiKey && token !== options.apiKey) {
        res.writeHead(401, { "content-type": "application/json" });
        res.end(JSON.stringify({ error: { message: "Invalid local gateway API key." } }));
        return;
      }

      totalRequests += 1;
      const requestStartedAt = performance.now();

      const allSeats = await options.loadSeats();
      const matchingSeats = allSeats.filter((seat) => providerMatchesPath(seat.provider, pathname));
      const isAnthropicPath =
        pathname.startsWith("/anthropic") || pathname.startsWith("/v1/messages");
      // Never forward an Anthropic-protocol payload to an incompatible non-Anthropic upstream.
      const eligibleSeats =
        matchingSeats.length > 0 ? matchingSeats : isAnthropicPath ? [] : allSeats;
      const candidates = orderSeats(eligibleSeats, now);

      if (candidates.length === 0) {
        res.writeHead(503, { "content-type": "application/json" });
        res.end(
          JSON.stringify({
            error: {
              message:
                "No shared seats are ready. Sign in under Agents & accounts and leave sharing on.",
            },
          }),
        );
        return;
      }

      const body =
        req.method === "GET" || req.method === "HEAD" ? undefined : await readRequestBody(req);

      let lastStatus = 502;
      let lastErrorBody = JSON.stringify({ error: { message: "Upstream request failed." } });

      for (const seat of candidates) {
        const targetPath = pathname.startsWith("/anthropic")
          ? pathname.slice("/anthropic".length) || "/"
          : pathname;
        const targetUrl = `${seat.upstreamUrl.replace(/\/$/, "")}${targetPath}${url.search}`;

        const forwardHeaders: Record<string, string> = {};
        for (const [key, value] of Object.entries(req.headers)) {
          const lower = key.toLowerCase();
          if (
            lower === "host" ||
            lower === "authorization" ||
            lower === "x-api-key" ||
            lower === "content-length" ||
            lower === "connection"
          ) {
            continue;
          }
          if (typeof value === "string") {
            forwardHeaders[key] = value;
          } else if (Array.isArray(value)) {
            forwardHeaders[key] = value.join(", ");
          }
        }
        forwardHeaders[seat.authHeaderName] = seat.authHeaderValue;
        if (seat.extraHeaders) {
          for (const [headerName, headerValue] of Object.entries(seat.extraHeaders)) {
            if (!forwardHeaders[headerName]) {
              forwardHeaders[headerName] = headerValue;
            }
          }
        }

        try {
          // @effect-diagnostics-next-line globalFetch:off -- Direct streaming proxy forwards raw HTTP responses from upstream providers.
          const upstream = await fetch(targetUrl, {
            method: req.method ?? "POST",
            headers: forwardHeaders,
            ...(body && body.length > 0 ? { body: new Uint8Array(body) } : {}),
          });

          const shouldFailoverStatus =
            upstream.status === 429 ||
            upstream.status === 529 ||
            upstream.status === 401 ||
            upstream.status === 403;
          if (shouldFailoverStatus && candidates.length > 1) {
            failovers += 1;
            cooldownUntilBySeatId.set(seat.id, performance.now() + COOLDOWN_MS);
            options.onLog?.(
              `[builtin-gateway] seat ${seat.id} returned ${upstream.status}; failing over to next seat\n`,
            );
            lastStatus = upstream.status;
            lastErrorBody = await upstream.text().catch(() => lastErrorBody);
            continue;
          }

          latencySumMs += Math.max(1, Math.round(performance.now() - requestStartedAt));
          latencySamples += 1;

          const responseHeaders: Record<string, string> = {};
          upstream.headers.forEach((value, key) => {
            const lower = key.toLowerCase();
            if (lower !== "transfer-encoding" && lower !== "content-encoding") {
              responseHeaders[key] = value;
            }
          });
          res.writeHead(upstream.status, responseHeaders);

          if (upstream.body) {
            const reader = upstream.body.getReader();
            while (true) {
              const { done, value } = await reader.read();
              if (done) break;
              res.write(Buffer.from(value));
            }
          }
          res.end();
          return;
        } catch (error) {
          cooldownUntilBySeatId.set(seat.id, performance.now() + COOLDOWN_MS);
          options.onLog?.(
            `[builtin-gateway] upstream error for seat ${seat.id}: ${String(error)}\n`,
          );
          lastStatus = 502;
        }
      }

      res.writeHead(lastStatus, { "content-type": "application/json" });
      res.end(lastErrorBody);
    })().catch((error) => {
      options.onLog?.(`[builtin-gateway] request error: ${String(error)}\n`);
      if (!res.headersSent) {
        res.writeHead(500, { "content-type": "application/json" });
      }
      res.end(JSON.stringify({ error: { message: "Internal gateway error." } }));
    });
  });

  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(options.port, options.host, () => {
      server.removeListener("error", reject);
      resolve({
        close: () =>
          new Promise<void>((done) => {
            server.close(() => done());
          }),
        getStats: () => ({
          totalRequests,
          failovers,
          avgLatencyMs: latencySamples > 0 ? Math.round(latencySumMs / latencySamples) : null,
        }),
      });
    });
  });
}
