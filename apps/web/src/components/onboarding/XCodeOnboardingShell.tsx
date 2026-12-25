import { nativeLanguageName, SYSTEM_LANGUAGE } from "@t3tools/client-runtime/locales";
import { Link } from "@tanstack/react-router";
import { T, useGT } from "gt-react";
import { ArrowLeftIcon, LanguagesIcon } from "lucide-react";
import type { ReactNode } from "react";

import { APP_BASE_NAME } from "../../branding";
import { updateClientSettings, useClientSettings } from "../../hooks/useSettings";
import { useTheme } from "../../hooks/useTheme";
import { SUPPORTED_LOCALES } from "../../i18n/locales";
import { cn } from "../../lib/utils";
import { ACPRegistryIcon, AntigravityIcon, ClaudeAI, CursorIcon, KiroIcon, OpenAI } from "../Icons";
import { T3Wordmark } from "../T3Wordmark";
import { WorkspacePageHeader } from "../WorkspacePageHeader";
import SideRays from "../reactbits/SideRays";
import { Button } from "../ui/button";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";

export type OnboardingStepId = "welcome" | "tour" | "agents" | "projects" | "ready";

const WIZARD_DOTS: ReadonlyArray<OnboardingStepId> = ["welcome", "agents", "projects", "ready"];

export function XCodeOnboardingShell({
  isElectron,
  currentStep,
  transitionKey,
  transitionDirection = "forward",
  onBack,
  showWelcomeFooter = false,
  children,
}: {
  readonly isElectron: boolean;
  readonly currentStep: OnboardingStepId;
  readonly transitionKey?: string;
  readonly transitionDirection?: "forward" | "backward";
  readonly onBack?: (() => void) | undefined;
  readonly showWelcomeFooter?: boolean;
  readonly children: ReactNode;
}) {
  const { resolvedTheme } = useTheme();
  const isDark = resolvedTheme === "dark";
  const language = useClientSettings((s) => s.language);
  const languageValue = SUPPORTED_LOCALES.includes(language) ? language : SYSTEM_LANGUAGE;
  const gt = useGT();

  const activeDotIndex = (() => {
    if (currentStep === "tour") return 0;
    const idx = WIZARD_DOTS.indexOf(currentStep);
    return idx >= 0 ? idx : 1;
  })();

  const frameClass =
    transitionDirection === "backward" ? "xcode-step-backward" : "xcode-workflow-enter";

  return (
    <div className="flex h-full min-h-0 flex-1 flex-col overflow-y-auto bg-background lg:flex-row lg:overflow-hidden">
      {/* Left Cosmic Brand Pane (Happier BrandPanel fidelity) */}
      <aside
        className={cn(
          "relative flex min-h-[160px] shrink-0 flex-col justify-between overflow-hidden border-b px-6 py-4 sm:min-h-[200px] sm:py-5 lg:min-h-0 lg:flex-1 lg:border-r lg:border-b-0 lg:px-10 lg:py-9",
          isDark
            ? "border-white/10 bg-black text-white"
            : "border-black/10 bg-zinc-25 text-foreground",
        )}
      >
        <div aria-hidden="true" className="pointer-events-none absolute inset-0 overflow-hidden">
          <SideRays
            lightMode={!isDark}
            rayColor1={isDark ? "#93c5fd" : "#2563eb"}
            rayColor2={isDark ? "#38bdf8" : "#6366f1"}
            origin="top-left"
            speed={0}
            intensity={isDark ? 1.85 : 2.25}
            opacity={isDark ? 0.78 : 0.72}
            spread={2.4}
            density={6}
            dust={0}
            followMouse
            mouseInfluence={0.3}
            maxDevicePixelRatio={1.5}
          />
        </div>
        {/* Bottom fade matching Happier BrandPanel — top planet curvature stays luminous */}
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-x-0 bottom-0 h-[62%]"
          style={{
            background: isDark
              ? "linear-gradient(to bottom, rgba(0, 0, 0, 0) 0%, rgba(0, 0, 0, 0.96) 100%)"
              : "linear-gradient(to bottom, rgba(250, 249, 245, 0) 0%, rgba(250, 249, 245, 0.96) 100%)",
          }}
        />

        {/* Top bar: Korus monogram + quick language switch */}
        <div
          className={cn(
            "xcode-hero-stagger-1 relative z-10 flex items-center justify-between gap-3",
            isElectron && "[-webkit-app-region:drag] pt-4 lg:pt-2",
          )}
        >
          <div className="inline-flex items-center gap-2.5">
            <span
              className={cn(
                "inline-flex size-8 items-center justify-center rounded-xl border backdrop-blur-md",
                isDark
                  ? "border-white/20 bg-white/10 text-white"
                  : "border-black/15 bg-black/5 text-foreground",
              )}
            >
              <T3Wordmark className="size-4" aria-hidden />
            </span>
            <span className="text-lg font-semibold tracking-tight">{APP_BASE_NAME}</span>
            <span
              className={cn(
                "rounded-full border px-2 py-0.5 text-3xs font-medium tracking-wider uppercase",
                isDark
                  ? "border-white/15 bg-white/10 text-white/80"
                  : "border-black/10 bg-black/5 text-muted-foreground",
              )}
            >
              <T>Agent OS</T>
            </span>
          </div>

          <div className={cn(isElectron && "[-webkit-app-region:no-drag]", isDark && "dark")}>
            <Select
              value={languageValue}
              onValueChange={(value) => {
                if (value) {
                  void updateClientSettings({ language: value });
                }
              }}
            >
              <SelectTrigger size="xs" aria-label={gt`Language`}>
                <LanguagesIcon className="size-3.5 shrink-0" aria-hidden />
                <SelectValue>
                  {languageValue === SYSTEM_LANGUAGE
                    ? gt`System`
                    : nativeLanguageName(languageValue)}
                </SelectValue>
              </SelectTrigger>
              <SelectPopup align="end" alignItemWithTrigger={false}>
                <SelectItem hideIndicator value={SYSTEM_LANGUAGE}>
                  <T>System</T>
                </SelectItem>
                {SUPPORTED_LOCALES.map((locale) => (
                  <SelectItem hideIndicator key={locale} value={locale}>
                    {nativeLanguageName(locale)}
                  </SelectItem>
                ))}
              </SelectPopup>
            </Select>
          </div>
        </div>

        {/* Bottom brand stack matching Happier: 2-line display tagline, sub-tagline, ProviderMarkRow, BrandTrustStrip */}
        <div className="relative z-10 mt-6 space-y-5 lg:mt-0">
          <div className="xcode-hero-stagger-2">
            <h2 className="text-3xl leading-none font-semibold tracking-tight sm:text-4xl xl:text-5xl">
              <span className="block">
                <T>Start anywhere.</T>
              </span>
              <span className={cn("block", isDark ? "text-white/55" : "text-muted-foreground")}>
                <T>Continue everywhere.</T>
              </span>
            </h2>
          </div>

          <p
            className={cn(
              "xcode-hero-stagger-3 max-w-md text-sm leading-relaxed sm:text-base",
              isDark ? "text-white/75" : "text-muted-foreground",
            )}
          >
            <T>
              Orchestrate multi-agent teams, local API gateway, shared codebase memory, and
              encrypted mobile relay from one private workspace.
            </T>
          </p>

          {/* Happier-style quiet monochrome ProviderMarkRow */}
          <div
            className={cn(
              "xcode-hero-stagger-3 flex items-center gap-3.5 overflow-hidden",
              isDark ? "text-white/60" : "text-muted-foreground/75",
            )}
            aria-label={gt`Supported AI coding agents`}
          >
            <ClaudeAI className="size-4.5 shrink-0" aria-hidden />
            <OpenAI className="size-4.5 shrink-0" aria-hidden />
            <AntigravityIcon className="size-4.5 shrink-0" aria-hidden />
            <CursorIcon className="size-4.5 shrink-0" aria-hidden />
            <KiroIcon className="size-4.5 shrink-0" aria-hidden />
            <ACPRegistryIcon className="size-4.5 shrink-0" aria-hidden />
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

      {/* Right Guided Workflow Pane (Happier WorkflowPanel fidelity) */}
      <div className="flex min-h-0 w-full flex-1 flex-col bg-background lg:flex-none lg:w-[500px] xl:w-[540px]">
        {isElectron ? <WorkspacePageHeader electron /> : null}

        {/* Slim header row with optional BackChevron + Happier WizardStepDots */}
        <div className="flex items-center justify-between px-6 pt-4 pb-2 lg:px-12 lg:pt-6">
          <div className="min-h-7">
            {onBack ? (
              <Button size="xs" variant="ghost" onClick={onBack}>
                <ArrowLeftIcon className="size-3.5" aria-hidden />
                <T>Back</T>
              </Button>
            ) : null}
          </div>

          <div className="flex items-center gap-1.5" aria-label={gt`Onboarding progress`}>
            {WIZARD_DOTS.map((dot, index) => {
              const active = index === activeDotIndex;
              const passed = index < activeDotIndex;
              return (
                <span
                  key={dot}
                  className={cn(
                    "h-1.5 rounded-full transition-all duration-300",
                    active
                      ? "w-5 bg-foreground"
                      : passed
                        ? "w-1.5 bg-foreground/50"
                        : "w-1.5 bg-muted-foreground/30",
                  )}
                />
              );
            })}
          </div>
        </div>

        {/* Animated step container (StepTransitionFrame motion) */}
        <div className="min-h-0 flex-1 overflow-y-auto scrollbar-gutter-both">
          <div
            key={transitionKey ?? currentStep}
            className={cn(
              frameClass,
              "mx-auto flex min-h-full w-full flex-col px-6 pt-4 pb-6 lg:px-12 lg:pt-6 lg:pb-8",
            )}
          >
            <div className="flex flex-1 flex-col">{children}</div>

            {showWelcomeFooter ? (
              <footer className="mt-8 flex flex-wrap items-end justify-between gap-4 border-t border-border/50 pt-5 text-xs">
                <div className="space-y-0.5">
                  <div className="text-muted-foreground">
                    <T>Using local API keys or pools?</T>
                  </div>
                  <Link
                    to="/settings/providers"
                    className="font-semibold text-foreground hover:underline"
                  >
                    <T>Configure Local Gateway</T>
                  </Link>
                </div>
                <div className="space-y-0.5 text-right">
                  <div className="text-muted-foreground">
                    <T>Need configuration?</T>
                  </div>
                  <div className="flex items-center justify-end gap-2 font-semibold text-foreground">
                    <Link to="/settings/tools" className="hover:underline">
                      <T>Tools & Memory</T>
                    </Link>
                    <span className="text-muted-foreground">·</span>
                    <Link to="/groups" className="hover:underline">
                      <T>Agent Groups</T>
                    </Link>
                  </div>
                </div>
              </footer>
            ) : null}
          </div>
        </div>
      </div>
    </div>
  );
}
