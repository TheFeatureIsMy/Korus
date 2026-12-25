import { assert, describe, it } from "@effect/vitest";
import * as Schema from "effect/Schema";
import { KimiSettings } from "../settings.ts";
import { kimiHomeBinaryCandidates, kimiLaunchArgs } from "./acpSupport.ts";
import { parseKimiVersion, resolveKimiAuth } from "./status.ts";

const decodeKimiSettings = Schema.decodeSync(KimiSettings);

describe("KimiDriver", () => {
  it("enables Kimi Code settings by default", () => {
    const defaults = decodeKimiSettings({});
    assert.equal(defaults.enabled, true);
  });

  it("probes usual home install locations after PATH", () => {
    assert.deepEqual(kimiHomeBinaryCandidates("/Users/dev/", "darwin"), [
      "/Users/dev/.local/bin/kimi",
      "/Users/dev/.kimi/bin/kimi",
      "/Users/dev/.kimi-code/bin/kimi",
    ]);
    assert.deepEqual(kimiHomeBinaryCandidates("C:\\Users\\dev", "win32"), []);
  });

  it("parses Kimi CLI semver versions", () => {
    assert.equal(parseKimiVersion("kimi 1.12.0\n"), "1.12.0");
    assert.equal(parseKimiVersion("no version"), null);
  });

  it("derives ACP launch arguments cleanly", () => {
    assert.deepEqual(kimiLaunchArgs("approval-required"), ["acp"]);
    assert.deepEqual(kimiLaunchArgs("full-access"), ["acp", "--yolo"]);
  });

  it("resolves auth from API keys and local session files", () => {
    assert.deepEqual(
      resolveKimiAuth({
        environment: { KIMI_API_KEY: "kimi-secret" },
        hasLocalSessionFile: false,
      }),
      { status: "authenticated", type: "api_key", label: "Kimi API key" },
    );
    assert.deepEqual(
      resolveKimiAuth({
        environment: {},
        hasLocalSessionFile: true,
      }),
      { status: "authenticated", label: "Kimi Code account" },
    );
    assert.deepEqual(
      resolveKimiAuth({
        environment: {},
        hasLocalSessionFile: false,
      }),
      { status: "unknown" },
    );
  });
});
