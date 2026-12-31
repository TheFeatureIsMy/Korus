import "~/index.css";

import { EnvironmentId } from "@t3tools/contracts";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import { render } from "../../../test/render";
import { AppAtomRegistryProvider } from "../../rpc/atomRegistry";
import { CompactComposerControlsMenu } from "./CompactComposerControlsMenu";
import { resolveRuntimeModeOption, runtimeModeOptions } from "./runtimeModeConfig";

const options = runtimeModeOptions.map((mode) => resolveRuntimeModeOption(mode));
const environmentId = EnvironmentId.make("env-overflow-test");

it("applies agent profiles from a labeled overflow submenu", async () => {
  const onApplyAgentProfile = vi.fn();
  await using screen = await render(
    <AppAtomRegistryProvider>
      <CompactComposerControlsMenu
        runtimeMode="approval-required"
        runtimeModeOptions={options}
        showPermissions={false}
        agentProfiles={[{ id: "profile-1", name: "Reviewer" }]}
        onApplyAgentProfile={onApplyAgentProfile}
        environmentId={environmentId}
        onRuntimeModeChange={() => {}}
      />
    </AppAtomRegistryProvider>,
    { router: false },
  );

  await screen.getByRole("button", { name: "More composer controls" }).click();
  const profilesTrigger = page.getByRole("menuitem", { name: "Agent profiles" });
  await expect.element(profilesTrigger).toBeVisible();
  await profilesTrigger.click();
  const profileItem = page.getByRole("menuitem", { name: "Reviewer" });
  await expect.element(profileItem).toBeVisible();
  await profileItem.click();
  expect(onApplyAgentProfile).toHaveBeenCalledTimes(1);
  expect(onApplyAgentProfile).toHaveBeenCalledWith("profile-1");
});

it("runs plugin actions from a labeled overflow submenu", async () => {
  const onSelectPluginAction = vi.fn();
  await using screen = await render(
    <AppAtomRegistryProvider>
      <CompactComposerControlsMenu
        runtimeMode="approval-required"
        runtimeModeOptions={options}
        showPermissions={false}
        pluginActions={[{ key: "plugin-1:check", label: "Run checks" }]}
        onSelectPluginAction={onSelectPluginAction}
        onRuntimeModeChange={() => {}}
      />
    </AppAtomRegistryProvider>,
    { router: false },
  );

  await screen.getByRole("button", { name: "More composer controls" }).click();
  const pluginTrigger = page.getByRole("menuitem", { name: "Plugin actions" });
  await expect.element(pluginTrigger).toBeVisible();
  await pluginTrigger.click();
  const actionItem = page.getByRole("menuitem", { name: "Run checks" });
  await expect.element(actionItem).toBeVisible();
  await actionItem.click();
  expect(onSelectPluginAction).toHaveBeenCalledTimes(1);
  expect(onSelectPluginAction).toHaveBeenCalledWith("plugin-1:check");
});

it("opens Workspace memory from its labeled overflow item without leaving a duplicate button", async () => {
  await using screen = await render(
    <AppAtomRegistryProvider>
      <CompactComposerControlsMenu
        runtimeMode="approval-required"
        runtimeModeOptions={options}
        showPermissions={false}
        environmentId={environmentId}
        onRuntimeModeChange={() => {}}
      />
    </AppAtomRegistryProvider>,
    { router: false },
  );

  await screen.getByRole("button", { name: "More composer controls" }).click();
  const memoryItem = page.getByRole("menuitem", { name: "Workspace memory" });
  await expect.element(memoryItem).toBeVisible();
  await memoryItem.click();

  await expect.element(page.getByRole("textbox", { name: "Filter memories" })).toBeVisible();
  expect(page.getByRole("menuitem", { name: "Workspace memory" }).query()).toBeNull();
  expect(page.getByRole("button", { name: "Workspace memory" }).elements()).toHaveLength(0);
});

it("disables permission choices in the overflow menu when permissionsDisabled is set", async () => {
  await using screen = await render(
    <CompactComposerControlsMenu
      runtimeMode="approval-required"
      runtimeModeOptions={options}
      showPermissions
      permissionsDisabled
      onRuntimeModeChange={() => {}}
    />,
    { router: false },
  );

  await screen.getByRole("button", { name: "More composer controls" }).click();
  const radio = page.getByRole("menuitemradio", { name: "Supervised" });
  await expect.element(radio).toBeVisible();
  expect(
    radio.element().getAttribute("aria-disabled") === "true" ||
      radio.element().hasAttribute("data-disabled"),
  ).toBe(true);
});
