import type {
  CentralSkill,
  CentralSkillName,
  EnvironmentId,
  ToolSyncTargetId,
} from "@t3tools/contracts";
import { Link } from "@tanstack/react-router";
import { PlusIcon, PuzzleIcon, RefreshCwIcon, Trash2Icon } from "lucide-react";
import { T, useGT } from "gt-react";
import { useState } from "react";

import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Textarea } from "../ui/textarea";
import { toastManager } from "../ui/toast";
import { LocalAiDiscoveryCard } from "../onboarding/LocalAiDiscoveryCard";
import { SettingsRow, SettingsSection } from "./settingsLayout";
import { useSearchableSetting } from "./settingsSearch";

export function ToolConfigSyncSection({
  environmentId,
  canEdit,
}: {
  readonly environmentId: EnvironmentId;
  readonly canEdit: boolean;
}) {
  const gt = useGT();
  const searchableSetting = useSearchableSetting();
  const previewQuery = useEnvironmentQuery(
    serverEnvironment.toolsSyncPreview({ environmentId, input: {} }),
  );
  const skillsQuery = useEnvironmentQuery(
    serverEnvironment.toolsSkillsCentral({ environmentId, input: {} }),
  );
  const applySync = useAtomCommand(serverEnvironment.toolsSyncApply);
  const upsertSkill = useAtomCommand(serverEnvironment.toolsSkillsUpsertCentral);
  const deleteSkill = useAtomCommand(serverEnvironment.toolsSkillsDeleteCentral);

  const [syncingTarget, setSyncingTarget] = useState<string | null>(null);
  const [composerOpen, setComposerOpen] = useState(false);
  const [skillNameDraft, setSkillNameDraft] = useState("");
  const [skillContentDraft, setSkillContentDraft] = useState("");

  const preview = previewQuery.data;
  const skills: ReadonlyArray<CentralSkill> = skillsQuery.data?.skills ?? [];

  const handleSync = async (targetIds?: ReadonlyArray<ToolSyncTargetId>) => {
    const key = targetIds ? targetIds.join(",") : "all";
    setSyncingTarget(key);
    const res = await applySync({
      environmentId,
      input: {
        ...(targetIds ? { targetIds: [...targetIds] } : {}),
        syncMcp: true,
        syncSkills: true,
      },
    });
    setSyncingTarget(null);
    if (res._tag === "Success") {
      previewQuery.refresh();
      toastManager.add({
        type: "success",
        title: gt`Synced MCP & Skills to CLI configs`,
      });
    }
  };

  const handleSaveSkill = async () => {
    const name = skillNameDraft.trim();
    if (!name) {
      toastManager.add({ type: "error", title: gt`Skill name is required.` });
      return;
    }
    const res = await upsertSkill({
      environmentId,
      input: {
        name: name as CentralSkillName,
        content: skillContentDraft,
      },
    });
    if (res._tag === "Success") {
      setComposerOpen(false);
      setSkillNameDraft("");
      setSkillContentDraft("");
      skillsQuery.refresh();
      previewQuery.refresh();
      toastManager.add({ type: "success", title: gt`Central skill saved` });
    }
  };

  return (
    <>
      <SettingsSection
        {...searchableSetting("central-skills")}
        title={gt`Central Skills Hub`}
        headerAction={
          canEdit ? (
            <Button
              size="xs"
              variant="outline"
              onClick={() => {
                setSkillNameDraft("");
                setSkillContentDraft(
                  "---\ndescription: Short description of when agents use this skill\n---\n\n# Instructions\n",
                );
                setComposerOpen((open) => !open);
              }}
            >
              <PlusIcon className="size-3" aria-hidden />
              <T>New skill</T>
            </Button>
          ) : null
        }
      >
        {composerOpen && canEdit ? (
          <SettingsRow title={gt`Skill definition`}>
            <div className="space-y-3 pt-2">
              <Input
                placeholder={gt`Skill folder slug (e.g. code-review)`}
                value={skillNameDraft}
                onChange={(event) => setSkillNameDraft(event.target.value)}
              />
              <Textarea
                rows={6}
                placeholder={gt`SKILL.md Markdown content...`}
                value={skillContentDraft}
                onChange={(event) => setSkillContentDraft(event.target.value)}
              />
              <div className="flex justify-end gap-2">
                <Button size="xs" variant="ghost" onClick={() => setComposerOpen(false)}>
                  <T>Cancel</T>
                </Button>
                <Button size="xs" onClick={() => void handleSaveSkill()}>
                  <T>Save skill</T>
                </Button>
              </div>
            </div>
          </SettingsRow>
        ) : null}

        {skills.length === 0 ? (
          <SettingsRow
            title={gt`No centralized skills yet.`}
            description={gt`Skills saved here can be pushed cleanly into Claude, Codex, Qoder, Cursor, Kiro, and Antigravity.`}
          />
        ) : (
          skills.map((skill) => (
            <SettingsRow
              key={skill.name}
              title={skill.name}
              description={skill.description || skill.filePath}
              control={
                canEdit ? (
                  <div className="flex items-center gap-1">
                    <Button
                      size="xs"
                      variant="ghost"
                      onClick={() => {
                        setSkillNameDraft(skill.name);
                        setSkillContentDraft(skill.content);
                        setComposerOpen(true);
                      }}
                    >
                      <T>Edit</T>
                    </Button>
                    <Button
                      size="xs"
                      variant="ghost"
                      onClick={() => {
                        void deleteSkill({
                          environmentId,
                          input: { name: skill.name },
                        }).then(() => {
                          skillsQuery.refresh();
                          previewQuery.refresh();
                        });
                      }}
                    >
                      <Trash2Icon className="size-3.5" aria-hidden />
                    </Button>
                  </div>
                ) : null
              }
            />
          ))
        )}
      </SettingsSection>

      <LocalAiDiscoveryCard environmentId={environmentId} />

      <SettingsSection
        {...searchableSetting("tools-sync")}
        title={gt`Sync MCP & Skills to CLI Configs`}
        headerAction={
          canEdit && preview ? (
            <Button
              size="xs"
              variant="outline"
              disabled={syncingTarget !== null}
              onClick={() => void handleSync()}
            >
              <RefreshCwIcon className="size-3" aria-hidden />
              <T>Sync all</T>
            </Button>
          ) : null
        }
      >
        {!preview ? (
          <SettingsRow title={gt`Inspecting agent config paths...`} />
        ) : (
          preview.targets.map((target) => {
            const pendingCount =
              target.mcpDiffs.filter(
                (d) => d.status !== "unchanged" && d.status !== "conflict_user_owned",
              ).length +
              target.skillDiffs.filter(
                (d) => d.status !== "unchanged" && d.status !== "conflict_user_owned",
              ).length;
            const conflictCount =
              target.mcpDiffs.filter((d) => d.status === "conflict_user_owned").length +
              target.skillDiffs.filter((d) => d.status === "conflict_user_owned").length;
            return (
              <SettingsRow
                key={target.targetId}
                title={
                  <span className="inline-flex flex-wrap items-center gap-2">
                    <span>{target.agent}</span>
                    {pendingCount > 0 ? (
                      <Badge size="sm" variant="info">
                        {gt`${{ count: String(pendingCount) }} pending`}
                      </Badge>
                    ) : (
                      <Badge size="sm" variant="success">
                        <T>In sync</T>
                      </Badge>
                    )}
                    {conflictCount > 0 ? (
                      <Badge size="sm" variant="warning">
                        {gt`${{ count: String(conflictCount) }} user-preserved`}
                      </Badge>
                    ) : null}
                  </span>
                }
                description={
                  <span className="block space-y-0.5 break-all">
                    <span className="block font-mono text-2xs">{target.configPath}</span>
                    <span className="block text-muted-foreground">
                      {gt`Preserving ${{ mcp: String(target.userPreservedMcpCount) }} user MCPs and ${{ skills: String(target.userPreservedSkillCount) }} user skills`}
                    </span>
                  </span>
                }
                control={
                  canEdit ? (
                    <Button
                      size="xs"
                      variant="outline"
                      disabled={syncingTarget !== null}
                      onClick={() => void handleSync([target.targetId])}
                    >
                      <T>Sync</T>
                    </Button>
                  ) : null
                }
              />
            );
          })
        )}
      </SettingsSection>

      <SettingsSection
        id="extensions-plugins"
        title={gt`Extensions & Custom Plugins (MCP Apps + ACP Registry)`}
      >
        <SettingsRow
          title={
            <span className="inline-flex items-center gap-2">
              <PuzzleIcon className="size-4 text-muted-foreground" />
              <T>Built-in plugin runtimes</T>
            </span>
          }
          description={gt`Register local stdio/HTTP plugins as MCP servers above, render interactive plugin views via MCP Apps, or add external ACP Registry agents under Providers.`}
          control={
            <Link
              to="/settings/providers"
              className="inline-flex h-7 items-center rounded-md border border-border px-2.5 text-xs font-medium text-foreground hover:bg-muted"
            >
              <T>Open Providers / ACP</T>
            </Link>
          }
        />
      </SettingsSection>
    </>
  );
}
