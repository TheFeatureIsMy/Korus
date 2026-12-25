import { T } from "gt-react";
import { CommandIcon, FolderPlusIcon, MessagesSquareIcon } from "lucide-react";

import { openCommandPalette } from "../commandPaletteBus";
import { isElectron } from "../env";
import { AnimatedContent } from "./reactbits/AnimatedContent";
import { Button } from "./ui/button";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "./ui/empty";
import { SidebarInset } from "./ui/sidebar";
import { WorkspacePageHeader } from "./WorkspacePageHeader";

export function NoActiveThreadState() {
  return (
    <SidebarInset className="h-dvh min-h-0 overflow-hidden overscroll-y-none">
      <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-x-hidden bg-background">
        <WorkspacePageHeader
          electron={isElectron}
          className="border-b border-border/50"
          data-chat-header
        >
          {isElectron ? (
            <span className="text-xs text-muted-foreground/60">
              <T>No active thread</T>
            </span>
          ) : (
            <div className="flex items-center gap-2">
              <span className="text-sm font-medium text-foreground md:text-muted-foreground/70">
                <T>No active thread</T>
              </span>
            </div>
          )}
        </WorkspacePageHeader>

        <Empty className="flex-1">
          <AnimatedContent distancePx={8} className="w-full max-w-md px-6 py-12">
            <EmptyHeader className="max-w-none">
              <EmptyMedia variant="icon">
                <MessagesSquareIcon />
              </EmptyMedia>
              <EmptyTitle>
                <T>Pick a thread to continue</T>
              </EmptyTitle>
              <EmptyDescription className="mt-1.5">
                <T>Select an existing thread or create a new one to get started.</T>
              </EmptyDescription>
              <div className="mt-5 flex flex-wrap justify-center gap-2">
                <Button size="sm" onClick={() => openCommandPalette()}>
                  <CommandIcon className="size-3.5" />
                  <T>Command palette</T>
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => openCommandPalette({ open: "add-project" })}
                >
                  <FolderPlusIcon className="size-3.5" />
                  <T>Add project</T>
                </Button>
              </div>
            </EmptyHeader>
          </AnimatedContent>
        </Empty>
      </div>
    </SidebarInset>
  );
}
