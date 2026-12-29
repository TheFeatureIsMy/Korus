import { describe, expect, it } from "vite-plus/test";

import {
  createDeviceApprovalKeyPair,
  formatDeviceApprovalCode,
  generateDeviceApprovalCode,
  openSealedDeviceApproval,
  sealDeviceApproval,
} from "./korusDeviceApproval.ts";

describe("korusDeviceApproval", () => {
  it("formats a six-digit confirmation code", () => {
    expect(generateDeviceApprovalCode()).toMatch(/^\d{6}$/);
    expect(formatDeviceApprovalCode("842917")).toBe("842-917");
  });

  it("seals a pairing URL so only the phone key can open it", async () => {
    const phone = await createDeviceApprovalKeyPair();
    const other = await createDeviceApprovalKeyPair();
    const pairingUrl = "http://127.0.0.1:8787/e/desk-ab12#token=one-time";
    const sealed = await sealDeviceApproval({
      recipientPublicJwk: phone.publicJwk,
      pairingUrl,
    });

    expect(sealed).not.toContain("one-time");
    await expect(openSealedDeviceApproval({ privateJwk: phone.privateJwk, sealed })).resolves.toBe(
      pairingUrl,
    );
    await expect(
      openSealedDeviceApproval({ privateJwk: other.privateJwk, sealed }),
    ).rejects.toThrow();
  });
});
