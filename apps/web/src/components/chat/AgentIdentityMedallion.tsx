import {
  type EnvironmentId,
  type ProviderDriverKind,
  type ProviderInstanceId,
} from "@t3tools/contracts";
import { cn } from "~/lib/utils";
import { observeVisibleAnimation } from "../../lib/visibleAnimation";
import { LiquidChromeOrb } from "./LiquidChromeOrb";
import { ProviderInstanceIcon } from "./ProviderInstanceIcon";
import { ProviderStartingIcon } from "./ProviderStartingIcon";

export interface TimelineActiveProvider {
  readonly instanceId: ProviderInstanceId;
  readonly driver: ProviderDriverKind;
  readonly displayName?: string | undefined;
  readonly acpRegistryAgentId?: string | undefined;
  readonly acpRegistryIconUrl?: string | undefined;
}

export type AgentMedallionState = "wake" | "think" | "settled";

export function AgentIdentityMedallion(props: {
  readonly state: AgentMedallionState;
  readonly provider?: TimelineActiveProvider | null | undefined;
  readonly environmentId?: EnvironmentId | null | undefined;
  readonly failed?: boolean | undefined;
  readonly className?: string | undefined;
}) {
  const icon = props.provider ? (
    props.provider.displayName ? (
      <ProviderInstanceIcon
        driverKind={props.provider.driver}
        displayName={props.provider.displayName}
        acpRegistryAgentId={props.provider.acpRegistryAgentId}
        acpRegistryIconUrl={props.provider.acpRegistryIconUrl}
        className="z-auto"
        iconClassName="size-4"
      />
    ) : (
      <ProviderStartingIcon
        environmentId={props.environmentId ?? null}
        instanceId={props.provider.instanceId}
        driver={props.provider.driver}
        iconClassName="size-4"
      />
    )
  ) : (
    <LiquidChromeOrb active={props.state !== "settled"} failed={Boolean(props.failed)} />
  );

  const isAnimating = props.state === "wake" || props.state === "think";

  return (
    <span
      ref={isAnimating ? observeVisibleAnimation : undefined}
      aria-hidden
      className={cn(
        "agent-medallion",
        props.state === "wake"
          ? "agent-medallion-wake"
          : props.state === "think"
            ? "agent-medallion-think"
            : "agent-medallion-settled",
        props.failed && "text-destructive",
        props.className,
      )}
    >
      {icon}
    </span>
  );
}
