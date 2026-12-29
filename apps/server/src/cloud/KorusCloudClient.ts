import { QuickTunnelError, type KorusDeviceApprovalRequest } from "@t3tools/contracts";
import {
  isDeviceApprovalPublicJwk,
  type DeviceApprovalPublicJwk,
} from "@t3tools/shared/korusDeviceApproval";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { FetchHttpClient, HttpClient, HttpClientRequest } from "effect/http";

const decodeUnknownJson = Schema.decodeUnknownEffect(
  Schema.fromJsonString(Schema.Record(Schema.String, Schema.Unknown)),
);

export function normalizeKorusCloudOrigin(raw: string): string | null {
  try {
    const url = new URL(raw.trim());
    const isLoopback =
      url.hostname === "127.0.0.1" || url.hostname === "localhost" || url.hostname === "[::1]";
    if (url.protocol !== "https:" && !(url.protocol === "http:" && isLoopback)) {
      return null;
    }
    return url.origin;
  } catch {
    return null;
  }
}

const requestKorusCloudJson = Effect.fn("KorusCloudClient.requestJson")(function* (input: {
  readonly operation: string;
  readonly method: "GET" | "POST" | "DELETE";
  readonly url: string;
  readonly accessToken?: string;
  readonly body?: unknown;
}) {
  const response = yield* Effect.gen(function* () {
    const client = yield* HttpClient.HttpClient;
    let request =
      input.method === "POST"
        ? HttpClientRequest.post(input.url)
        : input.method === "DELETE"
          ? HttpClientRequest.delete(input.url)
          : HttpClientRequest.get(input.url);
    if (input.accessToken) {
      request = HttpClientRequest.setHeader(
        request,
        "authorization",
        `Bearer ${input.accessToken}`,
      );
    }
    if (input.body !== undefined) {
      request = HttpClientRequest.bodyJsonUnsafe(request, input.body);
    }
    const res = yield* client.execute(request);
    const text = yield* res.text;
    return { status: res.status, text };
  }).pipe(
    Effect.provide(FetchHttpClient.layer),
    Effect.scoped,
    Effect.timeout("15 seconds"),
    Effect.mapError(
      (cause) =>
        new QuickTunnelError({
          operation: input.operation,
          detail: `Could not reach Korus Cloud server (${input.url}): ${String(cause)}`,
          cause,
        }),
    ),
  );

  const parsed = yield* decodeUnknownJson(response.text).pipe(Effect.orElseSucceed(() => null));
  if (response.status < 200 || response.status >= 300) {
    const serverError = typeof parsed?.error === "string" ? parsed.error : null;
    return yield* new QuickTunnelError({
      operation: input.operation,
      detail: serverError ?? `Korus Cloud returned HTTP ${response.status}.`,
    });
  }
  if (!parsed) {
    return yield* new QuickTunnelError({
      operation: input.operation,
      detail: "Korus Cloud returned an invalid JSON response.",
    });
  }
  return parsed;
});

export interface KorusCloudAuthSession {
  readonly accessToken: string;
  readonly refreshToken: string;
  readonly email: string;
}

export const authenticateKorusCloud = Effect.fn("KorusCloudClient.authenticate")(function* (input: {
  readonly cloudOrigin: string;
  readonly mode: "login" | "register";
  readonly email: string;
  readonly password: string;
  readonly displayName?: string;
  readonly inviteCode?: string;
}) {
  const endpoint =
    input.mode === "register"
      ? `${input.cloudOrigin}/v1/auth/register`
      : `${input.cloudOrigin}/v1/auth/login`;
  const data = yield* requestKorusCloudJson({
    operation: "korusCloudConnect",
    method: "POST",
    url: endpoint,
    body: {
      email: input.email,
      password: input.password,
      ...(input.displayName ? { displayName: input.displayName } : {}),
      ...(input.inviteCode ? { inviteCode: input.inviteCode } : {}),
    },
  });

  const accessToken = typeof data.accessToken === "string" ? data.accessToken : null;
  const refreshToken = typeof data.refreshToken === "string" ? data.refreshToken : null;
  const userObj =
    typeof data.user === "object" && data.user !== null
      ? (data.user as Record<string, unknown>)
      : null;
  const email = typeof userObj?.email === "string" ? userObj.email : input.email;
  if (!accessToken || !refreshToken) {
    return yield* new QuickTunnelError({
      operation: "korusCloudConnect",
      detail: "Korus Cloud auth response did not include access and refresh tokens.",
    });
  }
  return { accessToken, refreshToken, email } satisfies KorusCloudAuthSession;
});

export const refreshKorusCloudSession = Effect.fn("KorusCloudClient.refreshSession")(
  function* (input: { readonly cloudOrigin: string; readonly refreshToken: string }) {
    const data = yield* requestKorusCloudJson({
      operation: "korusCloudRefresh",
      method: "POST",
      url: `${input.cloudOrigin}/v1/auth/refresh`,
      body: { refreshToken: input.refreshToken },
    });
    const accessToken = typeof data.accessToken === "string" ? data.accessToken : null;
    const refreshToken = typeof data.refreshToken === "string" ? data.refreshToken : null;
    const userObj =
      typeof data.user === "object" && data.user !== null
        ? (data.user as Record<string, unknown>)
        : null;
    const email = typeof userObj?.email === "string" ? userObj.email : "";
    if (!accessToken || !refreshToken) {
      return yield* new QuickTunnelError({
        operation: "korusCloudRefresh",
        detail: "Korus Cloud refresh response did not include tokens.",
      });
    }
    return { accessToken, refreshToken, email } satisfies KorusCloudAuthSession;
  },
);

export interface KorusCloudLinkedEnvironment {
  readonly environmentId: string;
  readonly label: string;
  readonly slug: string;
  readonly publicUrl: string;
  readonly tunnelWsUrl: string;
  readonly tunnelToken: string;
}

export const linkKorusCloudEnvironment = Effect.fn("KorusCloudClient.linkEnvironment")(
  function* (input: {
    readonly cloudOrigin: string;
    readonly accessToken: string;
    readonly environmentId: string;
    readonly label: string;
    readonly publicKey: string;
  }) {
    const data = yield* requestKorusCloudJson({
      operation: "korusCloudConnect",
      method: "POST",
      url: `${input.cloudOrigin}/v1/environments/link`,
      accessToken: input.accessToken,
      body: {
        environmentId: input.environmentId,
        label: input.label,
        publicKey: input.publicKey,
      },
    });
    const envObj =
      typeof data.environment === "object" && data.environment !== null
        ? (data.environment as Record<string, unknown>)
        : null;
    const slug = typeof envObj?.slug === "string" ? envObj.slug : null;
    const publicUrl = typeof envObj?.publicUrl === "string" ? envObj.publicUrl : null;
    const label = typeof envObj?.label === "string" ? envObj.label : input.label;
    const tunnelToken = typeof data.tunnelToken === "string" ? data.tunnelToken : null;
    const tunnelWsUrl = typeof data.tunnelWsUrl === "string" ? data.tunnelWsUrl : null;
    if (!slug || !publicUrl || !tunnelToken || !tunnelWsUrl) {
      return yield* new QuickTunnelError({
        operation: "korusCloudConnect",
        detail: "Korus Cloud link response was missing tunnel metadata.",
      });
    }
    return {
      environmentId: input.environmentId,
      label,
      slug,
      publicUrl,
      tunnelWsUrl,
      tunnelToken,
    } satisfies KorusCloudLinkedEnvironment;
  },
);

export const mintKorusCloudTunnelToken = Effect.fn("KorusCloudClient.mintTunnelToken")(
  function* (input: {
    readonly cloudOrigin: string;
    readonly accessToken: string;
    readonly environmentId: string;
  }) {
    const data = yield* requestKorusCloudJson({
      operation: "korusCloudTunnelToken",
      method: "POST",
      url: `${input.cloudOrigin}/v1/environments/${encodeURIComponent(input.environmentId)}/tunnel-token`,
      accessToken: input.accessToken,
    });
    const tunnelToken = typeof data.tunnelToken === "string" ? data.tunnelToken : null;
    const tunnelWsUrl = typeof data.tunnelWsUrl === "string" ? data.tunnelWsUrl : null;
    const publicUrl = typeof data.publicUrl === "string" ? data.publicUrl : null;
    if (!tunnelToken || !tunnelWsUrl || !publicUrl) {
      return yield* new QuickTunnelError({
        operation: "korusCloudTunnelToken",
        detail: "Korus Cloud did not return a valid tunnel token.",
      });
    }
    return { tunnelToken, tunnelWsUrl, publicUrl };
  },
);

export interface KorusDeviceApprovalDetail {
  readonly requestId: string;
  readonly deviceLabel: string;
  readonly verificationCode: string;
  readonly publicJwk: DeviceApprovalPublicJwk;
  readonly status: string;
  readonly sealedCredential: string | null;
}

const readApprovalSummary = (value: unknown): KorusDeviceApprovalRequest | null => {
  if (typeof value !== "object" || value === null) return null;
  const row = value as Record<string, unknown>;
  if (
    typeof row.requestId !== "string" ||
    typeof row.deviceLabel !== "string" ||
    typeof row.verificationCode !== "string" ||
    typeof row.createdAt !== "string" ||
    typeof row.expiresAt !== "string"
  ) {
    return null;
  }
  return {
    requestId: row.requestId,
    deviceLabel: row.deviceLabel,
    verificationCode: row.verificationCode,
    createdAt: row.createdAt,
    expiresAt: row.expiresAt,
  };
};

export const listKorusDeviceApprovals = Effect.fn("KorusCloudClient.listDeviceApprovals")(
  function* (input: {
    readonly cloudOrigin: string;
    readonly accessToken: string;
    readonly environmentId: string;
  }) {
    const data = yield* requestKorusCloudJson({
      operation: "korusDeviceApprovals",
      method: "GET",
      url: `${input.cloudOrigin}/v1/environments/${encodeURIComponent(input.environmentId)}/device-approvals`,
      accessToken: input.accessToken,
    });
    const requests = Array.isArray(data.requests) ? data.requests : [];
    return requests.flatMap((request) => {
      const summary = readApprovalSummary(request);
      return summary ? [summary] : [];
    });
  },
);

export const getKorusDeviceApproval = Effect.fn("KorusCloudClient.getDeviceApproval")(
  function* (input: {
    readonly cloudOrigin: string;
    readonly accessToken: string;
    readonly environmentId: string;
    readonly requestId: string;
  }) {
    const data = yield* requestKorusCloudJson({
      operation: "korusDeviceApprovals",
      method: "GET",
      url: `${input.cloudOrigin}/v1/environments/${encodeURIComponent(input.environmentId)}/device-approvals/${encodeURIComponent(input.requestId)}`,
      accessToken: input.accessToken,
    });
    const request =
      typeof data.request === "object" && data.request !== null
        ? (data.request as Record<string, unknown>)
        : null;
    const summary = readApprovalSummary(request);
    if (!summary || !isDeviceApprovalPublicJwk(request?.publicJwk)) {
      return yield* new QuickTunnelError({
        operation: "korusDeviceApprovals",
        detail: "Korus Cloud returned an invalid device approval.",
      });
    }
    return {
      ...summary,
      publicJwk: request.publicJwk,
      status: typeof request.status === "string" ? request.status : "pending",
      sealedCredential:
        typeof request.sealedCredential === "string" ? request.sealedCredential : null,
    } satisfies KorusDeviceApprovalDetail;
  },
);

export const decideKorusDeviceApproval = Effect.fn("KorusCloudClient.decideDeviceApproval")(
  function* (input: {
    readonly cloudOrigin: string;
    readonly accessToken: string;
    readonly environmentId: string;
    readonly requestId: string;
    readonly decision: "approve" | "deny";
    readonly sealedCredential?: string;
  }) {
    yield* requestKorusCloudJson({
      operation: "korusDeviceApprovals",
      method: "POST",
      url: `${input.cloudOrigin}/v1/environments/${encodeURIComponent(input.environmentId)}/device-approvals/${encodeURIComponent(input.requestId)}/decision`,
      accessToken: input.accessToken,
      body: {
        decision: input.decision,
        ...(input.sealedCredential ? { sealedCredential: input.sealedCredential } : {}),
      },
    });
  },
);

export const postKorusCloudActivity = Effect.fn("KorusCloudClient.reportActivity")(
  function* (input: {
    readonly cloudOrigin: string;
    readonly accessToken: string;
    readonly environmentId: string;
    readonly encryptedPayload: string;
    readonly title: string;
    readonly body: string;
    readonly localEnvironmentId: string;
    readonly threadId: string;
    readonly deepLink: string;
  }) {
    yield* requestKorusCloudJson({
      operation: "korusCloudActivity",
      method: "POST",
      url: `${input.cloudOrigin}/v1/environments/${encodeURIComponent(input.environmentId)}/activity`,
      accessToken: input.accessToken,
      body: {
        encryptedPayload: input.encryptedPayload,
        title: input.title,
        body: input.body,
        pushType: "alert",
        localEnvironmentId: input.localEnvironmentId,
        threadId: input.threadId,
        deepLink: input.deepLink,
      },
    });
  },
);

export const unlinkKorusCloudEnvironment = Effect.fn("KorusCloudClient.unlinkEnvironment")(
  function* (input: {
    readonly cloudOrigin: string;
    readonly accessToken: string;
    readonly environmentId: string;
  }) {
    yield* requestKorusCloudJson({
      operation: "korusCloudDisconnect",
      method: "DELETE",
      url: `${input.cloudOrigin}/v1/environments/${encodeURIComponent(input.environmentId)}`,
      accessToken: input.accessToken,
    });
  },
);
