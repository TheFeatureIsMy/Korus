import type { EnvironmentId } from "@t3tools/contracts";
import { T, useGT } from "gt-react";
import { ChevronRightIcon, PuzzleIcon, RefreshCwIcon } from "lucide-react";
import { useState } from "react";

import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { AnimatedContent } from "../reactbits/AnimatedContent";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Switch } from "../ui/switch";
import { toastManager } from "../ui/toast";
import { SettingsRow, SettingsSection } from "./settingsLayout";
import { useSearchableSetting } from "./settingsSearch";

const MANIFEST_EXAMPLE = `{
  "id": "team-prompts",
  "name": "Team Prompts",
  "version": "1.0.0",
  "contributes": {
    "composerActions": [
      {
        "id": "code-review",
        "label": "Insert Code Review Prompt",
        "promptTemplate": "Review the staged diff for regressions and edge cases.\\n"
      }
    ],
    "sidebarEntries": [
      {
        "id": "team-wiki",
        "label": "Engineering Wiki",
        "url": "https://example.com/wiki"
      }
    ]
  }
}`;

export function PluginsSettingsSection({
  environmentId,
  canEdit,
}: {
  readonly environmentId: EnvironmentId;
  readonly canEdit: boolean;
}) {
  const gt = useGT();
  const searchableSetting = useSearchableSetting();
  const pluginsQuery = useEnvironmentQuery(
    serverEnvironment.plugins({ environmentId, input: {} }),
  );
  const setPluginEnabled = useAtomCommand(serverEnvironment.pluginSetEnabled);

  const [togglingId, setTogglingId] = useState<string | null>(null);

  const pluginData = pluginsQuery.data;
  const plugins = pluginData?.plugins ?? [];

  const handleToggle = async (pluginId: string, enabled: boolean) => {
    setTogglingId(pluginId);
    const res = await setPluginEnabled({
      environmentId,
      input: { id: pluginId, enabled },
    });
    setTogglingId(null);
    if (res._tag === "Success") {
      pluginsQuery.refresh();
      toastManager.add({
        type: "success",
        title: enabled ? gt`Plugin enabled` : gt`Plugin disabled`,
      });
    } else {
      toastManager.add({
        type: "error",
        title: gt`Could not update plugin state`,
      });
    }
  };

  return (
    <SettingsSection
      id="plugins-sdk"
      title={searchableSetting("plugins-sdk").title}
      headerAction={
        <div className="flex items-center gap-2">
          <Badge variant="outline">
            {gt`${{ count: plugins.filter((item) => item.enabled && item.valid).length }} active`}
          </Badge>
          <Button
            size="sm"
            variant="ghost"
            aria-label={gt`Reload plugins`}
            onClick={() => pluginsQuery.refresh()}
          >
            <RefreshCwIcon aria-hidden />
          </Button>
        </div>
      }
    >
      <SettingsRow
        title={gt`Plugin directories`}
        description={
          pluginData
            ? gt`Global directory: ${{ dir: pluginData.globalPluginsDir }}. Workspace plugins also load from .xcode/plugins/.`
            : gt`Load local extensions with xcode-plugin.json or plugin.json manifests.`
        }
        control={
          <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
            <PuzzleIcon className="size-3.5" aria-hidden />
            <T>SDK v1</T>
          </div>
        }
      />

      {plugins.length === 0 ? (
        <div className="px-3 py-3 text-xs text-muted-foreground sm:px-4">
          <T>
            No plugins installed yet. Place a folder with xcode-plugin.json in the global plugins
            directory or .xcode/plugins in your repository.
          </T>
        </div>
      ) : (
        plugins.map((plugin, index) => (
          <AnimatedContent
            key={`${plugin.source}:${plugin.id}`}
            delayMs={Math.min(index * 45, 180)}
            distancePx={8}
          >
            <div className="border-t border-border/60">
            <SettingsRow
              title={plugin.name}
              description={
                plugin.description ??
                gt`Manifest: ${{ manifestPath: plugin.manifestPath }}`
              }
              control={
                <div className="flex items-center gap-2">
                  <Badge variant={plugin.source === "workspace" ? "info" : "secondary"} size="sm">
                    {plugin.source === "workspace" ? gt`Workspace` : gt`Global`}
                  </Badge>
                  <Badge variant="outline" size="sm">
                    {`v${plugin.version}`}
                  </Badge>
                  {!plugin.valid ? (
                    <Badge variant="error" size="sm">
                      {gt`Invalid`}
                    </Badge>
                  ) : null}
                  <Switch
                    checked={plugin.enabled}
                    disabled={!canEdit || !plugin.valid || togglingId === plugin.id}
                    aria-label={gt`Toggle ${{ name: plugin.name }}`}
                    onCheckedChange={(checked) => void handleToggle(plugin.id, checked)}
                  />
                </div>
              }
            />
            <div className="flex flex-wrap items-center gap-2 px-3 pb-3 text-xs text-muted-foreground sm:px-4">
              {plugin.composerActions.length > 0 ? (
                <Badge variant="outline" size="sm">
                  {gt`${{ count: plugin.composerActions.length }} composer actions`}
                </Badge>
              ) : null}
              {plugin.sidebarEntries.length > 0 ? (
                <Badge variant="outline" size="sm">
                  {gt`${{ count: plugin.sidebarEntries.length }} sidebar entries`}
                </Badge>
              ) : null}
              {plugin.commands.length > 0 ? (
                <Badge variant="outline" size="sm">
                  {gt`${{ count: plugin.commands.length }} commands`}
                </Badge>
              ) : null}
              {plugin.author ? (
                <span>{gt`by ${{ author: plugin.author }}`}</span>
              ) : null}
            </div>
            {!plugin.valid && plugin.error ? (
              <div className="mx-3 mb-3 rounded-md border border-destructive/25 bg-destructive/10 px-3 py-2 text-xs text-destructive sm:mx-4">
                {plugin.error}
              </div>
            ) : null}
            </div>
          </AnimatedContent>
        ))
      )}

      <details className="group border-t border-border/60 px-3 py-2.5 sm:px-4">
        <summary className="flex cursor-pointer list-none items-center gap-2 rounded-md text-xs font-medium text-muted-foreground outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring [&::-webkit-details-marker]:hidden">
          <ChevronRightIcon
            aria-hidden
            className="size-3.5 text-muted-foreground transition-transform group-open:rotate-90"
          />
          <T>Manifest specification (xcode-plugin.json)</T>
        </summary>
        <pre className="mt-2 overflow-x-auto rounded-md border border-border bg-muted/40 p-2.5 font-mono text-xs text-foreground">
          {MANIFEST_EXAMPLE}
        </pre>
      </details>
    </SettingsSection>
  );
}
