const { withEntitlementsPlist } = require("expo/config-plugins");

const PERSONAL_TEAM_STRIPPED_KEYS = [
  "aps-environment",
  "com.apple.developer.applesignin",
  "com.apple.developer.associated-domains",
  "com.apple.security.application-groups",
  "keychain-access-groups",
];

// Strip only entitlements the Ad Hoc sideload profile does not grant (or that belong to another App Group).
const SIDELOAD_STRIPPED_KEYS = [
  "com.apple.security.application-groups",
  "com.apple.developer.icloud-services",
  "com.apple.developer.icloud-container-identifiers",
];

module.exports = function withoutIosPersonalTeamCapabilities(config, props = {}) {
  const keysToStrip =
    props?.mode === "sideload" ? SIDELOAD_STRIPPED_KEYS : PERSONAL_TEAM_STRIPPED_KEYS;
  return withEntitlementsPlist(config, (modConfig) => {
    for (const key of keysToStrip) {
      delete modConfig.modResults[key];
    }
    return modConfig;
  });
};
