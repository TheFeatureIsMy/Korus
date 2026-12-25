import { DEFAULT_SERVER_SETTINGS, type ServerSettings } from "@t3tools/contracts";
import { applyServerSettingsPatch } from "@t3tools/shared/serverSettings";
import { describe, expect, it } from "vite-plus/test";

import { sourceIdFromUrl } from "./AddUsageLimitSourceDialog.logic";

describe("adding usage limit sources", () => {
  it.each([["http://proxy.test:8318/hub-a", "http://proxy.test:8318/hub-b"]])(
    "retains saved configurations for %s and %s",
    (firstUrl, secondUrl) => {
      let settings: ServerSettings = DEFAULT_SERVER_SETTINGS;
      const sources = [
        [firstUrl, "First hub", "first-key"],
        [secondUrl, "Second hub", "second-key"],
        [`${secondUrl}/extra`, "Third hub", "third-key"],
      ] as const;
      for (const [url, label, managementKey] of sources) {
        const id = sourceIdFromUrl(url, settings.usageLimitSources);
        settings = applyServerSettingsPatch(settings, {
          usageLimitSources: {
            [id]: { kind: "cliproxy", url, label, managementKey, enabled: true },
          },
        });
      }
      expect(Object.values(settings.usageLimitSources)).toEqual(
        sources.map(([url, label, managementKey]) => ({
          kind: "cliproxy",
          url,
          label,
          managementKey,
          enabled: true,
        })),
      );
    },
  );

  it("assigns distinct IDs when adding multiple labeled accounts for the same provider URL", () => {
    let settings: ServerSettings = DEFAULT_SERVER_SETTINGS;
    const url = "https://openrouter.ai/api/v1/key";
    const workId = sourceIdFromUrl(url, settings.usageLimitSources, "http", {
      adapter: "openrouter",
      label: "Work",
    });
    settings = applyServerSettingsPatch(settings, {
      usageLimitSources: {
        [workId]: {
          kind: "http",
          adapter: "openrouter",
          url,
          label: "Work",
          managementKey: "key-work",
          enabled: true,
        },
      },
    });
    const personalId = sourceIdFromUrl(url, settings.usageLimitSources, "http", {
      adapter: "openrouter",
      label: "Personal",
    });
    settings = applyServerSettingsPatch(settings, {
      usageLimitSources: {
        [personalId]: {
          kind: "http",
          adapter: "openrouter",
          url,
          label: "Personal",
          managementKey: "key-personal",
          enabled: true,
        },
      },
    });
    expect(workId).toBe("openrouter-openrouter.ai");
    expect(personalId).toBe("openrouter-openrouter.ai-2");
    expect(Object.keys(settings.usageLimitSources)).toEqual([
      "openrouter-openrouter.ai",
      "openrouter-openrouter.ai-2",
    ]);
  });
});
