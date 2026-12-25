import { workspaceAreaProps } from "../lib/workspaceFocus";
import { Link } from "@tanstack/react-router";
import { T, useGT } from "gt-react";
import {
  ArrowUpRightIcon,
  CompassIcon,
  FolderPlusIcon,
  MessageSquareDashedIcon,
  PlusIcon,
} from "lucide-react";

import { openCommandPalette } from "../commandPaletteBus";
import { isElectron } from "../env";
import { useScratchProject } from "../hooks/useScratchProject";
import { usePrimaryEnvironmentId } from "../state/environments";
import { AnimatedContent } from "./reactbits/AnimatedContent";
import { SpotlightCard } from "./reactbits/SpotlightCard";
import { Button } from "./ui/button";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "./ui/empty";
import { SidebarInset } from "./ui/sidebar";
import { WorkspacePageHeader } from "./WorkspacePageHeader";

export function NoProjectsHero() {
  const gt = useGT();
  const contentArea = workspaceAreaProps("home", 1, gt`Home`);
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const { scratchEnvironmentId, startScratchThread } = useScratchProject();
  const scratchTargetEnvironmentId = scratchEnvironmentId(primaryEnvironmentId);

  return (
    <SidebarInset
      {...contentArea}
      role="main"
      className="h-dvh min-h-0 overflow-hidden overscroll-y-none"
    >
      <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-x-hidden bg-background">
        {/* The desktop window only moves where CSS opts in, so keep a titlebar strip. */}
        {isElectron ? <WorkspacePageHeader electron /> : null}
        <Empty size="hero" className="flex-1">
          <AnimatedContent distancePx={10} className="w-full max-w-xl px-6 py-10 sm:px-8">
            <EmptyHeader className="max-w-none">
              <EmptyMedia variant="icon">
                <FolderPlusIcon />
              </EmptyMedia>
              <EmptyTitle>
                <T>What should we work on?</T>
              </EmptyTitle>
              <EmptyDescription className="mt-1.5 max-w-md">
                {scratchTargetEnvironmentId === null
                  ? gt`Add a project to start your first thread.`
                  : gt`Add a project, or start without one.`}
              </EmptyDescription>
              <div className="mt-6 flex flex-wrap justify-center gap-2">
                <Button size="sm" onClick={() => openCommandPalette({ open: "add-project" })}>
                  <PlusIcon className="size-4" />
                  <T>Add project</T>
                </Button>
                {scratchTargetEnvironmentId === null ? null : (
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => void startScratchThread(scratchTargetEnvironmentId)}
                  >
                    <MessageSquareDashedIcon className="size-4" />
                    <T>Start without a project</T>
                  </Button>
                )}
                <Button size="sm" variant="ghost" render={<Link to="/welcome" />}>
                  <CompassIcon className="size-4" />
                  <T>Welcome guide</T>
                </Button>
              </div>
              <div className="mt-8 grid w-full grid-cols-1 gap-2.5 text-left sm:grid-cols-2">
                <SpotlightCard className="group/hero-card rounded-xl border border-border/65 bg-card/55 transition-[border-color,background-color] duration-150 hover:border-border hover:bg-card">
                  <button
                    type="button"
                    onClick={() => openCommandPalette({ open: "add-project" })}
                    className="flex h-full w-full cursor-pointer flex-col justify-between gap-2 rounded-xl px-4 py-3 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-medium text-foreground">
                        <T>Connect local repository</T>
                      </span>
                      <ArrowUpRightIcon
                        aria-hidden="true"
                        className="size-3.5 text-muted-foreground/60 transition-transform duration-150 group-hover/hero-card:translate-x-0.5 group-hover/hero-card:-translate-y-0.5 group-hover/hero-card:text-foreground"
                      />
                    </div>
                    <span className="text-2xs leading-relaxed text-muted-foreground">
                      <T>Track git diffs, worktrees, terminals, and pull requests per project.</T>
                    </span>
                  </button>
                </SpotlightCard>
                <SpotlightCard className="group/hero-card rounded-xl border border-border/65 bg-card/55 transition-[border-color,background-color] duration-150 hover:border-border hover:bg-card">
                  <Link
                    to="/welcome"
                    className="flex h-full w-full cursor-pointer flex-col justify-between gap-2 rounded-xl px-4 py-3 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-medium text-foreground">
                        <T>Configure agents & import</T>
                      </span>
                      <ArrowUpRightIcon
                        aria-hidden="true"
                        className="size-3.5 text-muted-foreground/60 transition-transform duration-150 group-hover/hero-card:translate-x-0.5 group-hover/hero-card:-translate-y-0.5 group-hover/hero-card:text-foreground"
                      />
                    </div>
                    <span className="text-2xs leading-relaxed text-muted-foreground">
                      <T>Verify CLI providers and import existing projects from agent history.</T>
                    </span>
                  </Link>
                </SpotlightCard>
              </div>
            </EmptyHeader>
          </AnimatedContent>
        </Empty>
      </div>
    </SidebarInset>
  );
}
