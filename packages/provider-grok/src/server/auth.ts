import {
  ProviderSetupError,
  type ProviderAuthMethod,
  type ProviderInstanceId,
} from "@t3tools/contracts";
import * as ProviderAuthFlow from "@t3tools/provider-core/server/providerAuthFlow";
import { writeFileStringAtomically } from "@t3tools/shared/atomicWrite";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import { HttpClient } from "effect/http";

import {
  beginXaiDeviceFlow,
  completeXaiDeviceFlow,
  DEFAULT_XAI_TOKEN_ENDPOINT,
  grokCliCredentialDocument,
  readXaiSubscription,
  refreshXaiToken,
} from "./xaiOAuth.ts";

const METHODS: ReadonlyArray<ProviderAuthMethod> = [
  {
    id: "grok-xai",
    name: "Grok account",
    description: "Sign in with xAI using a device code.",
    type: "agent",
  },
];
const isSetupError = Schema.is(ProviderSetupError);
const encodeCredential = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));
const decodeCredential = Schema.decodeUnknownSync(Schema.fromJsonString(Schema.Unknown));

export const makeGrokAuth = Effect.fn("GrokAuth.make")(function* (options: {
  readonly instanceId: ProviderInstanceId;
  readonly homeDirectory: string;
  readonly onChanged: Effect.Effect<void>;
}) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const http = yield* HttpClient.HttpClient;
  const credentialPath = path.join(options.homeDirectory, ".grok", "auth.json");

  const authenticate = Effect.fn("GrokAuth.authenticate")(
    function* (_methodId: string, context: ProviderAuthFlow.ProviderAuthFlowContext) {
      const flow = yield* beginXaiDeviceFlow();
      yield* context.setInteraction({
        type: "deviceCode",
        id: context.flowId,
        url: flow.verificationUrl,
        userCode: flow.userCode,
      });
      const token = yield* completeXaiDeviceFlow(flow);
      const subscription = yield* readXaiSubscription(token.accessToken);
      if (!subscription) {
        return yield* new ProviderSetupError({
          instanceId: options.instanceId,
          operation: "start",
          detail:
            "Could not verify the Grok subscription. Check the network connection and try again.",
        });
      }
      if (subscription.subscriptionTier && /free|starter/i.test(subscription.subscriptionTier)) {
        return yield* new ProviderSetupError({
          instanceId: options.instanceId,
          operation: "start",
          detail:
            "Grok Build needs a paid plan to run in Korus. Upgrade this account or sign in with a different one.",
        });
      }
      yield* fs.makeDirectory(path.dirname(credentialPath), { recursive: true, mode: 0o700 });
      yield* writeFileStringAtomically({
        filePath: credentialPath,
        contents: `${encodeCredential(grokCliCredentialDocument(token))}\n`,
      }).pipe(
        Effect.provideService(FileSystem.FileSystem, fs),
        Effect.provideService(Path.Path, path),
        Effect.mapError(
          (cause) =>
            new ProviderSetupError({
              instanceId: options.instanceId,
              operation: "start",
              detail: "Could not save the Grok credential.",
              cause,
            }),
        ),
      );
      yield* context.verifying;
      yield* options.onChanged;
    },
    (effect) =>
      effect.pipe(
        Effect.provideService(HttpClient.HttpClient, http),
        Effect.mapError((cause) =>
          isSetupError(cause)
            ? cause
            : new ProviderSetupError({
                instanceId: options.instanceId,
                operation: "start",
                detail: cause instanceof Error ? cause.message : "Grok sign-in failed.",
                cause,
              }),
        ),
      ),
  );

  return yield* ProviderAuthFlow.make({
    instanceId: options.instanceId,
    credentialBinding: { owner: "provider", key: `grok:${options.instanceId}` },
    methods: Effect.succeed(METHODS),
    defaultMethodId: "grok-xai",
    authenticate,
    logout: fs.remove(credentialPath, { force: true }).pipe(
      Effect.andThen(options.onChanged),
      Effect.as("Signed out of Grok."),
      Effect.mapError(
        (cause) =>
          new ProviderSetupError({
            instanceId: options.instanceId,
            operation: "logout",
            detail: "Could not sign out of Grok.",
            cause,
          }),
      ),
    ),
  });
});

export interface GrokStoredCredential {
  readonly fileKey: string | null;
  readonly accessToken: string;
  readonly refreshToken: string | null;
  readonly expiresAtMs: number | null;
  readonly tokenEndpoint: string | null;
  readonly clientId: string | null;
  readonly email: string | null;
  readonly document: Record<string, unknown>;
}

function parseJwtExpiryMs(token: string): number | null {
  try {
    const payload = token.split(".")[1];
    if (!payload) return null;
    const claims = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as Record<
      string,
      unknown
    >;
    return typeof claims.exp === "number" && Number.isFinite(claims.exp) ? claims.exp * 1000 : null;
  } catch {
    return null;
  }
}

function extractCredential(
  document: Record<string, unknown>,
  fileKey: string | null,
  record: Record<string, unknown>,
): GrokStoredCredential | null {
  const accessToken =
    typeof record.key === "string" && record.key.trim()
      ? record.key
      : typeof record.access_token === "string" && record.access_token.trim()
        ? record.access_token
        : null;
  if (!accessToken) return null;
  const refreshToken =
    typeof record.refresh_token === "string" && record.refresh_token.trim()
      ? record.refresh_token
      : null;
  const rawExpiresAt = typeof record.expires_at === "string" ? Date.parse(record.expires_at) : NaN;
  const expiresAtMs = Number.isFinite(rawExpiresAt) ? rawExpiresAt : parseJwtExpiryMs(accessToken);
  const issuer =
    typeof record.oidc_issuer === "string" && record.oidc_issuer.trim()
      ? record.oidc_issuer.replace(/\/+$/, "")
      : null;
  const tokenEndpoint =
    typeof record.token_endpoint === "string" && record.token_endpoint.trim()
      ? record.token_endpoint
      : issuer
        ? `${issuer}/oauth2/token`
        : DEFAULT_XAI_TOKEN_ENDPOINT;
  const clientId =
    typeof record.oidc_client_id === "string" && record.oidc_client_id.trim()
      ? record.oidc_client_id
      : null;
  const email =
    typeof record.email === "string" && record.email.includes("@") ? record.email : null;
  return {
    fileKey,
    accessToken,
    refreshToken,
    expiresAtMs,
    tokenEndpoint,
    clientId,
    email,
    document,
  };
}

export const readGrokStoredCredential = Effect.fn("GrokAuth.readStoredCredential")(function* (
  homeDirectory: string,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const raw = yield* fs
    .readFileString(path.join(homeDirectory, ".grok", "auth.json"))
    .pipe(Effect.orElseSucceed(() => ""));
  if (!raw) return null;
  return yield* Effect.try({
    try: () => {
      const parsed = decodeCredential(raw);
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
      const document = parsed as Record<string, unknown>;
      const flat = extractCredential(document, null, document);
      if (flat) return flat;
      for (const [key, entry] of Object.entries(document)) {
        if (entry && typeof entry === "object" && !Array.isArray(entry)) {
          const nested = extractCredential(document, key, entry as Record<string, unknown>);
          if (nested) return nested;
        }
      }
      return null;
    },
    catch: () => null,
  }).pipe(Effect.orElseSucceed(() => null));
});

export const refreshAndPersistGrokCredential = Effect.fn("GrokAuth.refreshAndPersistCredential")(
  function* (homeDirectory: string, credential: GrokStoredCredential) {
    if (!credential.refreshToken) return null;
    const token = yield* refreshXaiToken({
      refreshToken: credential.refreshToken,
      ...(credential.tokenEndpoint ? { tokenEndpoint: credential.tokenEndpoint } : {}),
      ...(credential.clientId ? { clientId: credential.clientId } : {}),
    });
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const credentialPath = path.join(homeDirectory, ".grok", "auth.json");
    const targetRecord =
      credential.fileKey !== null
        ? ((credential.document[credential.fileKey] as Record<string, unknown> | undefined) ?? {})
        : credential.document;
    const updatedRecord: Record<string, unknown> = {
      ...targetRecord,
      create_time: token.createdAt,
      expires_at: token.expired,
      access_token: token.accessToken,
      key: token.accessToken,
      ...(token.refreshToken ? { refresh_token: token.refreshToken } : {}),
      ...(token.idToken ? { id_token: token.idToken } : {}),
      token_type: token.tokenType,
    };
    const nextDocument =
      credential.fileKey !== null
        ? { ...credential.document, [credential.fileKey]: updatedRecord }
        : updatedRecord;
    yield* fs.makeDirectory(path.dirname(credentialPath), { recursive: true, mode: 0o700 });
    yield* writeFileStringAtomically({
      filePath: credentialPath,
      contents: `${encodeCredential(nextDocument)}\n`,
    }).pipe(
      Effect.provideService(FileSystem.FileSystem, fs),
      Effect.provideService(Path.Path, path),
    );
    return token;
  },
);

export const readGrokStoredAccessToken = Effect.fn("GrokAuth.readStoredAccessToken")(function* (
  homeDirectory: string,
) {
  return (yield* readGrokStoredCredential(homeDirectory))?.accessToken ?? null;
});
