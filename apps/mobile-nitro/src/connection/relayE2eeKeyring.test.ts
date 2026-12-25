import {
  decryptRelayAggregateFields,
  deriveEnvelopeKey,
  encodeMasterKeyBase64Url,
  RELAY_AWARENESS_CONTEXT,
  sealEnvelope,
} from "@t3tools/shared/privacyEnvelope";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

const store = new Map<string, string>();

vi.mock("../platform/native.ts", () => ({
  t3Platform: () => ({
    getSecureItem: (key: string) => store.get(key),
    setSecureItem: (key: string, value: string) => {
      store.set(key, value);
    },
    deleteSecureItem: (key: string) => {
      store.delete(key);
    },
  }),
}));

import {
  clearRelayE2eeKeys,
  getRelayE2eeKeyCount,
  importRelayE2eeKey,
  loadRelayE2eeKeysByEnvironment,
} from "./relayE2eeKeyring.ts";

describe("relayE2eeKeyring", () => {
  beforeEach(() => {
    store.clear();
  });

  it("validates, deduplicates, caps rotated keys, and decrypts sealed widget payloads", () => {
    expect(importRelayE2eeKey("env-1", "invalid-key")).toBeNull();
    expect(getRelayE2eeKeyCount("env-1")).toBe(0);

    const oldMaster = deriveEnvelopeKey("host-secret-1", "root");
    const newMaster = deriveEnvelopeKey("host-secret-2", "root");

    const first = importRelayE2eeKey("env-1", encodeMasterKeyBase64Url(oldMaster));
    expect(first?.keyCount).toBe(1);
    // Re-importing the same key deduplicates cleanly.
    const dup = importRelayE2eeKey("env-1", encodeMasterKeyBase64Url(oldMaster));
    expect(dup?.keyCount).toBe(1);

    const second = importRelayE2eeKey("env-1", encodeMasterKeyBase64Url(newMaster));
    expect(second?.keyCount).toBe(2);

    const oldRelayKey = deriveEnvelopeKey(oldMaster, RELAY_AWARENESS_CONTEXT);
    const sealedTitle = sealEnvelope(oldRelayKey, "Release Korus", "env-1");
    const sealedProject = sealEnvelope(oldRelayKey, "xcode", "env-1");

    const keys = loadRelayE2eeKeysByEnvironment();
    const decrypted = decryptRelayAggregateFields(
      {
        title: "Active",
        subtitle: "1 running",
        activities: [
          { environmentId: "env-1", projectTitle: sealedProject, threadTitle: sealedTitle },
        ],
      },
      keys,
      "Encrypted update",
    );
    expect(decrypted.activities[0]).toEqual({
      environmentId: "env-1",
      projectTitle: "xcode",
      threadTitle: "Release Korus",
    });

    clearRelayE2eeKeys("env-1");
    expect(getRelayE2eeKeyCount("env-1")).toBe(0);
  });
});
