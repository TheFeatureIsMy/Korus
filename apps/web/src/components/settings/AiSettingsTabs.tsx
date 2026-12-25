import { Link } from "@tanstack/react-router";
import { BotIcon, LayersIcon, NetworkIcon } from "lucide-react";
import { useGT, useMessages } from "gt-react";

import { useEnvironmentProviders, usePrimaryEnvironmentId } from "../../state/environments";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { Button } from "../ui/button";
import { SETTINGS_SECTION_LABELS, type SettingsPath } from "./settingsSearch";
import { useSettingsScope } from "./SettingsScopeContext";

const AI_SETTINGS_PATHS = new Set<string>([
  "/settings/providers",
  "/settings/account-pool",
  "/settings/gateway",
]);

const AI_SETTINGS_TABS: ReadonlyArray<{
  readonly to: Extract<
    SettingsPath,
    "/settings/providers" | "/settings/account-pool" | "/settings/gateway"
  >;
  readonly icon: typeof BotIcon;
}> = [
  { to: "/settings/providers", icon: BotIcon },
  { to: "/settings/account-pool", icon: LayersIcon },
  { to: "/settings/gateway", icon: NetworkIcon },
];

export function isAiSettingsPathname(pathname: string): boolean {
  return AI_SETTINGS_PATHS.has(pathname.replace(/\/+$/, "") || "/");
}

export function AiSettingsTabs({ pathname }: { readonly pathname: string }) {
  const gt = useGT();
  const m = useMessages();
  const { search, environment } = useSettingsScope();
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const environmentId = environment?.environmentId ?? primaryEnvironmentId;
  const providersByEnvironment = useEnvironmentProviders();
  const gatewayStatus = useEnvironmentQuery(
    environmentId === null ? null : serverEnvironment.gatewayStatus({ environmentId, input: {} }),
  );

  const normalizedPathname = pathname.replace(/\/+$/, "") || "/";
  const seatCount =
    environmentId === null
      ? 0
      : (providersByEnvironment.get(environmentId) ?? []).filter(
          (provider) => provider.driver !== "replay",
        ).length;
  const gatewayPort = gatewayStatus.data?.port ?? 8317;
  const gatewayRunning = gatewayStatus.data?.state === "running";

  return (
    <nav
      aria-label={gt`AI and gateway settings`}
      className="flex shrink-0 flex-wrap items-center gap-1 border-b border-border/70 px-5 py-2"
    >
      {AI_SETTINGS_TABS.map(({ to, icon: Icon }) => {
        const active = normalizedPathname === to;
        return (
          <Button
            key={to}
            size="sm"
            variant={active ? "secondary" : "ghost"}
            render={<Link to={to} search={search} aria-current={active ? "page" : undefined} />}
          >
            <Icon aria-hidden />
            <span>{m(SETTINGS_SECTION_LABELS[to])}</span>
            {to === "/settings/providers" && seatCount > 0 ? (
              <span className="rounded-full bg-muted px-1.5 text-2xs text-muted-foreground tabular-nums">
                {seatCount}
              </span>
            ) : null}
            {to === "/settings/gateway" && gatewayRunning ? (
              <span className="inline-flex items-center gap-1 text-2xs text-muted-foreground tabular-nums">
                <span className="size-1.5 rounded-full bg-success" aria-hidden />:{gatewayPort}
              </span>
            ) : null}
          </Button>
        );
      })}
    </nav>
  );
}
