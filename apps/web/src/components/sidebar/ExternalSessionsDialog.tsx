import {
  type AgentSessionProjectCandidate,
  type AgentSessionSource,
  CommandId,
  type EnvironmentId,
  ProjectId,
} from "@t3tools/contracts";
import { T, useGT } from "gt-react";
import { DownloadIcon, FolderGit2Icon, RefreshCwIcon } from "lucide-react";
import { useState } from "react";

import { useProjectScans } from "../../onboarding/useProjectScans";
import { agentSessionImport } from "../../state/agentSessions";
import { projectEnvironment } from "../../state/projects";
import { useAtomCommand } from "../../state/use-atom-command";
import { newProjectId } from "../../lib/utils";
import { Button } from "../ui/button";
import { AnimatedContent } from "../reactbits/AnimatedContent";
import { ClickSpark } from "../reactbits/ClickSpark";
import { PillNav } from "../reactbits/PillNav";
import {
  Dialog,
  DialogDescription,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { toastManager } from "../ui/toast";

const SOURCE_LABELS: Record<AgentSessionSource, string> = {
  claudeAgent: "Claude",
  codex: "Codex",
  qoder: "Qoder",
  pi: "Pi",
  antigravity: "Antigravity",
};

interface ExternalCandidateRow extends AgentSessionProjectCandidate {
  readonly environmentId: EnvironmentId;
  readonly key: string;
}

export function ExternalSessionsDialog({
  open,
  onOpenChange,
  environmentIds,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  environmentIds: readonly EnvironmentId[];
}) {
  const gt = useGT();
  const scans = useProjectScans(open ? environmentIds : []);
  const createProject = useAtomCommand(projectEnvironment.create, { reportFailure: false });
  const importThreads = useAtomCommand(agentSessionImport, { reportFailure: false });
  const [importingKey, setImportingKey] = useState<string | null>(null);
  const [sourceFilter, setSourceFilter] = useState<"all" | AgentSessionSource>("all");

  const isScanning = scans.some((scan) => scan.isPending);
  const candidates: ExternalCandidateRow[] = scans
    .flatMap((scan) =>
      (scan.data?.candidates ?? []).map((candidate) => ({
        ...candidate,
        environmentId: scan.environmentId,
        key: `${scan.environmentId}:${candidate.path}`,
      })),
    )
    .toSorted((left, right) => {
      const leftTs = left.lastActiveAt ? Date.parse(left.lastActiveAt) : 0;
      const rightTs = right.lastActiveAt ? Date.parse(right.lastActiveAt) : 0;
      return rightTs - leftTs;
    });

  const handleRefresh = () => {
    for (const scan of scans) {
      scan.refresh();
    }
  };

  const handleImportCandidate = async (candidate: ExternalCandidateRow) => {
    if (importingKey !== null) return;
    setImportingKey(candidate.key);
    const run = async () => {
      let projectId: ProjectId | undefined = candidate.projectId;
      if (!projectId) {
        const nextProjectId = newProjectId();
        const created = await createProject({
          environmentId: candidate.environmentId,
          input: {
            commandId: CommandId.make(newProjectId()),
            projectId: nextProjectId,
            title: candidate.title,
            workspaceRoot: candidate.path,
            createWorkspaceRootIfMissing: false,
            defaultModelSelection: null,
          },
        });
        if (created._tag === "Failure") {
          toastManager.add({
            type: "error",
            title: gt`Failed to add workspace`,
            description: candidate.path,
          });
          return;
        }
        projectId = nextProjectId;
      }

      const result = await importThreads({
        environmentId: candidate.environmentId,
        input: {
          projectId,
          expectedWorkspaceRoot: candidate.path,
        },
      });
      if (result._tag === "Failure") {
        toastManager.add({
          type: "error",
          title: gt`Failed to import sessions`,
          description: candidate.title,
        });
        return;
      }
      toastManager.add({
        type: "success",
        title: gt`External sessions synced`,
        description:
          result.value.importedCount > 0
            ? gt`Imported ${{ count: result.value.importedCount }} sessions from ${{ title: candidate.title }}.`
            : gt`All sessions in ${{ title: candidate.title }} are already synced.`,
      });
      handleRefresh();
    };
    await run().finally(() => {
      setImportingKey(null);
    });
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogPopup className="max-w-xl">
        <DialogHeader>
          <div className="flex items-center justify-between gap-2 pr-9">
            <DialogTitle>
              <T>External agent sessions</T>
            </DialogTitle>
            <Button
              size="xs"
              variant="ghost"
              className="shrink-0"
              disabled={isScanning}
              onClick={handleRefresh}
            >
              <RefreshCwIcon className={isScanning ? "size-3.5 animate-spin" : "size-3.5"} />
              <T>Rescan</T>
            </Button>
          </div>
          <DialogDescription>
            <T>
              Sync and take over local sessions from Codex App, Claude, Antigravity, Qoder, and Pi
              into Korus.
            </T>
          </DialogDescription>
        </DialogHeader>
        <DialogPanel className="max-h-96">
          {candidates.length > 0 ? (
            <div className="mb-3">
              <PillNav
                size="sm"
                ariaLabel={gt`Filter external session sources`}
                value={sourceFilter}
                onChange={setSourceFilter}
                items={[
                  { value: "all", label: gt`All` },
                  { value: "codex", label: SOURCE_LABELS.codex },
                  { value: "claudeAgent", label: SOURCE_LABELS.claudeAgent },
                  { value: "antigravity", label: SOURCE_LABELS.antigravity },
                  { value: "qoder", label: SOURCE_LABELS.qoder },
                  { value: "pi", label: SOURCE_LABELS.pi },
                ]}
              />
            </div>
          ) : null}
          <div className="space-y-2">
          {candidates.length === 0 ? (
            <div className="rounded-lg border border-dashed border-border/70 px-4 py-8 text-center text-xs text-muted-foreground">
              {isScanning ? (
                <T>Scanning local agent session directories…</T>
              ) : (
                <T>No local external agent sessions found.</T>
              )}
            </div>
          ) : (
            (sourceFilter === "all"
              ? candidates
              : candidates.filter((candidate) => candidate.sources.includes(sourceFilter))
            ).map((candidate, index) => {
              const isBusy = importingKey === candidate.key;
              return (
                <AnimatedContent key={candidate.key} delayMs={Math.min(index * 45, 220)} distancePx={8}>
                  <div className="flex items-center justify-between gap-3 rounded-xl border border-border/65 bg-card/75 px-3.5 py-2.5 transition-colors hover:border-border">
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1.5">
                        <FolderGit2Icon className="size-3.5 shrink-0 text-muted-foreground" />
                        <span className="truncate text-sm font-medium text-foreground">
                          {candidate.title}
                        </span>
                        <span className="shrink-0 rounded-full bg-muted px-1.5 py-0.5 text-2xs text-muted-foreground tabular-nums">
                          {candidate.threadCount}
                        </span>
                      </div>
                      <p className="mt-0.5 truncate text-xs text-muted-foreground">
                        {candidate.path}
                      </p>
                      <div className="mt-1 flex flex-wrap items-center gap-1">
                        {candidate.sources.map((source) => (
                          <span
                            key={source}
                            className="rounded border border-border/60 bg-background/60 px-1.5 py-0.5 text-2xs text-secondary-label"
                          >
                            {SOURCE_LABELS[source]}
                          </span>
                        ))}
                      </div>
                    </div>
                    <ClickSpark>
                      <Button
                        size="xs"
                        variant={candidate.alreadyImported ? "outline" : "default"}
                        disabled={importingKey !== null}
                        onClick={() => void handleImportCandidate(candidate)}
                      >
                        <DownloadIcon className="size-3" />
                        {isBusy ? (
                          <T>Syncing…</T>
                        ) : candidate.alreadyImported ? (
                          <T>Sync</T>
                        ) : (
                          <T>Import</T>
                        )}
                      </Button>
                    </ClickSpark>
                  </div>
                </AnimatedContent>
              );
            })
          )}
          </div>
        </DialogPanel>
      </DialogPopup>
    </Dialog>
  );
}
