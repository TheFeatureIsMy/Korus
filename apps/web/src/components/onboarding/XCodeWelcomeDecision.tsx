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
      badge: gt`MULTI-AGENT ORCHESTRATION`,
      icon: UsersIcon,
      title: gt`Agent Groups with @mention routing`,
      subtitle: gt`Coordinate Architect, Coder & Reviewer in one thread`,
      body: gt`Mention multiple agents side by side with automatic hop-limit loop protection, per-participant provider selection, and unified history.`,
      highlights: [
        gt`Automatic @role dispatch inside shared group chats`,
        gt`Mix Claude, Codex, Gemini, Grok & Antigravity per role`,
        gt`Desktop, Web, and Mobile synchronized live`,
      ],
    },
    {
      badge: gt`CLIProxyAPI SIDECAR`,
      icon: ZapIcon,
      title: gt`Local API Gateway & Account Pool`,
      subtitle: gt`One localhost endpoint for every agent & model`,
      body: gt`Manage multi-account quotas with round-robin, weighted, or fill-first failover on 127.0.0.1:8317 without leaking keys to remote servers.`,
      highlights: [
        gt`OAuth & API key pools for Grok, Claude, Codex, Antigravity & Kimi`,
        gt`1-click inject OPENAI_BASE_URL & ANTHROPIC_BASE_URL presets`,
        gt`Managed local sidecar lifecycle with live health probing`,
      ],
    },
    {
      badge: gt`SHARED KNOWLEDGE`,
      icon: BrainIcon,
      title: gt`Memory KB & Codebase Graph`,
      subtitle: gt`Markdown runbooks + AST call-graph indexing`,
      body: gt`Store repo conventions, snippets, and runbooks in versioned Markdown, backed by codebase-memory-mcp structural search.`,
      highlights: [
        gt`Exposed to agents via native MCP memory tools`,
        gt`Cross-tool MCP & Skill Hub sync without clobbering user entries`,
        gt`Instant full-text search across notes and snippets`,
      ],
    },
    {
      badge: gt`PRIVACY & SANDBOX`,
      icon: ShieldCheckIcon,
      title: gt`Zero-Knowledge E2EE & Guest Sandbox`,
      subtitle: gt`XChaCha20-Poly1305 encryption & audited share links`,
      body: gt`Encrypt relay payloads client-side before sync, and invite guests to collaborate under read-only or approve-writes policy controls.`,
      highlights: [
        gt`HKDF-SHA256 + XChaCha20-Poly1305 encrypted envelope`,
        gt`One-click key fingerprint verification & key rotation`,
        gt`Live capability policy revocation & share audit timeline`,
      ],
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
                <T>Your AI Agent OS.</T>
              </span>
            </h1>
            <p className="max-w-md text-sm leading-relaxed text-muted-foreground sm:text-base">
              <T>
                Connect local coding CLIs, unify quotas in the Local Gateway, or take a quick tour
                of Korus before entering your workspace.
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
                  <T>Detect local CLIs, Gemini app, Gateway & folders</T>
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
                  <T>Interactive feature tour</T>
                </div>
                <div className="text-xs text-muted-foreground">
                  <T>Agent Groups · Gateway · Memory · E2EE Relay (4 cards)</T>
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
          {/* Happier StoryDeck softBlur card */}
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
          </div>

          {/* StoryDeck dots + Prev / Next / Enter Guided Setup */}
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
