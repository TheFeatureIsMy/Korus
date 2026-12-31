import type { EnvironmentId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";
import { mFallback, type Msg } from "gt-react";

import type { SidebarProjectSnapshot } from "../../sidebarProjectGrouping";
import { resolveSettingsScope } from "./settingsScope";
import {
  activeSettingsSectionTabPath,
  filterAvailableSettingsSearchItems,
  getSettingsItemRequiredScope,
  isSettingsSearchScopeAvailable,
  movedSettingsPath,
  searchSettings,
  sectionForPath,
  settingsNavGroups,
  settingsSearchTargetScopeSearch,
  SETTINGS_SECTIONS,
  type SettingsSearchItem,
} from "./settingsSearch";

const ITEMS: ReadonlyArray<SettingsSearchItem> = [
  {
    id: "word-wrap",
    title: "Word wrap",
    to: "/settings/general",
    searchTerms: ["long lines in code previews"],
  },
  {
    id: "network-access",
    title: "Network access",
    to: "/settings/access",
    searchTerms: ["remote pairing backend"],
  },
  {
    id: "providers",
    title: "Providers",
    to: "/settings/providers",
    searchTerms: ["claude codex agents"],
  },
  {
    id: "provider-updates",
    title: "Update checks",
    to: "/settings/general",
  },
  {
    id: "automatic-updates",
    title: "Automatic updates",
    to: "/settings/general",
  },
];

describe("searchSettings", () => {
  it("matches titles, sections, and remembered setting details", () => {
    expect(searchSettings("word", ITEMS).map((item) => item.id)).toEqual(["word-wrap"]);
    expect(searchSettings("network", ITEMS).map((item) => item.id)).toEqual(["network-access"]);
    expect(searchSettings("remote", ITEMS).map((item) => item.id)).toEqual(["network-access"]);
    expect(searchSettings("claude", ITEMS).map((item) => item.id)).toEqual(["providers"]);
    expect(searchSettings("long lines", ITEMS).map((item) => item.id)).toEqual(["word-wrap"]);
    const spanish = (message: string | Msg) =>
      message === "Word wrap" ? "Ajuste de línea" : mFallback(message);
    expect(searchSettings("ajuste", ITEMS, spanish).map((item) => item.id)).toEqual(["word-wrap"]);
    const sourceControlItems: ReadonlyArray<SettingsSearchItem> = [
      { id: "commit-style", title: "Commit style", to: "/settings/source-control" },
    ];
    const translate = (message: string | Msg) =>
      message === "Source control & diffs" ? "Källkod och diffar" : mFallback(message);
    expect(
      searchSettings("Källkod diffar", sourceControlItems, translate).map((i) => i.id),
    ).toEqual(["commit-style"]);
    expect(searchSettings("Models Accounts", ITEMS).map((item) => item.id)).toEqual(["providers"]);
    for (const query of ["fallback", "fallback agent", "fallback model"]) {
      expect(searchSettings(query)[0]).toMatchObject({
        id: "fallback-model",
        to: "/settings/threads",
        scope: "environment-defaults",
      });
    }
  });

  it("always keeps Secrets and Extensions & MCP reachable in sections and search", () => {
    for (const enabled of [false, true]) {
      for (const secretsAvailable of [false, true]) {
        const navPaths = settingsNavGroups(secretsAvailable, enabled).flatMap(
          (group) => group.paths,
        );
        expect(navPaths).toHaveLength(9);
        expect(navPaths).toContain("/settings/connections");
        expect(navPaths).toContain("/settings/tools");
        expect(sectionForPath("/settings/secrets")?.tabs).toContain("/settings/secrets");
      }
      const searchPaths = searchSettings(
        "mcp",
        filterAvailableSettingsSearchItems({
          hasCloudPublicConfig: false,
          hasEnvironment: true,
          hasProviderSettingsEnvironment: true,
          canManageLocalBackend: false,
          isWslSettingsRowVisible: false,
          hasThreadAutoSettlement: false,
          hasMcpGatewayEnvironment: enabled,
        }),
      ).map((item) => item.to);
      expect(searchPaths.includes("/settings/tools")).toBe(true);
    }
  });

  it("matches query words across fields and ranks the strongest result first", () => {
    expect(searchSettings("pairing remote", ITEMS).map((item) => item.id)).toEqual([
      "network-access",
    ]);
    expect(searchSettings("remote pairing")[0]?.id).toBe("network-access");
    expect(
      searchSettings("remote pairing")
        .slice(0, 4)
        .map((item) => item.id),
    ).toContain("connections-environment");
  });

  it("hides settings whose controls are unavailable", () => {
    const available = filterAvailableSettingsSearchItems({
      hasCloudPublicConfig: false,
      hasEnvironment: false,
      hasProviderSettingsEnvironment: false,
      canManageLocalBackend: false,
      isWslSettingsRowVisible: false,
      hasThreadAutoSettlement: false,
    });

    const gatedIds = new Set<string>([
      "follow-change-request-templates",
      "git-fetch-interval",
      "network-access",
      "publish-agent-activity",
      "provider-health-check-interval",
      "source-control-writer-model",
      "review-guide-model",
      "review-guide-instructions",
      "source-control-writing-style",
      "t3-connect",
      "hold-webhooks-while-offline",
      "tailscale-https",
      "wsl-backend",
      "auto-settle-inactive-threads",
      "auto-settle-merged-threads",
      "days-before-auto-settle",
      "linked-environments",
      "agent-feedback",
    ]);
    expect(available.map((item) => item.id).filter((id) => gatedIds.has(id))).toEqual([]);
  });

  it("finds keybinding commands by label, command id, and default key", () => {
    expect(searchSettings("toggle sidebar")[0]?.id).toBe("keybinding-sidebar.toggle");
    expect(searchSettings("sidebar.toggle")[0]?.id).toBe("keybinding-sidebar.toggle");
    expect(searchSettings("mod+b")[0]?.id).toBe("keybinding-sidebar.toggle");
    expect(searchSettings("copy link")[0]).toMatchObject({
      id: "keybinding-thread.copyReference",
      to: "/settings/keybindings",
    });
  });
});

describe("settings sections", () => {
  it("defines nine flat sections with non-redirecting canonical paths and tabs", () => {
    expect(SETTINGS_SECTIONS.map((section) => section.canonicalPath)).toEqual([
      "/settings/general",
      "/settings/appearance",
      "/settings/providers",
      "/settings/tools",
      "/settings/scheduled-tasks",
      "/settings/connections",
      "/settings/projects",
      "/settings/keybindings",
      "/settings/maintenance",
    ]);
    expect(SETTINGS_SECTIONS.map((section) => section.label)).toEqual([
      "General",
      "Appearance",
      "Models & Accounts",
      "Tools & Memory",
      "Automations",
      "Environments & Access",
      "Projects & Code",
      "Keybindings",
      "System",
    ]);
    for (const section of SETTINGS_SECTIONS) {
      expect(section.tabs).toContain(section.canonicalPath);
      expect(movedSettingsPath(section.canonicalPath, "")).toBeNull();
      for (const tab of section.tabs) {
        expect(movedSettingsPath(tab, "")).toBeNull();
        expect(sectionForPath(tab)).toBe(section);
      }
    }
  });

  it("maps member and detail paths to one section and active tab", () => {
    for (const path of ["/settings/providers", "/settings/account-pool", "/settings/gateway"]) {
      expect(sectionForPath(path)?.canonicalPath).toBe("/settings/providers");
      expect(activeSettingsSectionTabPath(path)).toBe(path);
    }
    expect(sectionForPath("/settings/secrets")?.canonicalPath).toBe("/settings/connections");
    expect(sectionForPath("/settings/secrets")?.tabs).toContain("/settings/secrets");
    expect(sectionForPath("/settings/diffs")?.canonicalPath).toBe("/settings/projects");
    expect(sectionForPath("/settings/open-source-licenses")?.canonicalPath).toBe(
      "/settings/maintenance",
    );
    expect(activeSettingsSectionTabPath("/settings/open-source-licenses")).toBe("/settings/about");
  });
});

describe("settingsSearchTargetScopeSearch", () => {
  const ENV_A = "env-a" as EnvironmentId;
  const ENV_B = "env-b" as EnvironmentId;
  const groups = [
    {
      projectKey: "repo-a",
      displayName: "Repo A",
      memberProjects: [
        { environmentId: ENV_A, physicalProjectKey: "checkout-a1" },
        { environmentId: ENV_B, physicalProjectKey: "checkout-a2" },
      ],
    },
    {
      projectKey: "repo-b",
      displayName: "Repo B",
      memberProjects: [{ environmentId: ENV_B, physicalProjectKey: "checkout-b1" }],
    },
  ] as unknown as ReadonlyArray<SidebarProjectSnapshot>;

  const switchSearch = (input: {
    requiredScope: Parameters<typeof settingsSearchTargetScopeSearch>[0]["requiredScope"];
    currentScopeKind: Parameters<typeof settingsSearchTargetScopeSearch>[0]["currentScopeKind"];
    search?: Parameters<typeof settingsSearchTargetScopeSearch>[0]["search"];
    groups?: ReadonlyArray<SidebarProjectSnapshot>;
  }) =>
    settingsSearchTargetScopeSearch({
      requiredScope: input.requiredScope,
      currentScopeKind: input.currentScopeKind,
      search: input.search ?? {},
      groups: input.groups ?? groups,
      currentEnvironmentId: ENV_B,
      environmentIds: [ENV_A, ENV_B],
      primaryEnvironmentId: ENV_A,
    });

  it("returns null when the current scope already satisfies the item", () => {
    expect(
      switchSearch({ requiredScope: "environment", currentScopeKind: "environment" }),
    ).toBeNull();
    expect(
      switchSearch({ requiredScope: "project-defaults", currentScopeKind: "project" }),
    ).toBeNull();
    expect(switchSearch({ requiredScope: null, currentScopeKind: "all" })).toBeNull();
  });

  it("switches to an owning environment with explicit empty project axes", () => {
    const next = switchSearch({
      requiredScope: "environment",
      currentScopeKind: "checkout",
      search: { project: "repo-a", machine: ENV_A, checkout: "checkout-a1" },
    });
    expect(next).toEqual({ project: undefined, machine: ENV_B, checkout: undefined });
    expect(next && Object.hasOwn(next, "project")).toBe(true);
    const resolved = resolveSettingsScope(next ?? {}, groups, [
      { environmentId: ENV_A, label: "A" },
      { environmentId: ENV_B, label: "B" },
    ]);
    expect(resolved.kind).toBe("environment");
  });

  it("switches to a concrete project or checkout scope", () => {
    const projectSearch = switchSearch({ requiredScope: "project", currentScopeKind: "all" });
    expect(projectSearch).toEqual({ project: "repo-a", machine: undefined, checkout: undefined });
    expect(
      resolveSettingsScope(projectSearch ?? {}, groups, [
        { environmentId: ENV_A, label: "A" },
        { environmentId: ENV_B, label: "B" },
      ]).kind,
    ).toBe("project");

    const checkoutSearch = switchSearch({
      requiredScope: "checkout",
      currentScopeKind: "environment",
      search: { machine: ENV_B },
    });
    expect(checkoutSearch).toBeTruthy();
    expect(
      resolveSettingsScope(checkoutSearch ?? {}, groups, [
        { environmentId: ENV_A, label: "A" },
        { environmentId: ENV_B, label: "B" },
      ]).kind,
    ).toBe("checkout");
  });

  it("leaves scope unchanged when no owning target exists so the notice fallback shows", () => {
    expect(
      switchSearch({ requiredScope: "project", currentScopeKind: "all", groups: [] }),
    ).toBeNull();
    expect(
      switchSearch({ requiredScope: "checkout", currentScopeKind: "all", groups: [] }),
    ).toBeNull();
  });

  it("uses category default scopes when an item has no explicit scope", () => {
    expect(getSettingsItemRequiredScope({ to: "/settings/projects" })).toBe("project");
    expect(getSettingsItemRequiredScope({ to: "/settings/diagnostics" })).toBe("environment");
    expect(
      isSettingsSearchScopeAvailable(
        getSettingsItemRequiredScope({ to: "/settings/projects" }),
        "all",
      ),
    ).toBe(false);
  });
});
