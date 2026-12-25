import type { EnvironmentId } from "@t3tools/contracts";
import { useAtomValue } from "@effect/atom-react";
import { T, useGT, useMessages } from "gt-react";
import { PlusIcon, Trash2Icon } from "lucide-react";

import { formatEnvironmentQueryError } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { Button } from "../ui/button";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "../ui/menu";
import { toastManager } from "../ui/toast";
import { AGENT_PROFILE_PRESETS, buildAgentProfileFromPreset } from "./agentProfiles.logic";
import { SettingsRow, SettingsSection } from "./settingsLayout";

export function AgentProfilesSection({
  environmentId,
  canEdit,
}: {
  readonly environmentId: EnvironmentId;
  readonly canEdit: boolean;
}) {
  const gt = useGT();
  const m = useMessages();
  const settings = useAtomValue(serverEnvironment.settingsValueAtom(environmentId));
  const save = useAtomCommand(serverEnvironment.updateSettings, { reportFailure: false });
  const profiles = settings?.agentProfiles ?? [];
  const defaultSelection = settings?.defaultModelSelection ?? settings?.textGenerationModelSelection;

  const write = async (next: typeof profiles) => {
    const result = await save({ environmentId, input: { patch: { agentProfiles: next } } });
    if (result._tag === "Failure") {
      toastManager.add({
        type: "error",
        title: gt`Couldn't save agent profiles`,
        description: formatEnvironmentQueryError(result.cause, m),
      });
    }
  };

  return (
    <SettingsSection
      id="agent-profiles"
      title={gt`Agent profiles`}
      description={gt`Named presets of model, permissions and instructions. Pick one in the composer; agents can read them to choose who to delegate to.`}
      headerAction={
        <Menu>
          <MenuTrigger
            render={
              <Button size="sm" variant="outline" disabled={!canEdit || !defaultSelection} />
            }
          >
            <PlusIcon aria-hidden />
            <T>Add profile</T>
          </MenuTrigger>
          <MenuPopup align="end">
            {AGENT_PROFILE_PRESETS.map((preset) => (
              <MenuItem
                key={preset.presetId}
                onClick={() => {
                  if (!defaultSelection) return;
                  void write([
                    ...profiles,
                    buildAgentProfileFromPreset({
                      preset,
                      modelSelection: defaultSelection,
                      existingIds: new Set(profiles.map((profile) => profile.id)),
                    }),
                  ]);
                }}
              >
                {preset.name}
              </MenuItem>
            ))}
          </MenuPopup>
        </Menu>
      }
    >
      {profiles.length === 0 ? (
        <SettingsRow
          title={<T>No agent profiles</T>}
          description={<T>Add a starter profile, then adjust its model in settings.json.</T>}
        />
      ) : (
        profiles.map((profile) => (
          <SettingsRow
            key={profile.id}
            title={profile.name}
            description={
              <>
                <span className="font-mono">
                  {profile.modelSelection.instanceId} / {profile.modelSelection.model}
                </span>
                {profile.whenToUse ? <span className="block">{profile.whenToUse}</span> : null}
              </>
            }
            control={
              <Button
                size="icon-xs"
                variant="ghost-destructive"
                disabled={!canEdit}
                aria-label={gt`Delete profile ${{ name: profile.name }}`}
                onClick={() => void write(profiles.filter((entry) => entry.id !== profile.id))}
              >
                <Trash2Icon aria-hidden />
              </Button>
            }
          />
        ))
      )}
    </SettingsSection>
  );
}
