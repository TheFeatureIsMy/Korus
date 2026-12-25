import type { AgentProfile, ModelSelection } from "@t3tools/contracts";

export type AgentProfilePresetId = "architect" | "ui-polish" | "fast-implement" | "reviewer";

interface PresetDefinition {
  readonly presetId: AgentProfilePresetId;
  readonly name: string;
  readonly runtimeMode: NonNullable<AgentProfile["runtimeMode"]>;
  readonly interactionMode: NonNullable<AgentProfile["interactionMode"]>;
  readonly systemPrompt: string;
  readonly whenToUse: string;
}

export const AGENT_PROFILE_PRESETS: ReadonlyArray<PresetDefinition> = [
  {
    presetId: "architect",
    name: "Architect",
    runtimeMode: "approval-required",
    interactionMode: "plan",
    systemPrompt:
      "Act as a software architect. Investigate the codebase, compare options, and produce a step-by-step plan with risks. Do not edit files.",
    whenToUse: "Use for design decisions, large refactors, and breaking down vague requirements.",
  },
  {
    presetId: "ui-polish",
    name: "UI polish",
    runtimeMode: "full-access",
    interactionMode: "default",
    systemPrompt:
      "Act as a meticulous UI engineer. Refine spacing, hierarchy, states, accessibility and responsiveness without changing behavior.",
    whenToUse: "Use for visual refinement, layout fixes and accessibility passes on existing UI.",
  },
  {
    presetId: "fast-implement",
    name: "Fast implementation",
    runtimeMode: "full-access",
    interactionMode: "default",
    systemPrompt:
      "Implement the requested change directly with the smallest correct diff. Run the relevant tests before finishing.",
    whenToUse: "Use for well-specified, low-risk changes where speed matters more than exploration.",
  },
  {
    presetId: "reviewer",
    name: "Code reviewer",
    runtimeMode: "approval-required",
    interactionMode: "default",
    systemPrompt:
      "Review the change strictly. Report correctness bugs, regressions, missing tests and security issues ordered by severity. Do not rewrite code unless asked.",
    whenToUse: "Use before merging, or to get an independent second opinion on a diff.",
  },
];

export function buildAgentProfileFromPreset(input: {
  readonly preset: PresetDefinition;
  readonly modelSelection: ModelSelection;
  readonly existingIds: ReadonlySet<string>;
}): AgentProfile {
  let id: string = input.preset.presetId;
  for (let n = 2; input.existingIds.has(id); n += 1) id = `${input.preset.presetId}-${n}`;
  return {
    id,
    name: input.preset.name,
    modelSelection: input.modelSelection,
    runtimeMode: input.preset.runtimeMode,
    interactionMode: input.preset.interactionMode,
    systemPrompt: input.preset.systemPrompt,
    whenToUse: input.preset.whenToUse,
  };
}
