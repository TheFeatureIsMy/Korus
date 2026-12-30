import { afterEach, expect, it, vi } from "vite-plus/test";

// Keep config parsing independent of local env files and build credentials.
vi.mock("../../scripts/lib/public-config.ts", () => ({
  loadRepoEnv: () => ({
    APP_VARIANT: process.env.APP_VARIANT,
    T3CODE_HOSTED_APP_URL: process.env.T3CODE_HOSTED_APP_URL,
    KORUS_IOS_SIDELOAD: process.env.KORUS_IOS_SIDELOAD,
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

it("strips paid Apple capabilities and extensions when KORUS_IOS_SIDELOAD=1", async () => {
  const config = await loadConfig("production", "https://app.korus.example", "1");
  expect(config.ios?.bundleIdentifier).toBe("com.korus.app");
  expect(config.scheme).toBe("korus");
  expect(config.ios?.associatedDomains).toBeUndefined();
  expect(config.ios?.entitlements).toBeUndefined();
  expect(config.extra?.iosSideloadBuild).toBe(true);
  const pluginNames = (config.plugins ?? []).map((entry) =>
    Array.isArray(entry) ? entry[0] : entry,
  );
  expect(pluginNames).not.toContain("expo-widgets");
  expect(pluginNames).toContain("./plugins/withoutIosPersonalTeamCapabilities.cjs");
});
