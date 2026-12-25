import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as HostProcess from "@t3tools/shared/HostProcess";

import {
  antigravityCloudQuotaToLimits,
  makeAntigravityUsageProbe,
} from "./antigravityUsageLimits.ts";

// Recorded from `agy usage --json` 1.5.22 (descriptions trimmed).
const USAGE_OUTPUT = {
  conversation_id: "",
  status: "SUCCESS",
  response: "",
  command: {
    name: "usage",
    data: {
      groups: [
        {
          name: "Gemini Models",
          buckets: [
            {
              id: "gemini-weekly",
              name: "Weekly Limit Remaining",
              window: "weekly",
              remaining_fraction: 0.4327886402606964,
              reset_time: "2026-12-08T06:54:52Z",
            },
            {
              id: "gemini-5h",
              name: "Five Hour Limit Remaining",
              window: "5h",
              remaining_fraction: 0,
              reset_time: "2026-12-02T20:37:12Z",
            },
          ],
        },
        {
          name: "Claude and GPT models",
          buckets: [
            {
              id: "3p-5h",
              name: "Five Hour Limit Remaining",
              window: "5h",
              remaining_fraction: 1,
              reset_time: "1970-01-01T00:00:00Z",
            },
          ],
        },
      ],
    },
  },
};

const shellQuote = (value: string) => `'${value.replaceAll("'", `'\\''`)}'`;

const probeWith = Effect.fn("probeWith")(function* (input: {
  readonly script: string;
  readonly version?: string | null;
  readonly signedIn?: boolean;
}) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const root = yield* fs.makeTempDirectoryScoped({ prefix: "t3-agy-usage-" });
  const profileDirectory = path.join(root, "profile");
  if (input.signedIn !== false) {
    yield* fs.makeDirectory(path.join(profileDirectory, "antigravity-acp"), { recursive: true });
    yield* fs.writeFileString(
      path.join(profileDirectory, "antigravity-acp", "antigravity-oauth-token"),
      "instance-token",
    );
  }
  const executablePath = path.join(root, "agy");
  yield* fs.writeFileString(executablePath, `#!/bin/sh\n${input.script}\n`);
  yield* fs.chmod(executablePath, 0o755);
  const usage = yield* makeAntigravityUsageProbe({
    profileDirectory,
    authMethod: "oauth-personal",
    environment: { PATH: "/usr/bin:/bin" },
    executable: Effect.succeed({
      executablePath,
      version: input.version === undefined ? "1.5.22" : input.version,
    }),
  });
  return yield* usage.probe;
});

describe("antigravityCloudQuotaToLimits", () => {
  const checkedAt = "2026-12-19T14:30:00.000Z";

  it.effect("records a spent Gemini family the summary does not mention", () =>
    Effect.sync(() => {
      const limits = antigravityCloudQuotaToLimits(
        checkedAt,
        {
          groups: [
            {
              displayName: "Claude and GPT models",
              buckets: [
                {
                  bucketId: "3p-weekly",
                  displayName: "Weekly Limit Remaining",
                  window: "weekly",
                  remainingFraction: 1,
                },
              ],
            },
          ],
        },
        {
          buckets: [
            {
              modelId: "gemini-4-hydrogen-sonar",
              remainingFraction: 0,
              resetTime: "2026-12-21T14:59:20Z",
            },
            { modelId: "claude-opus-5-5-high", remainingFraction: 1 },
          ],
        },
      );
      expect(limits?.windows).toEqual([
        {
          id: "3p-weekly",
          kind: "weekly",
          label: "Claude and GPT models · Weekly Limit Remaining",
          usedPercent: 0,
          windowDurationMins: 10080,
        },
        {
          id: "gemini-model",
          kind: "other",
          label: "Gemini · Individual quota",
          usedPercent: 100,
          resetsAt: "2026-12-21T14:59:20.000Z",
        },
      ]);
    }),
  );

  it.effect("drops a disabled 5-hour bar and a model bar the weekly limit already covers", () =>
    Effect.sync(() => {
      const limits = antigravityCloudQuotaToLimits(
        checkedAt,
        {
          groups: [
            {
              displayName: "Claude and GPT models",
              buckets: [
                {
                  bucketId: "3p-weekly",
                  displayName: "Weekly Limit Remaining",
                  window: "weekly",
                  remainingFraction: 0,
                  resetTime: "2026-12-19T15:24:40Z",
                  description: "You have hit your weekly limit.",
                },
                {
                  bucketId: "3p-5h",
                  displayName: "Five Hour Limit Remaining",
                  window: "5h",
                  remainingFraction: 1,
                  disabled: true,
                },
              ],
            },
          ],
        },
        {
          buckets: [
            {
              modelId: "gemini-4-hydrogen-sonar",
              remainingFraction: 0,
              resetTime: "2026-12-19T14:53:32Z",
            },
            { modelId: "claude-opus-5-5-high", remainingFraction: 1 },
          ],
        },
      );
      expect(limits?.windows.map((window) => [window.id, window.usedPercent])).toEqual([
        ["3p-weekly", 100],
        ["gemini-model", 100],
      ]);
    }),
  );

  it.effect("treats a missing fraction with a hit-limit note as spent", () =>
    Effect.sync(() => {
      const limits = antigravityCloudQuotaToLimits(
        checkedAt,
        {
          quotaSummary: {
            groups: [
              {
                displayName: "Claude and GPT models",
                buckets: [
                  {
                    bucketId: "3p-weekly",
                    displayName: "Weekly Limit Remaining",
                    refreshWindowLabel: "weekly",
                    description: "You have hit your weekly limit, it refreshes in 56 minutes.",
                  },
                ],
              },
            ],
          },
        },
        null,
      );
      expect(limits?.windows[0]).toMatchObject({ id: "3p-weekly", usedPercent: 100 });
    }),
  );
});

// The fake agy is a POSIX shell script.
describe("Antigravity usage limits", () => {
  it.layer(NodeServices.layer)((it) => {
    it.effect("reads `agy usage --json` with the instance's sign-in", () =>
      Effect.gen(function* () {
        if (yield* HostProcess.isWindows) return;
        const limits = yield* probeWith({
          script: [
            `[ "$1 $2" = "usage --json" ] || exit 9`,
            `[ "$(cat "$HOME/.gemini/antigravity-cli/antigravity-oauth-token")" = instance-token ] || exit 8`,
            `printf '%s' ${shellQuote(JSON.stringify(USAGE_OUTPUT))}`,
          ].join("\n"),
        });
        expect(limits.unavailable).toBeUndefined();
        expect(limits.windows).toEqual([
          {
            id: "3p-5h",
            kind: "session",
            label: "Claude and GPT models · 5-hour",
            usedPercent: 0,
            windowDurationMins: 300,
          },
          {
            id: "gemini-5h",
            kind: "session",
            label: "Gemini Models · 5-hour",
            usedPercent: 100,
            resetsAt: "2026-12-02T20:37:12.000Z",
            windowDurationMins: 300,
          },
          {
            id: "gemini-weekly",
            kind: "weekly",
            label: "Gemini Models · Weekly",
            usedPercent: expect.closeTo(56.72, 2),
            resetsAt: "2026-12-08T06:54:52.000Z",
            windowDurationMins: 10080,
          },
        ]);
      }).pipe(Effect.scoped),
    );

    it.effect.each([
      {
        name: "a runtime older than 1.5.22",
        version: "1.5.21",
        script: "exit 9",
        expected: { reason: "unsupported", message: expect.stringContaining("1.5.22") },
      },
      {
        name: "an unversioned runtime without the subcommand",
        version: null,
        script: `echo 'Error: unexpected argument "usage".' >&2; exit 1`,
        expected: { reason: "unsupported", message: expect.stringContaining("1.5.22") },
      },
      {
        name: "a signed-out CLI",
        script: "echo 'Error: Please sign in to view account usage.' >&2; exit 1",
        expected: { reason: "unsupported", message: expect.stringContaining("Sign in") },
      },
      {
        name: "a failed read",
        script: "echo 'Error: network unreachable' >&2; exit 1",
        expected: { reason: "probeFailed" },
      },
      {
        name: "an unexpected payload",
        script: `echo '{"status":"SUCCESS","command":{"name":"usage","data":{}}}'`,
        expected: { reason: "probeFailed" },
      },
    ])("reports $name as unavailable", ({ script, version, expected }) =>
      Effect.gen(function* () {
        if (yield* HostProcess.isWindows) return;
        const limits = yield* probeWith({ script, ...(version === undefined ? {} : { version }) });
        expect(limits.windows).toEqual([]);
        expect(limits.unavailable).toMatchObject(expected);
      }).pipe(Effect.scoped),
    );
  });
});
