import { T, useGT } from "gt-react";
import { DownloadIcon, HistoryIcon, SearchIcon, SquarePenIcon, XIcon } from "lucide-react";
import {
  useRef,
  useState,
  type ComponentProps,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
  type RefObject,
} from "react";
import { Link } from "@tanstack/react-router";

import { APP_BASE_NAME } from "../../branding";
import { cn } from "~/lib/utils";
import { Button } from "../ui/button";
import { Kbd } from "../ui/kbd";
import { SidebarInput, SidebarMenuButton } from "../ui/sidebar";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { Menu, MenuTrigger, MenuPopup, MenuItem, MenuItemLabel, MenuSeparator } from "../ui/menu";
import { useSearchQueryHistoryStore } from "../../searchQueryHistoryStore";
import { SidebarAttentionInbox } from "./SidebarAttentionInbox";

export interface SidebarThreadHeaderProps {
  hasProjects: boolean;
  projectScope: ReactNode;
  onNewThread: (event: ReactMouseEvent) => void;
  onOpenExternalSessions?: (() => void) | undefined;
  newThreadDisabled: boolean;
  newThreadShortcutLabel: string | null | undefined;
  newThreadInProjectShortcutLabel: string | null | undefined;
  showNewThreadInProjectHint: boolean;
  searchInputRef: RefObject<HTMLInputElement | null>;
  searchQuery: string;
  onSearchQueryChange: (value: string) => void;
  onSearchKeyDown: (event: ReactKeyboardEvent<HTMLInputElement>) => void;
  isSearching: boolean;
  searchResultCount: number;
  activeSearchResultIndex: number;
  onClearSearch: () => void;
}

export function SidebarThreadHeader({
  hasProjects,
  projectScope,
  onNewThread,
  onOpenExternalSessions,
  newThreadDisabled,
  newThreadShortcutLabel,
  newThreadInProjectShortcutLabel,
  showNewThreadInProjectHint,
  searchInputRef,
  searchQuery,
  onSearchQueryChange,
  onSearchKeyDown,
  isSearching,
  searchResultCount,
  activeSearchResultIndex,
  onClearSearch,
}: SidebarThreadHeaderProps) {
  const gt = useGT();
  const history = useSearchQueryHistoryStore();
  const searchRowRef = useRef<HTMLDivElement>(null);
  const [searchOpen, setSearchOpen] = useState(false);
  const [historyMenuOpen, setHistoryMenuOpen] = useState(false);
  const searchVisible = searchOpen || isSearching || historyMenuOpen;
  const resultsVisible = isSearching && searchResultCount > 0;
  // Shrinking results can remove the active option; never leave aria-activedescendant pointing at it.
  const activeResultExists = resultsVisible && activeSearchResultIndex < searchResultCount;
  const newThreadLabel = newThreadShortcutLabel
    ? gt`New thread (${{ shortcut: newThreadShortcutLabel }})`
    : gt`New thread`;

  return (
    <div className="flex flex-col">
      <div className="flex h-8 items-center justify-between gap-1 px-1.5">
        <Link
          to="/"
          aria-label={APP_BASE_NAME}
          className="inline-flex min-w-0 items-center gap-1 rounded-md text-sm font-semibold tracking-tight text-sidebar-foreground outline-hidden ring-ring focus-visible:ring-2 focus-visible:ring-inset"
        >
          <span className="truncate">{APP_BASE_NAME}</span>
        </Link>
        <div className="flex shrink-0 items-center gap-0.5">
          <SidebarAttentionInbox onBackdrop={false} />
          {hasProjects ? projectScope : null}
          {onOpenExternalSessions ? (
            <SidebarHeaderIconButton
              label={gt`Import external sessions`}
              onClick={onOpenExternalSessions}
            >
              <DownloadIcon />
            </SidebarHeaderIconButton>
          ) : null}
          <SidebarHeaderIconButton
            label={gt`Search threads`}
            onClick={() => {
              if (searchVisible && !isSearching) {
                setSearchOpen(false);
                return;
              }
              setSearchOpen(true);
              requestAnimationFrame(() => searchInputRef.current?.focus());
            }}
          >
            <SearchIcon />
          </SidebarHeaderIconButton>
        </div>
      </div>

      <div
        ref={searchRowRef}
        inert={!searchVisible}
        aria-hidden={!searchVisible}
        className={cn(
          "flex items-center gap-1 rounded-lg bg-sidebar-row-hover/70 px-2 ring-1 ring-sidebar-border/45 transition-all",
          searchVisible
            ? "mt-1 h-8 opacity-100"
            : "pointer-events-none h-0 overflow-hidden opacity-0 ring-0",
        )}
      >
        <SearchIcon className="size-3.5 shrink-0 text-(--sidebar-icon-color)" />
        <SidebarInput
          ref={searchInputRef}
          nativeInput
          type="search"
          value={searchQuery}
          onFocus={() => setSearchOpen(true)}
          onBlur={(event) => {
            if (
              !searchQuery.trim() &&
              !historyMenuOpen &&
              !searchRowRef.current?.contains(event.relatedTarget)
            ) {
              setSearchOpen(false);
            }
          }}
          onChange={(event) => onSearchQueryChange(event.currentTarget.value)}
          onKeyDown={(event) => {
            if (event.key === "Escape" && !searchQuery.trim()) {
              setSearchOpen(false);
            }
            onSearchKeyDown(event);
          }}
          placeholder={gt({ context: "search field placeholder" })`Search`}
          aria-label={gt`Search threads`}
          role="combobox"
          aria-autocomplete="list"
          aria-expanded={resultsVisible}
          aria-controls={resultsVisible ? "sidebar-thread-search-results" : undefined}
          aria-activedescendant={
            activeResultExists
              ? `sidebar-thread-search-result-${activeSearchResultIndex}`
              : undefined
          }
          className="min-w-0 flex-1"
        />
        {history.queries.length > 0 ? (
          <Menu open={historyMenuOpen} onOpenChange={setHistoryMenuOpen}>
            <MenuTrigger
              render={
                <Button size="icon-micro" variant="ghost-muted" aria-label={gt`Recent searches`} />
              }
            >
              <HistoryIcon className="size-3" />
            </MenuTrigger>
            <MenuPopup align="end" finalFocus={searchInputRef}>
              {history.queries.map((query) => (
                <MenuItem key={query} onClick={() => onSearchQueryChange(query)}>
                  <MenuItemLabel>{query}</MenuItemLabel>
                </MenuItem>
              ))}
              <MenuSeparator />
              <MenuItem
                onClick={() => {
                  onSearchQueryChange("");
                  history.clear();
                }}
              >
                <MenuItemLabel>{gt`Clear search history`}</MenuItemLabel>
              </MenuItem>
            </MenuPopup>
          </Menu>
        ) : null}
        {isSearching ? (
          <Button
            type="button"
            size="icon-micro"
            variant="ghost-muted"
            className="shrink-0"
            aria-label={gt`Clear thread search`}
            onClick={() => {
              onClearSearch();
              searchInputRef.current?.focus();
            }}
          >
            <XIcon className="size-3" />
          </Button>
        ) : null}
      </div>

      <div className="mt-1.5">
        <SharedTooltipTrigger
          render={
            <button
              type="button"
              disabled={newThreadDisabled}
              onClick={onNewThread}
              className="flex h-8.5 w-full cursor-pointer items-center justify-between gap-2 rounded-xl border border-border/75 bg-card/85 px-2.5 text-xs font-medium text-sidebar-foreground shadow-xs transition-[border-color,background-color,box-shadow,transform] duration-150 hover:border-border hover:bg-card hover:shadow-sm active:scale-[0.985] disabled:pointer-events-none disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
            >
              <span className="flex min-w-0 items-center gap-2">
                <SquarePenIcon className="size-3.5 shrink-0 text-primary" />
                <span className="truncate">
                  <T>New thread</T>
                </span>
              </span>
              {newThreadShortcutLabel ? <Kbd>{newThreadShortcutLabel}</Kbd> : null}
            </button>
          }
          label={
            showNewThreadInProjectHint ? (
              <span className="flex flex-col gap-0.5">
                <span>{newThreadLabel}</span>
                <span className="text-muted-foreground">
                  {newThreadInProjectShortcutLabel
                    ? gt`New thread in current project: Shift+click (${{ shortcut: newThreadInProjectShortcutLabel }})`
                    : gt`New thread in current project: Shift+click`}
                </span>
              </span>
            ) : (
              newThreadLabel
            )
          }
        />
      </div>
    </div>
  );
}

export function SidebarHeaderIconButton({
  label,
  tooltip = label,
  className,
  children,
  ...rest
}: {
  label: string;
  tooltip?: ReactNode;
  className?: string | undefined;
  children?: ReactNode;
} & Omit<
  ComponentProps<typeof SidebarMenuButton>,
  "children" | "className" | "tooltip" | "isActive" | "aria-label"
>) {
  return (
    <SharedTooltipTrigger
      render={
        <SidebarMenuButton
          size="icon"
          type="button"
          aria-label={label}
          {...rest}
          className={cn("relative size-7 shrink-0", className)}
        />
      }
      label={tooltip}
    >
      {children}
      <span
        aria-hidden
        className="pointer-events-none absolute left-1/2 top-1/2 size-[max(100%,3rem)] -translate-1/2 pointer-fine:hidden"
      />
    </SharedTooltipTrigger>
  );
}
