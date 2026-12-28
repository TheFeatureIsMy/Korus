import { assert, describe, it } from "@effect/vitest";
import * as Schema from "effect/Schema";
import { QoderSettings } from "../settings.ts";
import { qoderHomeBinaryCandidates, qoderLaunchArgs } from "./acpSupport.ts";
import { extractQoderAuthUrl } from "./auth.ts";
import { parseQoderVersion, resolveQoderAuth } from "./status.ts";

const decodeQoderSettings = Schema.decodeSync(QoderSettings);

describe("QoderDriver", () => {
  it("enables Qoder settings by default so installed CLIs are auto-discovered", () => {
    const defaults = decodeQoderSettings({});
    assert.equal(defaults.enabled, true);
  });

  it("probes the usual home install locations after PATH", () => {
    assert.deepEqual(qoderHomeBinaryCandidates("/Users/dev/", "darwin"), [
      "/Users/dev/.local/bin/qodercli",
      "/Users/dev/.qoder/bin/qodercli",
      "/Users/dev/.local/bin/qoderclicn",
      "/Users/dev/.qoder/bin/qoderclicn",
    ]);
    assert.deepEqual(qoderHomeBinaryCandidates("C:\\Users\\dev", "win32"), []);
  });

  it("parses Qoder CLI semver versions", () => {
    assert.equal(parseQoderVersion("qodercli version 1.4.2\n"), "1.4.2");
    assert.equal(parseQoderVersion("v0.9.10"), "0.9.10");
    assert.equal(parseQoderVersion("no version"), null);
  });

  it("derives launch arguments cleanly for ACP modes", () => {
    assert.deepEqual(qoderLaunchArgs("approval-required"), ["--acp"]);
    assert.deepEqual(qoderLaunchArgs("auto-accept-edits"), ["--acp"]);
    assert.deepEqual(qoderLaunchArgs("full-access"), ["--acp", "--yolo"]);
  });

  it("resolves auth state from PAT, CLI status output, and local session files", () => {
    assert.deepEqual(
      resolveQoderAuth({
        environment: { QODER_PERSONAL_ACCESS_TOKEN: "pat-secret" },
        hasLocalSessionFile: false,
      }),
      { status: "authenticated", type: "api_key", label: "Qoder PAT" },
    );

    assert.deepEqual(
      resolveQoderAuth({
        environment: {},
        hasLocalSessionFile: false,
        statusCommand: { code: 0, stdout: "Status: Not logged in", stderr: "" },
      }),
      { status: "unauthenticated" },
    );

    assert.deepEqual(
      resolveQoderAuth({
        environment: {},
        hasLocalSessionFile: false,
        statusCommand: { code: 0, stdout: "Authenticated as dev@example.com", stderr: "" },
      }),
      { status: "authenticated", label: "Qoder account" },
    );

    assert.deepEqual(
      resolveQoderAuth({
        environment: {},
        hasLocalSessionFile: false,
        statusCommand: {
          code: 0,
          stdout: "Version: 1.0.46\nUsername: testuser\nEmail: dev@qoder.example\n",
          stderr: "",
        },
      }),
      { status: "authenticated", email: "dev@qoder.example" },
    );

    assert.deepEqual(
      resolveQoderAuth({
        environment: {},
        hasLocalSessionFile: false,
        loggedIn: true,
        email: "dev@qoder.example",
        planLabel: "Teams",
      }),
      { status: "authenticated", label: "Teams", email: "dev@qoder.example" },
    );

    assert.deepEqual(
      resolveQoderAuth({
        environment: {},
        hasLocalSessionFile: true,
      }),
      { status: "authenticated", label: "Qoder account" },
    );

    assert.deepEqual(
      resolveQoderAuth({
        environment: {},
        hasLocalSessionFile: false,
      }),
      { status: "unknown" },
    );
  });

  it("extracts Qoder sign-in URLs from CLI output and strips trailing punctuation", () => {
    assert.equal(
      extractQoderAuthUrl("Open https://qoder.com/oauth/authorize?code=abc123. in your browser"),
      "https://qoder.com/oauth/authorize?code=abc123",
    );
    assert.equal(
      extractQoderAuthUrl("Visit (https://auth.qoder.com/login?state=xyz)!"),
      "https://auth.qoder.com/login?state=xyz",
    );
    assert.equal(extractQoderAuthUrl("Waiting for login confirmation..."), null);
  });
});
