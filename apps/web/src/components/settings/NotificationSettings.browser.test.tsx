import { RegistryProvider } from "@effect/atom-react";
import { expect, it, vi } from "vite-plus/test";

import { render, stubGlobal } from "../../../test/render";
import { NotificationSettings } from "./NotificationSettings";

const settingsState = vi.hoisted(() => ({
  mode: "notifications",
  updateSettings: vi.fn(),
}));

vi.mock(import("./useScopedSettings"), async (original) => ({
  ...(await original()),
  useScopedSettings: ((selector: (settings: { notificationMode: string }) => unknown) =>
    selector({ notificationMode: settingsState.mode })) as never,
  useUpdateScopedSettings: () => settingsState.updateSettings,
}));

it("shows granted status without an enable button when permission is already granted", async () => {
  settingsState.updateSettings.mockReset();
  const requestPermission = vi.fn(async () => "granted" as const);
  using _stub = stubGlobal("Notification", { permission: "granted", requestPermission });
  await using screen = await render(
    <RegistryProvider>
      <NotificationSettings />
    </RegistryProvider>,
  );

  await expect
    .element(screen.getByText("Notifications are allowed for Korus in this browser."))
    .toBeVisible();
  expect(requestPermission).not.toHaveBeenCalled();
  await expect
    .element(screen.getByRole("button", { name: "Enable notifications" }))
    .not.toBeInTheDocument();
});

it("explains denied permission and refreshes the row when Enable notifications grants access", async () => {
  let current: NotificationPermission = "denied";
  const requestPermission = vi.fn(async () => {
    current = "granted";
    return current;
  });
  const notification = {
    get permission() {
      return current;
    },
    requestPermission,
  };
  using _stub = stubGlobal("Notification", notification);
  await using screen = await render(
    <RegistryProvider>
      <NotificationSettings />
    </RegistryProvider>,
  );

  await expect.element(screen.getByText(/Notifications are blocked for Korus/u)).toBeVisible();
  await screen.getByRole("button", { name: "Enable notifications" }).click();

  expect(requestPermission).toHaveBeenCalledTimes(1);
  await expect
    .element(screen.getByText("Notifications are allowed for Korus in this browser."))
    .toBeVisible();
  await expect
    .element(screen.getByRole("button", { name: "Enable notifications" }))
    .not.toBeInTheDocument();
});

it("explains default permission and keeps guidance when the prompt is dismissed", async () => {
  const requestPermission = vi.fn(async () => "default" as NotificationPermission);
  using _stub = stubGlobal("Notification", { permission: "default", requestPermission });
  await using screen = await render(
    <RegistryProvider>
      <NotificationSettings />
    </RegistryProvider>,
  );

  await expect.element(screen.getByText(/Notifications are not allowed yet/u)).toBeVisible();
  await screen.getByRole("button", { name: "Enable notifications" }).click();

  expect(requestPermission).toHaveBeenCalledTimes(1);
  await expect.element(screen.getByText(/Notifications are not allowed yet/u)).toBeVisible();
  await expect.element(screen.getByRole("button", { name: "Enable notifications" })).toBeEnabled();
});
