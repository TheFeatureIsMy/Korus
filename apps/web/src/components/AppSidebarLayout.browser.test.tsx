import type { EnvironmentId } from "@t3tools/contracts";
import { page, userEvent } from "vite-plus/test/browser";
import { describe, expect, it, vi } from "vite-plus/test";

import { render } from "../../test/render";
import { dispatchMenuAction } from "../shortcuts/dispatcher";
import type { EnvironmentPresentation } from "../state/environments";

const harness = vi.hoisted(() => ({
  closeAppModal: vi.fn(),
  retryNow: vi.fn(async () => ({ _tag: "Success", value: undefined })),
  setEnabled: vi.fn(async () => ({ _tag: "Success", value: undefined })),
  dispatchCommandPalette: vi.fn(),
  paletteMounted: true,
  environment: null as EnvironmentPresentation | null,
}));

vi.mock(import("../state/server"), async (original) => {
  const actual = await original();
  const { Atom } = await import("effect/reactivity");
  const { compileResolvedKeybindingsConfig } = await import("@t3tools/shared/keybindings");
  const keybindings = compileResolvedKeybindingsConfig([
    { key: "mod+b", command: "sidebar.toggle", when: "!terminalFocus" },
    { key: "mod+,", command: "settings.toggle" },
  ]);
  return { ...actual, primaryServerKeybindingsAtom: Atom.make(keybindings) };
});
// The thread list needs live environments; the shortcut lives in the shell around it.
vi.mock(import("./Sidebar"), () => ({ default: (() => null) as never }));

vi.mock(import("./sidebar/mainAppLocation"), async (original) => ({
  ...(await original()),
  useCloseAppModal: () => harness.closeAppModal,
}));
vi.mock(import("../commandPaletteStore"), async (original) => ({
  ...(await original()),
  isCommandPaletteMounted: () => harness.paletteMounted,
  dispatchCommandPalette: harness.dispatchCommandPalette,
}));
vi.mock(import("../state/environments"), async (original) => ({
  ...(await original()),
  usePrimaryEnvironment: () => harness.environment,
}));
vi.mock(import("../state/use-atom-command"), async (original) => ({
  ...(await original()),
  useAtomCommand: (command: { readonly label?: string }) =>
    command.label === "environment-catalog:set-enabled"
      ? harness.setEnabled
      : command.label === "environment-catalog:retry-now"
        ? harness.retryNow
        : vi.fn(),
}));

import { AppSidebarLayout } from "./AppSidebarLayout";

function setupHarness(): Disposable {
  harness.closeAppModal.mockReset();
  harness.retryNow.mockClear();
  harness.setEnabled.mockClear();
  harness.dispatchCommandPalette.mockClear();
  harness.paletteMounted = true;
  harness.environment = null;
  return {
    [Symbol.dispose]() {
      harness.environment = null;
      harness.paletteMounted = true;
    },
  };
}

describe("sidebar toggle shortcut", () => {
  it("leaves the key to a focused terminal when its rule excludes terminalFocus", async () => {
    using _harness = setupHarness();
    await page.viewport(1280, 800);
    using _platform = vi.spyOn(navigator, "platform", "get").mockReturnValue("Linux x86_64");
    await using screen = await render(
      <AppSidebarLayout>
        <div data-terminal-owner="drawer">
          <textarea aria-label="Terminal input" />
        </div>
        <button type="button">Outside</button>
      </AppSidebarLayout>,
    );
    const wrapper = screen.container.querySelector('[data-slot="sidebar-wrapper"]')!;

    await userEvent.click(screen.getByRole("textbox", { name: "Terminal input" }));
    await userEvent.keyboard("{Control>}b{/Control}");
    expect(wrapper.getAttribute("data-sidebar-state")).toBe("expanded");

    await userEvent.click(screen.getByRole("button", { name: "Outside" }));
    await userEvent.keyboard("{Control>}b{/Control}");
    await vi.waitFor(() => expect(wrapper.getAttribute("data-sidebar-state")).toBe("collapsed"));
  });
});

describe("settings.toggle and desktop menu actions", () => {
  it("opens settings with mod+, and closes it when already on a settings route", async () => {
    using _harness = setupHarness();
    using _platform = vi.spyOn(navigator, "platform", "get").mockReturnValue("MacIntel");
    await using openScreen = await render(
      <AppSidebarLayout>
        <div>Content</div>
      </AppSidebarLayout>,
      { router: "/local/thread-1" },
    );
    const openNavigate = vi
      .spyOn(openScreen.router!, "navigate")
      .mockResolvedValue(undefined as never);

    await userEvent.keyboard("{Meta>},{/Meta}");
    expect(openNavigate).toHaveBeenCalledWith({ to: "/settings" });

    const repeatEvent = new KeyboardEvent("keydown", {
      key: ",",
      metaKey: true,
      repeat: true,
      bubbles: true,
      cancelable: true,
    });
    window.dispatchEvent(repeatEvent);
    expect(openNavigate).toHaveBeenCalledTimes(1);
    await openScreen.unmount();

    await using closeScreen = await render(
      <AppSidebarLayout>
        <div>Settings content</div>
      </AppSidebarLayout>,
      { router: "/settings/general" },
    );
    const closeNavigate = vi
      .spyOn(closeScreen.router!, "navigate")
      .mockResolvedValue(undefined as never);

    await userEvent.keyboard("{Meta>},{/Meta}");
    expect(harness.closeAppModal).toHaveBeenCalledTimes(1);
    expect(closeNavigate).not.toHaveBeenCalled();
  });

  it("toggles settings from the open-settings menu action and routes menu-only actions", async () => {
    using _harness = setupHarness();
    await using screen = await render(
      <AppSidebarLayout>
        <div>Content</div>
      </AppSidebarLayout>,
      { router: "/local/thread-1" },
    );
    const navigate = vi.spyOn(screen.router!, "navigate").mockResolvedValue(undefined as never);

    dispatchMenuAction("open-settings");
    expect(navigate).toHaveBeenCalledWith({ to: "/settings" });
    expect(harness.closeAppModal).not.toHaveBeenCalled();

    dispatchMenuAction("open-keybindings");
    expect(navigate).toHaveBeenCalledWith({ to: "/settings/keybindings" });

    dispatchMenuAction("commandPalette.toggle");
    expect(harness.dispatchCommandPalette).toHaveBeenCalledWith({
      _tag: "ToggleMode",
      mode: "command",
    });

    harness.paletteMounted = false;
    harness.dispatchCommandPalette.mockClear();
    dispatchMenuAction("commandPalette.toggle");
    expect(harness.dispatchCommandPalette).not.toHaveBeenCalled();
  });

  it("closes settings from open-settings when on /settings", async () => {
    using _harness = setupHarness();
    await using screen = await render(
      <AppSidebarLayout>
        <div>Settings</div>
      </AppSidebarLayout>,
      { router: "/settings/keybindings" },
    );
    const navigate = vi.spyOn(screen.router!, "navigate").mockResolvedValue(undefined as never);

    dispatchMenuAction("open-settings");
    expect(harness.closeAppModal).toHaveBeenCalledTimes(1);
    expect(navigate).not.toHaveBeenCalled();
  });
});

describe("global connection banner", () => {
  function offlineEnvironment(overrides: Record<string, unknown> = {}): EnvironmentPresentation {
    return {
      environmentId: "env-1" as EnvironmentId,
      label: "Build server",
      entry: { enabled: true },
      connection: { phase: "offline", error: null },
      ...overrides,
    } as unknown as EnvironmentPresentation;
  }

  it("stays hidden when connected or primary environment is missing", async () => {
    using _harness = setupHarness();
    await using screen = await render(
      <AppSidebarLayout>
        <div>Content</div>
      </AppSidebarLayout>,
    );
    expect(screen.container.querySelector('[data-testid="global-connection-banner"]')).toBeNull();

    harness.environment = offlineEnvironment({
      connection: { phase: "connected", error: null },
    });
    await screen.rerender(
      <AppSidebarLayout>
        <div>Content</div>
      </AppSidebarLayout>,
    );
    expect(screen.container.querySelector('[data-testid="global-connection-banner"]')).toBeNull();
  });

  it("shows offline status immediately and reconnects on click", async () => {
    using _harness = setupHarness();
    harness.environment = offlineEnvironment();
    await using screen = await render(
      <AppSidebarLayout>
        <div>Content</div>
      </AppSidebarLayout>,
    );

    const banner = screen.getByTestId("global-connection-banner");
    await expect.element(banner).toBeVisible();
    await expect.element(screen.getByText("Build server is offline")).toBeVisible();

    await screen.getByRole("button", { name: "Reconnect" }).click();
    expect(harness.retryNow).toHaveBeenCalledWith("env-1");
    expect(harness.setEnabled).not.toHaveBeenCalled();
  });

  it("re-enables a disabled environment instead of calling retryNow", async () => {
    using _harness = setupHarness();
    harness.environment = offlineEnvironment({ entry: { enabled: false } });
    await using screen = await render(
      <AppSidebarLayout>
        <div>Content</div>
      </AppSidebarLayout>,
    );

    await screen.getByRole("button", { name: "Reconnect" }).click();
    expect(harness.setEnabled).toHaveBeenCalledWith({ environmentId: "env-1", enabled: true });
    expect(harness.retryNow).not.toHaveBeenCalled();
  });

  it("shows device approval wait without grace delay and hides plain reconnecting during grace", async () => {
    using _harness = setupHarness();
    harness.environment = offlineEnvironment({
      connection: { phase: "reconnecting", error: null },
    });
    await using screen = await render(
      <AppSidebarLayout>
        <div>Content</div>
      </AppSidebarLayout>,
    );
    expect(screen.container.querySelector('[data-testid="global-connection-banner"]')).toBeNull();

    harness.environment = offlineEnvironment({
      connection: { phase: "reconnecting", error: null, awaitingApproval: true },
    });
    await screen.rerender(
      <AppSidebarLayout>
        <div>Content</div>
      </AppSidebarLayout>,
    );
    await expect
      .element(screen.getByText("Build server is waiting to approve this device"))
      .toBeVisible();
    await expect.element(screen.getByRole("button", { name: "Retry now" })).toBeVisible();
  });
});
