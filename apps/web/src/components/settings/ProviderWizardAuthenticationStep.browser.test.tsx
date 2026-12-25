import {
  EnvironmentId,
  ProviderDriverKind,
  ProviderInstanceId,
  type ServerProvider,
} from "@t3tools/contracts";
import { describe, expect, it, vi } from "vite-plus/test";

import { render } from "../../../test/render";

const state = vi.hoisted(() => ({ provider: null as ServerProvider | null }));

vi.mock("@effect/atom-react", async (original) => ({
  ...(await original()),
  useAtomValue: () => (state.provider ? [state.provider] : []),
}));

vi.mock("../../state/query", () => ({
  useEnvironmentQuery: () => ({
    data: { methods: [{ id: "oauth-personal", name: "Log in with Google" }] },
    error: null,
  }),
}));

vi.mock("./ProviderSetupSection", () => ({
  ProviderSetupSection: () => <div data-testid="setup-section" />,
}));

vi.mock("./ProviderAuthenticationSection", () => ({
  ProviderAuthenticationSection: () => <div data-testid="auth-section" />,
}));

import { ProviderWizardAuthenticationStep } from "./ProviderWizardAuthenticationStep";

const environmentId = EnvironmentId.make("local");
const instanceId = ProviderInstanceId.make("antigravity");

function provider(installed: boolean): ServerProvider {
  return {
    instanceId,
    driver: ProviderDriverKind.make("antigravity"),
    installed,
    enabled: true,
    version: "1.5.32",
    status: installed ? "ready" : "warning",
    auth: { status: "unauthenticated" },
    checkedAt: "2026-12-17T00:00:00.000Z",
    models: [],
    skills: [],
    slashCommands: [],
    setup: { canAuthenticate: true, canInstall: true },
  };
}

describe("ProviderWizardAuthenticationStep", () => {
  it("offers sign-in instead of runtime reinstall once the provider is installed", async () => {
    state.provider = provider(true);
    await using screen = await render(
      <ProviderWizardAuthenticationStep
        environmentId={environmentId}
        environmentLabel="Local device"
        instanceId={instanceId}
        onFinish={vi.fn()}
      />,
    );

    expect(screen.container.querySelector('[data-testid="setup-section"]')).toBeNull();
    expect(screen.container.querySelector('[data-testid="auth-section"]')).not.toBeNull();
  });

  it("still installs the runtime before sign-in when it is missing", async () => {
    state.provider = provider(false);
    await using screen = await render(
      <ProviderWizardAuthenticationStep
        environmentId={environmentId}
        environmentLabel="Local device"
        instanceId={instanceId}
        onFinish={vi.fn()}
      />,
    );

    expect(screen.container.querySelector('[data-testid="setup-section"]')).not.toBeNull();
    expect(screen.container.querySelector('[data-testid="auth-section"]')).toBeNull();
  });
});
