import type { EnvironmentId } from "@t3tools/contracts";
import { T, useGT } from "gt-react";
import { ChevronRightIcon, PlayIcon, PlusIcon, RefreshCwIcon, ZapIcon } from "lucide-react";
import { useState } from "react";

import { useProjects } from "../../state/entities";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { AnimatedContent } from "../reactbits/AnimatedContent";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { toastManager } from "../ui/toast";
import { SettingsRow, SettingsSection } from "./settingsLayout";
import { useSearchableSetting } from "./settingsSearch";

const TRIGGER_YAML_SPEC = `id: post-commit-check
name: Post-commit quick check
enabled: true
on:
  - git.post-commit
  - manual
match:
  branch: "feat/*"
  paths:
    - "apps/**"
command: git status --short
timeoutSeconds: 60`;

function RepoTriggersList({
  environmentId,
  workspaceCwd,
}: {
  readonly environmentId: EnvironmentId;
  readonly workspaceCwd: string;
}) {
  const gt = useGT();
  const listQuery = useEnvironmentQuery(
    serverEnvironment.repoTriggers({ environmentId, input: { workspaceCwd } }),
  );
  const runTrigger = useAtomCommand(serverEnvironment.repoTriggersRun);
  const scaffoldSample = useAtomCommand(serverEnvironment.repoTriggersScaffold);

  const [busyId, setBusyId] = useState<string | null>(null);
  const [scaffolding, setScaffolding] = useState(false);

  const data = listQuery.data;
  const triggers = data?.triggers ?? [];

  const handleScaffold = async () => {
    setScaffolding(true);
    const res = await scaffoldSample({ environmentId, input: { workspaceCwd } });
    setScaffolding(false);
    if (res._tag === "Success") {
      listQuery.refresh();
      toastManager.add({
        type: "success",
        title: gt`Created starter trigger in .xcode/triggers/`,
      });
    } else {
      toastManager.add({
        type: "error",
        title: gt`Could not scaffold sample trigger`,
      });
    }
  };

  const handleRun = async (triggerId: string) => {
    setBusyId(triggerId);
    const res = await runTrigger({
      environmentId,
      input: { workspaceCwd, triggerId, event: "manual" },
    });
    setBusyId(null);
    if (res._tag === "Success") {
      listQuery.refresh();
      toastManager.add({
        type: res.value.status === "succeeded" ? "success" : "error",
        title:
          res.value.status === "succeeded"
            ? gt`Trigger succeeded`
            : gt`Trigger finished with errors`,
      });
    } else {
      toastManager.add({
        type: "error",
        title: gt`Could not run trigger`,
      });
    }
  };

  return (
    <>
      <SettingsRow
        title={gt`Triggers folder`}
        description={data?.triggersDir ?? `${workspaceCwd}/.xcode/triggers`}
        control={
          <div className="flex items-center gap-2">
            <Button
              size="sm"
              variant="outline"
              disabled={scaffolding}
              onClick={() => void handleScaffold()}
            >
              <PlusIcon aria-hidden />
              {scaffolding ? <T>Creating...</T> : <T>Create sample trigger</T>}
            </Button>
            <Button
              size="sm"
              variant="ghost"
              aria-label={gt`Reload triggers`}
              onClick={() => listQuery.refresh()}
            >
              <RefreshCwIcon aria-hidden />
            </Button>
          </div>
        }
      />

      {triggers.length === 0 ? (
        <div className="px-3 py-3 text-xs text-muted-foreground sm:px-4">
          <T>
            No YAML triggers found in .xcode/triggers/. Click Create sample trigger or add a .yml
            file to automate actions on git commits, pushes, or completed agent turns.
          </T>
        </div>
      ) : (
        triggers.map((trigger) => (
          <div key={trigger.id} className="border-t border-border/60">
            <SettingsRow
              title={trigger.name}
              description={trigger.description ?? trigger.filePath}
              control={
                <div className="flex flex-wrap items-center gap-2">
                  {trigger.events.map((evt) => (
                    <Badge key={evt} variant="secondary" size="sm">
                      {evt}
                    </Badge>
                  ))}
                  {!trigger.valid ? (
                    <Badge variant="error" size="sm">
                      {gt`Invalid YAML`}
                    </Badge>
                  ) : !trigger.enabled ? (
                    <Badge variant="outline" size="sm">
                      {gt`Disabled`}
                    </Badge>
                  ) : null}
                  {trigger.lastRun ? (
                    <Badge
                      variant={trigger.lastRun.status === "succeeded" ? "success" : "error"}
                      size="sm"
                    >
                      {trigger.lastRun.status}
                    </Badge>
                  ) : null}
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={!trigger.valid || busyId === trigger.id}
                    onClick={() => void handleRun(trigger.id)}
                  >
                    <PlayIcon aria-hidden />
                    {busyId === trigger.id ? <T>Running...</T> : <T>Run now</T>}
                  </Button>
                </div>
              }
            />
            {!trigger.valid && trigger.error ? (
              <div className="mx-3 mb-3 rounded-md border border-destructive/25 bg-destructive/10 px-3 py-2 text-xs text-destructive sm:mx-4">
                {trigger.error}
              </div>
            ) : null}
            {trigger.lastRun && (trigger.lastRun.output || trigger.lastRun.error) ? (
              <pre className="mx-3 mb-3 max-h-36 overflow-auto rounded-md border border-border bg-muted/40 p-2.5 font-mono text-xs text-foreground sm:mx-4">
                {trigger.lastRun.error ?? trigger.lastRun.output}
              </pre>
            ) : null}
          </div>
        ))
      )}
    </>
  );
}

export function RepoTriggersSection({
  environmentId,
}: {
  readonly environmentId: EnvironmentId;
}) {
  const gt = useGT();
  const searchableSetting = useSearchableSetting();
  const allProjects = useProjects().filter(
    (project) => project.environmentId === environmentId && !project.isScratch,
  );
  const [selectedWorkspaceRoot, setSelectedWorkspaceRoot] = useState<string>("");

  const activeProject =
    allProjects.find((project) => project.workspaceRoot === selectedWorkspaceRoot) ?? allProjects[0];

  return (
    <SettingsSection
      id="repo-triggers"
      title={searchableSetting("repo-triggers").title}
      headerAction={
        allProjects.length > 0 && activeProject ? (
          <Select
            value={activeProject.workspaceRoot}
            onValueChange={(value) => {
              if (value) setSelectedWorkspaceRoot(value);
            }}
          >
            <SelectTrigger size="sm" aria-label={gt`Select repository`}>
              <SelectValue>{activeProject.title}</SelectValue>
            </SelectTrigger>
            <SelectPopup>
              {allProjects.map((project) => (
                <SelectItem key={project.id} value={project.workspaceRoot}>
                  {project.title}
                </SelectItem>
              ))}
            </SelectPopup>
          </Select>
        ) : (
          <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
            <ZapIcon className="size-3.5" aria-hidden />
            <T>YAML rules</T>
          </div>
        )
      }
    >
      {activeProject ? (
        <AnimatedContent distancePx={8}>
          <RepoTriggersList
            environmentId={environmentId}
            workspaceCwd={activeProject.workspaceRoot}
          />
        </AnimatedContent>
      ) : (
        <div className="px-3 py-3 text-xs text-muted-foreground sm:px-4">
          <T>Add a project folder first to configure repository .xcode/triggers/*.yml rules.</T>
        </div>
      )}

      <details className="group border-t border-border/60 px-3 py-2.5 sm:px-4">
        <summary className="flex cursor-pointer list-none items-center gap-2 rounded-md text-xs font-medium text-muted-foreground outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring [&::-webkit-details-marker]:hidden">
          <ChevronRightIcon
            aria-hidden
            className="size-3.5 text-muted-foreground transition-transform group-open:rotate-90"
          />
          <T>Trigger YAML format (.xcode/triggers/*.yml)</T>
        </summary>
        <pre className="mt-2 overflow-x-auto rounded-md border border-border bg-muted/40 p-2.5 font-mono text-xs text-foreground">
          {TRIGGER_YAML_SPEC}
        </pre>
      </details>
    </SettingsSection>
  );
}
