import {
  AuthSettingsWriteScope,
  type CentralSkill,
  type CentralSkillName,
  type ToolSyncTargetId,
} from "@t3tools/contracts";
import { T, useGT } from "gt-react-native";
import { useState } from "react";
import { TextInput, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { ListActionRow } from "../../components/ui/ListActionRow";
import { ScreenScrollView } from "../../components/ui/ScreenScrollView";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { useEnvironmentsWithScope } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
import { useSettingsEnvironmentMenu } from "./components/SettingsEnvironmentFilterHeader";
import { SettingsScreen } from "./components/SettingsScreen";
import { SettingsSection } from "./components/SettingsSection";
import { useSettingsEnvironmentFilter, type SettingsTarget } from "./settings-environment-filter";

export function SettingsToolsRouteScreen() {
  const gt = useGT();
  const environmentMenu = useSettingsEnvironmentMenu();
  const { selectedTargets } = useSettingsEnvironmentFilter();
  const permitted = useEnvironmentsWithScope(selectedTargets, AuthSettingsWriteScope);
  const insets = useSafeAreaInsets();

  return (
    <SettingsScreen title={gt`Tools & Sync`} menus={[environmentMenu]}>
      <ScreenScrollView
        className="flex-1"
        contentInsetAdjustmentBehavior="automatic"
        contentContainerClassName="gap-6 px-5 pt-4"
        contentContainerStyle={{ paddingBottom: Math.max(insets.bottom, 18) + 18 }}
      >
        {selectedTargets.length === 0 ? (
          <Text className="text-foreground-muted">
            <T>Select a connected environment.</T>
          </Text>
        ) : (
          selectedTargets.map((environment) => (
            <EnvironmentToolsSyncSection
              key={environment.environmentId}
              environment={environment}
              readOnly={!permitted.has(environment.environmentId)}
            />
          ))
        )}
      </ScreenScrollView>
    </SettingsScreen>
  );
}

function EnvironmentToolsSyncSection({
  environment,
  readOnly,
}: {
  readonly environment: SettingsTarget;
  readonly readOnly: boolean;
}) {
  const gt = useGT();
  const previewQuery = useEnvironmentQuery(
    serverEnvironment.toolsSyncPreview({ environmentId: environment.environmentId, input: {} }),
  );
  const skillsQuery = useEnvironmentQuery(
    serverEnvironment.toolsSkillsCentral({ environmentId: environment.environmentId, input: {} }),
  );
  const applySync = useAtomCommand(serverEnvironment.toolsSyncApply);
  const upsertSkill = useAtomCommand(serverEnvironment.toolsSkillsUpsertCentral);
  const deleteSkill = useAtomCommand(serverEnvironment.toolsSkillsDeleteCentral);

  const [adding, setAdding] = useState(false);
  const [nameDraft, setNameDraft] = useState("");
  const [contentDraft, setContentDraft] = useState("");
  const [busyKey, setBusyKey] = useState<string | null>(null);

  const preview = previewQuery.data;
  const skills: ReadonlyArray<CentralSkill> = skillsQuery.data?.skills ?? [];

  const syncTargets = (targetIds?: ReadonlyArray<ToolSyncTargetId>) => {
    const key = targetIds ? targetIds.join(",") : "all";
    setBusyKey(key);
    void applySync({
      environmentId: environment.environmentId,
      input: {
        ...(targetIds ? { targetIds: [...targetIds] } : {}),
        syncMcp: true,
        syncSkills: true,
      },
    }).then(() => {
      setBusyKey(null);
      previewQuery.refresh();
    });
  };

  return (
    <View className="gap-4">
      <SettingsSection
        title={environment.label}
        footer={
          preview
            ? `${preview.centralMcpCount} MCP · ${preview.centralSkillCount} skills · ${preview.skillsRootDir}`
            : gt`Inspecting agent config paths...`
        }
      >
        {!readOnly && preview ? (
          <ListActionRow
            label={gt`Sync all CLI & Desktop configs`}
            loading={busyKey === "all"}
            disabled={busyKey !== null}
            onPress={() => syncTargets()}
          />
        ) : null}
        {!readOnly ? (
          <ListActionRow
            label={adding ? gt`Close skill editor` : gt`New central skill`}
            onPress={() => setAdding((v) => !v)}
          />
        ) : null}
      </SettingsSection>

      {adding && !readOnly ? (
        <SettingsSection title={gt`New central skill`}>
          <View className="gap-3 bg-grouped-card p-4">
            <TextInput
              placeholder={gt`Skill slug (e.g. code-review)`}
              value={nameDraft}
              onChangeText={setNameDraft}
              className="rounded-lg border border-border bg-input px-3 py-2 text-base text-foreground"
            />
            <TextInput
              multiline
              numberOfLines={4}
              placeholder={gt`SKILL.md content...`}
              value={contentDraft}
              onChangeText={setContentDraft}
              className="min-h-[96px] rounded-lg border border-border bg-input px-3 py-2 text-base text-foreground"
            />
            <Button
              tone="primary"
              label={gt`Save skill`}
              loading={busyKey === "save-skill"}
              disabled={!nameDraft.trim() || busyKey !== null}
              onPress={() => {
                setBusyKey("save-skill");
                void upsertSkill({
                  environmentId: environment.environmentId,
                  input: {
                    name: nameDraft.trim() as CentralSkillName,
                    content: contentDraft,
                  },
                }).then((res) => {
                  setBusyKey(null);
                  if (res._tag === "Success") {
                    setNameDraft("");
                    setContentDraft("");
                    setAdding(false);
                    skillsQuery.refresh();
                    previewQuery.refresh();
                  }
                });
              }}
            />
          </View>
        </SettingsSection>
      ) : null}

      {preview ? (
        <SettingsSection title={gt`Target Configs`}>
          {preview.targets.map((target) => {
            const pendingCount =
              target.mcpDiffs.filter(
                (d) => d.status !== "unchanged" && d.status !== "conflict_user_owned",
              ).length +
              target.skillDiffs.filter(
                (d) => d.status !== "unchanged" && d.status !== "conflict_user_owned",
              ).length;
            return (
              <ListActionRow
                key={target.targetId}
                label={`${target.agent}${pendingCount > 0 ? ` (${pendingCount})` : ""}`}
                description={target.configPath}
                loading={busyKey === target.targetId}
                disabled={readOnly || busyKey !== null}
                onPress={() => syncTargets([target.targetId])}
              />
            );
          })}
        </SettingsSection>
      ) : null}

      <SettingsSection title={gt`Central Skills`}>
        {skills.length === 0 ? (
          <View className="bg-grouped-card p-4">
            <Text className="text-sm text-foreground-muted">
              <T>No centralized skills yet.</T>
            </Text>
          </View>
        ) : (
          skills.map((skill) => (
            <ListActionRow
              key={skill.name}
              label={skill.name}
              description={skill.description || skill.filePath}
              disabled={readOnly || busyKey !== null}
              onPress={() => {
                if (readOnly) return;
                void deleteSkill({
                  environmentId: environment.environmentId,
                  input: { name: skill.name },
                }).then(() => {
                  skillsQuery.refresh();
                  previewQuery.refresh();
                });
              }}
            />
          ))
        )}
      </SettingsSection>
      <SettingsSection title={gt`Extensions & Plugins`}>
        <View className="bg-grouped-card p-4">
          <Text className="text-sm text-foreground-muted">
            <T>
              Built-in extensions run via MCP Apps and ACP Registry agents. Add custom stdio/HTTP
              plugins from Web Tools or configure ACP Registry providers under Settings → Providers.
            </T>
          </Text>
        </View>
      </SettingsSection>
    </View>
  );
}
