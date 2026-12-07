import {
  BrainIcon,
  CheckIcon,
  LanguagesIcon,
  ShieldCheckIcon,
  UsersIcon,
  ZapIcon,
} from "lucide-react";
import { T, useGT, useLocale } from "gt-react";
import type { ReactNode } from "react";

import planetDarkUrl from "../../assets/onboarding/planet-dark.jpg";
import planetLightUrl from "../../assets/onboarding/planet-light.jpg";
import { APP_BASE_NAME } from "../../branding";
import { updateClientSettings } from "../../hooks/useSettings";
import { useTheme } from "../../hooks/useTheme";
import { cn } from "../../lib/utils";
import { Button } from "../ui/button";
import { WorkspacePageHeader } from "../WorkspacePageHeader";

export function XCodeOnboardingShell({
  isElectron,
  currentStep,
  children,
}: {
  readonly isElectron: boolean;
  readonly currentStep: "agents" | "projects" | "ready";
  readonly children: ReactNode;
}) {
  const gt = useGT();
  const locale = useLocale();
  const { resolvedTheme } = useTheme();
  const isDark = resolvedTheme === "dark";
  const isZh = locale.toLowerCase().startsWith("zh");
  const planetUrl = isDark ? planetDarkUrl : planetLightUrl;

  const steps: ReadonlyArray<{
    readonly id: "agents" | "projects" | "ready";
    readonly number: number;
    readonly label: string;
  }> = [
    { id: "agents", number: 1, label: gt`Connect agents` },
    { id: "projects", number: 2, label: gt`Import projects` },
    { id: "ready", number: 3, label: gt`Launch workspace` },
  ];
  const activeStepIndex = steps.findIndex((step) => step.id === currentStep);

  return (
    <div className="flex h-full min-h-0 flex-1 flex-col overflow-hidden bg-background lg:flex-row">
      {/* Left Cosmic Brand Pane (Happier-inspired split hero) */}
      <aside
        className={cn(
          "relative flex shrink-0 flex-col justify-between overflow-hidden border-b px-6 py-5 lg:w-[43%] lg:max-w-[540px] lg:border-r lg:border-b-0 lg:px-9 lg:py-8",
          isDark
            ? "border-white/10 bg-black text-white"
            : "border-black/10 bg-zinc-25 text-foreground",
        )}
      >
        <div
          aria-hidden="true"
          className="xcode-planet-motion pointer-events-none absolute inset-0 bg-cover bg-no-repeat"
          style={{
            backgroundImage: `url(${planetUrl})`,
            backgroundPosition: "80% 48%",
          }}
        />
        <div
          aria-hidden="true"
          className={cn(
            "pointer-events-none absolute inset-0",
            isDark
              ? "bg-gradient-to-b from-black/25 via-black/45 to-black/95"
              : "bg-gradient-to-b from-zinc-25/20 via-zinc-25/45 to-zinc-25/95",
          )}
        />

        {/* Top bar: Brand mark + quick language toggle */}
        <div
          className={cn(
            "xcode-hero-stagger-1 relative z-10 flex items-center justify-between gap-3",
            isElectron && "drag-region pt-4 lg:pt-2",
          )}
        >
          <div className="inline-flex items-center gap-2.5">
            <span
              className={cn(
                "inline-flex size-7 items-center justify-center rounded-lg border text-xs font-bold tracking-tight backdrop-blur-md",
                isDark
                  ? "border-white/20 bg-white/10 text-white"
                  : "border-black/15 bg-black/5 text-foreground",
              )}
            >
              {"X"}
            </span>
            <span className="text-base font-semibold tracking-tight">{APP_BASE_NAME}</span>
            <span
              className={cn(
                "rounded-full border px-2 py-0.5 text-3xs font-medium uppercase tracking-wider",
                isDark
                  ? "border-white/15 bg-white/10 text-white/80"
                  : "border-black/10 bg-black/5 text-muted-foreground",
              )}
            >
              <T>Agent OS</T>
            </span>
          </div>

          <div className={cn(isElectron && "[-webkit-app-region:no-drag]")}>
            <Button
              size="xs-pill"
              variant={isDark ? "glass" : "outline"}
              onClick={() => void updateClientSettings({ language: isZh ? "en" : "zh" })}
            >
              <LanguagesIcon className="size-3.5" aria-hidden />
              {isZh ? <T>EN</T> : <T>中文</T>}
            </Button>
          </div>
        </div>

        {/* Bottom hero copy, capability pills, and trust strip */}
        <div className="relative z-10 mt-8 space-y-5 lg:mt-0">
          <div className="xcode-hero-stagger-2 space-y-1">
            <h2 className="text-3xl leading-tight font-semibold tracking-tight sm:text-4xl">
              <span className="block">
                <T>Start anywhere.</T>
              </span>
              <span className={cn("block", isDark ? "text-white/65" : "text-muted-foreground")}>
                <T>Continue everywhere.</T>
              </span>
            </h2>
          </div>

          <p
            className={cn(
              "xcode-hero-stagger-3 max-w-md text-sm leading-relaxed",
              isDark ? "text-white/75" : "text-muted-foreground",
            )}
          >
            <T>
              Orchestrate multi-agent teams, local API gateway, shared codebase memory, and
              encrypted mobile relay from one private workspace.
            </T>
          </p>

          <div className="xcode-hero-stagger-3 hidden flex-wrap gap-2 sm:flex">
            {[
              { icon: UsersIcon, label: gt`Agent Groups` },
              { icon: ZapIcon, label: gt`Local API Gateway` },
              { icon: BrainIcon, label: gt`Shared Memory KB` },
              { icon: ShieldCheckIcon, label: gt`Zero-Knowledge E2EE` },
            ].map(({ icon: Icon, label }) => (
              <span
                key={label}
                className={cn(
                  "inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs backdrop-blur-md",
                  isDark
                    ? "border-white/15 bg-white/10 text-white/90"
                    : "border-black/10 bg-white/70 text-foreground",
                )}
              >
                <Icon className="size-3.5 opacity-80" aria-hidden />
                <span>{label}</span>
              </span>
            ))}
          </div>

          <div
            className={cn(
              "xcode-hero-stagger-4 font-mono text-2xs tracking-wider uppercase",
              isDark ? "text-white/55" : "text-muted-foreground",
            )}
          >
            <T>END-TO-END ENCRYPTED · LOCAL-FIRST · MULTI-AGENT</T>
          </div>
        </div>
      </aside>

      {/* Right Guided Setup Pane */}
      <div className="xcode-workflow-enter flex min-h-0 min-w-0 flex-1 flex-col">
        {isElectron ? <WorkspacePageHeader electron /> : null}
        <div className="border-b px-6 py-4">
          <ol className="mx-auto flex max-w-2xl flex-wrap items-center gap-2 sm:gap-4">
            {steps.map((step, index) => {
              const completed = index < activeStepIndex;
              const active = index === activeStepIndex;
              return (
                <li key={step.id} className="flex items-center gap-2 text-xs">
                  <span
                    className={cn(
                      "inline-flex size-5 items-center justify-center rounded-full border font-mono text-2xs transition-colors",
                      completed
                        ? "border-success/40 bg-success/15 text-success-foreground"
                        : active
                          ? "border-primary bg-primary text-primary-foreground"
                          : "border-border text-muted-foreground",
                    )}
                  >
                    {completed ? <CheckIcon className="size-3" /> : step.number}
                  </span>
                  <span
                    className={cn(
                      "font-medium",
                      active || completed ? "text-foreground" : "text-muted-foreground",
                    )}
                  >
                    {step.label}
                  </span>
                  {index < steps.length - 1 ? (
                    <span className="ml-1 hidden h-px w-6 bg-border sm:inline-block" />
                  ) : null}
                </li>
              );
            })}
          </ol>
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto scrollbar-gutter-both">
          <div className="mx-auto flex min-h-full w-full max-w-2xl flex-col px-6 pt-8 pb-8 sm:pt-10">
            {children}
          </div>
        </div>
      </div>
    </div>
  );
}
