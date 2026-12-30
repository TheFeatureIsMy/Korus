import { T, msg, useGT } from "gt-react";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import { m, type MessageResolver } from "~/i18n/messages";
import {
  type OrchestrationV2LimitRecovery,
  type OrchestrationV2LimitRecoveryUpdate,
  type RunId,
} from "@t3tools/contracts";
import { type TimestampFormat } from "@t3tools/contracts/settings";
import {
  CHATGPT_USAGE_LIMIT_CODE,
  CHATGPT_WORKSPACE_USAGE_LIMIT_CODE,
} from "@t3tools/shared/usageLimits";
import { ArrowLeftRightIcon, GaugeIcon } from "lucide-react";
import { useState } from "react";
import { useDeadlinePassed } from "../../hooks/useDeadline";
import { OpenAI } from "../Icons";
import { ChatGptUsageButton } from "../settings/ChatGptUsageButton";
import { Button } from "../ui/button";
import { formatUpcomingTimestamp } from "../../timestampFormat";
import { toastManager } from "../ui/toast";
import type { ComposerBannerStackItem } from "./ComposerBannerStack";
import { copyAdminRequest } from "./ThreadErrorBanner";

type RecoveryProps = {
  runId: RunId;
  errorCode: string | null;
  resetAt: string | null;
  stoppedAt: string;
  settled: boolean;
  requestPending: boolean;
  snoozedUntil: string | null;
  recovery: OrchestrationV2LimitRecovery | null;
  timestampFormat: TimestampFormat;
  resetPassed?: boolean;
  displayPassed?: boolean;
  failover?: {
    readonly label: string;
    readonly disabled?: boolean;
    readonly onFailover: () => Promise<void>;
  } | null;
  /** Opens the model/account picker so the user can choose any healthy account, CLI, or model. */
  onChooseModel?: () => void;
  /** Resumes the failed run once the account's quota has reset. */
  onResume?: () => Promise<void>;
  onChange: (recovery: OrchestrationV2LimitRecoveryUpdate) => Promise<void>;
};

function parseEpochMs(isoDate: string | null): number | null {
  if (isoDate === null) return null;
  const parsed = Date.parse(isoDate);
  return Number.isFinite(parsed) ? parsed : null;
}

function limitRecoveryScheduleState(
  props: Pick<
    RecoveryProps,
    "runId" | "resetAt" | "stoppedAt" | "settled" | "requestPending" | "recovery" | "snoozedUntil"
  >,
) {
  // The server refuses recovery changes while a request is pending.
  const canSchedule =
    !props.settled &&
    !props.requestPending &&
    props.resetAt !== null &&
    Date.parse(props.resetAt) > Date.parse(props.stoppedAt);
  const resumes =
    canSchedule &&
    props.recovery?.runId === props.runId &&
    props.recovery.resetAt === props.resetAt &&
    props.recovery.autoResume;
  const displayAt =
    resumes &&
    props.resetAt &&
    props.snoozedUntil &&
    Date.parse(props.snoozedUntil) > Date.parse(props.resetAt)
      ? props.snoozedUntil
      : props.resetAt;
  return { canSchedule, resumes, displayAt };
}

export function useUsageLimitRecoveryBannerItem(
  props: RecoveryProps | null,
  resolve: MessageResolver = m,
): ComposerBannerStackItem | null {
  const displayAt = props === null ? null : limitRecoveryScheduleState(props).displayAt;
  const resetDeadlinePassed = useDeadlinePassed(
    props === null ? null : parseEpochMs(props.resetAt),
  );
  const displayDeadlinePassed = useDeadlinePassed(parseEpochMs(displayAt));
  if (props === null) return null;
  return usageLimitRecoveryBannerItem(
    {
      ...props,
      resetPassed: props.resetPassed ?? resetDeadlinePassed,
      displayPassed: props.displayPassed ?? displayDeadlinePassed,
    },
    resolve,
  );
}

function usageLimitRecoveryBannerItem(
  props: RecoveryProps,
  resolve: MessageResolver = m,
): ComposerBannerStackItem {
  const { runId, errorCode, resetAt, timestampFormat } = props;
  const { resumes, displayAt } = limitRecoveryScheduleState(props);
  const resetAtMs = parseEpochMs(resetAt);
  const displayAtMs = parseEpochMs(displayAt);
  const resetPassed = props.resetPassed ?? (resetAtMs !== null && resetAtMs <= Date.now());
  const displayPassed = props.displayPassed ?? (displayAtMs !== null && displayAtMs <= Date.now());
  const workspaceLimit = errorCode === CHATGPT_WORKSPACE_USAGE_LIMIT_CODE;
  const chatGptLimit = workspaceLimit || errorCode === CHATGPT_USAGE_LIMIT_CODE;

  // Scheduling, snoozing, and cancelling auto-resume stay out of the frozen state on purpose.
  const primaryAction = resetPassed ? (
    props.onResume ? (
      <ResumeNowAction key={`resume:${runId}`} onResume={props.onResume} />
    ) : props.failover ? (
      <FailoverAction key={`failover:${runId}:${props.failover.label}`} {...props.failover} />
    ) : null
  ) : props.failover ? (
    <FailoverAction key={`failover:${runId}:${props.failover.label}`} {...props.failover} />
  ) : null;
  const action = (
    <>
      {primaryAction}
      {props.onChooseModel ? (
        <ChooseModelAction key={`choose:${runId}`} onChooseModel={props.onChooseModel} />
      ) : null}
    </>
  );
  const resumesUpcoming = resumes && !displayPassed;
  const shownAt = resumesUpcoming ? displayAt : resetAt;
  const formattedTime = shownAt
    ? formatUpcomingTimestamp(shownAt, timestampFormat, undefined, undefined, resolve)
    : null;
  const resetDescription =
    formattedTime !== null
      ? resumesUpcoming
        ? resolve(msg`Resumes ${{ time: formattedTime }}`)
        : resetPassed
          ? resolve(msg`Reset ${{ time: formattedTime }}`)
          : resolve(msg`Resets ${{ time: formattedTime }}`)
      : resolve(msg("Account quota exhausted. Switch account or model to continue."));
  if (!chatGptLimit) {
    return {
      id: `usage-limit-recovery:${runId}`,
      variant: "warning",
      group: "environment",
      icon: <GaugeIcon />,
      title: resolve(msg("Usage limit reached")),
      description: resetDescription,
      actions: action,
    };
  }
  // OpenAI's partner guidelines specify this ChatGPT notice and its actions.
  return {
    id: `usage-limit-recovery:${runId}`,
    variant: "warning",
    group: "environment",
    icon: <OpenAI aria-hidden="true" />,
    title: resolve(msg("ChatGPT usage limit reached")),
    description: workspaceLimit
      ? resolve(
          msg("You've reached your workspace's limit for using your ChatGPT plan in other apps."),
        )
      : resetDescription,
    actions: (
      <>
        {action}
        {workspaceLimit ? (
          <Button size="xs" variant="ghost" onClick={copyAdminRequest}>
            <T>Copy request for admin</T>
          </Button>
        ) : (
          <ChatGptUsageButton size="xs" variant="ghost" />
        )}
      </>
    ),
  };
}

export function proactiveQuotaFreezeBannerItem(
  props: {
    readonly resetsAt: string | null;
    readonly timestampFormat: TimestampFormat;
    readonly failover?: NonNullable<RecoveryProps["failover"]> | null;
    readonly onChooseModel: () => void;
  },
  resolve: MessageResolver = m,
): ComposerBannerStackItem {
  const formattedTime = props.resetsAt
    ? formatUpcomingTimestamp(props.resetsAt, props.timestampFormat, undefined, undefined, resolve)
    : null;
  return {
    id: "proactive-quota-freeze",
    variant: "warning",
    group: "environment",
    icon: <GaugeIcon />,
    title: resolve(msg("Usage limit reached")),
    description: formattedTime
      ? resolve(
          msg`Account quota exhausted. Switch account or model to continue. Resets ${{ time: formattedTime }}`,
        )
      : resolve(msg("Account quota exhausted. Switch account or model to continue.")),
    actions: (
      <>
        {props.failover ? <FailoverAction {...props.failover} switchOnly /> : null}
        <ChooseModelAction onChooseModel={props.onChooseModel} />
      </>
    ),
  };
}

function FailoverAction({
  label,
  disabled,
  onFailover,
  switchOnly,
}: NonNullable<RecoveryProps["failover"]> & { readonly switchOnly?: boolean }) {
  const gt = useGT();
  const [pending, setPending] = useState(false);

  async function handleClick() {
    if (pending || disabled) return;
    setPending(true);
    try {
      await onFailover();
    } catch (cause) {
      toastManager.add({
        type: "error",
        title: m(msg("Could not switch account")),
        description: thrownErrorMessage(cause, m) ?? m(msg("An error occurred.")),
      });
    }
    setPending(false);
  }

  return (
    <span className="px-1">
      <Button
        size="xs"
        variant="default"
        disabled={pending || disabled}
        onClick={() => void handleClick()}
      >
        <ArrowLeftRightIcon className="size-3.5" aria-hidden />
        {pending
          ? gt`Switching...`
          : switchOnly
            ? gt`Switch to ${{ target: label }}`
            : gt`Switch to ${{ target: label }} and continue`}
      </Button>
    </span>
  );
}

function ChooseModelAction({ onChooseModel }: { readonly onChooseModel: () => void }) {
  const gt = useGT();
  return (
    <span className="px-1">
      <Button size="xs" variant="outline" onClick={onChooseModel}>
        <ArrowLeftRightIcon className="size-3.5" aria-hidden />
        {gt`Switch to another account or model`}
      </Button>
    </span>
  );
}

function ResumeNowAction({ onResume }: { readonly onResume: () => Promise<void> }) {
  const gt = useGT();
  const [pending, setPending] = useState(false);
  return (
    <span className="px-1">
      <Button
        size="xs"
        variant="default"
        disabled={pending}
        onClick={() => {
          setPending(true);
          void onResume().finally(() => setPending(false));
        }}
      >
        {pending ? gt`Resuming...` : gt`Resume now`}
      </Button>
    </span>
  );
}
