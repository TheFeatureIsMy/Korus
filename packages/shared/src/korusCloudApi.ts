// @effect-diagnostics globalFetch:off -- Platform-agnostic client shared across React Native, Nitro UI, and tests.
import * as Schema from "effect/Schema";

import { isDeviceApprovalPublicJwk, type DeviceApprovalPublicJwk } from "./korusDeviceApproval.ts";

export interface KorusCloudSession {
  readonly cloudUrl: string;
  readonly userId: string;
  readonly email: string;
  readonly displayName: string;
  readonly accessToken: string;
  readonly refreshToken: string;
}

export interface KorusCloudStoredAccount {
  readonly cloudUrl: string;
  readonly userId: string;
  readonly email: string;
  readonly displayName: string;
  readonly refreshToken: string;
}

export interface KorusCloudDiscoveredEnvironment {
  readonly environmentId: string;
  readonly label: string;
  readonly slug: string;
  readonly publicUrl: string;
  readonly wsUrl: string;
  readonly directHttpUrl: string | null;
  readonly online: boolean;
  readonly updatedAt: string;
}

export interface KorusCloudMobileDeviceSummary {
  readonly deviceId: string;
  readonly platform: "ios" | "android";
  readonly bundleId: string | null;
  readonly hasPushToken: boolean;
  readonly updatedAt: string;
}

export class KorusCloudApiError extends Schema.TaggedError<KorusCloudApiError>()(
  "KorusCloudApiError",
  {
    detail: Schema.String,
    status: Schema.Number,
  },
) {
  override get message(): string {
    return this.detail;
  }
}

export function normalizeKorusCloudUrl(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const candidate = /^[a-zA-Z][a-zA-Z\d+-]*:\/\//.test(trimmed) ? trimmed : `https://${trimmed}`;
  try {
    const parsed = new URL(candidate);
    if (parsed.protocol === "https:") {
      return parsed.origin;
    }
    if (
      parsed.protocol === "http:" &&
      (parsed.hostname === "127.0.0.1" ||
        parsed.hostname === "localhost" ||
        parsed.hostname === "::1" ||
        parsed.hostname.startsWith("10.") ||
        parsed.hostname.startsWith("192.168.") ||
        /^172\.(1[6-9]|2\d|3[01])\./.test(parsed.hostname))
    ) {
      return parsed.origin;
    }
    return null;
  } catch {
    return null;
  }
}

async function requestKorusCloudJson<T>(
  input: {
    readonly cloudUrl: string;
    readonly path: string;
    readonly method: "GET" | "POST" | "PUT" | "DELETE";
    readonly accessToken?: string;
    readonly body?: unknown;
  },
  fetchFn: typeof globalThis.fetch = globalThis.fetch,
): Promise<T> {
  const origin = normalizeKorusCloudUrl(input.cloudUrl);
  if (!origin) {
    throw new KorusCloudApiError({ detail: "Enter a valid Korus Cloud HTTPS URL.", status: 400 });
  }
  const headers: Record<string, string> = {
    accept: "application/json",
  };
  if (input.accessToken) {
    headers.authorization = `Bearer ${input.accessToken}`;
  }
  if (input.body !== undefined) {
    headers["content-type"] = "application/json";
  }
  const response = await fetchFn(`${origin}${input.path}`, {
    method: input.method,
    headers,
    ...(input.body !== undefined ? { body: JSON.stringify(input.body) } : {}),
  });
  const text = await response.text().catch(() => "");
  let parsed: unknown = null;
  if (text.trim()) {
    try {
      parsed = JSON.parse(text);
    } catch {
      parsed = null;
    }
  }
  if (!response.ok) {
    const errorMessage =
      parsed && typeof parsed === "object" && "error" in parsed && typeof parsed.error === "string"
        ? parsed.error
        : `Korus Cloud request failed (HTTP ${response.status}).`;
    throw new KorusCloudApiError({ detail: errorMessage, status: response.status });
  }
  return parsed as T;
}

interface AuthResponsePayload {
  readonly user: {
    readonly id: string;
    readonly email: string;
    readonly displayName: string;
  };
  readonly accessToken: string;
  readonly refreshToken: string;
}

export async function authenticateKorusCloudAccount(
  input: {
    readonly cloudUrl: string;
    readonly mode: "login" | "register";
    readonly email: string;
    readonly password: string;
    readonly displayName?: string;
    readonly inviteCode?: string;
  },
  fetchFn: typeof globalThis.fetch = globalThis.fetch,
): Promise<KorusCloudSession> {
  const origin = normalizeKorusCloudUrl(input.cloudUrl);
  if (!origin) {
    throw new KorusCloudApiError({ detail: "Enter a valid Korus Cloud HTTPS URL.", status: 400 });
  }
  const data = await requestKorusCloudJson<AuthResponsePayload>(
    {
      cloudUrl: origin,
      path: input.mode === "register" ? "/v1/auth/register" : "/v1/auth/login",
      method: "POST",
      body: {
        email: input.email.trim(),
        password: input.password,
        ...(input.mode === "register" && input.displayName?.trim()
          ? { displayName: input.displayName.trim() }
          : {}),
        ...(input.mode === "register" && input.inviteCode?.trim()
          ? { inviteCode: input.inviteCode.trim() }
          : {}),
      },
    },
    fetchFn,
  );
  return {
    cloudUrl: origin,
    userId: data.user.id,
    email: data.user.email,
    displayName: data.user.displayName,
    accessToken: data.accessToken,
    refreshToken: data.refreshToken,
  };
}

export async function refreshKorusCloudAccount(
  input: {
    readonly cloudUrl: string;
    readonly refreshToken: string;
  },
  fetchFn: typeof globalThis.fetch = globalThis.fetch,
): Promise<KorusCloudSession> {
  const origin = normalizeKorusCloudUrl(input.cloudUrl);
  if (!origin) {
    throw new KorusCloudApiError({ detail: "Enter a valid Korus Cloud HTTPS URL.", status: 400 });
  }
  const data = await requestKorusCloudJson<AuthResponsePayload>(
    {
      cloudUrl: origin,
      path: "/v1/auth/refresh",
      method: "POST",
      body: { refreshToken: input.refreshToken },
    },
    fetchFn,
  );
  return {
    cloudUrl: origin,
    userId: data.user.id,
    email: data.user.email,
    displayName: data.user.displayName,
    accessToken: data.accessToken,
    refreshToken: data.refreshToken,
  };
}

export async function listKorusCloudEnvironments(
  input: {
    readonly cloudUrl: string;
    readonly accessToken: string;
  },
  fetchFn: typeof globalThis.fetch = globalThis.fetch,
): Promise<ReadonlyArray<KorusCloudDiscoveredEnvironment>> {
  const data = await requestKorusCloudJson<{
    readonly environments: ReadonlyArray<KorusCloudDiscoveredEnvironment>;
  }>(
    {
      cloudUrl: input.cloudUrl,
      path: "/v1/environments",
      method: "GET",
      accessToken: input.accessToken,
    },
    fetchFn,
  );
  return data.environments ?? [];
}

export async function registerKorusCloudMobileDevice(
  input: {
    readonly cloudUrl: string;
    readonly accessToken: string;
    readonly deviceId: string;
    readonly platform: "ios" | "android";
    readonly bundleId?: string | null;
    readonly pushToken?: string | null;
    readonly preferences?: Record<string, unknown>;
  },
  fetchFn: typeof globalThis.fetch = globalThis.fetch,
): Promise<void> {
  await requestKorusCloudJson(
    {
      cloudUrl: input.cloudUrl,
      path: `/v1/mobile/devices/${encodeURIComponent(input.deviceId)}`,
      method: "PUT",
      accessToken: input.accessToken,
      body: {
        platform: input.platform,
        bundleId: input.bundleId ?? null,
        pushToken: input.pushToken ?? null,
        preferences: input.preferences ?? {},
      },
    },
    fetchFn,
  );
}

export async function listKorusCloudMobileDevices(
  input: {
    readonly cloudUrl: string;
    readonly accessToken: string;
  },
  fetchFn: typeof globalThis.fetch = globalThis.fetch,
): Promise<{
  readonly devices: ReadonlyArray<KorusCloudMobileDeviceSummary>;
  readonly pushConfigured: { readonly ios: boolean; readonly android: boolean };
}> {
  return await requestKorusCloudJson(
    {
      cloudUrl: input.cloudUrl,
      path: "/v1/mobile/devices",
      method: "GET",
      accessToken: input.accessToken,
    },
    fetchFn,
  );
}

export type KorusDeviceApprovalStatus = "pending" | "approved" | "denied" | "expired";

export interface KorusDeviceApprovalSummary {
  readonly requestId: string;
  readonly deviceLabel: string;
  readonly verificationCode: string;
  readonly createdAt: string;
  readonly expiresAt: string;
}

export interface KorusDeviceApprovalRecord extends KorusDeviceApprovalSummary {
  readonly status: KorusDeviceApprovalStatus;
  readonly publicJwk: DeviceApprovalPublicJwk | null;
  readonly sealedCredential: string | null;
}

export async function createKorusDeviceApproval(
  input: {
    readonly cloudUrl: string;
    readonly accessToken: string;
    readonly environmentId: string;
    readonly deviceLabel: string;
    readonly verificationCode: string;
    readonly publicJwk: DeviceApprovalPublicJwk;
  },
  fetchFn: typeof globalThis.fetch = globalThis.fetch,
): Promise<KorusDeviceApprovalRecord> {
  const data = await requestKorusCloudJson<{ readonly request: KorusDeviceApprovalRecord }>(
    {
      cloudUrl: input.cloudUrl,
      path: `/v1/environments/${encodeURIComponent(input.environmentId)}/device-approvals`,
      method: "POST",
      accessToken: input.accessToken,
      body: {
        deviceLabel: input.deviceLabel,
        verificationCode: input.verificationCode,
        publicJwk: input.publicJwk,
      },
    },
    fetchFn,
  );
  return readDeviceApproval(data.request);
}

export async function listKorusDeviceApprovals(
  input: {
    readonly cloudUrl: string;
    readonly accessToken: string;
    readonly environmentId: string;
  },
  fetchFn: typeof globalThis.fetch = globalThis.fetch,
): Promise<ReadonlyArray<KorusDeviceApprovalSummary>> {
  const data = await requestKorusCloudJson<{
    readonly requests?: ReadonlyArray<KorusDeviceApprovalSummary>;
  }>(
    {
      cloudUrl: input.cloudUrl,
      path: `/v1/environments/${encodeURIComponent(input.environmentId)}/device-approvals`,
      method: "GET",
      accessToken: input.accessToken,
    },
    fetchFn,
  );
  return (data.requests ?? []).flatMap((request) => {
    if (
      typeof request.requestId !== "string" ||
      typeof request.deviceLabel !== "string" ||
      typeof request.verificationCode !== "string"
    ) {
      return [];
    }
    return [request];
  });
}

export async function getKorusDeviceApproval(
  input: {
    readonly cloudUrl: string;
    readonly accessToken: string;
    readonly environmentId: string;
    readonly requestId: string;
  },
  fetchFn: typeof globalThis.fetch = globalThis.fetch,
): Promise<KorusDeviceApprovalRecord> {
  const data = await requestKorusCloudJson<{ readonly request: KorusDeviceApprovalRecord }>(
    {
      cloudUrl: input.cloudUrl,
      path: `/v1/environments/${encodeURIComponent(input.environmentId)}/device-approvals/${encodeURIComponent(input.requestId)}`,
      method: "GET",
      accessToken: input.accessToken,
    },
    fetchFn,
  );
  return readDeviceApproval(data.request);
}

export async function decideKorusDeviceApproval(
  input: {
    readonly cloudUrl: string;
    readonly accessToken: string;
    readonly environmentId: string;
    readonly requestId: string;
    readonly decision: "approve" | "deny";
    readonly sealedCredential?: string;
  },
  fetchFn: typeof globalThis.fetch = globalThis.fetch,
): Promise<KorusDeviceApprovalRecord> {
  const data = await requestKorusCloudJson<{ readonly request: KorusDeviceApprovalRecord }>(
    {
      cloudUrl: input.cloudUrl,
      path: `/v1/environments/${encodeURIComponent(input.environmentId)}/device-approvals/${encodeURIComponent(input.requestId)}/decision`,
      method: "POST",
      accessToken: input.accessToken,
      body: {
        decision: input.decision,
        ...(input.sealedCredential ? { sealedCredential: input.sealedCredential } : {}),
      },
    },
    fetchFn,
  );
  return readDeviceApproval(data.request);
}

function readDeviceApproval(request: KorusDeviceApprovalRecord): KorusDeviceApprovalRecord {
  return {
    ...request,
    publicJwk: isDeviceApprovalPublicJwk(request.publicJwk) ? request.publicJwk : null,
    sealedCredential:
      typeof request.sealedCredential === "string" ? request.sealedCredential : null,
  };
}

export async function deleteKorusCloudMobileDevice(
  input: {
    readonly cloudUrl: string;
    readonly accessToken: string;
    readonly deviceId: string;
  },
  fetchFn: typeof globalThis.fetch = globalThis.fetch,
): Promise<void> {
  await requestKorusCloudJson(
    {
      cloudUrl: input.cloudUrl,
      path: `/v1/mobile/devices/${encodeURIComponent(input.deviceId)}`,
      method: "DELETE",
      accessToken: input.accessToken,
    },
    fetchFn,
  );
}
