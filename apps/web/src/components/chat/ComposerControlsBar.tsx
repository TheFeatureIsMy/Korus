import type { ChatComposerProps } from "./ChatComposer";
import type { PromptUltrathink } from "./TraitsPicker";
import type { ProviderInstanceEntry } from "../../providerInstances";
import { type AppModelOption } from "../../modelSelection";
import { useGT, useMessages } from "gt-react";
import { CircleAlertIcon } from "lucide-react";
import { useAtomValue } from "@effect/atom-react";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { useComposerDraftStore } from "../../composerDraftStore";
import { CompactComposerControlsMenu } from "./CompactComposerControlsMenu";
import { ComposerControl } from "./ComposerControl";
import { toastManager } from "../ui/toast";
import {
  ComposerFooterModeControls,
  ComposerModelPicker,
  type RuntimeModeOption,
} from "./ComposerFooterControls";
import {
  type EnvironmentId,
  type ModelSelection,
  type ProviderDriverKind,
  type ProviderInstanceId,
  type RuntimeMode,
  type ServerProvider,
} from "@t3tools/contracts";
import type { EffortDisplay } from "@t3tools/contracts/settings";
import { cn } from "~/lib/utils";
import { resolveComposerTraitsInput } from "./composerProviderState";
import { useApplyThreadModelPick } from "./useApplyThreadModelPick";
import { useStableCallback } from "../../hooks/useStableCallback";
import {
  ComposerEffortColumn,
  ComposerPickerFooter,
  describeComposerEffort,
} from "./ComposerModelEffort";
import type { useComposerProviderModel } from "./useComposerProviderModel";
import { resolveComposerControlsOwnership } from "./composerControlsOwnership";

/**
 * The composer footer controls: the model picker (which also holds effort, speed and
 * permissions), mode controls and the overflow menu. Rendered in the expanded footer
 * or the resting controls host.
 */
// Model and effort share one trigger; it stays filled while its popup is open.
const MODEL_TRIGGER_STATES = "data-popup-open:bg-accent data-popup-open:text-foreground";

export function ComposerControlsBar(props: {
  environmentId: EnvironmentId;
  workspaceCwd: string | null;
  routeKind: ChatComposerProps["routeKind"];
  routeThreadRef: ChatComposerProps["routeThreadRef"];
  draftId: ChatComposerProps["draftId"];
  selectedProvider: ProviderDriverKind;
  selectedInstanceId: ProviderInstanceId;
  selectedModel: string;
  selectedProviderModels: ServerProvider["models"];
  composerModelOptions: ReturnType<typeof useComposerProviderModel>["composerModelOptions"];
  reportedModelSelection: ChatComposerProps["reportedModelSelection"];
  promptUltrathink: PromptUltrathink;
  onPromptEdit: (edit: (prompt: string) => string) => void;
  effortDisplay: EffortDisplay;
  /** The strip under a new thread names the permissions, so the row does not repeat them. */
  permissionsShownInStrip: boolean;
  compatibleRuntimeMode: RuntimeMode;
  defaultRuntimeMode: RuntimeMode | undefined;
  compatibleRuntimeModeOptions: ReadonlyArray<RuntimeModeOption>;
  handleRuntimeModeChange: (mode: RuntimeMode) => void;
  composerControlsCollapsed: boolean;
  composerControlsHidden: boolean;
  restingHiddenBlockCount: number;
  iconOnlyBlockCount: number;
  showProviderUnavailable: boolean;
  providerSetupInstanceId: ProviderInstanceId | undefined;
  onOpenProviderSetup: ChatComposerProps["onOpenProviderSetup"];
  providerCatalogPending: boolean;
  isSendBusy: boolean;
  quotaFrozen?: boolean;
  multipleModelsEnabled: boolean;
  multipleModelSelections: ChatComposerProps["multipleModelSelections"];
  onMultipleModelSelectionsChange: ChatComposerProps["onMultipleModelSelectionsChange"];
  selectedModelSelection: ModelSelection;
  onProviderModelSelect: ChatComposerProps["onProviderModelSelect"];
  activeThreadModelSelection: ChatComposerProps["activeThreadModelSelection"];
  selectedModelForPickerWithCustomFallback: string;
  lockedProvider: ChatComposerProps["lockedProvider"];
  lockedContinuationGroupKey: string | null;
  providerInstanceEntries: ReadonlyArray<ProviderInstanceEntry>;
  keybindings: ChatComposerProps["keybindings"];
  modelOptionsByInstance: ReadonlyMap<ProviderInstanceId, ReadonlyArray<AppModelOption>>;
  terminalOpen: boolean;
  modelPickerOpen: boolean;
  onModelPickerOpenChange: (open: boolean) => void;
  modelPickerIconClassName: string | undefined;
  getModelDisabledReason: ChatComposerProps["getModelDisabledReason"];
}) {
  const {
    environmentId,
    routeKind,
    routeThreadRef,
    draftId,
    selectedProvider,
    selectedInstanceId,
    selectedModel,
    selectedProviderModels,
    composerModelOptions,
    reportedModelSelection,
    promptUltrathink,
    onPromptEdit,
    compatibleRuntimeMode,
    defaultRuntimeMode,
    compatibleRuntimeModeOptions,
    handleRuntimeModeChange,
    composerControlsCollapsed,
    composerControlsHidden,
    showProviderUnavailable,
    providerSetupInstanceId,
    onOpenProviderSetup,
    providerCatalogPending,
    isSendBusy,
    quotaFrozen = false,
    multipleModelsEnabled,
    multipleModelSelections,
    onMultipleModelSelectionsChange,
    selectedModelSelection,
    onProviderModelSelect,
    activeThreadModelSelection,
    selectedModelForPickerWithCustomFallback,
    lockedProvider,
    lockedContinuationGroupKey,
    providerInstanceEntries,
    keybindings,
    modelOptionsByInstance,
    terminalOpen,
    modelPickerOpen,
    onModelPickerOpenChange,
    modelPickerIconClassName,
    getModelDisabledReason,
  } = props;
  const gt = useGT();
  const m = useMessages();
  const agentProfiles =
    useAtomValue(serverEnvironment.settingsValueAtom(environmentId))?.agentProfiles ?? [];
  const pluginsQuery = useEnvironmentQuery(
    serverEnvironment.plugins({
      environmentId,
      input: props.workspaceCwd ? { workspaceCwd: props.workspaceCwd } : {},
    }),
  );
  const pluginComposerActions = (pluginsQuery.data?.plugins ?? [])
    .filter((plugin) => plugin.enabled && plugin.valid)
    .flatMap((plugin) =>
      plugin.composerActions.map((action) => ({
        key: `${plugin.id}:${action.id}`,
        action,
      })),
    );
  const applyAgentProfile = (profile: (typeof agentProfiles)[number]) => {
    const appliedParts: string[] = [];
    onProviderModelSelect(profile.modelSelection.instanceId, profile.modelSelection.model);
    appliedParts.push(gt`Model: ${{ model: profile.modelSelection.model }}`);
    if (profile.runtimeMode && !quotaFrozen) {
      handleRuntimeModeChange(profile.runtimeMode);
      const modeLabel =
        compatibleRuntimeModeOptions.find((option) => option.mode === profile.runtimeMode)?.label ??
        profile.runtimeMode;
      appliedParts.push(gt`Permissions: ${{ mode: modeLabel }}`);
    }
    if (profile.interactionMode) {
      const target = routeKind === "draft" && draftId ? draftId : routeThreadRef;
      if (target) {
        useComposerDraftStore.getState().setInteractionMode(target, profile.interactionMode);
      }
    }
    if (profile.systemPrompt) {
      onPromptEdit((prompt) => (prompt.trim().length > 0 ? prompt : `${profile.systemPrompt}\n\n`));
    }
    toastManager.add({
      type: "info",
      title: profile.name,
      description: appliedParts.join(", "),
    });
  };
  const accessMatchesDefault = compatibleRuntimeMode === defaultRuntimeMode;
  const { showModeBlock, pickerOwnsModeShortcut } = resolveComposerControlsOwnership({
    matchesDefault: accessMatchesDefault || props.permissionsShownInStrip,
    collapsed: false,
    measuredHiddenBlockCount: 0,
  });
  const controlSize = composerControlsCollapsed ? "xs" : "sm";
  const applyThreadModelPick = useApplyThreadModelPick();
  const applyRouteThreadModelPick = useStableCallback(() => applyThreadModelPick(routeThreadRef));
  const traitsInput = resolveComposerTraitsInput({
    provider: selectedProvider,
    instanceId: selectedInstanceId,
    ...(routeKind === "server"
      ? { threadRef: routeThreadRef, onDraftModelOptionsChange: applyRouteThreadModelPick }
      : {}),
    ...(routeKind === "draft" && draftId ? { draftId } : {}),
    model: selectedModel,
    models: selectedProviderModels,
    modelOptions: composerModelOptions?.[selectedInstanceId],
    reportedModelSelection,
    promptUltrathink,
    onPromptEdit,
  });
  const effort = describeComposerEffort(traitsInput, props.effortDisplay, controlSize, m);
  const onRuntimeModeChange = (mode: RuntimeMode) => {
    if (!quotaFrozen) handleRuntimeModeChange(mode);
  };
  // Its own element, so typing (which rebuilds the controls around it) leaves it cached.
  const composerModelPicker = (
    <ComposerModelPicker
      environmentId={environmentId}
      workspaceCwd={props.workspaceCwd}
      compact={false}
      isComposerOwned
      // The trigger grows away from this edge when its model or effort label changes.
      popupAlign={composerControlsCollapsed ? "start" : "end"}
      disabled={providerCatalogPending || isSendBusy}
      multipleModelsEnabled={multipleModelsEnabled}
      multipleModelSelections={multipleModelSelections}
      onMultipleModelSelectionsChange={onMultipleModelSelectionsChange}
      selectedModelSelection={selectedModelSelection}
      onProviderModelSelect={onProviderModelSelect}
      activeInstanceId={
        providerCatalogPending
          ? (activeThreadModelSelection?.instanceId ?? selectedInstanceId)
          : selectedInstanceId
      }
      model={
        providerCatalogPending
          ? (activeThreadModelSelection?.model ?? selectedModelForPickerWithCustomFallback)
          : selectedModelForPickerWithCustomFallback
      }
      lockedProvider={lockedProvider}
      lockedContinuationGroupKey={lockedContinuationGroupKey}
      instanceEntries={providerInstanceEntries}
      keybindings={keybindings}
      modelOptionsByInstance={modelOptionsByInstance}
      size={controlSize}
      triggerClassName={cn(
        "group/model-trigger",
        MODEL_TRIGGER_STATES,
        composerControlsCollapsed ? "min-w-13 shrink text-xs!" : "min-w-13",
      )}
      triggerSuffix={effort.suffix}
      triggerDetail={effort.detail}
      triggerShortcuts={
        pickerOwnsModeShortcut ? "composer.effort composer.mode" : "composer.effort"
      }
      effortColumn={<ComposerEffortColumn traits={traitsInput} />}
      footer={
        <ComposerPickerFooter
          traits={traitsInput}
          runtimeMode={compatibleRuntimeMode}
          runtimeModeOptions={compatibleRuntimeModeOptions}
          onRuntimeModeChange={onRuntimeModeChange}
          permissionsDisabled={quotaFrozen}
        />
      }
      terminalOpen={terminalOpen}
      open={modelPickerOpen}
      instanceIndicatorBackground={
        composerControlsCollapsed
          ? "color-mix(in srgb, var(--chat-composer-glass-surface) var(--glass-opacity), transparent)"
          : "var(--contrast-input)"
      }
      {...(modelPickerIconClassName
        ? { activeProviderIconClassName: modelPickerIconClassName }
        : {})}
      onOpenChange={onModelPickerOpenChange}
      getModelDisabledReason={getModelDisabledReason}
      onOpenProviderSetup={onOpenProviderSetup}
    />
  );
  return showProviderUnavailable ? (
    <ComposerControl
      type="button"
      disabled={!providerSetupInstanceId}
      onClick={() => {
        if (providerSetupInstanceId) {
          onOpenProviderSetup(providerSetupInstanceId);
        }
      }}
      data-chat-provider-unavailable="true"
      className="shrink-0"
    >
      <CircleAlertIcon className="size-4" />
      {providerSetupInstanceId ? gt`Open provider settings` : gt`No provider available`}
    </ComposerControl>
  ) : (
    <>
      {composerModelPicker}
      {showModeBlock ? (
        <div data-resting-block="mode" className="flex w-max min-w-max shrink-0 items-center">
          <ComposerFooterModeControls
            runtimeMode={compatibleRuntimeMode}
            runtimeModeOptions={compatibleRuntimeModeOptions}
            size={controlSize}
            hidden={composerControlsHidden}
            disabled={quotaFrozen}
            accessDisplay="label"
            emphasized={!accessMatchesDefault}
            onRuntimeModeChange={onRuntimeModeChange}
          />
        </div>
      ) : null}
      <div data-resting-controls-overflow className="min-w-0 shrink-0">
        <CompactComposerControlsMenu
          runtimeMode={compatibleRuntimeMode}
          runtimeModeOptions={compatibleRuntimeModeOptions}
          size={controlSize}
          hidden={composerControlsHidden}
          showPermissions={false}
          permissionsDisabled={quotaFrozen}
          agentProfiles={agentProfiles}
          onApplyAgentProfile={(profileId) => {
            const profile = agentProfiles.find((candidate) => candidate.id === profileId);
            if (profile) applyAgentProfile(profile);
          }}
          pluginActions={pluginComposerActions.map((entry) => ({
            key: entry.key,
            label: entry.action.label,
          }))}
          onSelectPluginAction={(key) => {
            const entry = pluginComposerActions.find((candidate) => candidate.key === key);
            if (!entry) return;
            const textToInsert = entry.action.promptTemplate ?? entry.action.command;
            if (!textToInsert) return;
            onPromptEdit((prompt) =>
              prompt.trim().length > 0 ? `${prompt.trimEnd()}\n\n${textToInsert}` : textToInsert,
            );
          }}
          environmentId={environmentId}
          actionsDisabled={isSendBusy || quotaFrozen}
          onRuntimeModeChange={onRuntimeModeChange}
        />
      </div>
    </>
  );
}
