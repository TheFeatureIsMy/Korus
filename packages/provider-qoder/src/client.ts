import { ProviderDriverKind } from "@t3tools/contracts";
import { defineProviderClient } from "@t3tools/provider-core/client";

import { QoderSettings } from "./settings.ts";

export const qoderClient = defineProviderClient({
  driverKind: ProviderDriverKind.make("qoder"),
  label: "Qoder",
  featured: false,
  badgeLabel: "ACP",
  modelFamilies: ["Qoder ", "Qwen ", "Claude ", "GPT-"],
  settingsSchema: QoderSettings,
  environmentFields: [
    {
      name: "QODER_PERSONAL_ACCESS_TOKEN",
      label: "Qoder personal access token",
      description: "Optional. Authenticates Qoder CLI without interactive sign-in.",
      placeholder: "Paste QODER_PERSONAL_ACCESS_TOKEN",
      sensitive: true,
    },
  ],
  icon: {
    viewBox: "0 0 24 24",
    fill: { light: "#10B981", dark: "#34D399" },
    paths: [
      {
        d: "M12 2a10 10 0 1 0 6.32 17.75l2.46 2.46a1 1 0 0 0 1.41-1.41l-2.46-2.46A10 10 0 0 0 12 2Zm0 4a6 6 0 1 1 0 12 6 6 0 0 1 0-12Z",
      },
    ],
  },
});
