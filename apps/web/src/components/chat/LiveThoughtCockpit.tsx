import type { EnvironmentId } from "@t3tools/contracts";
import { ChevronRightIcon } from "lucide-react";
import { useGT } from "gt-react";
import { type ReactNode, useState } from "react";
import { cn } from "~/lib/utils";
import { observeVisibleAnimation } from "../../lib/visibleAnimation";
import CallChip, { type CallChipIcon } from "../reactbits/CallChip";
import StatusMark from "../reactbits/StatusMark";
import { AgentIdentityMedallion, type TimelineActiveProvider } from "./AgentIdentityMedallion";
import { ThinkingEcg } from "./ThinkingEcg";
import {
  buildEcgActivity,
  sumEcgThoughtLength,
  type EcgActivity,
} from "@t3tools/shared/thinkingEcg";
import type { TimelineWorkEntry } from "./timelineRowContext";
import {
  deriveCockpitSteps,
  resolveDistinctPeekText,
  splitToolLabelPath,
  type CockpitStepItem,
  type CockpitTaskKind,
} from "./thoughtCockpit.logic";
import { useSmoothStreamingText } from "./useSmoothStreamingText";

export interface LiveThoughtCockpitProps {
  readonly isLive: boolean;
  readonly isStarting?: boolean | undefined;
  readonly failed?: boolean | undefined;
  readonly provider?: TimelineActiveProvider | null | undefined;
  readonly environmentId?: EnvironmentId | null | undefined;
  readonly leadingIcon?: ReactNode;
  readonly statusLabel: string;
  readonly placeholderStepLabel?: string | undefined;
  readonly streamText: string;
  readonly entries: ReadonlyArray<TimelineWorkEntry>;
  readonly expanded?: boolean | undefined;
  readonly onToggleExpanded?: (() => void) | undefined;
  readonly timerNode?: ReactNode;
  readonly ecgActivity?: EcgActivity | undefined;
  readonly ecgSessionKey?: string | undefined;
  readonly showEcg?: boolean | undefined;
  readonly resolveStepLabel: (entry: TimelineWorkEntry) => string;
  readonly resolveStepDetail?: ((entry: TimelineWorkEntry) => string | undefined) | undefined;
  readonly isStepFailed?: ((entry: TimelineWorkEntry) => boolean) | undefined;
}

function SmoothThoughtPeekLine(props: { readonly text: string; readonly showLiveMotion: boolean }) {
  const revealed = useSmoothStreamingText(props.text, props.showLiveMotion);
  if (!revealed) return null;
  return (
    <p className="line-clamp-2 text-secondary-label">
      {revealed}
      {props.showLiveMotion ? (
        <span ref={observeVisibleAnimation} aria-hidden className="titanium-caret" />
      ) : null}
    </p>
  );
}

function buildPillSummary(
  gt: ReturnType<typeof useGT>,
  input: {
    readonly taskKind: CockpitTaskKind;
    readonly isLive: boolean;
    readonly isStarting: boolean;
    readonly failed: boolean;
    readonly statusLabel: string;
    readonly placeholderStepLabel?: string | undefined;
    readonly steps: ReadonlyArray<CockpitStepItem>;
  },
): string {
  const { taskKind, isLive, isStarting, failed, statusLabel, placeholderStepLabel, steps } = input;
  if (failed) {
    return steps.at(-1)?.shortLabel
      ? gt`Interrupted · ${{ step: steps.at(-1)!.shortLabel }}`
      : gt`Thinking interrupted`;
  }
  if (!isLive) return gt`Thought`;
  if (isStarting && statusLabel.trim() !== "") {
    return statusLabel.trim();
  }
  const latest = steps.at(-1);
  if (!latest) {
    const thinkingBase = gt`Thinking`;
    const candidate = placeholderStepLabel?.trim() ?? "";
    if (candidate && candidate !== thinkingBase && candidate !== `${thinkingBase}...`) {
      return gt`Thinking · ${{ detail: candidate }}`;
    }
    return thinkingBase;
  }
  switch (taskKind) {
    case "thinking":
      return latest.shortLabel ? gt`Thinking · ${{ detail: latest.shortLabel }}` : gt`Thinking`;
    case "explore":
      return latest.shortLabel
        ? gt`Code exploration · ${{ step: latest.shortLabel }}`
        : gt`Code exploration`;
    case "command":
      return latest.shortLabel
        ? gt`Command check · ${{ step: latest.shortLabel }}`
        : gt`Command check`;
    case "edit":
      return gt`Editing files`;
    case "subagent":
      return gt`Parallel tasks`;
  }
}

export function LiveThoughtCockpit(props: LiveThoughtCockpitProps) {
  const gt = useGT();
  const [selectedStepId, setSelectedStepId] = useState<string | null>(null);
  const [localCollapsed, setLocalCollapsed] = useState(false);
  const showLiveMotion = props.isLive && !props.failed;
  const isStarting = Boolean(props.isStarting);
  const { taskKind, steps, visibleSteps } = deriveCockpitSteps({
    entries: props.entries,
    isLive: props.isLive,
    resolveLabel: props.resolveStepLabel,
    ...(props.isStepFailed ? { isFailed: props.isStepFailed } : {}),
  });
  const ecgActivity =
    props.ecgActivity ??
    buildEcgActivity({
      steps,
      isLive: props.isLive,
      failed: Boolean(props.failed),
      taskKind,
      thoughtLength: sumEcgThoughtLength(
        props.entries,
        props.entries.length === 0 ? props.streamText.length : 0,
      ),
    });
  const ecgState = props.isLive ? "thinking" : "done";
  const ecgSeedKey = props.ecgSessionKey ?? props.entries[0]?.id ?? "live-thought-ecg";
  const ecgSessionKey = props.ecgSessionKey ?? ecgSeedKey;

  const pillSummary = buildPillSummary(gt, {
    taskKind,
    isLive: props.isLive,
    isStarting,
    failed: Boolean(props.failed),
    statusLabel: props.statusLabel,
    placeholderStepLabel: props.placeholderStepLabel,
    steps: visibleSteps,
  });

  const showEcgRow = props.showEcg === true;
  const pillLabel = showEcgRow
    ? props.isLive
      ? gt`Thinking`
      : gt`Thought`
    : splitToolLabelPath(pillSummary).primary;
  const distinctStream = resolveDistinctPeekText(props.streamText, pillSummary);
  const previousStep = visibleSteps.length > 1 ? visibleSteps.at(-2) : undefined;
  const previousDistinct = previousStep
    ? resolveDistinctPeekText(previousStep.label, pillSummary)
    : "";
  const latestStep = visibleSteps.at(-1);
  const latestDistinct = latestStep
    ? resolveDistinctPeekText(latestStep.command ?? latestStep.label, pillSummary)
    : "";

  const detailByStepId = new Map<string, string>();
  if (props.resolveStepDetail) {
    for (const entry of props.entries) {
      const detail = props.resolveStepDetail(entry)?.trim();
      if (detail) detailByStepId.set(entry.id, detail);
    }
  } else {
    for (const entry of props.entries) {
      const detail = entry.command?.trim() || entry.detail?.trim();
      if (detail) detailByStepId.set(entry.id, detail);
    }
  }
  const activeStepDetail =
    selectedStepId && visibleSteps.some((step) => step.id === selectedStepId)
      ? (detailByStepId.get(selectedStepId) ?? null)
      : null;

  const toolSteps = visibleSteps.filter(
    (step) => step.verb !== "think" && step.verb !== "subagent",
  );
  const subagentSteps = visibleSteps.filter((step) => step.verb === "subagent");
  const showToolChips = toolSteps.length > 0;
  const showSubagentPeek = subagentSteps.length > 0;
  const showCommandPeek =
    taskKind === "command" &&
    latestDistinct !== "" &&
    !toolSteps.some((step) => Boolean(step.command?.trim()));
  const showThinkingPeek =
    !isStarting &&
    (distinctStream !== "" ||
      ((taskKind === "thinking" || taskKind === "explore") && previousDistinct !== ""));
  const hasPeekContent =
    props.isLive && (showThinkingPeek || showToolChips || showCommandPeek || showSubagentPeek);
  const isLocallyToggleable = !showEcgRow && props.onToggleExpanded === undefined && hasPeekContent;
  const effectiveExpanded = props.onToggleExpanded ? props.expanded === true : !localCollapsed;
  // External toggle rows expand via ExpandedWorkGroupEntries; ECG rows keep only the ECG in motion.
  const showPeek =
    !showEcgRow && hasPeekContent && props.onToggleExpanded === undefined && !localCollapsed;

  const pillInner = (
    <>
      <span className="flex shrink-0 select-none items-center">
        {props.leadingIcon ?? (
          <AgentIdentityMedallion
            state={
              showEcgRow ? "settled" : isStarting ? "wake" : showLiveMotion ? "think" : "settled"
            }
            provider={props.provider}
            environmentId={props.environmentId}
            failed={Boolean(props.failed)}
          />
        )}
      </span>
      <span
        className={
          showEcgRow
            ? "w-[4.5rem] shrink-0 truncate text-xs text-muted-foreground select-text"
            : cn(
                "min-w-0 shrink-0 max-w-[45%] truncate text-xs select-text",
                props.failed ? "text-destructive" : "text-muted-foreground",
              )
        }
      >
        {pillLabel}
      </span>
      {showEcgRow ? (
        <span className="flex h-6 min-w-0 flex-1 items-center" aria-hidden="true">
          <ThinkingEcg
            state={ecgState}
            activity={ecgActivity}
            seedKey={ecgSeedKey}
            sessionKey={ecgSessionKey}
          />
        </span>
      ) : null}
      <span className="ms-auto flex shrink-0 items-center gap-2 text-xs tabular-nums text-muted-foreground">
        {props.failed && !showEcgRow ? (
          <span aria-hidden="true" className="inline-flex shrink-0 select-none">
            <StatusMark
              status="failed"
              size={13}
              strokeWidth={2}
              color="var(--muted-foreground)"
              doneColor="var(--success)"
              errorColor="var(--destructive)"
            />
          </span>
        ) : null}
        <span className="shrink-0 font-mono text-2xs text-muted-foreground/80">
          {props.timerNode}
        </span>
      </span>
      <span className="flex size-6 shrink-0 items-center justify-center">
        {props.onToggleExpanded || isLocallyToggleable ? (
          <button
            type="button"
            onClick={props.onToggleExpanded ?? (() => setLocalCollapsed((current) => !current))}
            aria-expanded={effectiveExpanded}
            aria-label={effectiveExpanded ? gt`Hide thinking details` : gt`Show thinking details`}
            className="inline-flex size-6 cursor-pointer items-center justify-center rounded-md text-muted-foreground/80 outline-none transition-colors hover:bg-muted/80 hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/70"
          >
            <ChevronRightIcon
              aria-hidden
              className={cn(
                "size-3.5 transition-transform duration-200",
                effectiveExpanded && "rotate-90",
              )}
            />
          </button>
        ) : null}
      </span>
    </>
  );

  const pillSurfaceClassName =
    "flex min-h-8 w-full max-w-full items-center gap-2.5 rounded-lg px-2 py-1 text-xs";

  const renderStepChip = (step: CockpitStepItem) => {
    const split = splitToolLabelPath(step.label);
    const displayLabel = split.primary || step.shortLabel || step.label;
    const stepDetail = detailByStepId.get(step.id);
    const isSelected = selectedStepId === step.id && Boolean(stepDetail);
    const chipIcon: CallChipIcon =
      step.verb === "run"
        ? "terminal"
        : step.verb === "edit"
          ? "edit"
          : step.verb === "search" || step.verb === "web"
            ? "search"
            : "file";
    const chipStatus =
      step.status === "active" ? "running" : step.status === "failed" ? "error" : "done";
    const chipArgument = split.secondaryPath ?? (step.verb === "run" ? (step.command ?? "") : "");
    const chipNode = (
      <CallChip
        icon={chipIcon}
        name={displayLabel}
        argument={chipArgument}
        status={chipStatus}
        size={26}
        radius={8}
        showTimer={false}
        surfaceColor="var(--card)"
        color="var(--foreground)"
        progressColor="var(--foreground)"
        progressOpacity={0}
        shake={0}
        doneColor="var(--success)"
        errorColor="var(--destructive)"
        className={cn(
          "max-w-full border font-mono transition-colors",
          isSelected || step.status === "active" ? "border-foreground/25" : "border-border/70",
        )}
      />
    );

    if (stepDetail) {
      return (
        <button
          key={step.id}
          type="button"
          aria-pressed={isSelected}
          onClick={() => setSelectedStepId((current) => (current === step.id ? null : step.id))}
          className="max-w-full cursor-pointer rounded-lg p-0 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/70"
        >
          {chipNode}
        </button>
      );
    }

    return (
      <span key={step.id} className="inline-flex max-w-full">
        {chipNode}
      </span>
    );
  };

  return (
    <div data-slot="live-thought-cockpit" className="w-full max-w-full">
      <div className="flex w-full max-w-full items-center">
        <div className={pillSurfaceClassName}>{pillInner}</div>
      </div>

      <div className={cn("titanium-accordion", showPeek && "titanium-accordion-open")}>
        <div className="overflow-hidden">
          {showPeek ? (
            <div className="relative mt-2 ml-3 space-y-1.5 pl-3.5">
              <span
                aria-hidden
                className={cn(
                  "pointer-events-none absolute top-0 bottom-0 left-0 w-px rounded-full",
                  showLiveMotion ? "titanium-rail-live" : "bg-border/65",
                )}
              />
              {showThinkingPeek ? (
                <div className="space-y-0.5 text-xs leading-relaxed">
                  {previousDistinct ? (
                    <p className="truncate text-muted-foreground/75">{previousDistinct}</p>
                  ) : null}
                  {distinctStream ? (
                    <SmoothThoughtPeekLine text={distinctStream} showLiveMotion={showLiveMotion} />
                  ) : null}
                </div>
              ) : null}

              {showToolChips ? (
                <div className="space-y-1.5">
                  <div className="flex flex-wrap items-center gap-1.5">
                    {toolSteps.map(renderStepChip)}
                  </div>
                  {activeStepDetail ? (
                    <div className="rounded-lg bg-muted/45 px-2.5 py-1.5 font-mono text-2xs leading-relaxed text-secondary-label dark:bg-muted/25">
                      <p className="line-clamp-3 break-words whitespace-pre-wrap">
                        {activeStepDetail}
                      </p>
                    </div>
                  ) : null}
                </div>
              ) : null}

              {showCommandPeek ? (
                <div className="flex items-center gap-1.5 rounded-md bg-muted/35 px-2 py-1 font-mono text-2xs text-muted-foreground dark:bg-muted/20">
                  <span aria-hidden className="shrink-0 select-none text-muted-foreground/60">
                    $
                  </span>
                  <span className="min-w-0 truncate text-secondary-label">{latestDistinct}</span>
                </div>
              ) : null}

              {showSubagentPeek ? (
                <ul className="space-y-0.5 text-xs text-muted-foreground">
                  {subagentSteps.slice(-3).map((step) => (
                    <li key={step.id} className="flex items-center gap-1.5">
                      <StatusMark
                        status={
                          step.status === "done"
                            ? "done"
                            : step.status === "failed"
                              ? "failed"
                              : "running"
                        }
                        size={12}
                        strokeWidth={2}
                        color="var(--muted-foreground)"
                        doneColor="var(--success)"
                        errorColor="var(--destructive)"
                      />
                      <span className="min-w-0 truncate">{step.label}</span>
                    </li>
                  ))}
                </ul>
              ) : null}
            </div>
          ) : null}
        </div>
      </div>
    </div>
  );
}
