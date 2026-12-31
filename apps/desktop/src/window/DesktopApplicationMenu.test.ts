import * as NodeServices from "@effect/platform-node/NodeServices";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { assert, describe, it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";

import type { DesktopUpdateCheckResult, DesktopUpdateState } from "@t3tools/contracts";
import * as Electron from "electron";
import { vi } from "vite-plus/test";

vi.mock("electron", () => ({
  webContents: { getAllWebContents: vi.fn(() => []), getFocusedWebContents: vi.fn() },
}));

import * as ElectronApp from "../electron/ElectronApp.ts";
import * as ElectronDialog from "../electron/ElectronDialog.ts";
import * as ElectronMenu from "../electron/ElectronMenu.ts";
import * as ElectronShell from "../electron/ElectronShell.ts";
import * as DesktopApplicationMenu from "./DesktopApplicationMenu.ts";
import * as DesktopConfig from "../app/DesktopConfig.ts";
import * as DesktopEnvironment from "../app/DesktopEnvironment.ts";
import * as DesktopUpdates from "../updates/DesktopUpdates.ts";
import { createInitialDesktopUpdateState } from "../updates/updateMachine.ts";
import * as DesktopWindow from "./DesktopWindow.ts";

const environmentInput = {
  dirname: "/repo/apps/desktop/dist-electron",
  homeDirectory: "/Users/alice",
  platform: "linux",
  processArch: "arm64",
  appVersion: "1.2.3",
  appPath: "/repo",
  isPackaged: false,
  resourcesPath: "/repo/resources",
  runningUnderArm64Translation: false,
} satisfies DesktopEnvironment.MakeDesktopEnvironmentInput;

const layerElectronApp = Layer.succeed(ElectronApp.ElectronApp, {
  metadata: Effect.die("unexpected metadata read"),
  name: Effect.succeed("T3 Code"),
  systemLocale: Effect.succeed("en-US"),
  preferredSystemLanguages: Effect.succeed(["en-US"]),
  whenReady: Effect.void,
  requestSingleInstanceLock: Effect.succeed(true),
  quit: Effect.void,
  exit: () => Effect.void,
  relaunch: () => Effect.void,
  setPath: () => Effect.void,
  setName: () => Effect.void,
  setAboutPanelOptions: () => Effect.void,
  setAppUserModelId: () => Effect.void,
  getAppMetrics: Effect.succeed([]),
  setAsDefaultProtocolClient: () => Effect.succeed(true),
  setDesktopName: () => Effect.void,
  setDockIcon: () => Effect.void,
  appendCommandLineSwitch: () => Effect.void,
  onBeforeQuitForUpdate: () => Effect.void,
  removeCommandLineSwitch: () => Effect.void,
  on: () => Effect.void,
} satisfies ElectronApp.ElectronApp["Service"]);

interface MenuServices {
  readonly checkResult?: DesktopUpdateCheckResult;
  readonly shownMessageBox?: Deferred.Deferred<Electron.MessageBoxOptions>;
  readonly openedExternalUrl?: Deferred.Deferred<string>;
  readonly openedLogs?: Deferred.Deferred<void>;
}

const layerElectronShell = (services: MenuServices) =>
  Layer.succeed(ElectronShell.ElectronShell, {
    openExternal: (url) =>
      (services.openedExternalUrl
        ? Deferred.succeed(services.openedExternalUrl, String(url)).pipe(Effect.asVoid)
        : Effect.void
      ).pipe(Effect.as(true)),
    openSystemSettings: () => Effect.succeed(true),
    openLogsDirectory: () =>
      (services.openedLogs ? Deferred.succeed(services.openedLogs, undefined) : Effect.void).pipe(
        Effect.as(true),
      ),
    copyText: () => Effect.void,
  } satisfies ElectronShell.ElectronShell["Service"]);

const layerElectronDialog = ({ shownMessageBox }: MenuServices) =>
  Layer.succeed(ElectronDialog.ElectronDialog, {
    pickFolder: () => Effect.succeedNone,
    pickFiles: () => Effect.succeed([]),
    showMessageBox: (options) =>
      (shownMessageBox ? Deferred.succeed(shownMessageBox, options) : Effect.void).pipe(
        Effect.as({ response: options.cancelId ?? 0, checkboxChecked: false }),
      ),
    showErrorBox: () => Effect.void,
  } satisfies ElectronDialog.ElectronDialog["Service"]);

const layerDesktopUpdates = ({ checkResult }: MenuServices) =>
  Layer.succeed(DesktopUpdates.DesktopUpdates, {
    getState: Effect.die("unexpected getState"),
    isActionActive: Effect.succeed(false),
    isInstallActive: Effect.succeed(false),
    subscribe: Effect.die("unexpected subscribe"),
    emitState: Effect.void,
    disabledReason: Effect.succeedNone,
    configure: Effect.void,
    setChannel: () => Effect.die("unexpected setChannel"),
    check: () => (checkResult ? Effect.succeed(checkResult) : Effect.die("unexpected check")),
    download: Effect.die("unexpected download"),
    install: Effect.die("unexpected install"),
    installPrepared: () => Effect.die("unexpected installPrepared"),
  } satisfies DesktopUpdates.DesktopUpdates["Service"]);

const layerDesktopWindow = (selectedAction: Deferred.Deferred<string>) =>
  Layer.succeed(DesktopWindow.DesktopWindow, {
    createMain: Effect.die("unexpected createMain"),
    ensureMain: Effect.die("unexpected ensureMain"),
    revealOrCreateMain: Effect.die("unexpected revealOrCreateMain"),
    activate: Effect.void,
    createMainIfBackendReady: Effect.void,
    showConnectingSplash: Effect.void,
    handleBackendReady: () => Effect.void,
    handleBackendNotReady: Effect.void,
    flushMainWindowBounds: Effect.void,
    prepareCaptureReveal: Effect.void,
    dispatchMenuAction: (action) => Deferred.succeed(selectedAction, action).pipe(Effect.asVoid),
    dispatchSnapShotEvent: () => Effect.void,
    zoomMain: (direction) =>
      Deferred.succeed(selectedAction, `zoom-${direction}`).pipe(Effect.asVoid),
    runMainContentsCommand: (command) =>
      Deferred.succeed(selectedAction, `main-${command}`).pipe(Effect.asVoid),
    syncAppearance: Effect.void,
  } satisfies DesktopWindow.DesktopWindow["Service"]);

const layerElectronMenu = (
  applicationMenuTemplate: Deferred.Deferred<readonly Electron.MenuItemConstructorOptions[]>,
  platform: NodeJS.Platform,
) =>
  Layer.effect(
    ElectronMenu.ElectronMenu,
    ElectronMenu.make.pipe(
      Effect.map((menu) => ({
        ...menu,
        setApplicationMenu: (template: readonly Electron.MenuItemConstructorOptions[]) =>
          Deferred.succeed(applicationMenuTemplate, template).pipe(Effect.asVoid),
      })),
    ),
  ).pipe(Layer.provide(Layer.succeed(HostProcess.Platform, platform)));

const configureMenu = (
  selectedAction: Deferred.Deferred<string>,
  applicationMenuTemplate: Deferred.Deferred<readonly Electron.MenuItemConstructorOptions[]>,
  environment: Partial<DesktopEnvironment.MakeDesktopEnvironmentInput> = {},
  services: MenuServices = {},
  configEnv: Readonly<Record<string, string | undefined>> = {},
) =>
  Effect.gen(function* () {
    const menu = yield* DesktopApplicationMenu.DesktopApplicationMenu;
    yield* menu.configure;
  }).pipe(
    Effect.provide(
      DesktopApplicationMenu.layer.pipe(
        Layer.provideMerge(
          layerElectronMenu(
            applicationMenuTemplate,
            environment.platform ?? environmentInput.platform,
          ),
        ),
        Layer.provideMerge(layerDesktopWindow(selectedAction)),
        Layer.provideMerge(layerDesktopUpdates(services)),
        Layer.provideMerge(layerElectronDialog(services)),
        Layer.provideMerge(layerElectronShell(services)),
        Layer.provideMerge(layerElectronApp),
        Layer.provideMerge(
          DesktopEnvironment.layer({ ...environmentInput, ...environment }).pipe(
            Layer.provide(Layer.mergeAll(NodeServices.layer, DesktopConfig.layerTest(configEnv))),
          ),
        ),
      ),
    ),
  );

const checkForUpdatesFromMacMenu = (state: Partial<DesktopUpdateState>) =>
  Effect.gen(function* () {
    const applicationMenuTemplate =
      yield* Deferred.make<readonly Electron.MenuItemConstructorOptions[]>();
    const shownMessageBox = yield* Deferred.make<Electron.MessageBoxOptions>();
    yield* configureMenu(
      yield* Deferred.make<string>(),
      applicationMenuTemplate,
      { platform: "darwin" },
      {
        checkResult: {
          checked: true,
          state: {
            ...createInitialDesktopUpdateState(
              "0.1.5",
              { hostArch: "arm64", appArch: "arm64", runningUnderArm64Translation: false },
              "latest",
            ),
            enabled: true,
            ...state,
          },
        },
        shownMessageBox,
      },
    );

    const appMenu = (yield* Deferred.await(applicationMenuTemplate))[0];
    if (!Array.isArray(appMenu?.submenu)) {
      throw new Error("Expected the macOS app menu submenu to be an array.");
    }
    const checkForUpdates = appMenu.submenu.find((item) => item.label === "Check for Updates...");
    if (typeof checkForUpdates?.click !== "function") {
      throw new Error("Expected Check for Updates... menu item to have a click handler.");
    }

    // Every stub completes synchronously, so the menu action has finished when click returns.
    checkForUpdates.click(
      {} as Electron.MenuItem,
      {} as Electron.BrowserWindow,
      {} as KeyboardEvent,
    );
    const dialog = yield* Deferred.poll(shownMessageBox);
    if (Option.isNone(dialog)) {
      throw new Error("Check for Updates... finished without showing any dialog.");
    }
    return yield* dialog.value;
  });

const findMenuSubmenu = (
  template: readonly Electron.MenuItemConstructorOptions[],
  label: string,
): Electron.MenuItemConstructorOptions[] => {
  const menu = template.find((item) => item.label === label);
  if (!menu || !Array.isArray(menu.submenu)) {
    throw new Error(`Expected ${label} menu submenu to be an array.`);
  }
  return menu.submenu;
};

const clickMenuItem = (item: Electron.MenuItemConstructorOptions | undefined) => {
  if (typeof item?.click !== "function") {
    throw new Error(`Expected menu item "${item?.label}" to have a click handler.`);
  }
  const click = item.click;
  return (window?: Electron.BaseWindow) => {
    click({} as Electron.MenuItem, window, {} as KeyboardEvent);
  };
};

const pressPasteAsText = (
  template: readonly Electron.MenuItemConstructorOptions[],
): ((focused: object) => void) => {
  const editMenu = template.find((item) => item.label === "Edit");
  if (!Array.isArray(editMenu?.submenu)) {
    throw new Error("Expected Edit menu submenu to be an array.");
  }
  const pasteAsTextItem = editMenu.submenu.find((item) => item.label === "Paste as Text");
  assert.equal(pasteAsTextItem?.accelerator, "CmdOrCtrl+Shift+V");
  const click = pasteAsTextItem?.click;
  if (typeof click !== "function") {
    throw new Error("Expected Paste as Text menu item to have a click handler.");
  }
  return (focused) => {
    using _focused = vi
      .spyOn(Electron.webContents, "getFocusedWebContents")
      .mockReturnValue(focused as Electron.WebContents);
    click({} as Electron.MenuItem, undefined, {
      triggeredByAccelerator: true,
    } as unknown as KeyboardEvent);
  };
};

describe("DesktopApplicationMenu", () => {
  it.effect.each(["linux"] as const)(
    "leaves the %s accelerator to Chromium instead of injecting a paste",
    (platform) =>
      Effect.gen(function* () {
        const selectedAction = yield* Deferred.make<string>();
        const applicationMenuTemplate =
          yield* Deferred.make<readonly Electron.MenuItemConstructorOptions[]>();

        yield* configureMenu(selectedAction, applicationMenuTemplate, { platform });

        const focused = { isDestroyed: () => false, pasteAndMatchStyle: vi.fn() };
        pressPasteAsText(yield* Deferred.await(applicationMenuTemplate))(focused);
        assert.equal(focused.pasteAndMatchStyle.mock.calls.length, 0);
        assert.isFalse(yield* Deferred.isDone(selectedAction));
      }),
  );

  it.effect("pastes natively and synchronously for the macOS accelerator", () =>
    Effect.gen(function* () {
      const selectedAction = yield* Deferred.make<string>();
      const applicationMenuTemplate =
        yield* Deferred.make<readonly Electron.MenuItemConstructorOptions[]>();

      yield* configureMenu(selectedAction, applicationMenuTemplate, { platform: "darwin" });
      const press = pressPasteAsText(yield* Deferred.await(applicationMenuTemplate));

      const host = { isDestroyed: () => false, pasteAndMatchStyle: vi.fn() };
      press(host);
      assert.equal(host.pasteAndMatchStyle.mock.calls.length, 1);

      // Electron reports a mounted preview guest as focused while the host's composer has focus.
      const guest = {
        isDestroyed: () => false,
        pasteAndMatchStyle: vi.fn(),
        hostWebContents: host,
      };
      press(guest);
      assert.equal(host.pasteAndMatchStyle.mock.calls.length, 2);
      assert.equal(guest.pasteAndMatchStyle.mock.calls.length, 0);
      assert.isFalse(yield* Deferred.isDone(selectedAction));
    }),
  );

  it.effect("registers macOS command-plus once and routes it through main-window zoom", () =>
    Effect.gen(function* () {
      const selectedAction = yield* Deferred.make<string>();
      const applicationMenuTemplate =
        yield* Deferred.make<readonly Electron.MenuItemConstructorOptions[]>();

      yield* configureMenu(selectedAction, applicationMenuTemplate, { platform: "darwin" });

      const template = yield* Deferred.await(applicationMenuTemplate);
      const viewMenu = template.find((item) => item.label === "View");
      assert.isDefined(viewMenu);
      if (!Array.isArray(viewMenu.submenu)) {
        throw new Error("Expected View menu submenu to be an array.");
      }

      assert.isUndefined(
        viewMenu.submenu.find((item) =>
          ["zoom", "reload", "devtools"].some((role) => item.role?.toLowerCase().includes(role)),
        ),
      );

      const shiftedEqual = viewMenu.submenu.filter(
        (item) => item.accelerator === "CmdOrCtrl+Shift+=",
      );
      assert.lengthOf(shiftedEqual, 1);
      assert.lengthOf(
        viewMenu.submenu.filter((item) => item.accelerator === "CmdOrCtrl+numadd"),
        1,
      );
      const zoomIn = shiftedEqual[0];
      assert.isDefined(zoomIn);
      assert.isFalse(zoomIn.visible);
      if (typeof zoomIn.click !== "function") {
        throw new Error("Expected Zoom In menu item to have a click handler.");
      }

      zoomIn.click({} as Electron.MenuItem, {} as Electron.BrowserWindow, {} as KeyboardEvent);
      assert.equal(yield* Deferred.await(selectedAction), "zoom-in");
    }),
  );

  it.effect("never binds Cmd/Ctrl+W in menus and keeps a close role off macOS only", () =>
    Effect.gen(function* () {
      for (const platform of ["darwin", "linux", "win32"] as const) {
        const applicationMenuTemplate =
          yield* Deferred.make<readonly Electron.MenuItemConstructorOptions[]>();
        yield* configureMenu(yield* Deferred.make<string>(), applicationMenuTemplate, {
          platform,
        });

        const template = yield* Deferred.await(applicationMenuTemplate);
        const items: Electron.MenuItemConstructorOptions[] = [];
        const collect = (menuItems: readonly Electron.MenuItemConstructorOptions[]) => {
          for (const item of menuItems) {
            items.push(item);
            if (Array.isArray(item.submenu)) collect(item.submenu);
          }
        };
        collect(template);

        assert.isUndefined(
          items.find((item) => item.accelerator === "CmdOrCtrl+W"),
          platform,
        );
        assert.isUndefined(
          items.find((item) => item.role === "windowMenu"),
          platform,
        );
        assert.isUndefined(
          items.find((item) => item.label === "Close Developer Tools"),
          platform,
        );

        const fileSubmenu = findMenuSubmenu(template, "File");
        const windowSubmenu = findMenuSubmenu(template, "Window");
        if (platform === "darwin") {
          assert.isUndefined(
            items.find((item) => item.role === "close"),
            platform,
          );
          const fileClose = fileSubmenu.find((item) => item.label === "Close Window");
          assert.equal(fileClose?.accelerator, "CmdOrCtrl+Shift+W");
          assert.isUndefined(fileClose?.role);

          const windowClose = windowSubmenu.find((item) => item.label === "Close Window");
          assert.isUndefined(windowClose?.accelerator);
          assert.isUndefined(windowClose?.role);
          assert.deepEqual(
            windowSubmenu.map((item) => item.role ?? item.label ?? item.type),
            ["minimize", "zoom", "separator", "Close Window", "separator", "front"],
          );

          for (const closeItem of [fileClose, windowClose]) {
            const targetWindow = { close: vi.fn() };
            clickMenuItem(closeItem)(targetWindow as unknown as Electron.BaseWindow);
            assert.equal(targetWindow.close.mock.calls.length, 1);
          }
        } else {
          assert.isDefined(
            windowSubmenu.find((item) => item.role === "close"),
            platform,
          );
          assert.isDefined(
            fileSubmenu.find((item) => item.role === "quit"),
            platform,
          );
        }
      }
    }),
  );

  it.effect("puts Toggle Sidebar and Command Palette at the top of View", () =>
    Effect.gen(function* () {
      for (const platform of ["darwin", "linux"] as const) {
        const selectedAction = yield* Deferred.make<string>();
        const applicationMenuTemplate =
          yield* Deferred.make<readonly Electron.MenuItemConstructorOptions[]>();
        yield* configureMenu(selectedAction, applicationMenuTemplate, { platform });

        const viewSubmenu = findMenuSubmenu(yield* Deferred.await(applicationMenuTemplate), "View");
        const toggleSidebar = viewSubmenu[0];
        const commandPalette = viewSubmenu[1];

        assert.equal(toggleSidebar?.label, "Toggle Sidebar");
        assert.equal(
          toggleSidebar?.accelerator,
          platform === "darwin" ? "Ctrl+Cmd+S" : "Ctrl+Shift+B",
        );
        assert.equal(commandPalette?.label, "Command Palette");
        if (platform === "darwin") {
          assert.equal(commandPalette?.accelerator, "CmdOrCtrl+K");
          assert.isFalse(commandPalette?.registerAccelerator);
        } else {
          assert.isUndefined(commandPalette?.accelerator);
        }
      }

      for (const [label, expectedAction] of [
        ["Toggle Sidebar", "sidebar.toggle"],
        ["Command Palette", "commandPalette.toggle"],
      ] as const) {
        const selectedAction = yield* Deferred.make<string>();
        const applicationMenuTemplate =
          yield* Deferred.make<readonly Electron.MenuItemConstructorOptions[]>();
        yield* configureMenu(selectedAction, applicationMenuTemplate, { platform: "darwin" });
        const viewSubmenu = findMenuSubmenu(yield* Deferred.await(applicationMenuTemplate), "View");
        clickMenuItem(viewSubmenu.find((item) => item.label === label))();
        assert.equal(yield* Deferred.await(selectedAction), expectedAction);
      }
    }),
  );

  it.effect(
    "only includes Reload, Force Reload, and Developer Tools at the bottom of View in development",
    () =>
      Effect.gen(function* () {
        const devLabels = ["Reload", "Force Reload", "Toggle Developer Tools"];
        for (const { environment, configEnv, included } of [
          { environment: { isPackaged: true }, configEnv: {}, included: false },
          { environment: { isPackaged: false }, configEnv: {}, included: true },
          {
            environment: { isPackaged: true },
            configEnv: { VITE_DEV_SERVER_URL: "http://127.0.0.1:5733" },
            included: true,
          },
        ] as const) {
          const applicationMenuTemplate =
            yield* Deferred.make<readonly Electron.MenuItemConstructorOptions[]>();
          yield* configureMenu(
            yield* Deferred.make<string>(),
            applicationMenuTemplate,
            environment,
            {},
            configEnv,
          );

          const viewSubmenu = findMenuSubmenu(
            yield* Deferred.await(applicationMenuTemplate),
            "View",
          );
          for (const label of devLabels) {
            const item = viewSubmenu.find((entry) => entry.label === label);
            if (included) assert.isDefined(item, label);
            else assert.isUndefined(item, label);
          }
          if (included) {
            assert.deepEqual(
              viewSubmenu.slice(-4).map((item) => item.label ?? item.type),
              ["separator", ...devLabels],
            );
            assert.equal(
              viewSubmenu.find((entry) => entry.label === "Reload")?.accelerator,
              "CmdOrCtrl+R",
            );
          }
        }
      }),
  );

  it.effect("builds Help from shortcuts, Korus links, logs, and off-macOS update checks", () =>
    Effect.gen(function* () {
      for (const platform of ["darwin", "linux"] as const) {
        const applicationMenuTemplate =
          yield* Deferred.make<readonly Electron.MenuItemConstructorOptions[]>();
        yield* configureMenu(yield* Deferred.make<string>(), applicationMenuTemplate, {
          platform,
        });

        const helpSubmenu = findMenuSubmenu(yield* Deferred.await(applicationMenuTemplate), "Help");
        assert.deepEqual(
          helpSubmenu.map((item) => item.label ?? item.type),
          [
            "Keyboard Shortcuts",
            "Korus Documentation",
            "Report an Issue",
            "Open Logs",
            ...(platform === "darwin" ? [] : ["separator", "Check for Updates..."]),
          ],
        );
        assert.isUndefined(helpSubmenu.find((item) => item.accelerator !== undefined));
      }

      const clickHelp = <A>(
        label: string,
        selectDeferred: (outcome: {
          readonly selectedAction: Deferred.Deferred<string>;
          readonly openedExternalUrl: Deferred.Deferred<string>;
          readonly openedLogs: Deferred.Deferred<void>;
        }) => Deferred.Deferred<A>,
      ) =>
        Effect.gen(function* () {
          const selectedAction = yield* Deferred.make<string>();
          const openedExternalUrl = yield* Deferred.make<string>();
          const openedLogs = yield* Deferred.make<void>();
          const applicationMenuTemplate =
            yield* Deferred.make<readonly Electron.MenuItemConstructorOptions[]>();
          yield* configureMenu(
            selectedAction,
            applicationMenuTemplate,
            { platform: "darwin" },
            { openedExternalUrl, openedLogs },
          );
          const helpSubmenu = findMenuSubmenu(
            yield* Deferred.await(applicationMenuTemplate),
            "Help",
          );
          clickMenuItem(helpSubmenu.find((item) => item.label === label))();
          return yield* Deferred.await(
            selectDeferred({ selectedAction, openedExternalUrl, openedLogs }),
          ).pipe(Effect.timeout("5 seconds"));
        });

      assert.equal(
        yield* clickHelp("Keyboard Shortcuts", (outcome) => outcome.selectedAction),
        "open-keybindings",
      );
      assert.equal(
        yield* clickHelp("Korus Documentation", (outcome) => outcome.openedExternalUrl),
        "https://github.com/TheFeatureIsMy/Korus",
      );
      assert.equal(
        yield* clickHelp("Report an Issue", (outcome) => outcome.openedExternalUrl),
        "https://github.com/TheFeatureIsMy/Korus/issues",
      );
      assert.isUndefined(yield* clickHelp("Open Logs", (outcome) => outcome.openedLogs));
    }),
  );
  it.effect("tells the user which update the menu check found", () =>
    Effect.gen(function* () {
      const dialog = yield* checkForUpdatesFromMacMenu({
        status: "available",
        availableVersion: "0.1.7",
      });
      assert.include(`${dialog.title ?? ""} ${dialog.message} ${dialog.detail ?? ""}`, "0.1.7");
    }),
  );
});
