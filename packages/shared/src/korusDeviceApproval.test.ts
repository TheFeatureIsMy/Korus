// @effect-diagnostics globalCrypto:off -- tests WebCrypto compatibility and Hermes crypto-less environments.
import { hkdf } from "@noble/hashes/hkdf.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import {
  createDeviceApprovalKeyPair,
  type DeviceApprovalPrivateJwk,
  type DeviceApprovalPublicJwk,
  formatDeviceApprovalCode,
  generateDeviceApprovalCode,
  openSealedDeviceApproval,
  sealDeviceApproval,
  setDeviceApprovalRandomSource,
} from "./korusDeviceApproval.ts";

afterEach(() => {
  setDeviceApprovalRandomSource(null);
  vi.unstubAllGlobals();
});

async function webcryptoSeal(recipientPublicJwk: DeviceApprovalPublicJwk, pairingUrl: string) {
  const subtle = globalThis.crypto.subtle;
  const recipient = await subtle.importKey(
    "jwk",
    { ...recipientPublicJwk },
    { name: "ECDH", namedCurve: "P-256" },
    false,
    [],
  );
  const ephemeral = await subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, [
    "deriveBits",
  ]);
  const shared = await subtle.deriveBits(
    { name: "ECDH", public: recipient },
    ephemeral.privateKey,
    256,
  );
  const aesRaw = new Uint8Array(
    hkdf(
      sha256,
      new Uint8Array(shared),
      new Uint8Array(),
      new TextEncoder().encode("korus-device-approval-v1"),
      32,
    ),
  );
  const iv = globalThis.crypto.getRandomValues(new Uint8Array(12));
  const ciphertext = new Uint8Array(
    await subtle.encrypt(
      { name: "AES-GCM", iv },
      await subtle.importKey("raw", aesRaw, "AES-GCM", false, ["encrypt"]),
      new TextEncoder().encode(pairingUrl),
    ),
  );
  const publicRaw = new Uint8Array(await subtle.exportKey("raw", ephemeral.publicKey));
  const packed = new Uint8Array(publicRaw.length + iv.length + ciphertext.length);
  packed.set(publicRaw, 0);
  packed.set(iv, publicRaw.length);
  packed.set(ciphertext, publicRaw.length + iv.length);
  return Buffer.from(packed).toString("base64url");
}

async function webcryptoOpen(privateJwk: DeviceApprovalPrivateJwk, sealed: string) {
  const subtle = globalThis.crypto.subtle;
  const packed = Uint8Array.from(Buffer.from(sealed, "base64url"));
  const privateKey = await subtle.importKey(
    "jwk",
    { ...privateJwk },
    { name: "ECDH", namedCurve: "P-256" },
    false,
    ["deriveBits"],
  );
  const ephemeralPublic = await subtle.importKey(
    "raw",
    packed.subarray(0, 65),
    { name: "ECDH", namedCurve: "P-256" },
    false,
    [],
  );
  const shared = await subtle.deriveBits(
    { name: "ECDH", public: ephemeralPublic },
    privateKey,
    256,
  );
  const hkdfKey = await subtle.importKey("raw", shared, "HKDF", false, ["deriveBits"]);
  const aesRaw = await subtle.deriveBits(
    {
      name: "HKDF",
      hash: "SHA-256",
      salt: new Uint8Array(),
      info: new TextEncoder().encode("korus-device-approval-v1"),
    },
    hkdfKey,
    256,
  );
  const opened = await subtle.decrypt(
    { name: "AES-GCM", iv: packed.subarray(65, 77) },
    await subtle.importKey("raw", aesRaw, "AES-GCM", false, ["decrypt"]),
    packed.subarray(77),
  );
  return new TextDecoder().decode(opened);
}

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

  it("works on Hermes without global crypto using an injected random source", async () => {
    let counter = 0;
    setDeviceApprovalRandomSource((length) =>
      Uint8Array.from({ length }, () => (counter++ * 37 + 11) % 251),
    );
    vi.stubGlobal("crypto", undefined);

    const phone = await createDeviceApprovalKeyPair();
    const pairingUrl = "https://korus.novspaceai.xyz/e/desk-ab12/#token=abc";
    const sealed = await sealDeviceApproval({
      recipientPublicJwk: phone.publicJwk,
      pairingUrl,
    });
    await expect(openSealedDeviceApproval({ privateJwk: phone.privateJwk, sealed })).resolves.toBe(
      pairingUrl,
    );
    expect(generateDeviceApprovalCode()).toMatch(/^\d{6}$/);
  });

  it("interoperates with WebCrypto ECDH/HKDF/AES-GCM in both directions", async () => {
    const phone = await createDeviceApprovalKeyPair();
    const pairingUrl = "https://korus.novspaceai.xyz/e/desk-ab12/#token=cross-version";

    const webSealed = await webcryptoSeal(phone.publicJwk, pairingUrl);
    await expect(
      openSealedDeviceApproval({ privateJwk: phone.privateJwk, sealed: webSealed }),
    ).resolves.toBe(pairingUrl);

    const nobleSealed = await sealDeviceApproval({
      recipientPublicJwk: phone.publicJwk,
      pairingUrl,
    });
    await expect(webcryptoOpen(phone.privateJwk, nobleSealed)).resolves.toBe(pairingUrl);
  });
});
