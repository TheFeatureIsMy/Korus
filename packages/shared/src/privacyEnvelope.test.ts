import { describe, expect, it } from "vite-plus/test";
import {
  deriveEnvelopeKey,
  fingerprintKey,
  isSealedEnvelope,
  openEnvelope,
  PrivacyEnvelopeError,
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
});
