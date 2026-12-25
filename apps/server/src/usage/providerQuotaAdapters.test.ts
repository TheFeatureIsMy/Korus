import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";

import {
  parseCopilotQuotaResponse,
  parseGhHostsGithubToken,
  parseKimiQuotaResponse,
  parseMiniMaxQuotaResponse,
  parseOpenRouterQuotaResponse,
  parseZaiQuotaResponse,
  resolveLocalAdapterToken,
} from "./providerQuotaAdapters.ts";

describe("providerQuotaAdapters", () => {
  it("parses limited and unlimited GitHub Copilot quota payloads", () => {
    const limited = parseCopilotQuotaResponse({
      copilot_plan: "pro",
      quota_reset_date_utc: "2027-02-01T00:00:00Z",
      quota_snapshots: {
        premium_interactions: {
          entitlement: 300,
          remaining: 75,
          percent_remaining: 25,
          unlimited: false,
        },
      },
    });
    expect(limited).toEqual({
      ok: true,
      accounts: [
        {
          id: "copilot",
          label: "GitHub Copilot (pro)",
          windows: [
            {
              id: "premium_interactions",
              kind: "monthly",
              label: "Premium requests (75 / 300)",
              usedPercent: 75,
              resetsAt: "2027-02-01T00:00:00.000Z",
            },
          ],
        },
      ],
    });

    const unlimited = parseCopilotQuotaResponse({
      copilot_plan: "enterprise",
      quota_snapshots: {
        premium_interactions: { unlimited: true },
      },
    });
    expect(unlimited).toEqual({
      ok: true,
      accounts: [
        {
          id: "copilot",
          label: "GitHub Copilot (enterprise)",
          windows: [
            {
              id: "premium_interactions",
              kind: "monthly",
              label: "Premium requests (Unlimited)",
              usedPercent: 0,
            },
          ],
        },
      ],
    });
  });

  it("parses Kimi usage and duration limits with unique window IDs", () => {
    const parsed = parseKimiQuotaResponse({
      usage: {
        limit: "100",
        used: "40",
        resetTime: "2027-02-01T02:00:00Z",
        duration: 5,
        timeUnit: "TIME_UNIT_HOUR",
      },
      limits: [
        {
          window: { duration: 300, timeUnit: "TIME_UNIT_MINUTE" },
          detail: {
            limit: 1000,
            remaining: 250,
            resetAt: "2027-02-01T05:00:00Z",
          },
        },
        {
          name: "Weekly cap",
          window: { duration: 7, timeUnit: "TIME_UNIT_DAY" },
          detail: {
            limit: 5000,
            used: 5000,
            reset_at: "2027-02-07T00:00:00Z",
          },
        },
      ],
    });
    expect(parsed).toEqual({
      ok: true,
      accounts: [
        {
          id: "kimi",
          label: "Kimi Code",
          windows: [
            {
              id: "coding_usage",
              kind: "session",
              label: "5-hour limit",
              usedPercent: 40,
              resetsAt: "2027-02-01T02:00:00.000Z",
            },
            {
              id: "coding_limit_300_time_unit_minute",
              kind: "session",
              label: "5-hour limit",
              usedPercent: 75,
              resetsAt: "2027-02-01T05:00:00.000Z",
            },
            {
              id: "coding_limit_7_time_unit_day",
              kind: "weekly",
              label: "Weekly cap",
              usedPercent: 100,
              resetsAt: "2027-02-07T00:00:00.000Z",
            },
          ],
        },
      ],
    });
  });

  it("parses MiniMax coding plan intervals and handles status errors", () => {
    const endMs = Date.parse("2027-02-01T04:00:00.000Z");
    const weeklyEndMs = Date.parse("2027-02-07T00:00:00.000Z");
    const parsed = parseMiniMaxQuotaResponse({
      base_resp: { status_code: 0 },
      model_remains: [
        {
          model_name: "MiniMax-M2.5",
          current_interval_remaining_percent: 62.5,
          end_time: endMs,
          current_weekly_total_count: 1000,
          current_weekly_usage_count: 250,
          weekly_end_time: weeklyEndMs,
        },
      ],
    });
    expect(parsed).toEqual({
      ok: true,
      accounts: [
        {
          id: "minimax",
          label: "MiniMax Coding Plan",
          windows: [
            {
              id: "interval_minimax_m2_5",
              kind: "session",
              label: "MiniMax-M2.5 · Interval",
              usedPercent: 37.5,
              resetsAt: "2027-02-01T04:00:00.000Z",
            },
            {
              id: "weekly_minimax_m2_5",
              kind: "weekly",
              label: "MiniMax-M2.5 · Weekly",
              usedPercent: 25,
              resetsAt: "2027-02-07T00:00:00.000Z",
            },
          ],
        },
      ],
    });

    const inactive = parseMiniMaxQuotaResponse({
      base_resp: { status_code: 2062, status_msg: "No active coding plan" },
      model_remains: null,
    });
    expect(inactive).toEqual({ ok: false, error: "No active coding plan" });
  });

  it("parses OpenRouter key spend/limits and credits responses", () => {
    const credits = parseOpenRouterQuotaResponse(
      { data: { total_credits: 50, total_usage: 12.5 } },
      new URL("https://openrouter.ai/api/v1/credits"),
    );
    expect(credits).toEqual({
      ok: true,
      accounts: [
        {
          id: "openrouter-credits",
          label: "OpenRouter Credits ($37.50 left)",
          windows: [
            {
              id: "credits",
              kind: "other",
              label: "Credits ($37.50 / $50.00)",
              usedPercent: 25,
            },
          ],
        },
      ],
    });

    const cappedKey = parseOpenRouterQuotaResponse(
      {
        data: {
          label: "dev-key",
          usage_daily: 1.25,
          usage_weekly: 4.5,
          usage_monthly: 15,
          limit: 100,
          limit_remaining: 80,
        },
      },
      new URL("https://openrouter.ai/api/v1/key"),
    );
    expect(cappedKey).toEqual({
      ok: true,
      accounts: [
        {
          id: "openrouter-key",
          label: "OpenRouter (dev-key) · $1.25 today · $15.00 mo",
          windows: [
            {
              id: "key_limit",
              kind: "monthly",
              label: "Key limit ($20.00 / $100.00)",
              usedPercent: 20,
            },
          ],
        },
      ],
    });

    const uncappedKey = parseOpenRouterQuotaResponse(
      {
        data: {
          usage_daily: 0.5,
          usage_weekly: 2.1,
          usage_monthly: 9.25,
        },
      },
      new URL("https://openrouter.ai/api/v1/key"),
    );
    expect(uncappedKey).toEqual({
      ok: true,
      accounts: [
        {
          id: "openrouter-key",
          label: "OpenRouter · $0.50 today · $9.25 mo",
          windows: [
            {
              id: "spend_summary",
              kind: "monthly",
              label: "Spend: $0.50 today · $2.10 wk · $9.25 mo (no cap)",
              usedPercent: 0,
            },
          ],
        },
      ],
    });
  });

  it("parses Z.ai subscription responses and rejects 401 payloads", () => {
    const active = parseZaiQuotaResponse({
      data: [
        {
          productName: "GLM Coding Pro",
          status: "Active",
          valid: "2027-03-01T00:00:00Z",
        },
      ],
    });
    expect(active).toEqual({
      ok: true,
      accounts: [
        {
          id: "zai",
          label: "GLM Coding Pro",
          windows: [
            {
              id: "subscription",
              kind: "monthly",
              label: "Status: Active · Valid: 2027-03-01T00:00:00Z",
              usedPercent: 0,
              resetsAt: "2027-03-01T00:00:00.000Z",
            },
          ],
        },
      ],
    });

    expect(parseZaiQuotaResponse({ success: false, code: 401 })).toEqual({
      ok: false,
      error: "Authentication rejected (HTTP 401).",
    });
  });

  it("extracts github.com tokens from legacy and multi-user gh hosts.yml", () => {
    expect(
      parseGhHostsGithubToken(`github.com:\n  oauth_token: gho_legacy_123\n  user: octocat\n`),
    ).toBe("gho_legacy_123");

    expect(
      parseGhHostsGithubToken(
        [
          "github.com:",
          "    user: work-user",
          "    users:",
          "        personal-user:",
          "            oauth_token: gho_personal",
          "        work-user:",
          "            oauth_token: gho_work_456",
        ].join("\n"),
      ),
    ).toBe("gho_work_456");

    expect(parseGhHostsGithubToken("\tbad: indent")).toBeUndefined();
  });

  it.effect("resolves local adapter credentials from env and CLI files and flags expired tokens", () =>
    Effect.gen(function* () {
      const nowMs = Date.parse("2027-02-01T00:00:00.000Z");
      const ghToken = yield* resolveLocalAdapterToken(
        "copilot",
        new URL("https://api.github.com/copilot_internal/user"),
        {
          env: {},
          home: "/Users/tester",
          nowMs,
          readText: (path) =>
            Effect.succeed(
              path === "/Users/tester/.config/gh/hosts.yml"
                ? "github.com:\n  oauth_token: gho_from_gh_cli\n"
                : null,
            ),
        },
      );
      expect(ghToken).toEqual({ kind: "found", token: "gho_from_gh_cli" });

      const kimiExpired = yield* resolveLocalAdapterToken(
        "kimi",
        new URL("https://api.kimi.com/coding/v1/usages"),
        {
          env: {},
          home: "/Users/tester",
          nowMs,
          readText: (path) =>
            Effect.succeed(
              path === "/Users/tester/.kimi-code/credentials/kimi-code.json"
                ? JSON.stringify({
                    access_token: "expired-kimi",
                    expires_at: Date.parse("2027-01-31T00:00:00.000Z") / 1000,
                  })
                : null,
            ),
        },
      );
      expect(kimiExpired).toEqual({ kind: "expired" });

      const orCredits = yield* resolveLocalAdapterToken(
        "openrouter",
        new URL("https://openrouter.ai/api/v1/credits"),
        { env: { OPENROUTER_MANAGEMENT_KEY: "sk-or-mgmt" }, nowMs },
      );
      expect(orCredits).toEqual({ kind: "found", token: "sk-or-mgmt" });
    }),
  );
});
