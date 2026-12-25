import { GatewayError } from "@t3tools/contracts";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { HttpClient, HttpClientRequest } from "effect/http";

const DISCOVERY_URL = "https://auth.x.ai/.well-known/openid-configuration";
export const DEFAULT_XAI_TOKEN_ENDPOINT = "https://auth.x.ai/oauth2/token";
export const XAI_OAUTH_CLIENT_ID = "b1a00492-073a-47ea-816f-4c329264a828";
const SCOPE = "openid profile email offline_access grok-cli:access api:access";
const DEVICE_GRANT = "urn:ietf:params:oauth:grant-type:device_code";
const REFRESH_GRANT = "refresh_token";

const Discovery = Schema.Struct({
  device_authorization_endpoint: Schema.String,
  token_endpoint: Schema.String,
});
const DeviceResponse = Schema.Struct({
  device_code: Schema.String,
  user_code: Schema.String,
  verification_uri: Schema.String,
  verification_uri_complete: Schema.optional(Schema.String),
  expires_in: Schema.optional(Schema.Number),
  interval: Schema.optional(Schema.Number),
});
const TokenResponse = Schema.Struct({
  error: Schema.optional(Schema.String),
  error_description: Schema.optional(Schema.String),
  access_token: Schema.optional(Schema.String),
  refresh_token: Schema.optional(Schema.String),
  id_token: Schema.optional(Schema.String),
  token_type: Schema.optional(Schema.String),
  expires_in: Schema.optional(Schema.Number),
});
const BillingResponse = Schema.Struct({
  subscriptionTier: Schema.optional(Schema.String),
  subscription_tier: Schema.optional(Schema.String),
  config: Schema.optional(
    Schema.Struct({
      creditUsagePercent: Schema.optional(Schema.Number),
      currentPeriod: Schema.optional(
        Schema.Struct({
          type: Schema.optional(Schema.String),
          end: Schema.optional(Schema.String),
        }),
      ),
    }),
  ),
});

const decodeDiscovery = Schema.decodeUnknownSync(Discovery);
const decodeDevice = Schema.decodeUnknownSync(DeviceResponse);
const decodeToken = Schema.decodeUnknownSync(TokenResponse);
const decodeBilling = Schema.decodeUnknownSync(BillingResponse);

export interface XaiDeviceFlow {
  readonly deviceCode: string;
  readonly userCode: string;
  readonly verificationUrl: string;
  readonly tokenEndpoint: string;
  readonly intervalSeconds: number;
  readonly expiresInSeconds: number;
}

export interface XaiTokenSet {
  readonly accessToken: string;
  readonly refreshToken?: string;
  readonly idToken?: string;
  readonly tokenType: string;
  readonly expiresIn: number;
  readonly createdAt: string;
  readonly expired: string;
  readonly email?: string;
  readonly subject?: string;
  readonly firstName?: string;
  readonly lastName?: string;
  readonly profileImageAssetId?: string;
  readonly principalId?: string;
  readonly principalType?: string;
  readonly teamId?: string;
  readonly tokenEndpoint: string;
}

const failure = (detail: string, cause?: unknown) =>
  new GatewayError({ detail, ...(cause === undefined ? {} : { cause }) });

function validEndpoint(value: string): string | null {
  try {
    const url = new URL(value);
    const host = url.hostname.toLowerCase();
    return url.protocol === "https:" && (host === "x.ai" || host.endsWith(".x.ai"))
      ? url.toString()
      : null;
  } catch {
    return null;
  }
}

const executeJson = Effect.fn("XaiOAuth.executeJson")(function* (
  request: HttpClientRequest.HttpClientRequest,
  detail: string,
) {
  const http = yield* HttpClient.HttpClient;
  const response = yield* http
    .execute(request)
    .pipe(Effect.mapError((cause) => failure(detail, cause)));
  const body = yield* response.json.pipe(
    Effect.mapError((cause) => failure("xAI returned an invalid OAuth response.", cause)),
  );
  return { status: response.status, body };
});

const postForm = (url: string, form: URLSearchParams, detail: string) =>
  executeJson(
    HttpClientRequest.post(url).pipe(
      HttpClientRequest.setHeader("accept", "application/json"),
      HttpClientRequest.bodyText(form.toString(), "application/x-www-form-urlencoded"),
    ),
    detail,
  );

export const beginXaiDeviceFlow = Effect.fn("XaiOAuth.beginDeviceFlow")(function* () {
  const discoveryResponse = yield* executeJson(
    HttpClientRequest.get(DISCOVERY_URL).pipe(
      HttpClientRequest.setHeader("accept", "application/json"),
    ),
    "Could not reach xAI OAuth discovery. Check the network connection and try again.",
  );
  if (discoveryResponse.status !== 200) {
    return yield* failure(`xAI OAuth discovery failed (HTTP ${discoveryResponse.status}).`);
  }
  const discovery = yield* Effect.try({
    try: () => decodeDiscovery(discoveryResponse.body),
    catch: (cause) => failure("xAI OAuth discovery returned an invalid response.", cause),
  });
  const deviceEndpoint = validEndpoint(discovery.device_authorization_endpoint);
  const tokenEndpoint = validEndpoint(discovery.token_endpoint);
  if (!deviceEndpoint || !tokenEndpoint) {
    return yield* failure("xAI OAuth discovery returned an untrusted endpoint.");
  }
  const deviceResponse = yield* postForm(
    deviceEndpoint,
    new URLSearchParams({ client_id: XAI_OAUTH_CLIENT_ID, scope: SCOPE }),
    "Could not start Grok sign-in. Check the network connection and try again.",
  );
  if (deviceResponse.status !== 200) {
    return yield* failure(`Could not start Grok sign-in (HTTP ${deviceResponse.status}).`);
  }
  const device = yield* Effect.try({
    try: () => decodeDevice(deviceResponse.body),
    catch: (cause) => failure("xAI returned an invalid device authorization.", cause),
  });
  return {
    deviceCode: device.device_code,
    userCode: device.user_code,
    verificationUrl: device.verification_uri_complete ?? device.verification_uri,
    tokenEndpoint,
    intervalSeconds: Math.max(1, device.interval ?? 5),
    expiresInSeconds: Math.max(1, device.expires_in ?? 600),
  } satisfies XaiDeviceFlow;
});

function jwtClaims(token: string | undefined): Record<string, unknown> {
  if (!token) return {};
  try {
    const payload = token.split(".")[1];
    if (!payload) return {};
    const claims: unknown = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
    return claims && typeof claims === "object" ? (claims as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

export function xaiSubscriptionTierFromAccessToken(accessToken: string): string | undefined {
  const tier = jwtClaims(accessToken).tier;
  // Grok CLI presents paid numeric/token tiers as SuperGrok in /usage. Zero is not a paid plan.
  if (typeof tier === "number") return tier > 0 ? "SuperGrok" : undefined;
  if (typeof tier !== "string" || !tier.trim()) return undefined;
  if (/^(?:tier)?[123]$/i.test(tier.trim())) return "SuperGrok";
  return tier.trim();
}

function jwtIdentity(idToken: string | undefined, accessToken: string) {
  const idClaims = jwtClaims(idToken);
  const accessClaims = jwtClaims(accessToken);
  const stringClaim = (claims: Record<string, unknown>, ...names: string[]) => {
    for (const name of names) {
      const value = claims[name];
      if (typeof value === "string" && value) return value;
    }
    return undefined;
  };
  const subject = stringClaim(idClaims, "sub") ?? stringClaim(accessClaims, "sub");
  const email = stringClaim(idClaims, "email");
  const firstName = stringClaim(idClaims, "given_name", "first_name");
  const lastName = stringClaim(idClaims, "family_name", "last_name");
  const profileImageAssetId = stringClaim(idClaims, "profile_image_asset_id");
  const principalId = stringClaim(accessClaims, "principal_id") ?? subject;
  const principalType = stringClaim(accessClaims, "principal_type");
  const teamId = stringClaim(accessClaims, "team_id") ?? stringClaim(idClaims, "team_id");
  return {
    ...(email?.includes("@") ? { email } : {}),
    ...(subject ? { subject } : {}),
    ...(firstName ? { firstName } : {}),
    ...(lastName ? { lastName } : {}),
    ...(profileImageAssetId ? { profileImageAssetId } : {}),
    ...(principalId ? { principalId } : {}),
    ...(principalType ? { principalType } : {}),
    ...(teamId ? { teamId } : {}),
  };
}

export const completeXaiDeviceFlow = Effect.fn("XaiOAuth.completeDeviceFlow")(function* (
  flow: XaiDeviceFlow,
) {
  const poll = Effect.fn("XaiOAuth.pollDeviceToken")(function* (
    remainingMs: number,
    intervalMs: number,
  ): Effect.fn.Return<XaiTokenSet, GatewayError, HttpClient.HttpClient> {
    if (remainingMs <= 0) {
      return yield* failure("The Grok device code expired. Start sign-in again.");
    }
    const response = yield* postForm(
      flow.tokenEndpoint,
      new URLSearchParams({
        grant_type: DEVICE_GRANT,
        device_code: flow.deviceCode,
        client_id: XAI_OAUTH_CLIENT_ID,
      }),
      "Lost the connection to xAI while waiting for Grok authorization.",
    );
    const token = yield* Effect.try({
      try: () => decodeToken(response.body),
      catch: (cause) => failure("xAI returned an invalid token response.", cause),
    });
    if (token.error === "authorization_pending" || token.error === "slow_down") {
      const nextInterval = token.error === "slow_down" ? intervalMs + 5_000 : intervalMs;
      const wait = Math.min(nextInterval, remainingMs);
      yield* Effect.sleep(wait);
      return yield* poll(remainingMs - wait, nextInterval);
    }
    if (token.error === "expired_token") {
      return yield* failure("The Grok device code expired. Start sign-in again.");
    }
    if (token.error === "access_denied") {
      return yield* failure("Grok authorization was declined.");
    }
    if (token.error) {
      return yield* failure(`xAI OAuth failed: ${token.error}.`);
    }
    if (response.status !== 200) {
      return yield* failure(`xAI token request failed (HTTP ${response.status}).`);
    }
    if (!token.access_token?.trim()) {
      return yield* failure("xAI token response did not include an access token.");
    }
    const expiresIn = Math.max(1, token.expires_in ?? 3600);
    const now = yield* Clock.currentTimeMillis;
    return {
      accessToken: token.access_token,
      ...(token.refresh_token ? { refreshToken: token.refresh_token } : {}),
      ...(token.id_token ? { idToken: token.id_token } : {}),
      tokenType: token.token_type ?? "Bearer",
      expiresIn,
      createdAt: DateTime.formatIso(DateTime.makeUnsafe(now)),
      expired: DateTime.formatIso(DateTime.makeUnsafe(now + expiresIn * 1000)),
      ...jwtIdentity(token.id_token, token.access_token),
      tokenEndpoint: flow.tokenEndpoint,
    } satisfies XaiTokenSet;
  });
  return yield* poll(flow.expiresInSeconds * 1000, flow.intervalSeconds * 1000);
});

export const refreshXaiToken = Effect.fn("XaiOAuth.refreshToken")(function* (input: {
  readonly refreshToken: string;
  readonly tokenEndpoint?: string | undefined;
  readonly clientId?: string | undefined;
}) {
  const tokenEndpoint = input.tokenEndpoint
    ? validEndpoint(input.tokenEndpoint)
    : DEFAULT_XAI_TOKEN_ENDPOINT;
  if (!tokenEndpoint) {
    return yield* failure("xAI token endpoint is untrusted.");
  }
  const response = yield* postForm(
    tokenEndpoint,
    new URLSearchParams({
      grant_type: REFRESH_GRANT,
      refresh_token: input.refreshToken,
      client_id: input.clientId ?? XAI_OAUTH_CLIENT_ID,
    }),
    "Could not refresh the Grok session. Check the network connection and try again.",
  );
  const token = yield* Effect.try({
    try: () => decodeToken(response.body),
    catch: (cause) => failure("xAI returned an invalid token response.", cause),
  });
  if (token.error) {
    return yield* failure(`xAI token refresh failed: ${token.error}.`);
  }
  if (response.status !== 200) {
    return yield* failure(`xAI token refresh failed (HTTP ${response.status}).`);
  }
  if (!token.access_token?.trim()) {
    return yield* failure("xAI token refresh response did not include an access token.");
  }
  const expiresIn = Math.max(1, token.expires_in ?? 3600);
  const now = yield* Clock.currentTimeMillis;
  return {
    accessToken: token.access_token,
    refreshToken: token.refresh_token?.trim() || input.refreshToken,
    ...(token.id_token ? { idToken: token.id_token } : {}),
    tokenType: token.token_type ?? "Bearer",
    expiresIn,
    createdAt: DateTime.formatIso(DateTime.makeUnsafe(now)),
    expired: DateTime.formatIso(DateTime.makeUnsafe(now + expiresIn * 1000)),
    ...jwtIdentity(token.id_token, token.access_token),
    tokenEndpoint,
  } satisfies XaiTokenSet;
});

export function xaiCredentialDocument(id: string, token: XaiTokenSet, lastRefresh: string) {
  return {
    id,
    auth_index: id,
    provider: "xai",
    label: token.email ? `Grok (xAI) · ${token.email}` : "Grok (xAI)",
    ...(token.email ? { email: token.email } : {}),
    ...(token.subject ? { sub: token.subject } : {}),
    status: "healthy",
    access_token: token.accessToken,
    ...(token.refreshToken ? { refresh_token: token.refreshToken } : {}),
    ...(token.idToken ? { id_token: token.idToken } : {}),
    token_type: token.tokenType,
    expires_in: token.expiresIn,
    expired: token.expired,
    token_endpoint: token.tokenEndpoint,
    last_refresh: lastRefresh,
  };
}

export function grokCliCredentialDocument(token: XaiTokenSet) {
  return {
    [`https://auth.x.ai::${XAI_OAUTH_CLIENT_ID}`]: {
      auth_mode: "oidc",
      create_time: token.createdAt,
      user_id: token.principalId ?? token.subject ?? "",
      ...(token.email ? { email: token.email } : {}),
      first_name: token.firstName ?? "",
      last_name: token.lastName ?? "",
      profile_image_asset_id: token.profileImageAssetId ?? "",
      principal_type: token.principalType ?? "User",
      principal_id: token.principalId ?? token.subject ?? "",
      team_id: token.teamId ?? "",
      team_zero_data_retention: false,
      coding_data_retention_opt_out: true,
      coding_data_team: "personal",
      key: token.accessToken,
      access_token: token.accessToken,
      ...(token.refreshToken ? { refresh_token: token.refreshToken } : {}),
      ...(token.idToken ? { id_token: token.idToken } : {}),
      token_type: token.tokenType,
      expires_at: token.expired,
      oidc_issuer: "https://auth.x.ai",
      oidc_client_id: XAI_OAUTH_CLIENT_ID,
    },
  };
}

export type XaiBillingResult = typeof BillingResponse.Type & {
  readonly subscriptionTier?: string | undefined;
};

export type XaiSubscriptionStatus =
  | { readonly _tag: "ok"; readonly billing: XaiBillingResult }
  | { readonly _tag: "unauthorized" }
  | { readonly _tag: "unavailable" };

export const readXaiSubscriptionStatus = Effect.fn("XaiOAuth.readSubscriptionStatus")(function* (
  accessToken: string,
): Effect.fn.Return<XaiSubscriptionStatus, GatewayError, HttpClient.HttpClient> {
  const response = yield* executeJson(
    HttpClientRequest.get("https://cli-chat-proxy.grok.com/v1/billing?format=credits").pipe(
      HttpClientRequest.setHeader("authorization", `Bearer ${accessToken}`),
      HttpClientRequest.setHeader("x-xai-token-auth", "xai-grok-cli"),
      HttpClientRequest.setHeader("x-grok-client-version", "1.0.77"),
      HttpClientRequest.setHeader("user-agent", "grok-cli/1.0.77"),
    ),
    "Could not verify the Grok subscription. Check the network connection and try again.",
  );
  if (response.status === 401 || response.status === 403) {
    return { _tag: "unauthorized" as const };
  }
  if (response.status !== 200) {
    return { _tag: "unavailable" as const };
  }
  const billing = yield* Effect.try({
    try: () => {
      const decoded = decodeBilling(response.body);
      const subscriptionTier =
        decoded.subscriptionTier ??
        decoded.subscription_tier ??
        xaiSubscriptionTierFromAccessToken(accessToken);
      return {
        ...decoded,
        ...(subscriptionTier ? { subscriptionTier } : {}),
      } satisfies XaiBillingResult;
    },
    catch: (cause) => failure("xAI returned an invalid subscription response.", cause),
  });
  return { _tag: "ok" as const, billing };
});

export const readXaiSubscription = Effect.fn("XaiOAuth.readSubscription")(function* (
  accessToken: string,
) {
  const result = yield* readXaiSubscriptionStatus(accessToken);
  return result._tag === "ok" ? result.billing : null;
});
