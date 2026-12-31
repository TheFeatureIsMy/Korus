import {
  ArchiveIcon,
  ArrowLeftIcon,
  ArrowRightIcon,
  ChartNoAxesColumnIcon,
  HomeIcon,
  LanguagesIcon,
  MoreHorizontalIcon,
  PuzzleIcon,
  SettingsIcon,
  UsersIcon,
} from "lucide-react";
import type { ReactNode } from "react";
import { T, useGT, useLocale } from "gt-react";
import { memo } from "react";
import { useLocation, useNavigate } from "@tanstack/react-router";

import { useAtomValue } from "@effect/atom-react";
import {
  updateClientSettings,
  useEnvironmentIdentificationMode,
  useSidebarWeatherBackdropMode,
} from "../../hooks/useSettings";
import { useHiddenNavigationEntries } from "../../hooks/useHiddenNavigationEntries";
import { shortcutLabelForCommand } from "../../keybindings";
import {
  navigateHistory,
  useCanNavigateHistory,
  type HistoryDirection,
} from "../../navigationHistory";
import { primaryServerKeybindingsAtom } from "../../state/server";
import { cn } from "../../lib/utils";
import {
  useIssuesSupported,
  usePrimaryEnvironmentId,
  usePullRequestsSupported,
} from "../../state/environments";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import {
  resolveEnvironmentIdentificationPillLabel,
  resolveSidebarStageBackdropVariant,
  SidebarStageBackdrop,
  useEnvironmentStageLabel,
} from "../SidebarStageBackdrop";
import { SidebarWeatherBackdrop } from "../SidebarWeatherBackdrop";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Menu, MenuItem, MenuItemLabel, MenuPopup, MenuSeparator, MenuTrigger } from "../ui/menu";
import { SidebarFooter, SidebarMenu, SidebarTrigger, useSidebarMobile } from "../ui/sidebar";
import { readPullRequestListPreferences } from "../pullRequest/pullRequestListPreferences";
import { readIssueListPreferences } from "../issue/issueListPreferences";
import { IssueGlyph } from "../issue/issuePresentation";
import { isSidebarUtilityPage, useNavigateToMainApp } from "./mainAppLocation";
import { SidebarThreadUndoNotice } from "./SidebarThreadUndoNotice";
import { SidebarHostPressureWarning } from "./SidebarHostPressureWarning";
import { SidebarProviderUpdatePill } from "./SidebarProviderUpdatePill";
import { SidebarUpdateArchitectureWarning, SidebarUpdatePill } from "./SidebarUpdatePill";
import { PullRequestGlyph } from "~/components/pullRequest/pullRequestIcons";
import { observeResize } from "~/lib/observeResize";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";

export const SidebarChromeHeader = memo(function SidebarChromeHeader({
  isElectron,
}: {
  isElectron: boolean;
}) {
  const stageLabel = useEnvironmentStageLabel();
  const environmentIdentificationMode = useEnvironmentIdentificationMode();
  const weatherBackdropMode = useSidebarWeatherBackdropMode();
  const gt = useGT();
  const backdropVariant = resolveSidebarStageBackdropVariant(
    stageLabel,
    environmentIdentificationMode,
  );
  const showWeatherBackdrop = weatherBackdropMode !== "off";
  const hasBackdrop = showWeatherBackdrop || backdropVariant !== null;
  const pillLabel =
    environmentIdentificationMode === "pill"
      ? resolveEnvironmentIdentificationPillLabel(stageLabel)
      : null;

  return (
    <div
      className={cn(
        "relative flex h-[var(--workspace-topbar-height)] shrink-0 flex-row items-center gap-2 pr-3",
        isElectron && "drag-region",
      )}
    >
      {showWeatherBackdrop ? (
        <SidebarWeatherBackdrop mode={weatherBackdropMode} />
      ) : backdropVariant ? (
        <SidebarStageBackdrop variant={backdropVariant} />
      ) : null}
      <div className="relative top-[calc(var(--workspace-controls-top)-env(safe-area-inset-top))] z-10 ml-[calc(var(--workspace-controls-left)+1px-env(safe-area-inset-left))] flex shrink-0 items-center md:hidden">
        <SidebarTrigger
          variant={hasBackdrop ? "media-navigation" : "ghost"}
          className="relative top-auto translate-y-0"
          aria-label={gt`Toggle main sidebar`}
        />
      </div>
      <div className="relative z-10 ml-(--workspace-titlebar-content-left) flex h-8 min-w-0 flex-1 items-center gap-x-1.5 overflow-hidden py-0.5">
        {isElectron ? (
          <div className="hidden items-center md:flex">
            <HistoryNavigationButton direction="back" onBackdrop={hasBackdrop} />
            <HistoryNavigationButton direction="forward" onBackdrop={hasBackdrop} />
          </div>
        ) : null}
        {pillLabel ? (
          <div className="ml-1 flex h-7 items-center">
            <Badge data-environment-identification="pill" size="sm" variant="secondary">
              {pillLabel}
            </Badge>
          </div>
        ) : null}
      </div>
    </div>
  );
});

export function SidebarBrandWidthProbe({
  isElectron,
  onWidthChange,
}: {
  isElectron: boolean;
  onWidthChange: (width: number) => void;
}) {
  const stageLabel = useEnvironmentStageLabel();
  const environmentIdentificationMode = useEnvironmentIdentificationMode();
  const pillLabel =
    environmentIdentificationMode === "pill"
      ? resolveEnvironmentIdentificationPillLabel(stageLabel)
      : null;

  const observeWidth = (probe: HTMLDivElement) => {
    return observeResize(probe, ([entry]) => {
      if (entry) onWidthChange(entry.borderBoxSize[0]?.inlineSize ?? probe.offsetWidth);
    });
  };

  return (
    <div
      aria-hidden="true"
      className="pointer-events-none invisible fixed top-0 left-0 flex w-max border-r border-transparent pr-3"
      ref={observeWidth}
    >
      <div className="ml-[var(--workspace-titlebar-content-left)] flex items-center gap-x-1.5">
        {isElectron ? <div className="w-[calc(2*var(--workspace-titlebar-control-size))]" /> : null}
        {pillLabel ? (
          <div className="ml-1 flex h-7 items-center">
            <Badge size="sm" variant="secondary">
              {pillLabel}
            </Badge>
          </div>
        ) : null}
      </div>
    </div>
  );
}

function HistoryNavigationButton({
  direction,
  onBackdrop,
}: {
  direction: HistoryDirection;
  onBackdrop: boolean;
}) {
  const keybindings = useAtomValue(primaryServerKeybindingsAtom);
  const enabled = useCanNavigateHistory(direction);
  const gt = useGT();
  const label = direction === "back" ? gt`Go back` : gt`Go forward`;
  const shortcutLabel = shortcutLabelForCommand(
    keybindings,
    direction === "back" ? "navigation.back" : "navigation.forward",
  );
  const Icon = direction === "back" ? ArrowLeftIcon : ArrowRightIcon;
  return (
    <SharedTooltipTrigger
      render={
        <Button
          aria-label={label}
          className={cn(
            "[-webkit-app-region:no-drag]",
            onBackdrop && "relative top-auto translate-y-0",
          )}
          disabled={!enabled}
          onClick={() => navigateHistory(direction)}
          size="icon-sm"
          variant={onBackdrop ? "media-navigation" : "ghost"}
        />
      }
      label={
        <>
          {label}
          {shortcutLabel ? ` (${shortcutLabel})` : ""}
        </>
      }
      side="bottom"
    >
      <Icon className="size-3.5" />
    </SharedTooltipTrigger>
  );
}

function SidebarRailButton({
  icon,
  label,
  active = false,
  showDot = false,
  badgeCount,
  onClick,
}: {
  icon: ReactNode;
  label: string;
  active?: boolean;
  showDot?: boolean;
  badgeCount?: number;
  onClick: () => void;
}) {
  return (
    <span className="relative inline-flex">
      <SharedTooltipTrigger
        render={
          <button
            type="button"
            aria-label={label}
            aria-current={active ? "page" : undefined}
            onClick={onClick}
            className={cn(
              "grid size-8.5 cursor-pointer place-items-center rounded-xl border transition-[background-color,color,border-color,transform,box-shadow] duration-150 hover:scale-105 active:scale-95 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
              active
                ? "border-border/75 bg-card text-primary shadow-xs"
                : "border-transparent bg-transparent text-(--sidebar-icon-color) hover:bg-sidebar-row-hover hover:text-sidebar-foreground",
            )}
          >
            {icon}
          </button>
        }
        label={label}
        side="right"
      />
      {badgeCount !== undefined && badgeCount > 0 ? (
        <span
          aria-hidden="true"
          className="pointer-events-none absolute -top-0.5 -right-0.5 grid h-4 min-w-4 place-items-center rounded-full bg-primary px-1 text-2xs leading-none font-semibold text-primary-foreground ring-2 ring-sidebar"
        >
          {badgeCount > 9 ? "9+" : badgeCount}
        </span>
      ) : showDot ? (
        <span
          aria-hidden="true"
          className="pointer-events-none absolute top-1 right-1 size-1.5 rounded-full bg-primary"
        />
      ) : null}
    </span>
  );
}

export const SidebarUtilityRail = memo(function SidebarUtilityRail() {
  const gt = useGT();
  const navigate = useNavigate();
  const pathname = useLocation({ select: (location) => location.pathname });
  const isOnUtilityPage = isSidebarUtilityPage(pathname);
  const navigateToMainApp = useNavigateToMainApp();
  const { isMobile, setOpenMobile } = useSidebarMobile();
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const pullRequestsSupported = usePullRequestsSupported();
  const issuesSupported = useIssuesSupported();
  const [hiddenEntries] = useHiddenNavigationEntries();
  const pluginsQuery = useEnvironmentQuery(
    primaryEnvironmentId
      ? serverEnvironment.plugins({ environmentId: primaryEnvironmentId, input: {} })
      : null,
  );
  const pluginEntries = (pluginsQuery.data?.plugins ?? [])
    .filter((plugin) => plugin.enabled && plugin.valid)
    .flatMap((plugin) =>
      plugin.sidebarEntries.map((entry) => ({
        key: `${plugin.id}:${entry.id}`,
        entry,
      })),
    );
  const activeLocale = useLocale();
  const isZh = activeLocale.toLowerCase().startsWith("zh");

  const closeMobileSidebar = () => {
    if (isMobile) setOpenMobile(false);
  };

  return (
    <nav
      aria-label={gt`Workspace sections`}
      className="flex w-12 shrink-0 flex-col items-center justify-between border-r border-sidebar-border/60 bg-sidebar-row-hover/35 py-2.5 select-none"
    >
      <div className="flex flex-col items-center gap-1.5">
        <SidebarRailButton
          icon={<HomeIcon className="size-4" />}
          label={gt`Threads`}
          active={!isOnUtilityPage}
          showDot={!isOnUtilityPage}
          onClick={() => {
            closeMobileSidebar();
            void navigateToMainApp();
          }}
        />
        {!hiddenEntries.includes("usage") ? (
          <SidebarRailButton
            icon={<ChartNoAxesColumnIcon className="size-4" />}
            label={gt`Usage`}
            active={pathname.startsWith("/usage")}
            onClick={() => {
              closeMobileSidebar();
              void navigate({ to: "/usage" });
            }}
          />
        ) : null}
        {pullRequestsSupported && !hiddenEntries.includes("pullRequests") ? (
          <SidebarRailButton
            icon={<PullRequestGlyph.pullRequest className="size-4" />}
            label={gt`Pull requests`}
            active={pathname.startsWith("/pull-requests")}
            onClick={() => {
              closeMobileSidebar();
              void navigate({ to: "/pull-requests", search: readPullRequestListPreferences() });
            }}
          />
        ) : null}
        <SidebarRailButton
          icon={<UsersIcon className="size-4" />}
          label={gt`Groups`}
          active={pathname.startsWith("/groups")}
          onClick={() => {
            closeMobileSidebar();
            void navigate({ to: "/groups" });
          }}
        />
        <Menu>
          <SharedTooltipTrigger
            render={
              <MenuTrigger
                render={
                  <Button type="button" size="icon-sm" variant="ghost" aria-label={gt`More`} />
                }
              >
                <MoreHorizontalIcon className="size-4" />
              </MenuTrigger>
            }
            label={gt`More`}
            side="right"
          />
          <MenuPopup align="start" side="right">
            {issuesSupported && !hiddenEntries.includes("issues") ? (
              <MenuItem
                onClick={() => {
                  closeMobileSidebar();
                  void navigate({ to: "/issues", search: readIssueListPreferences() });
                }}
              >
                <IssueGlyph.issue className="size-4" />
                <MenuItemLabel>
                  {gt({ context: "sidebar link to the list of issues" })`Issues`}
                </MenuItemLabel>
              </MenuItem>
            ) : null}
            {pluginEntries.map(({ key, entry }) => (
              <MenuItem
                key={key}
                onClick={() => {
                  closeMobileSidebar();
                  if (
                    entry.url &&
                    (entry.url.startsWith("https://") || entry.url.startsWith("http://"))
                  ) {
                    window.open(entry.url, "_blank", "noopener,noreferrer");
                  } else if (entry.route && entry.route.startsWith("/")) {
                    void navigate({ to: entry.route as never });
                  }
                }}
              >
                <PuzzleIcon className="size-4" />
                <MenuItemLabel>{entry.label}</MenuItemLabel>
              </MenuItem>
            ))}
            <MenuItem
              onClick={() => {
                closeMobileSidebar();
                void navigate({ to: "/settings/archived" });
              }}
            >
              <ArchiveIcon className="size-4" />
              <MenuItemLabel>{gt`Archived threads`}</MenuItemLabel>
            </MenuItem>
            <MenuSeparator />
            <MenuItem
              onClick={() => {
                void updateClientSettings({ language: isZh ? "en" : "zh" });
              }}
            >
              <LanguagesIcon className="size-4" />
              <MenuItemLabel>
                {isZh ? gt`Switch to English` : gt`Switch to Simplified Chinese`}
              </MenuItemLabel>
            </MenuItem>
          </MenuPopup>
        </Menu>
      </div>

      <div className="flex flex-col items-center gap-1.5">
        <SidebarRailButton
          icon={<SettingsIcon className="size-4" />}
          label={gt`Settings`}
          active={pathname.startsWith("/settings")}
          onClick={() => {
            closeMobileSidebar();
            void navigate({ to: "/settings" });
          }}
        />
      </div>
    </nav>
  );
});

export const SidebarChromeFooter = memo(function SidebarChromeFooter() {
  const gt = useGT();
  const navigate = useNavigate();
  const { isMobile, setOpenMobile } = useSidebarMobile();
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const gatewayQuery = useEnvironmentQuery(
    primaryEnvironmentId
      ? serverEnvironment.gatewayStatus({ environmentId: primaryEnvironmentId, input: {} })
      : null,
  );
  const gatewayStatus = gatewayQuery.data;
  const gatewayRunning = gatewayStatus?.state === "running";
  const healthySeats = (gatewayStatus?.accounts ?? []).filter(
    (account) => account.status === "healthy",
  ).length;

  return (
    <SidebarFooter className="empty:hidden">
      <div className="flex flex-col gap-2 empty:hidden">
        <SidebarHostPressureWarning />
        <SidebarProviderUpdatePill />
        <SidebarUpdateArchitectureWarning />
      </div>
      {gatewayRunning ? (
        <button
          type="button"
          onClick={() => {
            if (isMobile) setOpenMobile(false);
            void navigate({ to: "/settings/gateway" });
          }}
          className="flex w-full cursor-pointer items-center justify-between gap-2 rounded-xl border border-border/75 bg-card/85 px-2.5 py-2 text-left text-xs shadow-xs transition-[border-color,background-color,box-shadow] duration-150 hover:border-border hover:bg-card hover:shadow-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
        >
          <span className="flex min-w-0 items-center gap-2">
            <span className="size-2 shrink-0 rounded-full bg-success" aria-hidden="true" />
            <span className="min-w-0">
              <span className="block truncate font-semibold text-sidebar-foreground">
                {gt`Gateway :${{ port: String(gatewayStatus.port) }}`}
              </span>
              <span className="block truncate text-2xs text-muted-foreground">
                {gt`${{ count: String(healthySeats) }} healthy seats`}
              </span>
            </span>
          </span>
          <Badge size="sm" variant="secondary">
            <T>Managed</T>
          </Badge>
        </button>
      ) : null}
      <SidebarMenu className="flex-row items-center empty:hidden">
        <SidebarThreadUndoNotice />
        <SidebarUpdatePill />
      </SidebarMenu>
    </SidebarFooter>
  );
});
