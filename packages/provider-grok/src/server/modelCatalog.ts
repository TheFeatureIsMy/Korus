import { type ServerProviderModel } from "@t3tools/contracts";
import { findModelConfigOption } from "@t3tools/provider-acp/server/runtimeModel";
import {
  acpProviderOptionDescriptors,
  flattenSelectChoices,
} from "@t3tools/provider-acp/server/sessionConfig";
import { createModelCapabilities } from "@t3tools/shared/model";
import type * as EffectAcpSchema from "effect-acp/compat";

interface GrokSessionSetup {
  readonly configOptions?: ReadonlyArray<EffectAcpSchema.SessionConfigOption> | null | undefined;
  readonly models?: EffectAcpSchema.SessionModelState | null | undefined;
}

export function grokReasoningCapabilities(
  options: ReadonlyArray<{
    readonly value: string;
    readonly name: string;
    readonly description?: string;
  }>,
  currentValue: string,
) {
  return createModelCapabilities({
    optionDescriptors: acpProviderOptionDescriptors({
      configOptions: [
        {
          id: "reasoning_effort",
          name: "Reasoning Effort",
          category: "thought_level",
          type: "select",
          currentValue,
          options: options.map((option) => ({ ...option })),
        },
      ],
      modeState: undefined,
    }),
  });
}

function reasoningConfigForModel(
  configOptions: ReadonlyArray<EffectAcpSchema.SessionConfigOption>,
  model: EffectAcpSchema.ModelInfo | undefined,
) {
  const meta = model?._meta;
  if (!meta || !Array.isArray(meta.reasoningEfforts)) return configOptions;
  const options = meta.reasoningEfforts.flatMap((level) => {
    if (!level || typeof level !== "object") return [];
    const candidate = level as Record<string, unknown>;
    if (typeof candidate.value !== "string") return [];
    return [
      {
        value: candidate.value,
        name:
          typeof candidate.label === "string" && candidate.label.trim()
            ? candidate.label
            : candidate.value,
        ...(typeof candidate.description === "string"
          ? { description: candidate.description }
          : {}),
      },
    ];
  });
  if (options.length === 0) return configOptions;
  const currentValue =
    typeof meta.reasoningEffort === "string"
      ? meta.reasoningEffort
      : meta.reasoningEfforts.find(
          (level) =>
            level &&
            typeof level === "object" &&
            (level as Record<string, unknown>).default === true &&
            typeof (level as Record<string, unknown>).value === "string",
        )?.value;
  return configOptions.map((option) =>
    option.type === "select" &&
    (option.id === "reasoning_effort" || option.category === "thought_level")
      ? {
          ...option,
          ...(typeof currentValue === "string" ? { currentValue } : {}),
          options,
        }
      : option,
  );
}

export function grokModelsFromSession(setup: GrokSessionSetup): ReadonlyArray<ServerProviderModel> {
  const configOptions = setup.configOptions ?? [];
  const modelOption = findModelConfigOption(configOptions);
  const entries = modelOption
    ? flattenSelectChoices(modelOption.options).map((model) => ({
        value: model.value,
        name: model.name,
      }))
    : (setup.models?.availableModels ?? []).map((model) => ({
        value: model.modelId,
        name: model.name,
      }));
  const currentModelId =
    modelOption?.type === "select" ? modelOption.currentValue : setup.models?.currentModelId;
  const seen = new Set<string>();
  return entries.flatMap((entry) => {
    if (!entry.value.trim() || seen.has(entry.value)) return [];
    seen.add(entry.value);
    const nativeModel = setup.models?.availableModels.find(
      (model) => model.modelId === entry.value,
    );
    return [
      {
        slug: entry.value,
        name: entry.name.trim() || entry.value,
        isCustom: false,
        ...(entry.value === currentModelId ? { isDefault: true, aliases: ["default"] } : {}),
        capabilities: createModelCapabilities({
          optionDescriptors: acpProviderOptionDescriptors({
            configOptions: reasoningConfigForModel(configOptions, nativeModel),
            modeState: undefined,
          }),
        }),
      },
    ];
  });
}
