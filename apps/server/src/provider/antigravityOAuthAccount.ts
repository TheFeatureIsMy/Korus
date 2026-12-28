import { writeFileStringAtomically } from "@t3tools/shared/atomicWrite";
import * as Clock from "effect/Clock";
import * as Config from "effect/Config";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import { HttpClient, HttpClientRequest } from "effect/http";

const TOKEN_URL = "https://oauth2.googleapis.com/token";
const USER_INFO_URL = "https://aicode.googleapis.com/v1alpha:fetchUserInfo";
const LOAD_CODE_ASSIST_URL = "https://cloudcode-pa.googleapis.com/v1internal:loadCodeAssist";
const WRAPPER = "go-keyring-base64:";

const AntigravityOAuthClientConfig = Config.all({
  clientId: Config.String("ANTIGRAVITY_OAUTH_CLIENT_ID").pipe(Config.option),
  clientSecret: Config.String("ANTIGRAVITY_OAUTH_CLIENT_SECRET").pipe(Config.option),
});

const RefreshResponse = Schema.Struct({
  access_token: Schema.String,
  refresh_token: Schema.optional(Schema.String),
  expires_in: Schema.optional(Schema.Number),
});
const decodeRefreshResponse = Schema.decodeUnknownSync(RefreshResponse);
const encodeMetadata = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));

interface StoredToken {
  readonly accessToken: string;
  readonly refreshToken?: string;
  readonly expiresAt: number;
}

export interface AntigravityRemoteAccount extends StoredToken {
  readonly email?: string;
  readonly plan?: string;
}

function decodeStoredToken(raw: string): { token: StoredToken; wrapped: boolean } | null {
  const wrapped = raw.trim().startsWith(WRAPPER);
  try {
    const text = wrapped
      ? Buffer.from(raw.trim().slice(WRAPPER.length), "base64").toString("utf8")
      : raw;
    const parsed = JSON.parse(text) as {
      token?: { access_token?: unknown; refresh_token?: unknown; expiry?: unknown };
    };
    const accessToken = parsed.token?.access_token;
    if (typeof accessToken !== "string" || !accessToken) return null;
    const parsedExpiry = Date.parse(String(parsed.token?.expiry ?? ""));
    return {
      wrapped,
      token: {
        accessToken,
        ...(typeof parsed.token?.refresh_token === "string" && parsed.token.refresh_token
          ? { refreshToken: parsed.token.refresh_token }
          : {}),
        expiresAt: Number.isFinite(parsedExpiry) ? parsedExpiry : Number.POSITIVE_INFINITY,
      },
    };
  } catch {
    return null;
  }
}

function updatedTokenDocument(
  raw: string,
  wrapped: boolean,
  response: {
    readonly access_token: string;
    readonly refresh_token?: string | undefined;
    readonly expires_in?: number | undefined;
  },
  expiresAt: number,
) {
  const text = wrapped
    ? Buffer.from(raw.trim().slice(WRAPPER.length), "base64").toString("utf8")
    : raw;
  const parsed = JSON.parse(text) as { token?: Record<string, unknown> };
  const expiresIn = response.expires_in ?? 3600;
  const next = {
    ...parsed,
    token: {
      ...parsed.token,
      access_token: response.access_token,
      ...(response.refresh_token ? { refresh_token: response.refresh_token } : {}),
      expires_in: expiresIn,
      expiry: DateTime.formatIso(DateTime.makeUnsafe(expiresAt)),
    },
  };
  const serialized = JSON.stringify(next, null, 2);
  return wrapped ? `${WRAPPER}${Buffer.from(serialized).toString("base64")}` : serialized;
}

export const readAntigravityAccessToken = Effect.fn("Antigravity.readAccessToken")(function* (
  profileDirectory: string,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const http = yield* HttpClient.HttpClient;
  const tokenPath = path.join(profileDirectory, "antigravity-acp", "antigravity-oauth-token");
  const raw = yield* fs.readFileString(tokenPath).pipe(Effect.orElseSucceed(() => ""));
  if (!raw) return null;
  const stored = decodeStoredToken(raw);
  if (!stored) return null;
  const now = yield* Clock.currentTimeMillis;
  if (stored.token.expiresAt > now + 60_000) return stored.token;
  if (!stored.token.refreshToken) return null;

  const oauthClient = yield* AntigravityOAuthClientConfig.pipe(
    Effect.orElseSucceed(() => ({
      clientId: Option.none<string>(),
      clientSecret: Option.none<string>(),
    })),
  );
  const clientId = Option.getOrUndefined(oauthClient.clientId)?.trim();
  const clientSecret = Option.getOrUndefined(oauthClient.clientSecret)?.trim();
  if (!clientId || !clientSecret) return null;

  const response = yield* http
    .execute(
      HttpClientRequest.post(TOKEN_URL).pipe(
        HttpClientRequest.setHeader("accept", "application/json"),
        HttpClientRequest.bodyText(
          new URLSearchParams({
            client_id: clientId,
            client_secret: clientSecret,
            refresh_token: stored.token.refreshToken,
            grant_type: "refresh_token",
          }).toString(),
          "application/x-www-form-urlencoded",
        ),
      ),
    )
    .pipe(Effect.orElseSucceed(() => null));
  if (!response || response.status !== 200) return null;
  const body = yield* response.json.pipe(Effect.orElseSucceed(() => null));
  if (!body) return null;
  const refreshed = yield* Effect.try({
    try: () => decodeRefreshResponse(body),
    catch: () => null,
  }).pipe(Effect.orElseSucceed(() => null));
  if (!refreshed) return null;
  const expiresAt = (yield* Clock.currentTimeMillis) + (refreshed.expires_in ?? 3600) * 1000;
  const document = yield* Effect.try({
    try: () => updatedTokenDocument(raw, stored.wrapped, refreshed, expiresAt),
    catch: () => null,
  }).pipe(Effect.orElseSucceed(() => null));
  if (document) {
    yield* writeFileStringAtomically({ filePath: tokenPath, contents: document }).pipe(
      Effect.provideService(FileSystem.FileSystem, fs),
      Effect.provideService(Path.Path, path),
      Effect.ignore,
    );
  }
  return {
    accessToken: refreshed.access_token,
    refreshToken: refreshed.refresh_token ?? stored.token.refreshToken,
    expiresAt,
  } satisfies StoredToken;
});

export const readAntigravityRemoteAccount = Effect.fn("Antigravity.readRemoteAccount")(function* (
  profileDirectory: string,
) {
  const http = yield* HttpClient.HttpClient;
  const token = yield* readAntigravityAccessToken(profileDirectory);
  if (!token) return null;
  const response = yield* http
    .execute(
      HttpClientRequest.get(USER_INFO_URL).pipe(HttpClientRequest.bearerToken(token.accessToken)),
    )
    .pipe(Effect.orElseSucceed(() => null));
  const body =
    response?.status === 200
      ? ((yield* response.json.pipe(Effect.orElseSucceed(() => null))) as unknown)
      : null;
  const userStatus = (
    body as {
      userStatus?: { email?: unknown; userTier?: { name?: unknown } };
      email?: unknown;
      userTier?: { name?: unknown };
    } | null
  )?.userStatus;
  const email = userStatus?.email ?? (body as { email?: unknown } | null)?.email;
  const tier = userStatus?.userTier ?? (body as { userTier?: { name?: unknown } } | null)?.userTier;
  const directPlan = typeof tier?.name === "string" && tier.name.trim() ? tier.name.trim() : null;
  if (directPlan) {
    return {
      ...token,
      ...(typeof email === "string" && email.includes("@") ? { email: email.toLowerCase() } : {}),
      plan: directPlan,
    } satisfies AntigravityRemoteAccount;
  }

  const metadata = { ideType: "ANTIGRAVITY", pluginType: "GEMINI" };
  const loadResponse = yield* http
    .execute(
      HttpClientRequest.post(LOAD_CODE_ASSIST_URL).pipe(
        HttpClientRequest.bearerToken(token.accessToken),
        HttpClientRequest.setHeader("content-type", "application/json"),
        HttpClientRequest.setHeader("user-agent", "antigravity/2.37.0 darwin/arm64"),
        HttpClientRequest.setHeader(
          "x-goog-api-client",
          "google-cloud-sdk vscode_cloudshelleditor/0.1",
        ),
        HttpClientRequest.setHeader("client-metadata", encodeMetadata(metadata)),
        HttpClientRequest.bodyJsonUnsafe({ metadata }),
      ),
    )
    .pipe(Effect.orElseSucceed(() => null));
  if (!loadResponse || loadResponse.status !== 200) {
    return {
      ...token,
      ...(typeof email === "string" && email.includes("@") ? { email: email.toLowerCase() } : {}),
    } satisfies AntigravityRemoteAccount;
  }
  const loadBody = (yield* loadResponse.json.pipe(Effect.orElseSucceed(() => null))) as {
    paidTier?: { name?: unknown };
  } | null;
  const plan = loadBody?.paidTier?.name;
  return {
    ...token,
    ...(typeof email === "string" && email.includes("@") ? { email: email.toLowerCase() } : {}),
    ...(typeof plan === "string" && plan.trim() ? { plan: plan.trim() } : {}),
  } satisfies AntigravityRemoteAccount;
});
