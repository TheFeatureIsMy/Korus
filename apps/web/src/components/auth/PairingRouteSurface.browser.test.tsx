import type { AuthSessionState } from "@t3tools/contracts";
import { AsyncResult } from "effect/reactivity";
import { describe, expect, it, vi } from "vite-plus/test";

import { render } from "../../../test/render";

const state = vi.hoisted(() => ({ connect: vi.fn(), submitCredential: vi.fn() }));

vi.mock("../../connection/onboarding", () => ({ connectPairing: {} }));
vi.mock("../../state/use-atom-command", () => ({ useAtomCommand: () => state.connect }));
vi.mock("../../environments/primary", () => ({
  peekPairingTokenFromUrl: () => null,
  stripPairingTokenFromUrl: () => undefined,
  submitServerAuthCredential: (credential: string) => state.submitCredential(credential),
}));
vi.mock("../../hostedPairing", () => ({
  readHostedPairingRequest: () => ({ host: "backend.example.com", token: "one-time", label: "" }),
}));

import {
  HostedPairingRouteSurface,
  PairingRouteSurface,
  extractPairingCredential,
} from "./PairingRouteSurface";

it("sends a link's pairing token only after the user confirms the backend", async () => {
  state.connect.mockReset();
  state.connect.mockResolvedValue(AsyncResult.success(undefined));
  await using screen = await render(<HostedPairingRouteSurface />);

  await expect.element(screen.getByText("https://backend.example.com")).toBeVisible();
  expect(state.connect).not.toHaveBeenCalled();

  await screen.getByRole("button", { name: "Add backend" }).click();
  await vi.waitFor(() =>
    expect(state.connect).toHaveBeenCalledExactlyOnceWith({
      host: "backend.example.com",
      pairingCode: "one-time",
    }),
  );
});

describe("extractPairingCredential", () => {
  it("reads token from query, fragment, and bare params, and keeps plain tokens", () => {
    expect(extractPairingCredential("https://example.test/pair#token=abc%2B123")).toBe("abc+123");
    expect(extractPairingCredential("https://example.test/pair?token=tok-2")).toBe("tok-2");
    expect(extractPairingCredential("/pair#token=frag-9")).toBe("frag-9");
    expect(extractPairingCredential("#token=hash-7")).toBe("hash-7");
    expect(extractPairingCredential("token=param-4")).toBe("param-4");
    expect(extractPairingCredential("  plain-token-123  ")).toBe("plain-token-123");
  });
});

describe("PairingRouteSurface", () => {
  it("submits the token extracted from a pasted pairing link", async () => {
    state.submitCredential.mockReset();
    state.submitCredential.mockResolvedValue(undefined);
    const onAuthenticated = vi.fn();
    await using screen = await render(
      <PairingRouteSurface
        auth={{ bootstrapMethods: ["one-time-token"] } as unknown as AuthSessionState["auth"]}
        onAuthenticated={onAuthenticated}
      />,
    );

    await screen
      .getByRole("textbox", { name: "Pairing token" })
      .fill("https://example.test/pair#token=from-url-token");
    await screen.getByRole("button", { name: "Continue" }).click();

    await vi.waitFor(() => expect(onAuthenticated).toHaveBeenCalledOnce());
    expect(state.submitCredential).toHaveBeenCalledExactlyOnceWith("from-url-token");
  });

  it("submits a plain pasted token unchanged", async () => {
    state.submitCredential.mockReset();
    state.submitCredential.mockResolvedValue(undefined);
    const onAuthenticated = vi.fn();
    await using screen = await render(
      <PairingRouteSurface
        auth={{ bootstrapMethods: ["one-time-token"] } as unknown as AuthSessionState["auth"]}
        onAuthenticated={onAuthenticated}
      />,
    );

    await screen.getByRole("textbox", { name: "Pairing token" }).fill("plain-secret-456");
    await screen.getByRole("button", { name: "Continue" }).click();

    await vi.waitFor(() => expect(onAuthenticated).toHaveBeenCalledOnce());
    expect(state.submitCredential).toHaveBeenCalledExactlyOnceWith("plain-secret-456");
  });
});
