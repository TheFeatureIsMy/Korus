import { shouldPreserveAssistantLineBreaks } from "@t3tools/shared/assistantInsights";
import { MessageId, PROVIDER_DISPLAY_NAMES, type TurnItemId } from "@t3tools/contracts";
import { canForkProjectedAssistantItem } from "@t3tools/client-runtime/state/thread-workflows";
import { agentWorkingDirectories } from "@t3tools/client-runtime/workspace-basename-lookup";
import { T, useGT, useMessages } from "gt-react";
import { use, useRef, useState } from "react";
import { type ChatMessage } from "../../types";
import ChatMarkdown from "../ChatMarkdown";
import { GitForkIcon, ReplyIcon } from "lucide-react";
import StatusMark from "../reactbits/StatusMark";
import { captureAssistantMessageOpening } from "~/lib/assistantTextSelection";
import { responseContextRecord } from "~/lib/composerContextRecords";
import { Button } from "../ui/button";
import { ProposedPlanCard } from "./ProposedPlanCard";
import { HtmlRenderFrame } from "./HtmlRenderFrame";
import { McpAppFrame } from "./McpAppFrame";
import { readResponseSubagents, useAssistantMessageText } from "../../state/entities";
import { MessageCopyButton } from "./MessageCopyButton";
import { AssistantCitationSource } from "./AssistantCitationSource";
import { resolveAssistantMessageCopyState } from "./MessagesTimeline.logic";
import { assistantMessageProvider } from "./MessagesTimeline.logic";
import { useAtomValue } from "@effect/atom-react";
import { serverEnvironment } from "../../state/server";
import { cn } from "~/lib/utils";
import { APP_BASE_NAME } from "../../branding";
import { formatChatTimestampTooltip, formatDayAwareTimestamp } from "../../timestampFormat";
import { readThreadTurnItems } from "../../state/entities";
import { useV2ItemSupport } from "../../state/v2ItemSupport";
import { TimelineRowCtx, TimelineRowActivityCtx, type TimelineRow } from "./timelineRowContext";
import { MESSAGE_HEADING_LEVEL, MessageAuthorHeading } from "./TimelineRowParts";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { AgentIdentityMedallion } from "./AgentIdentityMedallion";
import { extractAssistantOutline, type AssistantOutlineHeading } from "./assistantOutline.logic";
import { useSmoothStreamingReveal } from "./useSmoothStreamingText";

export function AssistantTimelineRow({ row }: { row: Extract<TimelineRow, { kind: "message" }> }) {
  const ctx = use(TimelineRowCtx);
  const gt = useGT();
  const containerRef = useRef<HTMLDivElement>(null);
  // The timeline holds a streaming message's row while only its text grows.
  const liveText = useAssistantMessageText(
    row.message.streaming ? ctx.threadRef : null,
    row.projectedItem?.item.id,
  );
  const text = liveText ?? row.message.text;
  const messageText =
    !row.message.streaming && !row.suppressEmptyResponse && text.trim().length === 0
      ? gt`(empty response)`
      : text;
  const { text: displayedText, isRevealing } = useSmoothStreamingReveal(
    messageText,
    Boolean(row.message.streaming),
    {
      id: row.message.id,
      createdAt: row.message.createdAt,
      frameIntervalMs: 28,
    },
  );
  const activeStreaming = Boolean(row.message.streaming) || isRevealing;
  const trimmedMessage = messageText.trim();
  const hasRichFormatting =
    trimmedMessage.includes("```") ||
    trimmedMessage.includes("\n\n") ||
    /<[a-z][\w-]*[\s>/]/i.test(trimmedMessage) ||
    /^#{1,6}\s/m.test(trimmedMessage) ||
    /^\|.+\|$/m.test(trimmedMessage);
  const isMidTurnProgressNote =
    row.assistantCopyStreaming &&
    !row.message.streaming &&
    !row.showAssistantMeta &&
    trimmedMessage.length > 0 &&
    trimmedMessage.length <= 220 &&
    !hasRichFormatting;
  const outline =
    activeStreaming || isMidTurnProgressNote ? [] : extractAssistantOutline(messageText);
  const providers = useAtomValue(
    serverEnvironment.providersValueAtom(ctx.activeThreadEnvironmentId),
  );
  const messageProvider = assistantMessageProvider({
    providers,
    runs: ctx.runs,
    runId: row.message.runId ?? row.projectedItem?.item.runId,
    activeProvider: ctx.activeProvider,
  });
  const providerDisplayName = messageProvider
    ? (messageProvider.displayName ?? PROVIDER_DISPLAY_NAMES[messageProvider.driver] ?? null)
    : null;
  const authorName = providerDisplayName ?? APP_BASE_NAME;

  if (isMidTurnProgressNote) {
    return (
      <div className="ml-2.5 flex items-baseline gap-2 border-l border-border/55 py-0.5 pl-3.5 text-xs text-muted-foreground">
        <span aria-hidden className="size-1.5 shrink-0 rounded-full bg-muted-foreground/60" />
        <div ref={containerRef} data-thread-find-text="true" className="min-w-0 flex-1">
          <ChatMarkdown inline text={displayedText} cwd={ctx.markdownCwd} parseRawHtml={false} />
        </div>
      </div>
    );
  }

  const scrollToOutlineHeading = (heading: AssistantOutlineHeading) => {
    const root = containerRef.current;
    if (!root) return;
    const nodes = root.querySelectorAll<HTMLElement>("h1, h2, h3, h4, h5, h6");
    let seen = 0;
    for (const node of nodes) {
      const normalized = (node.textContent ?? "").replace(/\s+/g, " ").trim();
      if (normalized !== heading.text) continue;
      if (seen === heading.occurrence) {
        const reduce = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;
        const behavior = reduce ? "auto" : "smooth";
        const scroller = ctx.listRef.current?.getScrollableNode();
        if (!scroller) {
          node.scrollIntoView({ behavior, block: "start" });
          return;
        }
        const scrollerRect = scroller.getBoundingClientRect();
        const nodeRect = node.getBoundingClientRect();
        const composerOverlay = scroller
          .closest("[data-chat-canvas]")
          ?.querySelector<HTMLElement>('[data-chat-composer-overlay="true"]');
        const safeTop = scrollerRect.top + 24;
        const safeBottom = Math.min(
          scrollerRect.bottom,
          (composerOverlay?.getBoundingClientRect().top ?? scrollerRect.bottom) - 16,
        );
        if (nodeRect.top < safeTop) {
          scroller.scrollBy({ top: nodeRect.top - safeTop, behavior });
        } else if (nodeRect.bottom > safeBottom) {
          scroller.scrollBy({ top: nodeRect.top - safeTop, behavior });
        }
        return;
      }
      seen += 1;
    }
  };

  return (
    <>
      <div className="group/assistant relative flex min-w-0 flex-col gap-2 px-1 py-0.5">
        <MessageAuthorHeading>{authorName}</MessageAuthorHeading>
        {providerDisplayName ? (
          <div aria-hidden className="flex min-h-6 items-center gap-2">
            <AgentIdentityMedallion
              state={activeStreaming ? "think" : "settled"}
              provider={messageProvider}
              environmentId={ctx.activeThreadEnvironmentId}
            />
            <span className="text-xs font-semibold tracking-tight text-foreground/95">
              {providerDisplayName}
            </span>
            {activeStreaming ? (
              <span className="inline-flex items-center rounded-full bg-primary/10 px-2 py-0.5 text-2xs font-medium text-primary ring-1 ring-inset ring-primary/15">
                <T>Streaming</T>
              </span>
            ) : null}
          </div>
        ) : null}
        <div className="min-w-0">
          <div ref={containerRef} data-thread-find-text="true">
            <AssistantCitationSource
              messageId={row.message.id}
              {...(ctx.threadRef ? { threadRef: ctx.threadRef } : {})}
              itemKey={row.id}
              request={ctx.citationRequest}
              listRef={ctx.listRef}
            >
              <ChatMarkdown
                text={displayedText}
                renderInsights
                previewMarkdownFences
                cwd={ctx.markdownCwd}
                agentDirectories={() =>
                  ctx.threadRef && row.projectedItem
                    ? agentWorkingDirectories(readThreadTurnItems(ctx.threadRef), row.projectedItem)
                    : []
                }
                threadRef={ctx.threadRef ?? undefined}
                isStreaming={activeStreaming}
                streamingId={row.message.id}
                lineBreaks={shouldPreserveAssistantLineBreaks(displayedText)}
                skills={ctx.skills}
                headingLevelOffset={MESSAGE_HEADING_LEVEL}
                onUseArtifactTemplate={ctx.onUseArtifactTemplate}
                onRunShellCommand={ctx.onRunShellCommand}
                onImageExpand={ctx.onImageExpand}
              />
            </AssistantCitationSource>
          </div>
          {outline.length >= 2 ? (
            <nav
              aria-label={gt`Response sections`}
              className="mt-2.5 flex items-center gap-1.5 overflow-x-auto pb-0.5 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
            >
              <span className="shrink-0 text-2xs font-medium text-muted-foreground">
                {gt`Sections`}
              </span>
              {outline.map((heading) => (
                <button
                  key={`${heading.level}:${heading.text}:${heading.occurrence}`}
                  type="button"
                  onClick={() => scrollToOutlineHeading(heading)}
                  className="max-w-[14rem] shrink-0 cursor-pointer truncate rounded-full border border-border/60 bg-muted/35 px-2.5 py-0.5 text-2xs text-secondary-label transition-colors hover:border-foreground/30 hover:bg-muted/60 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/70"
                >
                  {heading.text}
                </button>
              ))}
            </nav>
          ) : null}
          {(activeStreaming && displayedText.trim().length > 0) ||
          (!row.showAssistantMeta && row.projectedItem?.item.status === "interrupted") ||
          row.showAssistantMeta ? (
            <div className="mt-1.5 flex min-h-6 items-center">
              {activeStreaming && displayedText.trim().length > 0 ? (
                <span
                  aria-hidden="true"
                  className="inline-flex items-center px-0.5 text-muted-foreground/80"
                >
                  <StatusMark
                    status="running"
                    size={12}
                    strokeWidth={2.2}
                    color="var(--muted-foreground)"
                  />
                </span>
              ) : null}
              {!row.showAssistantMeta && row.projectedItem?.item.status === "interrupted" ? (
                <AssistantStatusBadge status="interrupted" />
              ) : null}
              {row.showAssistantMeta ? (
                <AssistantMessageMeta
                  projectedItem={row.projectedItem}
                  message={row.message}
                  showCopyButton={row.showAssistantCopyButton}
                  copyStreaming={row.assistantCopyStreaming}
                />
              ) : null}
            </div>
          ) : null}
        </div>
      </div>
    </>
  );
}

/** Text an agent sent with `send_to_user`, shown as its own words. */
export function SentMessageTimelineRow({
  row,
}: {
  row: Extract<TimelineRow, { kind: "sent-message" }>;
}) {
  const ctx = use(TimelineRowCtx);

  return (
    <div className="min-w-0 px-1 py-0.5">
      <MessageAuthorHeading>{APP_BASE_NAME}</MessageAuthorHeading>
      {/* Sent messages have no message id; citations name their turn item instead. */}
      <AssistantCitationSource
        messageId={MessageId.make(row.id)}
        {...(ctx.threadRef ? { threadRef: ctx.threadRef } : {})}
        itemKey={row.id}
        request={ctx.citationRequest}
        listRef={ctx.listRef}
      >
        <ChatMarkdown
          text={row.text}
          previewMarkdownFences
          cwd={ctx.markdownCwd}
          threadRef={ctx.threadRef ?? undefined}
          lineBreaks={shouldPreserveAssistantLineBreaks(row.text)}
          skills={ctx.skills}
          headingLevelOffset={MESSAGE_HEADING_LEVEL}
          onUseArtifactTemplate={ctx.onUseArtifactTemplate}
          onRunShellCommand={ctx.onRunShellCommand}
          onImageExpand={ctx.onImageExpand}
        />
      </AssistantCitationSource>
    </div>
  );
}

function AssistantForkButton({
  projectedItem,
}: {
  readonly projectedItem: NonNullable<Extract<TimelineRow, { kind: "message" }>["projectedItem"]>;
}) {
  const ctx = use(TimelineRowCtx);
  const gt = useGT();
  const [busy, setBusy] = useState(false);
  const support = useV2ItemSupport({
    environmentId: ctx.activeThreadEnvironmentId,
    sourceThreadId: projectedItem.sourceThreadId,
    sourceItemId: projectedItem.sourceItemId,
  });
  const canFork = canForkProjectedAssistantItem({
    projectedItem,
    capabilities: support.providerSession?.capabilities,
  });

  const onForkFromRun = ctx.onForkFromRun;
  if (!canFork || onForkFromRun === undefined || projectedItem.item.runId === null) return null;
  const runId = projectedItem.item.runId;

  return (
    <SharedTooltipTrigger
      render={
        <Button
          type="button"
          size="xs"
          variant="ghost"
          disabled={busy}
          onClick={() => {
            setBusy(true);
            void onForkFromRun({ sourceThreadId: projectedItem.sourceThreadId, runId }).finally(
              () => setBusy(false),
            );
          }}
          aria-label={gt`Fork from this response`}
        />
      }
      label={
        <>
          <T>Fork from this response</T>
        </>
      }
    >
      <GitForkIcon className={cn("size-3", busy && "motion-safe:animate-pulse")} />
    </SharedTooltipTrigger>
  );
}

export function AssistantMetaTimelineRow({
  row,
}: {
  row: Extract<TimelineRow, { kind: "assistant-meta" }>;
}) {
  return (
    <div className="px-1">
      <AssistantMessageMeta
        className="mt-0.5"
        projectedItem={row.projectedItem}
        message={row.message}
        showCopyButton={row.showAssistantCopyButton}
        copyStreaming={row.assistantCopyStreaming}
        alwaysVisible
      />
    </div>
  );
}

function AssistantMessageMeta({
  className,
  projectedItem,
  message,
  showCopyButton,
  copyStreaming,
  alwaysVisible = false,
}: {
  className?: string;
  projectedItem?: Extract<TimelineRow, { kind: "message" }>["projectedItem"];
  message: ChatMessage;
  showCopyButton: boolean;
  copyStreaming: boolean;
  alwaysVisible?: boolean;
}) {
  const ctx = use(TimelineRowCtx);
  const m = useMessages();

  return (
    <div
      className={cn(
        "flex items-center gap-1.5 text-xs tabular-nums transition-opacity duration-200",
        alwaysVisible
          ? "opacity-100"
          : "opacity-60 hover:opacity-100 focus-within:opacity-100 group-hover/assistant:opacity-100",
        className,
      )}
    >
      {projectedItem && projectedItem.item.status !== "completed" ? (
        <AssistantStatusBadge status={projectedItem.item.status} />
      ) : null}
      <AssistantCopyButton
        message={message}
        showCopyButton={showCopyButton}
        streaming={copyStreaming}
      />
      {projectedItem?.item.type === "assistant_message" ? (
        <AssistantForkButton projectedItem={projectedItem} />
      ) : null}
      {!message.streaming && projectedItem ? (
        <AssistantReplyButton message={message} itemId={projectedItem.sourceItemId} />
      ) : null}
      {!message.streaming && (
        <SharedTooltipTrigger
          render={<p className="text-muted-foreground text-xs tabular-nums" />}
          label={formatChatTimestampTooltip(message.updatedAt, ctx.timestampFormat, m)}
        >
          {formatDayAwareTimestamp(message.updatedAt, ctx.timestampFormat, undefined, undefined, m)}
        </SharedTooltipTrigger>
      )}
    </div>
  );
}

function AssistantReplyButton({ message, itemId }: { message: ChatMessage; itemId: TurnItemId }) {
  const ctx = use(TimelineRowCtx);
  const gt = useGT();
  const { threadRef, onReplyToResponse } = ctx;
  if (!threadRef || !onReplyToResponse || !message.text.trim()) return null;

  const reply = () => {
    // The meta row can sit below trailing tool rows, so the message may be virtualized away.
    const source = [
      ...document.querySelectorAll<HTMLElement>("[data-assistant-citation-source]"),
    ].find(
      (element) =>
        element.dataset.assistantCitationSource === message.id &&
        element.dataset.assistantCitationThread === threadRef.threadId &&
        element.dataset.assistantCitationEnvironment === threadRef.environmentId,
    );
    const opening = captureAssistantMessageOpening(source ?? null, message.text);
    if (!opening) return;
    onReplyToResponse(
      responseContextRecord({
        citation: { version: 1, ...threadRef, messageId: message.id, ...opening },
        itemId,
        subagents: readResponseSubagents(threadRef, itemId),
      }),
    );
  };

  return (
    <SharedTooltipTrigger
      render={
        <Button
          type="button"
          size="xs"
          variant="ghost-muted"
          onClick={reply}
          aria-label={gt`Reply to this response`}
        />
      }
      label={
        <>
          <T>Reply to this response</T>
        </>
      }
    >
      <ReplyIcon className="size-3" />
    </SharedTooltipTrigger>
  );
}

function AssistantStatusBadge({ status }: { status: string }) {
  return (
    <span className="rounded-full border border-border/70 px-1.5 py-0.5 font-mono text-3xs text-muted-foreground">
      {status}
    </span>
  );
}

function AssistantCopyButton({
  message,
  showCopyButton,
  streaming,
}: {
  message: ChatMessage;
  showCopyButton: boolean;
  streaming: boolean;
}) {
  const assistantCopyState = resolveAssistantMessageCopyState({
    text: message.text ?? null,
    showCopyButton,
    streaming,
  });

  if (!assistantCopyState.visible) {
    return null;
  }

  return <MessageCopyButton text={assistantCopyState.text ?? ""} variant="ghost" />;
}

export function ProposedPlanTimelineRow({
  row,
}: {
  row: Extract<TimelineRow, { kind: "proposed-plan" }>;
}) {
  const ctx = use(TimelineRowCtx);

  return (
    <div className="min-w-0 px-1 py-0.5">
      <ProposedPlanCard
        planMarkdown={row.proposedPlan.planMarkdown}
        environmentId={ctx.activeThreadEnvironmentId}
        threadRef={ctx.threadRef ?? undefined}
        cwd={ctx.markdownCwd}
        workspaceRoot={ctx.workspaceRoot}
        findActive={ctx.findActive}
        citationSource={{
          messageId: MessageId.make(row.id),
          ...(ctx.threadRef ? { threadRef: ctx.threadRef } : {}),
          itemKey: row.id,
          request: ctx.citationRequest,
          listRef: ctx.listRef,
        }}
      />
    </div>
  );
}

export function HtmlRenderTimelineRow({
  row,
}: {
  row: Extract<TimelineRow, { kind: "html-render" }>;
}) {
  const ctx = use(TimelineRowCtx);
  const { onAppFullscreenChange } = ctx;
  const onFullscreenChange = (fullscreen: boolean) => onAppFullscreenChange(row.id, fullscreen);

  if (ctx.renderHtmlRender) {
    return <div className="min-w-0 px-1">{ctx.renderHtmlRender(row)}</div>;
  }
  return (
    <div className="html-preview-lane min-w-0 px-1">
      <HtmlRenderFrame
        key={row.htmlRender.attachmentId}
        environmentId={ctx.activeThreadEnvironmentId}
        htmlRender={row.htmlRender}
        threadRef={ctx.threadRef ?? undefined}
        onFullscreenChange={onFullscreenChange}
      />
    </div>
  );
}

export function McpAppTimelineRow({ row }: { row: Extract<TimelineRow, { kind: "mcp-app" }> }) {
  const ctx = use(TimelineRowCtx);
  const { awaitingUser } = use(TimelineRowActivityCtx);

  return (
    <div className="min-w-0 px-1">
      <McpAppFrame
        key={row.mcpApp.attachmentId}
        environmentId={ctx.activeThreadEnvironmentId}
        threadId={row.sourceThreadId}
        conversationThreadId={ctx.threadRef?.threadId ?? row.sourceThreadId}
        itemId={row.itemId}
        revision={row.revision}
        app={row.mcpApp}
        onSendMessage={ctx.onSendAppMessage}
        awaitingUser={awaitingUser}
        onFullscreenChange={(fullscreen) => ctx.onAppFullscreenChange(row.id, fullscreen)}
      />
    </div>
  );
}
