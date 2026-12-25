import { assert, describe, it } from "@effect/vitest";
import * as Schema from "effect/Schema";
import * as Effect from "effect/Effect";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { SpawnExecutableResolution } from "@t3tools/shared/shell";
import { GrokSettings } from "../settings.ts";
import { grokHomeBinaryCandidates, grokLaunchArgs, resolveGrokBinary } from "./acpSupport.ts";
import { grokBillingUsageLimits, parseGrokVersion, resolveGrokAuth } from "./status.ts";

const decodeGrokSettings = Schema.decodeSync(GrokSettings);

describe("GrokDriver", () => {
  it("enables Grok Build settings by default", () => {
    const defaults = decodeGrokSettings({});
    assert.equal(defaults.enabled, true);
  });

  it("probes usual home install locations after PATH", () => {
    assert.deepEqual(grokHomeBinaryCandidates("/Users/dev/", "darwin"), [
      "/Users/dev/.local/bin/grok",
      "/Users/dev/.grok/bin/grok",
    ]);
    assert.deepEqual(grokHomeBinaryCandidates("C:\\Users\\dev", "win32"), []);
  });

  it.effect("falls back to managed binaries when the default command is absent from PATH", () =>
    Effect.gen(function* () {
      const resolved = yield* resolveGrokBinary({
        configuredBinaryPath: "grok",
        environment: { PATH: "/usr/bin:/bin" },
      });
      assert.equal(resolved, "/home/dev/.local/bin/grok");
    }).pipe(
      Effect.provideService(HostProcess.Platform, "darwin"),
      Effect.provideService(HostProcess.Environment, {}),
      Effect.provideService(HostProcess.HomeDirectory, "/home/dev"),
      Effect.provideService(SpawnExecutableResolution, (command) =>
        command.startsWith("/home/dev/") ? command : undefined,
      ),
    ),
  );

  it("parses Grok CLI semver versions", () => {
    assert.equal(parseGrokVersion("grok 0.5.1\n"), "0.5.1");
    assert.equal(parseGrokVersion("no version"), null);
  });

  it("derives ACP launch arguments cleanly", () => {
    assert.deepEqual(grokLaunchArgs("approval-required"), ["--no-auto-update", "agent", "stdio"]);
    assert.deepEqual(grokLaunchArgs("full-access"), [
      "--no-auto-update",
      "agent",
      "--always-approve",
      "stdio",
    ]);
  });

  it("resolves auth from API keys and local session files", () => {
    assert.deepEqual(
      resolveGrokAuth({
        environment: { XAI_API_KEY: "xai-secret" },
        hasLocalSessionFile: false,
      }),
      { status: "authenticated", type: "api_key", label: "xAI API key" },
    );
    assert.deepEqual(
      resolveGrokAuth({
        environment: {},
        hasLocalSessionFile: true,
      }),
      { status: "authenticated", label: "Grok account" },
    );
    assert.deepEqual(
      resolveGrokAuth({
        environment: {},
        hasLocalSessionFile: false,
      }),
      { status: "unknown" },
    );
  });

  it("matches Grok CLI zero usage when billing omits the percentage", () => {
    assert.deepEqual(
      grokBillingUsageLimits(
        {
          config: {
            currentPeriod: {
              type: "USAGE_PERIOD_TYPE_WEEKLY",
              end: "2026-12-24T19:36:54.185253+00:00",
            },
          },
        },
        "2026-12-18T00:00:00.000Z",
      ),
      {
        checkedAt: "2026-12-18T00:00:00.000Z",
        windows: [
          {
            id: "subscription",
            kind: "weekly",
            label: "Weekly",
            usedPercent: 0,
            resetsAt: "2026-12-24T19:36:54.185Z",
          },
        ],
      },
    );
  });
});
