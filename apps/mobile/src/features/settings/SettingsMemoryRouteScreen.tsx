import { AuthSettingsWriteScope, type MemoryEntry } from "@t3tools/contracts";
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

export function SettingsMemoryRouteScreen() {
  const gt = useGT();
  const environmentMenu = useSettingsEnvironmentMenu();
  const { selectedTargets } = useSettingsEnvironmentFilter();
  const permitted = useEnvironmentsWithScope(selectedTargets, AuthSettingsWriteScope);
  const insets = useSafeAreaInsets();

  return (
    <SettingsScreen title={gt`Memory`} menus={[environmentMenu]}>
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
            <EnvironmentMemorySection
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

function EnvironmentMemorySection({
  environment,
  readOnly,
}: {
  readonly environment: SettingsTarget;
  readonly readOnly: boolean;
}) {
  const gt = useGT();
  const statusQuery = useEnvironmentQuery(
    serverEnvironment.memoryStatus({ environmentId: environment.environmentId, input: {} }),
  );
  const entriesQuery = useEnvironmentQuery(
    serverEnvironment.memoryEntries({ environmentId: environment.environmentId, input: {} }),
  );
  const runUpsert = useAtomCommand(serverEnvironment.memoryUpsert);
  const runDelete = useAtomCommand(serverEnvironment.memoryDelete);
  const registerCodebase = useAtomCommand(serverEnvironment.memoryRegisterCodebaseMemory);

  const [adding, setAdding] = useState(false);
  const [titleDraft, setTitleDraft] = useState("");
  const [contentDraft, setContentDraft] = useState("");
  const [busy, setBusy] = useState(false);

  const status = statusQuery.data;
  const entries: ReadonlyArray<MemoryEntry> = entriesQuery.data?.entries ?? [];

  return (
    <View className="gap-4">
      <SettingsSection
        title={environment.label}
        footer={
          status
            ? `${status.totalEntries} ${gt`memories`} · ${status.memoryDir}`
            : gt`Loading memory status...`
        }
      >
        {status &&
        status.codebaseMemoryAvailable &&
        !status.codebaseMemoryRegistered &&
        !readOnly ? (
          <ListActionRow
            label={gt`Register codebase-memory-mcp`}
            description={gt`Enable code knowledge graph across agents`}
            onPress={() => {
              void registerCodebase({
                environmentId: environment.environmentId,
                input: {},
              }).then(() => statusQuery.refresh());
            }}
          />
        ) : null}

        {!readOnly ? (
          <ListActionRow
            label={adding ? gt`Close composer` : gt`New memory`}
            onPress={() => setAdding((v) => !v)}
          />
        ) : null}
      </SettingsSection>

      {adding && !readOnly ? (
        <SettingsSection title={gt`New memory`}>
          <View className="gap-3 bg-grouped-card p-4">
            <TextInput
              placeholder={gt`Title`}
              value={titleDraft}
              onChangeText={setTitleDraft}
              className="rounded-lg border border-border bg-input px-3 py-2 text-base text-foreground"
            />
            <TextInput
              multiline
              numberOfLines={4}
              placeholder={gt`Shared Markdown memory note...`}
              value={contentDraft}
              onChangeText={setContentDraft}
              className="min-h-[96px] rounded-lg border border-border bg-input px-3 py-2 text-base text-foreground"
            />
            <Button
              tone="primary"
              label={gt`Save memory`}
              loading={busy}
              disabled={!titleDraft.trim() || busy}
              onPress={() => {
                setBusy(true);
                void runUpsert({
                  environmentId: environment.environmentId,
                  input: {
                    title: titleDraft.trim(),
                    scope: "global",
                    kind: "knowledge",
                    tags: [],
                    content: contentDraft,
                  },
                }).then((res) => {
                  setBusy(false);
                  if (res._tag === "Success") {
                    setTitleDraft("");
                    setContentDraft("");
                    setAdding(false);
                    entriesQuery.refresh();
                    statusQuery.refresh();
                  }
                });
              }}
            />
          </View>
        </SettingsSection>
      ) : null}

      <SettingsSection title={gt`Stored memories`}>
        {entries.length === 0 ? (
          <View className="bg-grouped-card p-4">
            <Text className="text-sm text-foreground-muted">
              <T>No memories saved yet.</T>
            </Text>
          </View>
        ) : (
          entries.map((entry) => (
            <ListActionRow
              key={entry.id}
              label={`${entry.title} · ${entry.kind}`}
              description={entry.content.slice(0, 120)}
              tone="default"
              disabled={readOnly}
              onPress={() => {
                if (readOnly) return;
                void runDelete({
                  environmentId: environment.environmentId,
                  input: { id: entry.id },
                }).then(() => {
                  entriesQuery.refresh();
                  statusQuery.refresh();
                });
              }}
            />
          ))
        )}
      </SettingsSection>
    </View>
  );
}
