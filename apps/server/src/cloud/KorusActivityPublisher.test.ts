import { ThreadId } from "@t3tools/contracts";
import { assert, describe, it } from "@effect/vitest";

import { korusFcmData, korusPhoneActivityLink } from "../../../../infra/korus-cloud/src/push.ts";
import { korusActivityAlert } from "./KorusActivityPublisher.ts";

const threadId = ThreadId.make("thread-1");

describe("korusActivityAlert", () => {
  it("alerts when a run finishes, fails, stops, or waits", () => {
    const finished = korusActivityAlert({
      type: "run",
      threadId,
      runId: "run-1",
      status: "completed",
    });
    assert.equal(finished?.body, "Finished");
    assert.equal(finished?.dedupeKey, "thread-1:run:run-1:completed");
    assert.equal(
      korusActivityAlert({
        type: "run",
        threadId,
        runId: "run-1",
        status: "failed",
      })?.body,
      "Failed",
    );
    assert.equal(
      korusActivityAlert({
        type: "run",
        threadId,
        runId: "run-1",
        status: "interrupted",
      })?.body,
      "Stopped",
    );
    assert.equal(
      korusActivityAlert({
        type: "run",
        threadId,
        runId: "run-1",
        status: "waiting",
      })?.body,
      "Waiting for you",
    );
    assert.isNull(
      korusActivityAlert({
        type: "run",
        threadId,
        runId: "run-1",
        status: "running",
      }),
    );
    assert.isNull(
      korusActivityAlert({
        type: "run",
        threadId,
        runId: "run-1",
        status: "cancelled",
      }),
    );
  });

  it("alerts once per pending request and distinguishes questions from approvals", () => {
    const question = korusActivityAlert({
      type: "request",
      threadId,
      requestId: "req-1",
      kind: "user_input",
      status: "pending",
    });
    assert.equal(question?.body, "Needs your answer");
    assert.equal(question?.dedupeKey, "thread-1:request:req-1");
    assert.equal(
      korusActivityAlert({
        type: "request",
        threadId,
        requestId: "req-2",
        kind: "command",
        status: "pending",
      })?.body,
      "Needs your approval",
    );
    assert.isNull(
      korusActivityAlert({
        type: "request",
        threadId,
        requestId: "req-1",
        kind: "user_input",
        status: "resolved",
      }),
    );
  });
});

describe("korusPhoneActivityLink", () => {
  it("uses the desktop environment id in the thread link", () => {
    const link = korusPhoneActivityLink({
      environmentId: "cloud-env",
      environmentLabel: "Mac",
      localEnvironmentId: "local env",
      threadId: "thread/1",
    });
    assert.equal(link?.environmentId, "local env");
    assert.equal(link?.threadId, "thread/1");
    assert.equal(link?.deepLink, "/threads/local%20env/thread%2F1");
    assert.deepEqual(
      korusFcmData({
        environmentId: "cloud-env",
        environmentLabel: "Mac",
        localEnvironmentId: "local env",
        threadId: "thread/1",
        encryptedPayload: "opaque",
      }),
      {
        environmentId: "local env",
        environmentLabel: "Mac",
        encryptedPayload: "opaque",
        threadId: "thread/1",
        deepLink: "/threads/local%20env/thread%2F1",
        body: link?.body ?? "",
      },
    );
    assert.isNull(
      korusPhoneActivityLink({
        environmentId: "cloud-env",
        environmentLabel: "Mac",
      }),
    );
  });
});
