import { CheckIcon } from "lucide-react";
import type { ReactNode } from "react";

import { cn } from "~/lib/utils";
import "./reactbits.css";

export interface StepperItem {
  readonly id: string;
  readonly label: ReactNode;
  readonly summary?: string | null;
}

export interface StepperProps {
  readonly steps: readonly StepperItem[];
  readonly activeIndex: number;
  readonly onStepClick?: (index: number) => void;
  readonly disabled?: boolean;
  readonly className?: string;
}

/**
 * React Bits Stepper — animated multi-step indicator with smoothly filling
 * progress rails between steps.
 */
export function Stepper({
  steps,
  activeIndex,
  onStepClick,
  disabled = false,
  className,
}: StepperProps) {
  return (
    <div className={cn("flex w-full items-center gap-2", className)}>
      {steps.map((step, index) => {
        const done = index < activeIndex;
        const active = index === activeIndex;
        const clickable = !disabled && onStepClick !== undefined;
        return (
          <div
            key={step.id}
            className={cn("flex items-center gap-2", index < steps.length - 1 && "flex-1")}
          >
            <button
              type="button"
              disabled={!clickable}
              onClick={() => onStepClick?.(index)}
              aria-current={active ? "step" : undefined}
              className={cn(
                "inline-flex min-w-0 shrink-0 items-center gap-2 rounded-md text-left text-xs transition-colors duration-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset",
                clickable ? "cursor-pointer" : "cursor-default",
                active ? "font-medium text-foreground" : "text-muted-foreground",
              )}
            >
              <span
                className={cn(
                  "rb-stepper-badge flex size-6 shrink-0 items-center justify-center rounded-full border text-xs font-semibold tabular-nums",
                  done
                    ? "border-success bg-success text-success-foreground"
                    : active
                      ? "scale-105 border-primary bg-primary text-primary-foreground"
                      : "border-border bg-muted text-muted-foreground",
                )}
              >
                {done ? <CheckIcon className="size-3.5" /> : index + 1}
              </span>
              <span className="flex min-w-0 flex-col">
                <span className="truncate">{step.label}</span>
                {step.summary ? (
                  <span className="truncate text-2xs font-normal text-muted-foreground">
                    {step.summary}
                  </span>
                ) : null}
              </span>
            </button>
            {index < steps.length - 1 ? (
              <div className="h-0.5 flex-1 overflow-hidden rounded-full bg-border/80">
                <div
                  className="rb-stepper-fill h-full rounded-full bg-primary"
                  style={{ width: index < activeIndex ? "100%" : "0%" }}
                />
              </div>
            ) : null}
          </div>
        );
      })}
    </div>
  );
}
