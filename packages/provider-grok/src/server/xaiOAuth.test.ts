import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import { HttpClient, HttpClientResponse } from "effect/http";

import {
  beginXaiDeviceFlow,
  completeXaiDeviceFlow,
  grokCliCredentialDocument,
  readXaiSubscription,
  readXaiSubscriptionStatus,
  refreshXaiToken,
  xaiCredentialDocument,
  xaiSubscriptionTierFromAccessToken,
  XAI_OAUTH_CLIENT_ID,
} from "./xaiOAuth.ts";

function requestBody(request: Parameters<Parameters<typeof HttpClient.make>[0]>[0]): string {
  return request.body._tag === "Uint8Array" ? new TextDecoder().decode(request.body.body) : "";
}

const discovery = {
  device_authorization_endpoint: "https://auth.x.ai/oauth2/device",
  token_endpoint: "https://auth.x.ai/oauth2/token",
};
const device = {
  device_code: "device-secret",
  user_code: "ABCD-EFGH",
  verification_uri: "https://x.ai/device",
  verification_uri_complete: "https://x.ai/device?code=ABCD-EFGH",
  expires_in: 600,
  interval: 5,
};
const idToken = `header.${Buffer.from(
  JSON.stringify({
    email: "user@example.com",
    sub: "subject-1",
    given_name: "Test",
    family_name: "User",
    profile_image_asset_id: "users/subject-1/profile.webp",
  }),
).toString("base64url")}.signature`;
const accessToken = `header.${Buffer.from(
  JSON.stringify({
    sub: "subject-1",
    principal_id: "principal-1",
    principal_type: "User",
    team_id: "team-1",
    tier: 1,
  }),
).toString("base64url")}.signature`;

it.effect("runs the xAI device flow and creates a CLIProxy-compatible credential", () =>
  Effect.gen(function* () {
    const requests: string[] = [];
    const responses = [
      { status: 200, body: discovery },
      { status: 200, body: device },
      {
        status: 200,
        body: {
          access_token: accessToken,
          refresh_token: "refresh-secret",
          id_token: idToken,
          token_type: "Bearer",
          expires_in: 3600,
        },
      },
    ];
    const http = HttpClient.make((request) =>
      Effect.sync(() => {
        requests.push(requestBody(request));
        const next = responses.shift();
        if (!next) throw new Error("Unexpected OAuth request");
        return HttpClientResponse.fromWeb(
          request,
          Response.json(next.body, { status: next.status }),
        );
      }),
    );
    const run = <A, E>(effect: Effect.Effect<A, E, HttpClient.HttpClient>) =>
      effect.pipe(Effect.provideService(HttpClient.HttpClient, http));

    const flow = yield* run(beginXaiDeviceFlow());
    expect(flow).toMatchObject({
      userCode: "ABCD-EFGH",
      verificationUrl: "https://x.ai/device?code=ABCD-EFGH",
      tokenEndpoint: "https://auth.x.ai/oauth2/token",
    });
    const token = yield* run(completeXaiDeviceFlow(flow));
    expect(token).toMatchObject({
      accessToken,
      email: "user@example.com",
      subject: "subject-1",
      firstName: "Test",
      lastName: "User",
      principalId: "principal-1",
      teamId: "team-1",
    });
    expect(xaiCredentialDocument("xai-test", token, "2026-12-18T00:00:00.000Z")).toMatchObject({
      id: "xai-test",
      auth_index: "xai-test",
      provider: "xai",
      email: "user@example.com",
      access_token: accessToken,
      refresh_token: "refresh-secret",
    });
    expect(grokCliCredentialDocument(token)).toMatchObject({
      [`https://auth.x.ai::${XAI_OAUTH_CLIENT_ID}`]: {
        key: accessToken,
        access_token: accessToken,
        refresh_token: "refresh-secret",
        create_time: token.createdAt,
        expires_at: token.expired,
        auth_mode: "oidc",
        email: "user@example.com",
        user_id: "principal-1",
        first_name: "Test",
        last_name: "User",
        profile_image_asset_id: "users/subject-1/profile.webp",
        principal_type: "User",
        principal_id: "principal-1",
        team_id: "team-1",
        team_zero_data_retention: false,
        coding_data_retention_opt_out: true,
        coding_data_team: "personal",
        oidc_issuer: "https://auth.x.ai",
        oidc_client_id: XAI_OAUTH_CLIENT_ID,
      },
    });
    expect(requests[1]).toContain("client_id=");
    expect(requests[1]).toContain("grok-cli%3Aaccess");
    expect(requests[2]).toContain("device_code=device-secret");
    expect(requests[2]).toContain(
      "grant_type=urn%3Aietf%3Aparams%3Aoauth%3Agrant-type%3Adevice_code",
    );
  }),
);

it.effect("reads SuperGrok and weekly quota from the CLI billing sources", () =>
  Effect.gen(function* () {
    expect(xaiSubscriptionTierFromAccessToken(accessToken)).toBe("SuperGrok");
    const http = HttpClient.make((request) =>
      Effect.succeed(
        HttpClientResponse.fromWeb(
          request,
          Response.json(
            {
              config: {
                currentPeriod: {
                  type: "USAGE_PERIOD_TYPE_WEEKLY",
                  end: "2026-12-24T19:36:54.185253+00:00",
                },
              },
            },
            { status: 200 },
          ),
        ),
      ),
    );
    const subscription = yield* readXaiSubscription(accessToken).pipe(
      Effect.provideService(HttpClient.HttpClient, http),
    );
    expect(subscription).toMatchObject({
      subscriptionTier: "SuperGrok",
      config: { currentPeriod: { type: "USAGE_PERIOD_TYPE_WEEKLY" } },
    });
  }),
);

it.effect("rejects untrusted OAuth discovery endpoints", () =>
  Effect.gen(function* () {
    const http = HttpClient.make((request) =>
      Effect.succeed(
        HttpClientResponse.fromWeb(
          request,
          Response.json(
            {
              device_authorization_endpoint: "https://example.invalid/device",
              token_endpoint: "https://auth.x.ai/oauth2/token",
            },
            { status: 200 },
          ),
        ),
      ),
    );
    const error = yield* beginXaiDeviceFlow().pipe(
      Effect.provideService(HttpClient.HttpClient, http),
      Effect.flip,
    );
    expect(error.detail).toContain("untrusted endpoint");
  }),
);

it.effect("refreshes xAI tokens and reports 401 subscription responses as unauthorized", () =>
  Effect.gen(function* () {
    const requests: string[] = [];
    const http = HttpClient.make((request) =>
      Effect.sync(() => {
        requests.push(requestBody(request));
        if (request.url.includes("/oauth2/token")) {
          return HttpClientResponse.fromWeb(
            request,
            Response.json(
              {
                access_token: accessToken,
                id_token: idToken,
                token_type: "Bearer",
                expires_in: 3600,
              },
              { status: 200 },
            ),
          );
        }
        return HttpClientResponse.fromWeb(
          request,
          Response.json({ error: "unauthorized" }, { status: 401 }),
        );
      }),
    );
    const refreshed = yield* refreshXaiToken({ refreshToken: "old-refresh" }).pipe(
      Effect.provideService(HttpClient.HttpClient, http),
    );
    expect(refreshed.accessToken).toBe(accessToken);
    expect(refreshed.refreshToken).toBe("old-refresh");
    expect(requests[0]).toContain("grant_type=refresh_token");
    expect(requests[0]).toContain("refresh_token=old-refresh");

    const status = yield* readXaiSubscriptionStatus(accessToken).pipe(
      Effect.provideService(HttpClient.HttpClient, http),
    );
    expect(status).toEqual({ _tag: "unauthorized" });
  }),
);
