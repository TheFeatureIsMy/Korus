import type { EnvironmentId, RuntimeMode } from "@t3tools/contracts";
import { useGT } from "gt-react";
import { memo, useRef } from "react";
import { BrainIcon, EllipsisIcon, PuzzleIcon, UserCogIcon } from "lucide-react";
import {
  Menu,
  MenuItem,
  MenuPopup,
  MenuSeparator,
  MenuSub,
  MenuSubPopup,
  MenuSubTrigger,
  MenuTrigger,
} from "../ui/menu";
import { ComposerControl, ComposerControlIcon } from "./ComposerControl";
import { ComposerMemoryPopover } from "./ComposerMemoryPopover";
import {
  composerFloatingLayerProps as composerLayerProps,
  focusRequestedPermission,
  useComposerMenuProps,
} from "./composerEventScope";
import { useComposerMenuState } from "./useComposerMenuState";
import { ComposerPermissionsSection, type RuntimeModeOption } from "./ComposerFooterControls";

export const CompactComposerControlsMenu = memo(function CompactComposerControlsMenu(props: {
  runtimeMode: RuntimeMode;
  runtimeModeOptions: ReadonlyArray<RuntimeModeOption>;
  showPermissions: boolean;
  size?: "sm" | "xs";
  /** Close the portaled popup when its trigger hides. */
  hidden?: boolean;
  permissionsDisabled?: boolean | undefined;
  agentProfiles?: ReadonlyArray<{ readonly id: string; readonly name: string }> | undefined;
  onApplyAgentProfile?: ((profileId: string) => void) | undefined;
  pluginActions?: ReadonlyArray<{ readonly key: string; readonly label: string }> | undefined;
  onSelectPluginAction?: ((key: string) => void) | undefined;
  environmentId?: EnvironmentId | undefined;
  actionsDisabled?: boolean | undefined;
  onRuntimeModeChange: (mode: RuntimeMode) => void;
}) {
  const gt = useGT();
  const composerMenuProps = useComposerMenuProps();
  const size = props.size ?? "sm";
  const [open, setOpen] = useComposerMenuState(props.hidden);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const memoryAnchorRef = useRef<HTMLDivElement>(null);
  const agentProfiles = props.agentProfiles ?? [];
  const pluginActions = props.pluginActions ?? [];
  const hasExtraItems =
    agentProfiles.length > 0 || pluginActions.length > 0 || props.environmentId !== undefined;

  return (
    <div className="relative inline-flex shrink-0 items-center">
      <Menu
        open={open}
        onOpenChange={setOpen}
        onOpenChangeComplete={(isOpen) => focusRequestedPermission(isOpen, triggerRef.current)}
      >
        <MenuTrigger
          render={
            <ComposerControl
              ref={triggerRef}
              size={size}
              className="shrink-0"
              aria-label={gt`More composer controls`}
              data-composer-shortcut={props.showPermissions ? "composer.mode" : undefined}
            />
          }
        >
          <ComposerControlIcon icon={EllipsisIcon} size={size} />
        </MenuTrigger>
        <MenuPopup align="start" {...composerMenuProps}>
          {props.showPermissions ? (
            <ComposerPermissionsSection
              runtimeMode={props.runtimeMode}
              runtimeModeOptions={props.runtimeModeOptions}
              disabled={props.permissionsDisabled}
              onRuntimeModeChange={props.onRuntimeModeChange}
            />
          ) : null}
          {props.showPermissions && hasExtraItems ? <MenuSeparator /> : null}
          {agentProfiles.length > 0 && props.onApplyAgentProfile ? (
            <MenuSub>
              <MenuSubTrigger disabled={props.actionsDisabled}>
                <UserCogIcon aria-hidden="true" />
                <span className="min-w-0 truncate">{gt`Agent profiles`}</span>
              </MenuSubTrigger>
              <MenuSubPopup {...composerLayerProps}>
                {agentProfiles.map((profile) => (
                  <MenuItem
                    key={profile.id}
                    onClick={() => props.onApplyAgentProfile?.(profile.id)}
                  >
                    {profile.name}
                  </MenuItem>
                ))}
              </MenuSubPopup>
            </MenuSub>
          ) : null}
          {pluginActions.length > 0 && props.onSelectPluginAction ? (
            <MenuSub>
              <MenuSubTrigger disabled={props.actionsDisabled}>
                <PuzzleIcon aria-hidden="true" />
                <span className="min-w-0 truncate">{gt`Plugin actions`}</span>
              </MenuSubTrigger>
              <MenuSubPopup {...composerLayerProps}>
                {pluginActions.map((entry) => (
                  <MenuItem key={entry.key} onClick={() => props.onSelectPluginAction?.(entry.key)}>
                    {entry.label}
                  </MenuItem>
                ))}
              </MenuSubPopup>
            </MenuSub>
          ) : null}
          {props.environmentId !== undefined ? (
            <MenuItem
              disabled={props.actionsDisabled}
              closeOnClick={false}
              onClick={() => {
                setOpen(false);
                queueMicrotask(() => {
                  memoryAnchorRef.current?.querySelector("button")?.click();
                });
              }}
            >
              <BrainIcon aria-hidden="true" />
              <span>{gt`Workspace memory`}</span>
            </MenuItem>
          ) : null}
        </MenuPopup>
      </Menu>
      {props.environmentId !== undefined ? (
        <div
          ref={memoryAnchorRef}
          aria-hidden="true"
          className="invisible pointer-events-none absolute inset-0 flex items-center"
        >
          <ComposerMemoryPopover
            environmentId={props.environmentId}
            size={size}
            disabled={props.actionsDisabled}
          />
        </div>
      ) : null}
    </div>
  );
});
