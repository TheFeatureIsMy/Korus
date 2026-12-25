import { useNavigate } from "@tanstack/react-router";
import { T, Var, msg, useGT, useMessages } from "gt-react";
import {
  ActivityIcon,
  AlertCircleIcon,
  ArrowRightIcon,
  BellDotIcon,
  BellIcon,
  CheckCircle2Icon,
  HandIcon,
} from "lucide-react";
import { memo, useState } from "react";

import { useNowMinute } from "../../hooks/useNowMinute";
import { useThreadRouteTarget } from "../../hooks/useThreadRouteTarget";
import type { MessageResolver } from "../../i18n/messages";
import { cn } from "../../lib/utils";
import { useDelegatedUnderParent, useProjects, useVisibleThreadShells } from "../../state/entities";
import { buildThreadRouteParams } from "../../threadRoutes";
import { formatRelativeTimeLabel } from "../../timestampFormat";
import { useUiStateStore } from "../../uiStateStore";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Popover, PopoverPopup, PopoverTrigger } from "../ui/popover";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { useSidebarMobile } from "../ui/sidebar";
import {
  deriveAttentionInbox,
  pickNextAttentionThread,
  type AttentionInboxItem,
  type AttentionInboxSummary,
  type AttentionReason,
} from "./SidebarAttentionInbox.logic";

export function useAttentionInboxSummary(): AttentionInboxSummary {
  const threads = useVisibleThreadShells();
  const projects = useProjects();
  const delegatedUnderParent = useDelegatedUnderParent();
  const localLastVisitedAtByThreadKey = useUiStateStore((state) => state.threadLastVisitedAtById);
  const now = useNowMinute();

  const projectTitleByKey = new Map<string, string>();
  for (const project of projects) {
    projectTitleByKey.set(`${project.environmentId}:${project.id}`, project.title);
  }

  return deriveAttentionInbox({
    threads,
    localLastVisitedAtByThreadKey,
    projectTitleByKey,
    delegatedUnderParent,
    now,
  });
}

function resolveAttentionReasonMeta(
  reason: AttentionReason,
  resolve: MessageResolver,
): {
  readonly label: string;
  readonly dotClassName: string;
  readonly textClassName: string;
} {
  switch (reason) {
    case "approval":
      return {
        label: resolve(msg("Pending Approval")),
        dotClassName: "bg-amber-500 dark:bg-amber-300/90",
        textClassName: "text-amber-600 dark:text-amber-300/90",
      };
    case "input":
      return {
        label: resolve(msg("Awaiting Input")),
        dotClassName: "bg-indigo-500 dark:bg-indigo-300/90",
        textClassName: "text-indigo-600 dark:text-indigo-300/90",
      };
    case "guest":
      return {
        label: resolve(msg("Guest Request")),
        dotClassName: "bg-sky-500 dark:bg-sky-300/90",
        textClassName: "text-sky-600 dark:text-sky-300/90",
      };
    case "plan":
      return {
        label: resolve(msg("Plan Ready")),
        dotClassName: "bg-violet-500 dark:bg-violet-300/90",
        textClassName: "text-violet-600 dark:text-violet-300/90",
      };
    case "failed":
      return {
        label: resolve(msg("Failed")),
        dotClassName: "bg-red-500 dark:bg-red-300/90",
        textClassName: "text-red-600 dark:text-red-300/90",
      };
    case "completed":
      return {
        label: resolve(msg("Completed")),
        dotClassName: "bg-emerald-500 dark:bg-emerald-300/90",
        textClassName: "text-emerald-600 dark:text-emerald-300/90",
      };
    case "running":
      return {
        label: resolve(msg("Running")),
        dotClassName: "bg-info",
        textClassName: "text-info",
      };
  }
}

function AttentionInboxSection({
  title,
  icon,
  items,
  activeThreadKey,
  nowMs,
  onSelect,
}: {
  title: string;
  icon: React.ReactNode;
  items: readonly AttentionInboxItem[];
  activeThreadKey: string | null;
  nowMs: number;
  onSelect: (item: AttentionInboxItem) => void;
}) {
  const messages = useMessages();
  const gt = useGT();
  if (items.length === 0) return null;

  return (
    <div className="flex flex-col gap-1">
      <div className="flex items-center justify-between px-2 pt-1.5 pb-0.5 text-2xs font-medium tracking-wide text-muted-foreground uppercase">
        <span className="inline-flex items-center gap-1.5">
          {icon}
          <span>{title}</span>
        </span>
        <span className="tabular-nums">{items.length}</span>
      </div>
      <ul className="flex flex-col gap-0.5">
        {items.map((item) => {
          const meta = resolveAttentionReasonMeta(item.reason, messages);
          const isCurrent = item.threadKey === activeThreadKey;
          const displayTitle = item.title.trim() || gt`Untitled thread`;
          const relativeTime = formatRelativeTimeLabel(item.activityAt, nowMs, messages);
          return (
            <li key={item.threadKey}>
              <button
                type="button"
                onClick={() => onSelect(item)}
                className={cn(
                  "group/inbox flex w-full cursor-pointer flex-col gap-0.5 rounded-lg px-2.5 py-2 text-left transition-colors duration-150 hover:bg-accent/80 focus-visible:bg-accent focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring",
                  isCurrent && "bg-accent/65 ring-1 ring-inset ring-border/60",
                )}
              >
                <div className="flex min-w-0 items-center gap-2">
                  <span
                    className={cn(
                      "size-1.5 shrink-0 rounded-full ring-2 ring-background/80",
                      meta.dotClassName,
                    )}
                  />
                  <span className="min-w-0 flex-1 truncate text-xs font-medium text-foreground">
                    {displayTitle}
                  </span>
                  {relativeTime ? (
                    <span className="shrink-0 text-2xs text-muted-foreground/80 tabular-nums">
                      {relativeTime}
                    </span>
                  ) : null}
                </div>
                <div className="flex min-w-0 items-center gap-1.5 pl-3.5 text-2xs">
                  <span className={cn("shrink-0 font-medium", meta.textClassName)}>
                    {meta.label}
                  </span>
                  {item.projectTitle ? (
                    <>
                      <span className="text-muted-foreground/50">·</span>
                      <span className="min-w-0 truncate text-muted-foreground">
                        {item.projectTitle}
                      </span>
                    </>
                  ) : null}
                </div>
              </button>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

export const SidebarAttentionInbox = memo(function SidebarAttentionInbox({
  onBackdrop,
}: {
  onBackdrop: boolean;
}) {
  const [open, setOpen] = useState(false);
  const summary = useAttentionInboxSummary();
  const navigate = useNavigate();
  const gt = useGT();
  const nowIso = useNowMinute();
  const nowMs = Date.parse(nowIso);
  const { isMobile, setOpenMobile } = useSidebarMobile();
  const routeTarget = useThreadRouteTarget();
  const activeThreadRef = routeTarget?.kind === "server" ? routeTarget.threadRef : null;
  const activeThreadKey = activeThreadRef
    ? `${activeThreadRef.environmentId}:${activeThreadRef.threadId}`
    : null;

  const nextAttentionItem = pickNextAttentionThread(
    summary,
    activeThreadRef
      ? { environmentId: activeThreadRef.environmentId, id: activeThreadRef.threadId }
      : null,
  );

  const openAttentionItem = (item: AttentionInboxItem) => {
    setOpen(false);
    if (isMobile) {
      setOpenMobile(false);
    }
    void navigate({
      to: "/$environmentId/$threadId",
      params: buildThreadRouteParams(item.threadRef),
    });
  };

  const triggerLabel =
    summary.totalCount > 0
      ? gt`Attention inbox (${{ count: summary.totalCount }})`
      : summary.running.length > 0
        ? gt`Attention inbox (${{ count: summary.running.length }} running)`
        : gt`Attention inbox`;

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <SharedTooltipTrigger
        label={triggerLabel}
        side="bottom"
        render={
          <PopoverTrigger
            render={
              <Button
                aria-label={triggerLabel}
                data-testid="sidebar-attention-inbox-trigger"
                className={cn(
                  "[-webkit-app-region:no-drag]",
                  onBackdrop && "relative top-auto translate-y-0",
                )}
                size={summary.totalCount > 0 ? "compact" : "icon-sm"}
                variant={onBackdrop ? "media-navigation" : "ghost"}
              />
            }
          />
        }
      >
        {summary.totalCount > 0 ? (
          <BellDotIcon className="size-3.5" />
        ) : (
          <BellIcon className="size-3.5" />
        )}
        {summary.totalCount > 0 ? (
          <Badge size="sm" variant={summary.urgentCount > 0 ? "warning" : "secondary"}>
            {summary.totalCount}
          </Badge>
        ) : summary.running.length > 0 ? (
          <span className="size-1.5 rounded-full bg-info" aria-hidden="true" />
        ) : null}
      </SharedTooltipTrigger>

      <PopoverPopup align="end" padding="compact" side="bottom" width="md">
        <div className="flex max-h-96 w-full flex-col gap-2">
          <div className="flex items-center justify-between gap-2 border-b border-border/60 px-2 pb-2">
            <div className="min-w-0">
              <div className="text-xs font-semibold text-foreground">
                <T>Attention Inbox</T>
              </div>
              <div className="text-2xs text-muted-foreground">
                {summary.totalCount > 0 ? (
                  <T>
                    <Var>{summary.totalCount}</Var> threads waiting on you
                  </T>
                ) : summary.running.length > 0 ? (
                  <T>
                    <Var>{summary.running.length}</Var> running now
                  </T>
                ) : (
                  <T>All threads are clear</T>
                )}
              </div>
            </div>
            {nextAttentionItem ? (
              <Button
                size="xs"
                variant="secondary"
                onClick={() => openAttentionItem(nextAttentionItem)}
              >
                <T>Jump next</T>
                <ArrowRightIcon className="size-3" />
              </Button>
            ) : null}
          </div>

          {summary.totalCount === 0 && summary.running.length === 0 ? (
            <div className="flex flex-col items-center justify-center gap-2 py-7 text-center">
              <div className="flex size-9 items-center justify-center rounded-full border border-border/60 bg-muted/50 text-muted-foreground/80">
                <CheckCircle2Icon className="size-4.5" />
              </div>
              <div className="text-xs font-medium text-foreground">
                <T>All caught up</T>
              </div>
              <div className="max-w-56 text-2xs leading-relaxed text-muted-foreground">
                <T>
                  Approvals, pending questions, errors, and unread completions across all projects
                  appear here.
                </T>
              </div>
            </div>
          ) : (
            <div className="flex flex-col gap-2 overflow-y-auto overscroll-contain pr-0.5">
              <AttentionInboxSection
                title={gt`Needs input`}
                icon={<HandIcon className="size-3 text-warning-foreground" />}
                items={summary.needsInput}
                activeThreadKey={activeThreadKey}
                nowMs={nowMs}
                onSelect={openAttentionItem}
              />
              <AttentionInboxSection
                title={gt`Errors`}
                icon={<AlertCircleIcon className="size-3 text-destructive-foreground" />}
                items={summary.errors}
                activeThreadKey={activeThreadKey}
                nowMs={nowMs}
                onSelect={openAttentionItem}
              />
              <AttentionInboxSection
                title={gt`Unread completions`}
                icon={<CheckCircle2Icon className="size-3 text-success-foreground" />}
                items={summary.unread}
                activeThreadKey={activeThreadKey}
                nowMs={nowMs}
                onSelect={openAttentionItem}
              />
              <AttentionInboxSection
                title={gt`Running`}
                icon={<ActivityIcon className="size-3 text-info" />}
                items={summary.running}
                activeThreadKey={activeThreadKey}
                nowMs={nowMs}
                onSelect={openAttentionItem}
              />
            </div>
          )}
        </div>
      </PopoverPopup>
    </Popover>
  );
});
