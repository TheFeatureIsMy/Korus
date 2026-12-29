// @effect-diagnostics nodeBuiltinImport:off globalDate:off globalFetch:off globalTimers:off -- Standalone zero-dependency Node 24 service.
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeHttp2 from "node:http2";

import type { KorusMobileDeviceRow } from "./store.ts";

export interface KorusPushPayload {
  readonly environmentId: string;
  readonly environmentLabel: string;
  readonly encryptedPayload?: string;
  readonly title?: string;
  readonly body?: string;
  readonly pushType?: "alert" | "liveactivity";
  readonly liveActivityContentState?: Record<string, unknown>;
  /** Desktop environment id the phone paired as. Distinct from `environmentId`, the cloud registry id. */
  readonly localEnvironmentId?: string;
  readonly threadId?: string;
  readonly deepLink?: string;
}

export interface KorusPhoneActivityLink {
  readonly environmentId: string;
  readonly threadId: string;
  readonly deepLink: string;
  /** JSON `{ environmentId, threadId, deepLink }` for clients that read a `body` string. */
  readonly body: string;
}

const THREAD_DEEP_LINK = /^\/threads\/[^/?#]+\/[^/?#]+$/;

/**
 * Phone taps open the desktop environment, not the cloud registry id.
 * Returns null when the post has no thread to open.
 */
export function korusPhoneActivityLink(payload: KorusPushPayload): KorusPhoneActivityLink | null {
  const environmentId = payload.localEnvironmentId?.trim() ?? "";
  const threadId = payload.threadId?.trim() ?? "";
  if (!environmentId || !threadId) return null;
  const requested = payload.deepLink?.trim() ?? "";
  const deepLink =
    requested && THREAD_DEEP_LINK.test(requested)
      ? requested
      : `/threads/${encodeURIComponent(environmentId)}/${encodeURIComponent(threadId)}`;
  return {
    environmentId,
    threadId,
    deepLink,
    body: JSON.stringify({ environmentId, threadId, deepLink }),
  };
}

/** Custom APNs keys. `korus.environmentId` stays the cloud registry id. */
export function korusApnsCustomData(payload: KorusPushPayload): Record<string, unknown> {
  const link = korusPhoneActivityLink(payload);
  return {
    korus: {
      environmentId: payload.environmentId,
      ...(payload.encryptedPayload ? { encryptedPayload: payload.encryptedPayload } : {}),
    },
    ...(link
      ? {
          body: {
            environmentId: link.environmentId,
            threadId: link.threadId,
            deepLink: link.deepLink,
          },
          environmentId: link.environmentId,
          threadId: link.threadId,
          deepLink: link.deepLink,
        }
      : {}),
  };
}

/** FCM data values are strings. `environmentId` is the desktop id when a thread link exists. */
export function korusFcmData(payload: KorusPushPayload): Record<string, string> {
  const link = korusPhoneActivityLink(payload);
  return {
    environmentId: link?.environmentId ?? payload.environmentId,
    environmentLabel: payload.environmentLabel,
    ...(payload.encryptedPayload ? { encryptedPayload: payload.encryptedPayload } : {}),
    ...(link
      ? {
          threadId: link.threadId,
          deepLink: link.deepLink,
          body: link.body,
        }
      : {}),
  };
}

export interface PushDeliveryOutcome {
  readonly delivered: boolean;
  readonly skipped?: boolean;
  readonly invalidToken?: boolean;
  readonly status?: number;
  readonly error?: string;
}

export interface KorusPushDispatcher {
  readonly isConfiguredFor: (platform: "ios" | "android") => boolean;
  readonly send: (
    device: KorusMobileDeviceRow,
    payload: KorusPushPayload,
  ) => Promise<PushDeliveryOutcome>;
}

export interface ApnsPushConfig {
  readonly teamId: string;
  readonly keyId: string;
  readonly privateKeyPem: string;
  readonly bundleId: string;
  readonly sandbox?: boolean;
}

export interface FcmServiceAccountConfig {
  readonly projectId: string;
  readonly clientEmail: string;
  readonly privateKeyPem: string;
  readonly tokenUri?: string;
}

export interface KorusPushConfig {
  readonly apns?: ApnsPushConfig;
  readonly fcm?: FcmServiceAccountConfig;
}

function base64UrlEncode(input: Buffer | string): string {
  const buf = typeof input === "string" ? Buffer.from(input, "utf8") : input;
  return buf.toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function readPemFromEnv(rawValue: string | undefined, filePath: string | undefined): string | null {
  if (rawValue?.trim()) {
    return rawValue.trim().replace(/\\n/g, "\n");
  }
  if (filePath?.trim()) {
    try {
      return NodeFS.readFileSync(filePath.trim(), "utf8").trim();
    } catch {
      return null;
    }
  }
  return null;
}

export function readPushConfigFromEnv(env: NodeJS.ProcessEnv = process.env): KorusPushConfig {
  let apns: ApnsPushConfig | undefined;
  const apnsTeamId = env.APNS_TEAM_ID?.trim();
  const apnsKeyId = env.APNS_KEY_ID?.trim();
  const apnsBundleId = env.APNS_BUNDLE_ID?.trim();
  const apnsPem = readPemFromEnv(env.APNS_PRIVATE_KEY, env.APNS_PRIVATE_KEY_PATH);
  if (apnsTeamId && apnsKeyId && apnsBundleId && apnsPem) {
    apns = {
      teamId: apnsTeamId,
      keyId: apnsKeyId,
      privateKeyPem: apnsPem,
      bundleId: apnsBundleId,
      sandbox: env.APNS_SANDBOX === "1" || env.APNS_SANDBOX === "true",
    };
  }

  let fcm: FcmServiceAccountConfig | undefined;
  const fcmJsonRaw = readPemFromEnv(env.FCM_SERVICE_ACCOUNT_JSON, env.FCM_SERVICE_ACCOUNT_PATH);
  if (fcmJsonRaw) {
    try {
      const parsed = JSON.parse(fcmJsonRaw) as {
        readonly project_id?: string;
        readonly client_email?: string;
        readonly private_key?: string;
        readonly token_uri?: string;
      };
      const projectId = env.FCM_PROJECT_ID?.trim() || parsed.project_id?.trim();
      if (projectId && parsed.client_email?.trim() && parsed.private_key?.trim()) {
        fcm = {
          projectId,
          clientEmail: parsed.client_email.trim(),
          privateKeyPem: parsed.private_key.replace(/\\n/g, "\n"),
          ...(parsed.token_uri?.trim() ? { tokenUri: parsed.token_uri.trim() } : {}),
        };
      }
    } catch {
      // Ignore malformed optional FCM JSON; FCM remains unconfigured.
    }
  }

  return {
    ...(apns ? { apns } : {}),
    ...(fcm ? { fcm } : {}),
  };
}

export function createKorusPushDispatcher(config: KorusPushConfig): KorusPushDispatcher {
  const apnsKey = config.apns ? NodeCrypto.createPrivateKey(config.apns.privateKeyPem) : null;
  let cachedApnsJwt: { readonly token: string; readonly expiresAtMs: number } | null = null;

  const fcmKey = config.fcm ? NodeCrypto.createPrivateKey(config.fcm.privateKeyPem) : null;
  let cachedFcmAccess: { readonly token: string; readonly expiresAtMs: number } | null = null;

  const getApnsJwt = (): string => {
    const now = Date.now();
    if (cachedApnsJwt && cachedApnsJwt.expiresAtMs > now) {
      return cachedApnsJwt.token;
    }
    const apns = config.apns!;
    const header = base64UrlEncode(JSON.stringify({ alg: "ES256", kid: apns.keyId }));
    const claims = base64UrlEncode(
      JSON.stringify({ iss: apns.teamId, iat: Math.floor(now / 1000) }),
    );
    const signingInput = `${header}.${claims}`;
    const signature = NodeCrypto.sign("sha256", Buffer.from(signingInput, "utf8"), {
      key: apnsKey!,
      dsaEncoding: "ieee-p1363",
    });
    const token = `${signingInput}.${base64UrlEncode(signature)}`;
    // Apple rejects tokens older than 60m; refresh every 45m.
    cachedApnsJwt = { token, expiresAtMs: now + 45 * 60 * 1000 };
    return token;
  };

  const getFcmAccessToken = async (): Promise<string> => {
    const now = Date.now();
    if (cachedFcmAccess && cachedFcmAccess.expiresAtMs > now) {
      return cachedFcmAccess.token;
    }
    const fcm = config.fcm!;
    const tokenUri = fcm.tokenUri ?? "https://oauth2.googleapis.com/token";
    const iat = Math.floor(now / 1000);
    const header = base64UrlEncode(JSON.stringify({ alg: "RS256", typ: "JWT" }));
    const claims = base64UrlEncode(
      JSON.stringify({
        iss: fcm.clientEmail,
        scope: "https://www.googleapis.com/auth/firebase.messaging",
        aud: tokenUri,
        iat,
        exp: iat + 3600,
      }),
    );
    const signingInput = `${header}.${claims}`;
    const signature = NodeCrypto.sign("RSA-SHA256", Buffer.from(signingInput, "utf8"), fcmKey!);
    const assertion = `${signingInput}.${base64UrlEncode(signature)}`;

    const res = await fetch(tokenUri, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
        assertion,
      }),
    });
    if (!res.ok) {
      throw new Error(`FCM OAuth token exchange failed (HTTP ${res.status}).`);
    }
    const json = (await res.json()) as {
      readonly access_token?: string;
      readonly expires_in?: number;
    };
    if (!json.access_token) {
      throw new Error("FCM OAuth response missing access_token.");
    }
    const ttlSeconds = Math.max(60, (json.expires_in ?? 3600) - 120);
    cachedFcmAccess = { token: json.access_token, expiresAtMs: now + ttlSeconds * 1000 };
    return json.access_token;
  };

  const sendApns = async (
    device: KorusMobileDeviceRow,
    payload: KorusPushPayload,
  ): Promise<PushDeliveryOutcome> => {
    const apns = config.apns;
    if (!apns || !apnsKey) {
      return { delivered: false, skipped: true };
    }
    const deviceToken = device.pushToken?.trim();
    if (!deviceToken) {
      return { delivered: false, skipped: true };
    }
    const bundleId = device.bundleId?.trim() || apns.bundleId;
    const isLiveActivity = payload.pushType === "liveactivity";
    const apnsBody = isLiveActivity
      ? {
          aps: {
            timestamp: Math.floor(Date.now() / 1000),
            event: "update",
            "content-state": payload.liveActivityContentState ?? {},
          },
          ...korusApnsCustomData(payload),
        }
      : {
          aps: {
            alert: {
              title: payload.title ?? payload.environmentLabel,
              body: payload.body ?? "Agent activity updated.",
            },
            sound: "default",
            "mutable-content": 1,
          },
          ...korusApnsCustomData(payload),
        };

    const bodyBuffer = Buffer.from(JSON.stringify(apnsBody), "utf8");
    const authority = apns.sandbox
      ? "https://api.sandbox.push.apple.com"
      : "https://api.push.apple.com";

    return await new Promise<PushDeliveryOutcome>((resolve) => {
      const client = NodeHttp2.connect(authority);
      let settled = false;
      const finish = (outcome: PushDeliveryOutcome) => {
        if (settled) return;
        settled = true;
        client.close();
        resolve(outcome);
      };

      const timer = setTimeout(() => {
        finish({ delivered: false, error: "APNs request timed out." });
      }, 10_000);
      timer.unref();

      client.on("error", (err) => {
        clearTimeout(timer);
        finish({ delivered: false, error: err.message });
      });

      const req = client.request({
        ":method": "POST",
        ":path": `/3/device/${encodeURIComponent(deviceToken)}`,
        authorization: `bearer ${getApnsJwt()}`,
        "apns-topic": isLiveActivity ? `${bundleId}.push-type.liveactivity` : bundleId,
        "apns-push-type": isLiveActivity ? "liveactivity" : "alert",
        "apns-priority": "10",
        "content-type": "application/json",
        "content-length": bodyBuffer.length,
      });

      let status = 0;
      const chunks: Buffer[] = [];
      req.on("response", (headers) => {
        status = Number(headers[":status"] ?? 0);
      });
      req.on("data", (chunk: Buffer) => chunks.push(chunk));
      req.on("end", () => {
        clearTimeout(timer);
        if (status >= 200 && status < 300) {
          finish({ delivered: true, status });
          return;
        }
        const text = Buffer.concat(chunks).toString("utf8");
        let reason = text;
        try {
          const parsed = JSON.parse(text) as { readonly reason?: string };
          if (parsed.reason) reason = parsed.reason;
        } catch {}
        const invalidToken =
          status === 410 ||
          reason === "Unregistered" ||
          reason === "BadDeviceToken" ||
          reason === "DeviceTokenNotForTopic";
        finish({
          delivered: false,
          invalidToken,
          status,
          error: reason || `APNs HTTP ${status}`,
        });
      });
      req.on("error", (err) => {
        clearTimeout(timer);
        finish({ delivered: false, error: err.message });
      });
      req.end(bodyBuffer);
    });
  };

  const sendFcm = async (
    device: KorusMobileDeviceRow,
    payload: KorusPushPayload,
  ): Promise<PushDeliveryOutcome> => {
    const fcm = config.fcm;
    if (!fcm || !fcmKey) {
      return { delivered: false, skipped: true };
    }
    const deviceToken = device.pushToken?.trim();
    if (!deviceToken) {
      return { delivered: false, skipped: true };
    }
    try {
      const accessToken = await getFcmAccessToken();
      const data = korusFcmData(payload);
      const res = await fetch(
        `https://fcm.googleapis.com/v1/projects/${encodeURIComponent(fcm.projectId)}/messages:send`,
        {
          method: "POST",
          headers: {
            authorization: `Bearer ${accessToken}`,
            "content-type": "application/json",
          },
          body: JSON.stringify({
            message: {
              token: deviceToken,
              data,
              ...(payload.title || payload.body
                ? {
                    notification: {
                      title: payload.title ?? payload.environmentLabel,
                      body: payload.body ?? "Agent activity updated.",
                    },
                  }
                : {}),
              android: { priority: "HIGH" },
            },
          }),
        },
      );
      if (res.ok) {
        return { delivered: true, status: res.status };
      }
      const text = await res.text().catch(() => "");
      const invalidToken =
        res.status === 404 || text.includes("UNREGISTERED") || text.includes("NOT_FOUND");
      return {
        delivered: false,
        invalidToken,
        status: res.status,
        error: text.slice(0, 240) || `FCM HTTP ${res.status}`,
      };
    } catch (error) {
      return {
        delivered: false,
        error: error instanceof Error ? error.message : String(error),
      };
    }
  };

  return {
    isConfiguredFor: (platform) => (platform === "ios" ? Boolean(apnsKey) : Boolean(fcmKey)),
    send: (device, payload) =>
      device.platform === "ios" ? sendApns(device, payload) : sendFcm(device, payload),
  };
}
