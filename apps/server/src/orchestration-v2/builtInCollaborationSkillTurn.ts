import type * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import {
  parseBuiltInCollaborationCommand,
  stripSkillFrontmatter,
} from "@t3tools/shared/builtInCollaborationSkills";

export interface ApplyBuiltInCollaborationSkillOptions {
  readonly providerAlreadyHasSkill: (skillName: string) => boolean;
  readonly centralSkillContent?: string | undefined;
}

export function applyBuiltInCollaborationSkillToTurn(
  input: ProviderAdapter.ProviderAdapterV2TurnInput,
  options: ApplyBuiltInCollaborationSkillOptions,
): ProviderAdapter.ProviderAdapterV2TurnInput {
  if (input.message.createdBy !== "user") {
    return input;
  }
  const inlineLen = input.inlineContextLength ?? 0;
  const existingInline = input.message.text.slice(0, inlineLen);
  const userText = input.message.text.slice(inlineLen);
  const parsed = parseBuiltInCollaborationCommand(userText);
  if (!parsed) {
    return input;
  }
  if (options.providerAlreadyHasSkill(parsed.skill.name)) {
    return input;
  }
  const markdown = options.centralSkillContent ?? parsed.skill.content;
  const body = stripSkillFrontmatter(markdown);
  const prefix = `${existingInline}[Korus Collaboration Skill: /${parsed.skill.name}]\n${body}\n\nUser request:\n`;
  return {
    ...input,
    message: {
      ...input.message,
      text: `${prefix}${userText}`,
    },
    inlineContextLength: prefix.length,
  };
}
