import { assert, describe, it } from "@effect/vitest";
import { qoderLaunchArgs } from "./acpSupport.ts";
import { parseQoderVersion, resolveQoderAuth } from "./status.ts";

describe("QoderDriver", () => {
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
});
