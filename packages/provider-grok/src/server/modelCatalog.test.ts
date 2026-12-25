import { describe, expect, it } from "@effect/vitest";

import { grokModelsFromSession } from "./modelCatalog.ts";

const configOptions = [
  {
    id: "model",
    name: "Model",
    category: "model",
    type: "select",
    currentValue: "grok-4.7",
    options: [
      { value: "grok-4.7", name: "Grok 4.7" },
      { value: "grok-4.5", name: "Grok 4.5" },
    ],
  },
  {
    id: "reasoning_effort",
    name: "Reasoning Effort",
    category: "thought_level",
    type: "select",
    currentValue: "high",
    options: [
      { value: "high", name: "High" },
      { value: "medium", name: "Medium" },
      { value: "low", name: "Low" },
    ],
  },
] as const;

describe("grokModelsFromSession", () => {
  it("uses the live ACP catalog and each model's reasoning levels", () => {
    const models = grokModelsFromSession({
      configOptions,
      models: {
        currentModelId: "grok-4.7",
        availableModels: [
          {
            modelId: "grok-4.7",
            name: "Grok 4.7",
            _meta: {
              reasoningEffort: "high",
              reasoningEfforts: [
                { value: "xhigh", label: "Extra High" },
                { value: "high", label: "High", default: true },
                { value: "medium", label: "Medium" },
                { value: "low", label: "Low" },
              ],
            },
          },
          {
            modelId: "grok-4.5",
            name: "Grok 4.5",
            _meta: {
              reasoningEffort: "medium",
              reasoningEfforts: [
                { value: "high", label: "High" },
                { value: "medium", label: "Medium", default: true },
                { value: "low", label: "Low" },
              ],
            },
          },
        ],
      },
    });

    expect(models.map((model) => model.slug)).toEqual(["grok-4.7", "grok-4.5"]);
    expect(models[0]).toMatchObject({ isDefault: true, aliases: ["default"] });
    expect(models[0]?.capabilities?.optionDescriptors?.[0]).toMatchObject({
      id: "reasoning_effort",
      role: "reasoning",
      currentValue: "high",
    });
    const grok47Descriptor = models[0]?.capabilities?.optionDescriptors?.[0];
    const grok45Descriptor = models[1]?.capabilities?.optionDescriptors?.[0];
    if (grok47Descriptor?.type !== "select" || grok45Descriptor?.type !== "select") {
      throw new Error("Expected reasoning select descriptors");
    }
    expect(grok47Descriptor.options.map((option) => option.id)).toEqual([
      "xhigh",
      "high",
      "medium",
      "low",
    ]);
    expect(models[1]?.capabilities?.optionDescriptors?.[0]).toMatchObject({
      currentValue: "medium",
    });
    expect(grok45Descriptor.options.map((option) => option.id)).not.toContain("xhigh");
  });
});
