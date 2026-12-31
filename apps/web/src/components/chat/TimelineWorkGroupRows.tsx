import { TimelinePendingApprovalRow } from "./TimelinePendingApprovalRow";
import { WorkLogList, WorkLogRow } from "./WorkLog";
import type { WorktreeSetupSnapshot } from "@t3tools/contracts";
import { type EnvironmentId, type ToolActivityIcon } from "@t3tools/contracts";
import {
  resolveViewedImageAsset,
  workEntriesViewedImagePaths,
} from "@t3tools/client-runtime/work-log/presentation";
import { extractLatestThoughtLine } from "./thoughtCockpit.logic";
import { resolveWorkGroupScrollAnchor } from "@t3tools/client-runtime/work-log/scroll-anchor";
import { useAssetUrls } from "~/assets/assetUrls";
import { useStableCallback } from "~/hooks/useStableCallback";
import { observeResize } from "~/lib/observeResize";
import { tickTextContent } from "~/lib/tickTextContent";
import { observeVisibleAnimation } from "../../lib/visibleAnimation";
import { T, useGT, useMessages } from "gt-react";
import { memo, use, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { LegendList, type LegendListRef } from "@legendapp/list/react";
import { workEntryDisplayIndicatesToolFailure } from "../../session-logic";
import { assetMediaActionsSource } from "./ChatMarkdownMedia";
import { ChevronDownIcon, Minimize2Icon, XIcon } from "lucide-react";
import ThoughtLine from "../reactbits/ThoughtLine";
import { ThinkingEcg } from "./ThinkingEcg";
import { buildEcgActivityFromEntries } from "@t3tools/shared/thinkingEcg";
import { AgentIdentityMedallion, type TimelineActiveProvider } from "./AgentIdentityMedallion";
import { LiveThoughtCockpit } from "./LiveThoughtCockpit";
import { Button } from "../ui/button";
import { getVirtualizedScrollFadeClassName } from "../ui/scroll-area";
import {
  liveWorkEntryLabel,
  resolveWorkGroupScrollIndex,
  shouldFollowWorkGroupAppend,
  workEntryIsVisibleInGroup,
  type MessagesTimelineRow,
} from "./MessagesTimeline.logic";
import { Popover, PopoverPopup, PopoverTrigger } from "../ui/popover";
import { Spinner } from "../ui/spinner";
import { WorktreeSetupCard } from "./WorktreeSetupCard";
import { cn } from "~/lib/utils";
import {
  TimelineRowCtx,
  TimelineRowActivityCtx,
  WorkGroupViewCtx,
  type WorkGroupViewedImage,
  type TimelineWorkEntry,
  type TimelineRow,
} from "./timelineRowContext";
import { ActivityShimmerOverlay } from "./TimelineRowParts";
import {
  failedToolIconClassName,
  toolIconAcceptsTint,
  type WorkEntryIconName,
  ToolActivityIconView,
} from "./TimelineToolActivityIcon";
import {
  useThreadReadTarget,
  threadReadLabel,
  ThreadReadLabel,
  ReasoningTraceContent,
  SimpleWorkEntryRow,
} from "./TimelineWorkEntryRow";
import { toolGroupSummaryIconName, workEntryIconName } from "./TimelineWorkEntryRow.logic";
import { formatWorkingTimerNow } from "./TimelineWorkGroupRows.logic";
import { useMcpServerIcon } from "./McpServerIconsContext";

export const WorkGroupSection = memo(function WorkGroupSection({
  anchorKey,
  groupedEntries,
  isExpandedToolGroup,
  displayLabel,
}: {
  anchorKey: string;
  groupedEntries: Extract<MessagesTimelineRow, { kind: "work" }>["groupedEntries"];
  isExpandedToolGroup: boolean;
  displayLabel?: string | undefined;
}) {
  const { workspaceRoot, routeThreadKey, pendingApprovals } = use(TimelineRowCtx);
  const gt = useGT();
  const nonEmptyEntries = groupedEntries.filter((entry) => {
    const item = entry.projectedItem?.item;
    return (
      (item?.type === "approval_request" && pendingApprovals.has(item.requestId)) ||
      workEntryIsVisibleInGroup(entry, isExpandedToolGroup)
    );
  });

  if (nonEmptyEntries.length === 0) return null;
  if (isExpandedToolGroup && nonEmptyEntries.every((entry) => entry.itemType === "reasoning")) {
    return <ReasoningTraceContent entries={nonEmptyEntries} />;
  }
  if (isExpandedToolGroup) {
    return (
      <ExpandedWorkGroupEntries
        key={`${routeThreadKey}:${anchorKey}`}
        anchorKey={anchorKey}
        entries={nonEmptyEntries}
        groupedEntries={groupedEntries}
        workspaceRoot={workspaceRoot}
      />
    );
  }

  return (
    <section aria-label={gt`Activity`}>
      {nonEmptyEntries.map((workEntry) => (
        <SimpleWorkEntryRow
          key={workEntry.id}
          workEntry={workEntry}
          workspaceRoot={workspaceRoot}
          displayLabel={displayLabel}
          groupAnchorKey={anchorKey}
        />
      ))}
    </section>
  );
});

function WorkingTimer({ createdAt }: { createdAt: string }) {
  const { activeThreadEnvironmentId } = use(TimelineRowCtx);
  return (
    <span
      ref={tickTextContent(() => formatWorkingTimerNow(createdAt, activeThreadEnvironmentId), true)}
      className="tabular-nums"
    />
  );
}

const compactWorkEntryHeight = 24;
const workGroupOverflowAllowance = 2 * compactWorkEntryHeight;

// The thumbnail strip below the group is its own virtualized row, so the gallery an expanded
// entry opens is built from the same entries rather than from the strip's mounted images.
function useWorkGroupViewedImages(
  groupedEntries: ReadonlyArray<TimelineWorkEntry>,
): ReadonlyArray<WorkGroupViewedImage> {
  const { threadRef, workspaceRoot, activeThreadEnvironmentId } = use(TimelineRowCtx);
  const gt = useGT();
  const fallbackName = gt({ context: "fallback name of an image without alt text" })`image`;
  const viewed = threadRef
    ? workEntriesViewedImagePaths(groupedEntries).flatMap((path) => {
        const asset = resolveViewedImageAsset(path, {
          threadId: threadRef.threadId,
          workspaceRoot,
        });
        return asset ? [{ path, asset }] : [];
      })
    : [];
  const environmentId = threadRef?.environmentId ?? activeThreadEnvironmentId;
  const urls = useAssetUrls(
    environmentId,
    viewed.map(({ asset }) => asset.resource),
  );
  return viewed.map(({ path, asset }, index) => {
    const url = urls[index];
    if (!url) return { path, item: null };
    const src = url + asset.srcFragment;
    const name = asset.alt.trim() || fallbackName;
    return {
      path,
      item: {
        src,
        name,
        actionsSource: assetMediaActionsSource({
          environmentId,
          resource: asset.resource,
          kind: "image",
          name: asset.alt || fallbackName,
          src,
          workspaceRoot,
        }),
      },
    };
  });
}

function ExpandedWorkGroupEntries({
  anchorKey,
  entries,
  groupedEntries,
  workspaceRoot,
}: {
  anchorKey: string;
  entries: TimelineWorkEntry[];
  groupedEntries: ReadonlyArray<TimelineWorkEntry>;
  workspaceRoot: string | undefined;
}) {
  const { workGroupViewState: viewState, onToggleWorkEntry } = use(TimelineRowCtx);
  const gt = useGT();
  const [initialScrollIndex] = useState(() =>
    resolveWorkGroupScrollIndex(entries, viewState.scrollPositions.get(anchorKey)),
  );
  const [restoringPosition, setRestoringPosition] = useState(initialScrollIndex !== undefined);
  const listRef = useRef<LegendListRef>(null);
  const [expandedContentHeight, setExpandedContentHeight] = useState(0);
  const [fitsWithAllowance, setFitsWithAllowance] = useState(true);
  const [fades, setFades] = useState({ top: false, bottom: false, viewportHeight: 0 });
  const [appendState, setAppendState] = useState({ entries, follow: false });
  // Capture the pre-change edge once per incoming array, before new layout
  // metrics arrive. Edge/viewport changes never turn a status update into a follow.
  if (appendState.entries !== entries) {
    setAppendState({
      entries,
      follow:
        fades.viewportHeight > 0 &&
        shouldFollowWorkGroupAppend(appendState.entries, entries, fades.bottom ? Infinity : 0),
    });
  }

  const viewedImages = useWorkGroupViewedImages(groupedEntries);
  const groupView = {
    state: viewState,
    viewedImages,
    onToggleEntry: (expanding: boolean) => onToggleWorkEntry(anchorKey, expanding),
  };
  const updateScrollFades = useStableCallback(() => {
    const element = listRef.current?.getScrollableNode();
    if (!element) return;
    const distanceFromEnd = element.scrollHeight - element.clientHeight - element.scrollTop;
    const viewportHeight = element.clientHeight;
    const top = element.scrollTop > 1;
    const bottom = distanceFromEnd > 1;
    setFades((previous) =>
      previous.top === top &&
      previous.bottom === bottom &&
      previous.viewportHeight === viewportHeight
        ? previous
        : { top, bottom, viewportHeight },
    );
  });

  const handleScroll = () => {
    const state = listRef.current?.getState();
    const position = state && resolveWorkGroupScrollAnchor(state);
    if (position) {
      viewState.scrollPositions.set(anchorKey, {
        entryId: position.rowId,
        offset: position.offsetWithinRow,
      });
    }
    updateScrollFades();
  };

  const handleLoad = () => {
    const list = listRef.current;
    const element = list?.getScrollableNode();
    if (initialScrollIndex && list && element) {
      // Bootstrap can report the restored target before the DOM has applied it.
      // Reconcile once at load, before releasing the measured anchor row.
      const offset = Math.max(
        0,
        Math.min(list.getState().scroll, element.scrollHeight - element.clientHeight),
      );
      if (Math.abs(element.scrollTop - offset) > 1) {
        void list.scrollToOffset({ offset, animated: false });
      }
    }
    setRestoringPosition(false);
  };

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- measures the list and its content to set the height limit and scroll fades
  useLayoutEffect(() => {
    const element = listRef.current?.getScrollableNode();
    if (!element) return;
    const updateLayout = () => {
      const overflow = element.scrollHeight - element.clientHeight;
      // Fractional zoom can round scrollHeight 1px above clientHeight on content that fits;
      // without this slack the allowance toggles on every layout pass.
      setFitsWithAllowance(
        (previous) => overflow <= (previous ? 1 : workGroupOverflowAllowance - 1),
      );
      updateScrollFades();
    };
    updateLayout();
    const content = element.firstElementChild;
    let rafId: number | null = null;
    const stopObserving = observeResize(content ? [element, content] : element, () => {
      if (rafId !== null) window.cancelAnimationFrame(rafId);
      rafId = window.requestAnimationFrame(() => {
        rafId = null;
        updateLayout();
      });
    });
    return () => {
      if (rafId !== null) window.cancelAnimationFrame(rafId);
      stopObserving();
    };
  }, [updateScrollFades]);

  const renderEntry = ({ item }: { item: TimelineWorkEntry }) => (
    <SimpleWorkEntryRow key={item.id} workEntry={item} workspaceRoot={workspaceRoot} />
  );

  const updateExpandedContentHeight = () => {
    const state = listRef.current?.getState();
    let height = 0;
    for (const entryId of viewState.expandedEntries) {
      if (state?.indexByKey(entryId) === undefined) continue;
      height += Math.max(
        0,
        (state.sizes.get(entryId) ?? compactWorkEntryHeight) - compactWorkEntryHeight,
      );
    }
    setExpandedContentHeight(height);
  };

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reads expanded row sizes from LegendList's measured state after layout
  useLayoutEffect(updateExpandedContentHeight, [entries, updateExpandedContentHeight]);

  return (
    <WorkGroupViewCtx value={groupView}>
      <div className="reasoning-reveal-enter mt-1.5 rounded-xl border border-border/50 bg-muted/20 px-2.5 py-1.5 dark:bg-card/45">
        <WorkLogList>
          <LegendList
            ref={listRef}
            data={entries}
            extraData={workspaceRoot}
            keyExtractor={workEntryKey}
            renderItem={renderEntry}
            estimatedItemSize={compactWorkEntryHeight}
            drawDistance={240}
            recycleItems
            {...(initialScrollIndex ? { initialScrollIndex } : {})}
            maintainScrollAtEnd={
              appendState.follow ? { animated: false, on: { dataChange: true } } : false
            }
            maintainScrollAtEndThreshold={1 / Math.max(1, fades.viewportHeight)}
            // Measure the restored row even when an intra-row offset puts its
            // estimated bounds outside the list's small bootstrap render window.
            {...(restoringPosition && initialScrollIndex
              ? { alwaysRender: { indices: [initialScrollIndex.index] } }
              : {})}
            maintainVisibleContentPosition
            onLoad={handleLoad}
            onScroll={handleScroll}
            onLayout={updateScrollFades}
            onItemSizeChanged={updateExpandedContentHeight}
            tabIndex={0}
            role="region"
            aria-label={gt`Tool calls`}
            data-tool-group-scroll
            style={{
              maxHeight: `min(calc(min(18rem, 48dvh) + ${
                expandedContentHeight + (fitsWithAllowance ? workGroupOverflowAllowance : 0)
              }px), calc(100dvh - 19rem))`,
            }}
            className={cn(
              "scrollbar-gutter-stable scroll-py-6 overflow-x-hidden rounded-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/70",
              getVirtualizedScrollFadeClassName(fades),
            )}
          />
        </WorkLogList>
      </div>
    </WorkGroupViewCtx>
  );
}

const workEntryKey = (entry: TimelineWorkEntry) => entry.id;

export function WorkingTimelineRow({ row }: { row: Extract<TimelineRow, { kind: "working" }> }) {
  const ctx = use(TimelineRowCtx);
  const { isCompacting, isPreparingWorktree, backgroundWorktreeSetup, workingHeaderOwnedByCard } =
    use(TimelineRowActivityCtx);
  const compacting = row.compacting === true || isCompacting;
  if (workingHeaderOwnedByCard && !isPreparingWorktree && !compacting && !backgroundWorktreeSetup) {
    return null;
  }
  const shimmer = true;
  const label = isPreparingWorktree ? (
    <T>Setting up worktree…</T>
  ) : compacting ? (
    <CompactingLabel createdAt={row.createdAt} />
  ) : row.createdAt ? (
    <T>
      Working for <WorkingTimer createdAt={row.createdAt} />
    </T>
  ) : (
    <T>Working...</T>
  );
  return (
    <div className="pb-1.5">
      <div className="border-b border-border/60 pb-2 pt-1">
        <div className="flex h-6 min-w-0 items-center gap-2 px-1 text-sm leading-relaxed text-muted-foreground tabular-nums">
          <AgentIdentityMedallion
            state="think"
            provider={ctx.activeProvider}
            environmentId={ctx.activeThreadEnvironmentId}
          />
          <span
            ref={observeVisibleAnimation}
            className="relative shrink-0 overflow-hidden whitespace-nowrap"
          >
            {label}
            {shimmer ? <ActivityShimmerOverlay>{label}</ActivityShimmerOverlay> : null}
          </span>
          {backgroundWorktreeSetup ? (
            <BackgroundWorktreeSetupChip snapshot={backgroundWorktreeSetup} />
          ) : null}
        </div>
      </div>
    </div>
  );
}

function BackgroundWorktreeSetupChip({ snapshot }: { snapshot: WorktreeSetupSnapshot }) {
  const ctx = use(TimelineRowCtx);
  const gt = useGT();
  const terminalId = snapshot.setupScript?.terminalId ?? null;
  const openTerminal = ctx.onOpenWorktreeSetupTerminal;
  const onOpenTerminal = openTerminal && terminalId ? () => openTerminal(terminalId) : null;
  const scriptName = snapshot.setupScript?.name ?? gt`Setup script`;
  return (
    <Popover>
      <PopoverTrigger
        render={
          <Button
            variant="ghost-muted"
            size="micro"
            className="ml-auto min-w-0 shrink-0"
            aria-label={gt`Background setup is still running: ${{ scriptName }}. Show setup progress.`}
          />
        }
      >
        <Spinner className="size-3 shrink-0" />
        <span className="truncate">
          <T>Background setup</T>
        </span>
      </PopoverTrigger>
      <PopoverPopup side="bottom" align="end" width="lg" padding="compact">
        <WorktreeSetupCard
          snapshot={snapshot}
          embedded
          onCancel={null}
          onWorkLocally={null}
          onOpenTerminal={onOpenTerminal}
        />
      </PopoverPopup>
    </Popover>
  );
}

function CompactingLabel({ createdAt }: { createdAt: string | null }) {
  return (
    <span className="inline-flex items-center gap-1.5">
      <Minimize2Icon aria-hidden="true" className="size-3" />
      {createdAt ? (
        <span>
          <T>
            Compacting for <WorkingTimer createdAt={createdAt} />
          </T>
        </span>
      ) : (
        <T>Compacting…</T>
      )}
    </span>
  );
}

const PLACEHOLDER_THREAD_READ_ENTRY: TimelineWorkEntry = {
  id: "live-thought-placeholder",
  createdAt: "",
  label: "",
  tone: "tool",
};

export function LiveThoughtTimelineRow({
  row,
}: {
  row: Extract<TimelineRow, { kind: "work-live" | "thinking" }>;
}) {
  const ctx = use(TimelineRowCtx);
  const {
    isCompacting,
    isPreparingWorktree,
    liveAnswerPreview,
    liveWorkEntries,
    providerStartingLabel,
    providerStarting,
    activeTurnStartedAt,
  } = use(TimelineRowActivityCtx);
  const gt = useGT();
  const m = useMessages();
  const activeWorkRow = row.kind === "work-live" && row.active ? row : null;
  const threadTarget = useThreadReadTarget(
    activeWorkRow ? activeWorkRow.entry : PLACEHOLDER_THREAD_READ_ENTRY,
    ctx.activeThreadEnvironmentId,
    activeWorkRow !== null && ctx.threadRef !== null,
  );

  if (row.kind === "work-live" && !row.active) {
    return <LiveWorkEntryTimelineRow row={row} />;
  }

  const live = row.kind === "work-live" ? row.active : ctx.pendingApprovals.size === 0;
  const ecgActivity = buildEcgActivityFromEntries(liveWorkEntries, {
    isLive: live,
    isFailed: workEntryDisplayIndicatesToolFailure,
  });

  if (row.kind === "thinking") {
    if (isPreparingWorktree || isCompacting) return <WorkLogRow label="" />;
    const providerStartingText = providerStartingLabel === null ? null : m(providerStartingLabel);
    const isStarting = providerStarting !== null && providerStartingText !== null;
    const statusText = providerStartingText ?? row.label ?? gt`Thinking`;
    const streamText = isStarting ? "" : (liveAnswerPreview ?? "");
    const turnStartedAt = activeTurnStartedAt ?? row.createdAt;
    const timerNode = live ? (
      turnStartedAt ? (
        <T>
          Working for <WorkingTimer createdAt={turnStartedAt} />
        </T>
      ) : (
        <T>Working...</T>
      )
    ) : undefined;
    const { groupId } = row;
    return (
      <LiveThoughtCockpit
        isLive={live}
        isStarting={isStarting}
        provider={providerStarting ?? ctx.activeProvider}
        environmentId={ctx.activeThreadEnvironmentId}
        statusLabel={statusText}
        placeholderStepLabel={row.label ?? undefined}
        streamText={streamText}
        entries={[]}
        ecgActivity={ecgActivity}
        timerNode={timerNode}
        resolveStepLabel={() => ""}
        {...(groupId !== undefined
          ? {
              expanded: row.expanded === true,
              onToggleExpanded: () => ctx.onToggleWorkGroup(groupId, row.id),
            }
          : {})}
      />
    );
  }

  if (!activeWorkRow) return null;
  const item = activeWorkRow.entry.projectedItem?.item;
  const pendingApproval =
    item?.type === "approval_request" ? ctx.pendingApprovals.get(item.requestId) : undefined;
  if (pendingApproval) return <TimelinePendingApprovalRow approval={pendingApproval} />;

  const label = liveWorkEntryLabel(activeWorkRow.entry, ctx.workspaceRoot, true, m);
  const threadLabel = threadReadLabel(label, activeWorkRow.entry, threadTarget, m);
  const rawThoughtLine = activeWorkRow.thought
    ? extractLatestThoughtLine(activeWorkRow.thought.detail ?? "")
    : "";
  const thoughtLine = !activeWorkRow.expanded ? rawThoughtLine : "";
  const thoughtIsStatus = thoughtLine !== "" && activeWorkRow.entry === activeWorkRow.thought;
  const timerStart = activeTurnStartedAt ?? activeWorkRow.createdAt;
  return (
    <LiveThoughtCockpit
      isLive={true}
      failed={workEntryDisplayIndicatesToolFailure(activeWorkRow.entry)}
      provider={ctx.activeProvider}
      environmentId={ctx.activeThreadEnvironmentId}
      statusLabel={thoughtIsStatus ? gt`Thinking` : (threadLabel?.text ?? label)}
      streamText={rawThoughtLine}
      entries={activeWorkRow.groupedEntries}
      ecgActivity={ecgActivity}
      expanded={activeWorkRow.expanded}
      onToggleExpanded={() => ctx.onToggleWorkGroup(activeWorkRow.groupId, activeWorkRow.id)}
      timerNode={
        <T>
          Working for <WorkingTimer createdAt={timerStart} />
        </T>
      }
      resolveStepLabel={(entry) =>
        liveWorkEntryLabel(
          entry,
          ctx.workspaceRoot,
          entry.toolLifecycleStatus === "inProgress" || entry.id === activeWorkRow.entry.id,
          m,
        )
      }
      resolveStepDetail={(entry) => entry.command?.trim() || entry.detail?.trim() || undefined}
      isStepFailed={(entry) => workEntryDisplayIndicatesToolFailure(entry)}
    />
  );
}

function LiveActivityRow({
  label,
  iconName,
  iconNode,
  toolIcon,
  failed = false,
  active = false,
  shimmer = false,
}: {
  label: ReactNode;
  iconName?: WorkEntryIconName;
  /** Replaces the named icon. */
  iconNode?: ReactNode;
  toolIcon?: ToolActivityIcon | undefined;
  failed?: boolean;
  active?: boolean;
  shimmer?: boolean;
}) {
  const animated = active && !failed;
  const showShimmer = animated && shimmer;
  return (
    <div
      ref={animated ? observeVisibleAnimation : undefined}
      className="relative min-h-6 w-fit max-w-full min-w-0 overflow-hidden rounded-md text-sm leading-relaxed"
    >
      <LiveActivityContent
        label={label}
        iconName={iconName}
        iconNode={iconNode}
        toolIcon={toolIcon}
        failed={failed}
        announceFailure={failed}
        active={animated && !shimmer}
      />
      {showShimmer ? (
        <ActivityShimmerOverlay>
          <LiveActivityContent
            label={label}
            iconName={iconName}
            iconNode={iconNode}
            toolIcon={toolIcon}
            highlighted
          />
        </ActivityShimmerOverlay>
      ) : null}
    </div>
  );
}

function LiveActivityContent({
  label,
  iconName,
  iconNode,
  toolIcon,
  failed = false,
  announceFailure = false,
  active = false,
  highlighted = false,
}: {
  label: ReactNode;
  iconName: WorkEntryIconName | undefined;
  iconNode?: ReactNode;
  toolIcon?: ToolActivityIcon | undefined;
  failed?: boolean;
  announceFailure?: boolean;
  active?: boolean;
  highlighted?: boolean;
}) {
  const gt = useGT();
  const showTrailingFailureMark =
    failed && iconName !== undefined && !toolIconAcceptsTint(toolIcon);

  return (
    <WorkLogRow
      icon={
        iconName ? (
          <span
            className={cn(
              "flex size-4 items-center justify-center",
              failed
                ? failedToolIconClassName
                : highlighted
                  ? "text-foreground"
                  : "text-icon-muted",
            )}
            role={announceFailure ? "img" : undefined}
            aria-label={announceFailure ? gt`Tool call failed` : undefined}
          >
            {iconNode ? (
              <span className={cn("flex", !highlighted && "opacity-70")}>{iconNode}</span>
            ) : (
              <ToolActivityIconView
                icon={toolIcon}
                fallbackName={iconName}
                className="block size-4 shrink-0 stroke-2"
                muted={!highlighted}
              />
            )}
          </span>
        ) : null
      }
      label={
        <span
          className={cn(
            "block truncate",
            highlighted && "text-foreground",
            active && "live-tool-shine",
          )}
        >
          {label}
        </span>
      }
      trailing={
        showTrailingFailureMark ? (
          <XIcon aria-hidden className={cn("size-3 shrink-0", failedToolIconClassName)} />
        ) : null
      }
    />
  );
}

export function LiveWorkEntryTimelineRow({
  row,
}: {
  row: Extract<TimelineRow, { kind: "work-live" }>;
}) {
  const ctx = use(TimelineRowCtx);
  const { activeTurnStartedAt } = use(TimelineRowActivityCtx);
  const serverIcon = useMcpServerIcon(row.entry.toolSource?.key);
  const gt = useGT();
  const m = useMessages();
  const threadTarget = useThreadReadTarget(
    row.entry,
    ctx.activeThreadEnvironmentId,
    ctx.threadRef !== null,
  );
  const label = liveWorkEntryLabel(row.entry, ctx.workspaceRoot, row.active, m);
  const threadLabel = threadReadLabel(label, row.entry, threadTarget, m);

  const item = row.entry.projectedItem?.item;
  const pendingApproval =
    item?.type === "approval_request" ? ctx.pendingApprovals.get(item.requestId) : undefined;
  if (pendingApproval) return <TimelinePendingApprovalRow approval={pendingApproval} />;

  const failed = workEntryDisplayIndicatesToolFailure(row.entry);
  const rawThoughtLine = row.thought ? extractLatestThoughtLine(row.thought.detail ?? "") : "";
  const thoughtLine = !row.expanded ? rawThoughtLine : "";
  const thoughtIsStatus = thoughtLine !== "" && row.entry === row.thought;
  const activeStepText = threadLabel?.text ?? label;
  const timerStart = activeTurnStartedAt ?? row.createdAt;
  const useThoughtCockpit =
    row.active ||
    row.groupedEntries.length > 1 ||
    rawThoughtLine !== "" ||
    row.entry.itemType === "reasoning";

  if (useThoughtCockpit) {
    return (
      <LiveThoughtCockpit
        isLive={row.active}
        failed={failed}
        provider={ctx.activeProvider}
        environmentId={ctx.activeThreadEnvironmentId}
        statusLabel={thoughtIsStatus ? (row.active ? gt`Thinking` : gt`Thought`) : activeStepText}
        streamText={rawThoughtLine}
        entries={row.groupedEntries}
        expanded={row.expanded}
        onToggleExpanded={() => ctx.onToggleWorkGroup(row.groupId, row.id)}
        timerNode={
          row.active ? (
            <T>
              Working for <WorkingTimer createdAt={timerStart} />
            </T>
          ) : undefined
        }
        resolveStepLabel={(entry) =>
          liveWorkEntryLabel(
            entry,
            ctx.workspaceRoot,
            row.active && (entry.toolLifecycleStatus === "inProgress" || entry.id === row.entry.id),
            m,
          )
        }
        resolveStepDetail={(entry) => entry.command?.trim() || entry.detail?.trim() || undefined}
        isStepFailed={(entry) => workEntryDisplayIndicatesToolFailure(entry)}
      />
    );
  }

  const showLiveDot = row.active && !failed;
  const activityNode = (
    <LiveActivityRow
      label={threadLabel ? <ThreadReadLabel label={threadLabel} linked={false} /> : label}
      iconName={workEntryIconName(row.entry)}
      toolIcon={row.entry.toolIcon ?? row.entry.toolSource?.icon ?? serverIcon}
      failed={failed}
      active={row.active}
      shimmer={false}
    />
  );

  return (
    <button
      type="button"
      className="group/live-work flex min-h-7 w-full max-w-full cursor-pointer items-center justify-between gap-2 rounded-md px-1.5 py-0.5 text-left transition-colors hover:bg-muted/45 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/70"
      aria-label={
        failed ? gt`${{ label: threadLabel?.text ?? label }}, tool call failed` : undefined
      }
      aria-expanded={row.expanded}
      onClick={() => ctx.onToggleWorkGroup(row.groupId, row.id)}
    >
      <div className="flex min-w-0 flex-1 items-center gap-2">
        {row.entry.itemType === "reasoning" ? (
          <AgentIdentityMedallion
            state={showLiveDot ? "think" : "settled"}
            provider={ctx.activeProvider}
            environmentId={ctx.activeThreadEnvironmentId}
            failed={failed}
          />
        ) : showLiveDot ? (
          <span
            ref={observeVisibleAnimation}
            aria-hidden
            className="thinking-live-pulse size-1.5 shrink-0 rounded-full bg-primary/80"
          />
        ) : null}
        <div className="min-w-0 flex-1">{activityNode}</div>
      </div>
      <ChevronDownIcon
        aria-hidden
        className={cn(
          "size-3.5 shrink-0 text-icon-muted opacity-75 transition-transform duration-200",
          row.expanded && "rotate-180",
        )}
      />
    </button>
  );
}

export function WorkGroupToggleTimelineRow({
  row,
}: {
  row: Extract<TimelineRow, { kind: "work-toggle" }>;
}) {
  const ctx = use(TimelineRowCtx);
  const serverIcon = useMcpServerIcon(row.toolSourceKey);
  return (
    <WorkGroupHeader
      label={row.summary}
      iconName={row.toolSurface ?? toolGroupSummaryIconName(row.summaryKind)}
      toolIcon={row.toolIcon ?? serverIcon}
      provider={ctx.activeProvider}
      environmentId={ctx.activeThreadEnvironmentId}
      failed={row.hasFailure}
      expanded={row.expanded}
      hiddenCount={row.hiddenCount}
      isReasoning={row.summaryKind === "reasoning"}
      seedKey={row.id}
      onToggle={() => ctx.onToggleWorkGroup(row.groupId, row.id)}
    />
  );
}

function WorkGroupHeader(props: {
  label: string;
  iconName: WorkEntryIconName;
  toolIcon?: ToolActivityIcon | undefined;
  provider?: TimelineActiveProvider | null | undefined;
  environmentId?: EnvironmentId | null | undefined;
  failed?: boolean | undefined;
  expanded: boolean;
  hiddenCount: number;
  isReasoning: boolean;
  seedKey?: string | undefined;
  onToggle: () => void;
}) {
  const gt = useGT();
  if (props.isReasoning) {
    const labelText =
      props.hiddenCount === 1
        ? props.expanded
          ? gt`Hide thinking`
          : gt`Show thinking`
        : props.label;
    return (
      <button
        type="button"
        aria-label={props.failed ? gt`${{ label: props.label }}, tool call failed` : props.label}
        aria-expanded={props.expanded}
        onClick={props.onToggle}
        className="group/timeline-row flex w-full max-w-full cursor-pointer select-none items-center gap-3 rounded-lg px-2 py-1 text-xs font-medium text-muted-foreground transition-colors hover:bg-muted/60 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/70"
      >
        <AgentIdentityMedallion
          state="settled"
          provider={props.provider}
          environmentId={props.environmentId}
          failed={props.failed}
          className="shrink-0"
        />
        <ThoughtLine
          glyph="none"
          collapsible={false}
          showTimer={false}
          working={false}
          doneLabel={labelText}
          fontSize={12.5}
          color="var(--muted-foreground)"
          className="max-w-[38%] min-w-0 shrink-0"
          renderLabel={(text) => <span className="relative block max-w-full truncate">{text}</span>}
        />
        <ThinkingEcg
          state={props.failed ? "failed" : "done"}
          activity={{
            isLive: false,
            failed: Boolean(props.failed),
            taskKind: "thinking",
            thoughtLength: props.label.length * Math.max(1, props.hiddenCount),
            activeToolCount: 0,
            toolCount: 0,
            completedToolCount: 0,
            failedToolCount: props.failed ? 1 : 0,
          }}
          seedKey={props.seedKey ?? props.label}
        />
        {props.hiddenCount > 1 ? (
          <span className="relative shrink-0 font-mono text-2xs tabular-nums text-muted-foreground/80">
            {gt`${props.hiddenCount} steps`}
          </span>
        ) : null}
        <ChevronDownIcon
          aria-hidden
          className={cn(
            "relative size-3.5 shrink-0 text-icon-muted opacity-75 transition-transform duration-200",
            props.expanded && "rotate-180",
          )}
        />
      </button>
    );
  }
  return (
    <button
      type="button"
      aria-label={props.failed ? gt`${{ label: props.label }}, tool call failed` : props.label}
      aria-expanded={props.expanded}
      onClick={props.onToggle}
      className={cn(
        "group/timeline-row inline-flex max-w-full cursor-pointer select-none items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/70",
        props.failed
          ? "border-destructive/30 bg-destructive/8 text-destructive hover:bg-destructive/12"
          : "border-border/50 bg-muted/25 text-muted-foreground hover:border-border/80 hover:bg-muted/50 hover:text-foreground",
      )}
    >
      <span aria-hidden="true" className="inline-flex shrink-0 items-center">
        <ToolActivityIconView
          icon={props.toolIcon}
          fallbackName={props.iconName}
          className={cn(
            "size-3.5 shrink-0 stroke-2",
            props.failed ? failedToolIconClassName : "text-icon-muted",
          )}
          muted={!props.failed}
        />
      </span>
      <span className="min-w-0 truncate">{props.label}</span>
      {props.hiddenCount > 1 ? (
        <span className="shrink-0 font-mono text-2xs tabular-nums text-muted-foreground/75">
          · {props.hiddenCount}
        </span>
      ) : null}
      <ChevronDownIcon
        aria-hidden
        className={cn(
          "size-3 shrink-0 text-icon-muted opacity-70 transition-transform duration-200",
          props.expanded && "rotate-180",
        )}
      />
    </button>
  );
}
