import { T, useGT } from "gt-react";
import {
  ArrowRightIcon,
  BrainIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  LayersIcon,
  ShieldCheckIcon,
  UsersIcon,
  ZapIcon,
} from "lucide-react";
import { useState } from "react";

import { cn } from "../../lib/utils";
import { Button } from "../ui/button";
import { XCodeOnboardingShell } from "./XCodeOnboardingShell";

type DecisionView = "decision" | "tour";

export function XCodeWelcomeDecision({
  isElectron,
  onStartSetup,
  onSkipToWorkspace,
}: {
  readonly isElectron: boolean;
  readonly onStartSetup: () => void;
  readonly onSkipToWorkspace: () => void;
}) {
  const gt = useGT();
  const [view, setView] = useState<DecisionView>("decision");
  const [direction, setDirection] = useState<"forward" | "backward">("forward");
  const [slideIndex, setSlideIndex] = useState(0);

  const slides = [
    {
      badge: gt`WORK TOGETHER`,
      icon: UsersIcon,
      title: gt`Several agents in one chat`,
      subtitle: gt`Bring different coding agents into one conversation`,
      body: gt`Add agents to a thread and mention them by name. Korus keeps their replies in order and stops mention chains from looping forever.`,
      highlights: [
        gt`Mention one agent or several at once`,
        gt`Use different models and accounts for different agents`,
        gt`Follow the same conversation on desktop, web, and mobile`,
      ],
      advanced: gt`Agent Groups use per-participant provider selection, automatic hop-limit loop protection, and a shared thread history.`,
    },
    {
      badge: gt`MODEL ACCESS`,
      icon: ZapIcon,
      title: gt`Use your existing accounts in one place`,
      subtitle: gt`Connect your subscriptions and API keys once`,
      body: gt`Korus runs a small local service that lets your coding tools share connected accounts. When one account hits a limit, requests can move to another account you choose.`,
      highlights: [
        gt`Connect accounts with sign-in or API keys`,
        gt`Fill environment presets into your tools in one click`,
        gt`Runs only on this computer and is managed by Korus`,
      ],
      advanced: gt`The local gateway runs the bundled CLIPROXYAPI sidecar on 127.0.0.1:8317 with round-robin, weighted, or fill-first failover across OAuth and API key pools, injecting OPENAI_BASE_URL and ANTHROPIC_BASE_URL presets.`,
    },
    {
      badge: gt`PROJECT MEMORY`,
      icon: BrainIcon,
      title: gt`Notes and project memory for agents`,
      subtitle: gt`Save conventions and runbooks your agents can reuse`,
      body: gt`Keep team notes, setup steps, and code references in plain Markdown files. Connected agents can search and read them while they work, and you can sync MCP tools and skills across tools.`,
      highlights: [
        gt`Readable plain-text notes stored with your project`,
        gt`Agents can look up notes through MCP tools`,
        gt`Sync MCP servers and skills without overwriting your edits`,
      ],
      advanced: gt`Memory notes are versioned Markdown backed by codebase-memory-mcp structural indexing and AST call-graph search, exposed through native MCP memory tools.`,
    },
    {
      badge: gt`PRIVACY & SHARING`,
      icon: ShieldCheckIcon,
      title: gt`Private by default, easy to share`,
      subtitle: gt`Your traffic is encrypted, and guests only get the access you give them`,
      body: gt`Remote traffic is encrypted on your device before it leaves your computer. When you invite someone to a thread, you choose whether they can only watch or also make changes, and you can revoke access at any time.`,
      highlights: [
        gt`Encrypted remote connections between your devices`,
        gt`Verify device fingerprints and rotate keys in one click`,
        gt`Read-only or approval-required guest access with an activity log`,
      ],
      advanced: gt`Relay payloads use end-to-end encryption with HKDF-SHA256 key derivation and XChaCha20-Poly1305 authenticated envelopes, plus live capability policy revocation and a share audit timeline.`,
    },
  ];

  const activeSlide = slides[slideIndex] ?? slides[0]!;
  const SlideIcon = activeSlide.icon;

  return (
    <XCodeOnboardingShell
      isElectron={isElectron}
      currentStep={view === "tour" ? "tour" : "welcome"}
      transitionKey={`${view}-${slideIndex}`}
      transitionDirection={direction}
      onBack={
        view === "tour"
          ? () => {
              setDirection("backward");
              setView("decision");
            }
          : undefined
      }
      showWelcomeFooter={view === "decision"}
    >
      {view === "decision" ? (
        <div className="my-auto flex flex-col py-4">
          <div className="space-y-3">
            <h1 className="text-3xl leading-tight font-semibold tracking-tight sm:text-4xl">
              <span className="block text-foreground">
                <T>Welcome to Korus.</T>
              </span>
              <span className="block text-muted-foreground">
                <T>Code with AI agents, together.</T>
              </span>
            </h1>
            <p className="max-w-md text-sm leading-relaxed text-muted-foreground sm:text-base">
              <T>
                Find the coding tools already on your computer and set up a folder to work in, or
                take a short tour of how Korus works.
              </T>
            </p>
          </div>

          <div className="mt-8 space-y-3">
            <button
              type="button"
              onClick={onStartSetup}
              className="group flex min-h-17 w-full items-center justify-between gap-4 rounded-2xl bg-foreground px-5 py-4 text-left text-background transition hover:opacity-95 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset focus-visible:outline-none"
            >
              <div className="min-w-0 space-y-0.5">
                <div className="text-sm font-semibold sm:text-base">
                  <T>Start guided setup</T>
                </div>
                <div className="text-xs opacity-75">
                  <T>Find installed coding tools and choose project folders</T>
                </div>
              </div>
              <ArrowRightIcon
                className="size-5 shrink-0 transition-transform group-hover:translate-x-0.5"
                aria-hidden
              />
            </button>

            <button
              type="button"
              onClick={() => {
                setDirection("forward");
                setSlideIndex(0);
                setView("tour");
              }}
              className="group flex min-h-16 w-full items-center justify-between gap-4 rounded-2xl border border-border bg-card px-5 py-3.5 text-left transition hover:bg-muted/50 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset focus-visible:outline-none"
            >
              <div className="min-w-0 space-y-0.5">
                <div className="text-sm font-semibold text-foreground sm:text-base">
                  <T>Take a quick tour</T>
                </div>
                <div className="text-xs text-muted-foreground">
                  <T>See how agents, models, memory, and sharing work (4 cards)</T>
                </div>
              </div>
              <LayersIcon
                className="size-4.5 shrink-0 text-muted-foreground transition-transform group-hover:scale-105"
                aria-hidden
              />
            </button>
          </div>

          <div className="mt-5 flex items-center justify-between">
            <Button size="sm" variant="ghost" onClick={onSkipToWorkspace}>
              <T>Skip guide and open workspace</T>
            </Button>
          </div>
        </div>
      ) : (
        <div className="my-auto flex flex-col py-2">
          <div
            key={slideIndex}
            className="xcode-soft-blur-enter rounded-2xl border border-border bg-card/80 p-6 shadow-sm"
          >
            <div className="flex items-center justify-between gap-3">
              <span className="inline-flex items-center gap-1.5 rounded-full border border-border bg-muted/60 px-2.5 py-1 font-mono text-3xs font-medium tracking-wider text-muted-foreground uppercase">
                <SlideIcon className="size-3.5 text-foreground" aria-hidden />
                {activeSlide.badge}
              </span>
              <span className="font-mono text-2xs text-muted-foreground tabular-nums">
                {slideIndex + 1} / {slides.length}
              </span>
            </div>

            <div className="mt-5 space-y-2">
              <h2 className="text-2xl leading-tight font-semibold tracking-tight text-foreground">
                {activeSlide.title}
              </h2>
              <p className="text-sm font-medium text-muted-foreground">{activeSlide.subtitle}</p>
            </div>

            <p className="mt-4 text-sm leading-relaxed text-muted-foreground">{activeSlide.body}</p>

            <ul className="mt-5 space-y-2 border-t border-border/60 pt-4">
              {activeSlide.highlights.map((item) => (
                <li key={item} className="flex items-start gap-2.5 text-xs text-foreground/90">
                  <span className="mt-1.5 size-1.5 shrink-0 rounded-full bg-primary" />
                  <span>{item}</span>
                </li>
              ))}
            </ul>

            <details className="mt-4 border-t border-border/60 pt-3">
              <summary className="cursor-pointer text-xs font-medium text-muted-foreground">
                <T>Advanced</T>
              </summary>
              <p className="mt-2 text-xs leading-relaxed text-muted-foreground">
                {activeSlide.advanced}
              </p>
            </details>
          </div>

          <div className="mt-6 flex items-center justify-between gap-3">
            <div className="flex items-center gap-1.5">
              {slides.map((slide, index) => (
                <button
                  key={slide.badge}
                  type="button"
                  aria-label={slide.title}
                  onClick={() => {
                    setDirection(index < slideIndex ? "backward" : "forward");
                    setSlideIndex(index);
                  }}
                  className={cn(
                    "h-2 rounded-full transition-all",
                    index === slideIndex
                      ? "w-6 bg-foreground"
                      : "w-2 bg-muted-foreground/30 hover:bg-muted-foreground/50",
                  )}
                />
              ))}
            </div>

            <div className="flex items-center gap-2">
              {slideIndex > 0 ? (
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => {
                    setDirection("backward");
                    setSlideIndex((idx) => Math.max(0, idx - 1));
                  }}
                >
                  <ChevronLeftIcon className="size-4" aria-hidden />
                  <T>Previous</T>
                </Button>
              ) : null}

              {slideIndex < slides.length - 1 ? (
                <Button
                  size="sm"
                  onClick={() => {
                    setDirection("forward");
                    setSlideIndex((idx) => Math.min(slides.length - 1, idx + 1));
                  }}
                >
                  <T>Next</T>
                  <ChevronRightIcon className="size-4" aria-hidden />
                </Button>
              ) : (
                <Button size="sm" onClick={onStartSetup}>
                  <T>Start guided setup</T>
                  <ArrowRightIcon className="size-4" aria-hidden />
                </Button>
              )}
            </div>
          </div>
        </div>
      )}
    </XCodeOnboardingShell>
  );
}
