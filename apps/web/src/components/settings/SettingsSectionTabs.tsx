import { Link } from "@tanstack/react-router";
import {
  ActivityIcon,
  ArchiveIcon,
  BotIcon,
  BrainIcon,
  CameraIcon,
  FileDiffIcon,
  FlaskConicalIcon,
  FolderTreeIcon,
  GitBranchIcon,
  GlobeIcon,
  InfoIcon,
  KeyRoundIcon,
  LayersIcon,
  MessageSquareTextIcon,
  MessagesSquareIcon,
  MicIcon,
  NetworkIcon,
  PanelsTopLeftIcon,
  PlugIcon,
  ServerIcon,
  Settings2Icon,
  ShieldCheckIcon,
  SmartphoneIcon,
  WrenchIcon,
  type LucideIcon,
} from "lucide-react";
import { useGT, useMessages } from "gt-react";

import { useEnvironmentProviders, usePrimaryEnvironmentId } from "../../state/environments";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { Button } from "../ui/button";
import {
  activeSettingsSectionTabPath,
  SETTINGS_SECTION_LABELS,
  type SettingsPath,
  sectionForPath,
} from "./settingsSearch";
import { useSettingsScope } from "./SettingsScopeContext";

const TAB_ICONS: Readonly<Partial<Record<SettingsPath, LucideIcon>>> = {
  "/settings/general": Settings2Icon,
  "/settings/chat": MessageSquareTextIcon,
  "/settings/threads": MessagesSquareIcon,
  "/settings/voice": MicIcon,
  "/settings/providers": BotIcon,
  "/settings/account-pool": LayersIcon,
  "/settings/gateway": NetworkIcon,
  "/settings/tools": PlugIcon,
  "/settings/memory": BrainIcon,
  "/settings/connections": ServerIcon,
  "/settings/access": ShieldCheckIcon,
  "/settings/devices": SmartphoneIcon,
  "/settings/secrets": KeyRoundIcon,
  "/settings/projects": PanelsTopLeftIcon,
  "/settings/source-control": GitBranchIcon,
  "/settings/diffs": FileDiffIcon,
  "/settings/worktrees": FolderTreeIcon,
  "/settings/browser": GlobeIcon,
  "/settings/snap-shot": CameraIcon,
  "/settings/maintenance": WrenchIcon,
  "/settings/diagnostics": ActivityIcon,
  "/settings/archived": ArchiveIcon,
  "/settings/labs": FlaskConicalIcon,
  "/settings/about": InfoIcon,
};

export function SettingsSectionTabs({ pathname }: { readonly pathname: string }) {
  const gt = useGT();
  const m = useMessages();
  const { search, environment } = useSettingsScope();
  const section = sectionForPath(pathname);
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const environmentId = environment?.environmentId ?? primaryEnvironmentId;
  const hasProvidersTab = section?.tabs.includes("/settings/providers") ?? false;
  const hasGatewayTab = section?.tabs.includes("/settings/gateway") ?? false;
  const providersByEnvironment = useEnvironmentProviders();
  const gatewayStatus = useEnvironmentQuery(
    hasGatewayTab && environmentId !== null
      ? serverEnvironment.gatewayStatus({ environmentId, input: {} })
      : null,
  );

  if (!section || section.tabs.length <= 1) return null;

  const normalizedPathname = pathname.replace(/\/+$/, "") || "/";
  const activeTab = activeSettingsSectionTabPath(normalizedPathname);
  const seatCount = !hasProvidersTab
    ? 0
    : environmentId === null
      ? 0
      : (providersByEnvironment.get(environmentId) ?? []).filter(
          (provider) => provider.driver !== "replay",
        ).length;
  const gatewayPort = gatewayStatus.data?.port ?? 8317;
  const gatewayRunning = gatewayStatus.data?.state === "running";

  return (
    <nav
      aria-label={gt`Settings sections`}
      className="flex shrink-0 flex-wrap items-center gap-1 border-b border-border/70 px-5 py-2"
    >
      {section.tabs.map((to) => {
        const Icon = TAB_ICONS[to];
        const active = activeTab === to;
        return (
          <Button
            key={to}
            size="sm"
            variant={active ? "secondary" : "ghost"}
            render={<Link to={to} search={search} aria-current={active ? "page" : undefined} />}
          >
            {Icon ? <Icon aria-hidden /> : null}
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
