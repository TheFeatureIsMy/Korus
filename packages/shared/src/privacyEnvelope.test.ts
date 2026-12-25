import { describe, expect, it } from "vite-plus/test";
import {
  decodeMasterKeyBase64Url,
  decryptRelayAggregateFields,
  deriveEnvelopeKey,
  encodeMasterKeyBase64Url,
  fingerprintKey,
  isSealedEnvelope,
  openEnvelope,
  openRelayEnvelopeOrFallback,
  PrivacyEnvelopeError,
  RELAY_AWARENESS_CONTEXT,
  sealEnvelope,
} from "./privacyEnvelope.ts";

describe("privacyEnvelope", () => {
  it("derives domain-separated keys and performs authenticated round-trip encryption", () => {
    const rootKey = deriveEnvelopeKey("master-passphrase", "relay/channel");
    const otherContextKey = deriveEnvelopeKey("master-passphrase", "relay/other");

    expect(rootKey.length).toBe(32);
    expect(fingerprintKey(rootKey)).not.toBe(fingerprintKey(otherContextKey));

    const payload = JSON.stringify({ threadId: "t-1", prompt: "secret fix" });
    const sealed = sealEnvelope(rootKey, payload, "thread:t-1");
    expect(isSealedEnvelope(sealed)).toBe(true);
    expect(sealed).not.toContain("secret fix");

    expect(openEnvelope(rootKey, sealed, "thread:t-1")).toBe(payload);

    // Wrong key fails authentication
    expect(() => openEnvelope(otherContextKey, sealed, "thread:t-1")).toThrowError(
      PrivacyEnvelopeError,
    );

    // Mismatched AAD fails authentication
    expect(() => openEnvelope(rootKey, sealed, "thread:t-2")).toThrowError(PrivacyEnvelopeError);
  });

  it("round-trips base64url master keys and decrypts relay aggregates with safe fallback", () => {
    const oldMaster = deriveEnvelopeKey("old-secret", "root");
    const newMaster = deriveEnvelopeKey("new-secret", "root");
    const encoded = encodeMasterKeyBase64Url(oldMaster);
    expect(decodeMasterKeyBase64Url(encoded)).toEqual(oldMaster);
    expect(decodeMasterKeyBase64Url("not-a-valid-32-byte-key")).toBeNull();

    const oldRelayKey = deriveEnvelopeKey(oldMaster, RELAY_AWARENESS_CONTEXT);
    const sealedProject = sealEnvelope(oldRelayKey, "Korus", "env-1");
    const sealedThread = sealEnvelope(oldRelayKey, "Fix E2EE", "env-1");

    expect(openRelayEnvelopeOrFallback([newMaster, oldMaster], sealedThread, "env-1")).toBe(
      "Fix E2EE",
    );
    expect(openRelayEnvelopeOrFallback([newMaster], sealedThread, "env-1", "Locked")).toBe(
      "Locked",
    );
    expect(openRelayEnvelopeOrFallback([], "Plain text", "env-1")).toBe("Plain text");

    const decrypted = decryptRelayAggregateFields(
      {
        title: "Active",
        subtitle: "1 thread",
        activities: [
          { environmentId: "env-1", projectTitle: sealedProject, threadTitle: sealedThread },
          { environmentId: "env-2", projectTitle: sealedProject, threadTitle: sealedThread },
        ],
      },
      { "env-1": [newMaster, oldMaster] },
      "Encrypted update",
    );
    expect(decrypted.activities[0]).toEqual({
      environmentId: "env-1",
      projectTitle: "Korus",
      threadTitle: "Fix E2EE",
    });
    expect(decrypted.activities[1]).toEqual({
      environmentId: "env-2",
      projectTitle: "Encrypted update",
      threadTitle: "Encrypted update",
    });
  });
});
