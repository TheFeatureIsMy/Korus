import { afterEach, expect, it, vi } from "vite-plus/test";

// Keep config parsing independent of local env files and build credentials.
vi.mock("../../scripts/lib/public-config.ts", () => ({
  loadRepoEnv: () => ({
    APP_VARIANT: process.env.APP_VARIANT,
    T3CODE_HOSTED_APP_URL: process.env.T3CODE_HOSTED_APP_URL,
    KORUS_IOS_SIDELOAD: process.env.KORUS_IOS_SIDELOAD,
    KORUS_IOS_BUNDLE_ID: process.env.KORUS_IOS_BUNDLE_ID,
    KORUS_IOS_APPLE_TEAM_ID: process.env.KORUS_IOS_APPLE_TEAM_ID,
  }),
}));

afterEach(() => {
  vi.unstubAllEnvs();
});

async function loadConfig(variant: string | undefined, hostedAppUrl?: string, sideload?: string) {
  vi.resetModules();
  vi.stubEnv("APP_VARIANT", variant);
  vi.stubEnv("T3CODE_HOSTED_APP_URL", hostedAppUrl);
  vi.stubEnv("KORUS_IOS_SIDELOAD", sideload);
  return (await import("./app.config.ts")).default;
}

it.each(["prod"])("rejects APP_VARIANT=%j before selecting production IDs", async (value) => {
  await expect(loadConfig(value)).rejects.toThrow(
    "APP_VARIANT must be development, preview, or production.",
  );
});

it.each([
  [undefined, "com.korus.app", "korus"],
  ["production", "com.korus.app", "korus"],
  ["development", "com.korus.app.dev", "korus-dev"],
  ["preview", "com.korus.app.preview", "korus-preview"],
])(
  "uses decoupled Korus identifiers with zero upstream T3 defaults for APP_VARIANT=%j",
  async (value, identifier, scheme) => {
    const config = await loadConfig(value);
    expect(config.ios?.bundleIdentifier).toBe(identifier);
    expect(config.android?.package).toBe(identifier);
    expect(config.scheme).toBe(scheme);
    expect(config.owner).toBeUndefined();
    expect(config.ios?.associatedDomains).toBeUndefined();
    expect(config.android?.intentFilters).toBeUndefined();
    expect(config.updates?.enabled).toBe(false);
    expect(config.extra?.observability?.tracesUrl).toBeNull();
    expect(config.extra?.relay?.url).toBeNull();
    expect(config.extra?.clerk?.publishableKey).toBeNull();
    expect(config.ios?.icon).toBe(config.icon);
    expect(String(config.ios?.icon)).toMatch(/\.png$/);
  },
);

it("wires associatedDomains and Android intentFilters only when T3CODE_HOSTED_APP_URL is configured", async () => {
  const config = await loadConfig("production", "https://app.korus.example");
  expect(config.ios?.associatedDomains).toEqual(["applinks:app.korus.example"]);
  expect(config.android?.intentFilters?.[0]?.data).toEqual([
    { scheme: "https", host: "app.korus.example", pathPrefix: "/threads/" },
  ]);
});

it("keeps push/domain/iCloud entitlements and strips App Group extensions when KORUS_IOS_SIDELOAD=1", async () => {
  vi.stubEnv("KORUS_IOS_BUNDLE_ID", "io.quartz2400.lemur7320");
  vi.stubEnv("KORUS_IOS_APPLE_TEAM_ID", "EZJCNL3N7L");
  const config = await loadConfig("production", "https://app.korus.example", "1");
  expect(config.ios?.bundleIdentifier).toBe("io.quartz2400.lemur7320");
  expect(config.ios?.appleTeamId).toBe("EZJCNL3N7L");
  expect(config.scheme).toBe("korus");
  expect(config.ios?.associatedDomains).toEqual(["applinks:app.korus.example"]);
  expect(config.ios?.entitlements).toEqual({
    "keychain-access-groups": ["$(AppIdentifierPrefix)io.quartz2400.lemur7320"],
    "com.apple.developer.ubiquity-kvstore-identifier": "EZJCNL3N7L.io.quartz2400.lemur7320",
    "com.apple.developer.ubiquity-container-identifiers": ["EZJCNL3N7L.io.quartz2400.lemur7320"],
  });
  expect(config.extra?.iosSideloadBuild).toBe(true);

  const plugins = config.plugins ?? [];
  const pluginNames = plugins.map((entry) => (Array.isArray(entry) ? entry[0] : entry));
  expect(pluginNames).not.toContain("expo-widgets");
  expect(pluginNames).toContain("./plugins/withoutIosPersonalTeamCapabilities.cjs");

  const capabilityPlugin = plugins.find(
    (entry) =>
      Array.isArray(entry) && entry[0] === "./plugins/withoutIosPersonalTeamCapabilities.cjs",
  );
  expect(Array.isArray(capabilityPlugin) ? capabilityPlugin[1] : undefined).toEqual({
    mode: "sideload",
  });

  const notificationsPlugin = plugins.find(
    (entry) => (Array.isArray(entry) ? entry[0] : entry) === "expo-notifications",
  );
  expect(
    Array.isArray(notificationsPlugin)
      ? (notificationsPlugin[1] as Record<string, unknown>)?.enableBackgroundRemoteNotifications
      : undefined,
  ).toBe(true);
});
