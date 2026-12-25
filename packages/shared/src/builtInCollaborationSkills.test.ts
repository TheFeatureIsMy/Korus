import { describe, expect, it } from "vite-plus/test";

import {
  BUILT_IN_COLLABORATION_SKILLS,
  getBuiltInCollaborationSkill,
  parseBuiltInCollaborationCommand,
  stripSkillFrontmatter,
} from "./builtInCollaborationSkills.ts";

describe("builtInCollaborationSkills", () => {
  it("provides valid SKILL.md definitions citing real Korus MCP orchestration tools", () => {
    expect(BUILT_IN_COLLABORATION_SKILLS.map((s) => s.name)).toEqual([
      "handoff",
      "committee",
      "advisor",
    ]);

    for (const skill of BUILT_IN_COLLABORATION_SKILLS) {
      expect(skill.content).toMatch(new RegExp(`^---\\s*\\nname:\\s*${skill.name}\\b`));
      expect(skill.content).toContain("t3_agent_profiles_list");
      expect(stripSkillFrontmatter(skill.content).startsWith("# ")).toBe(true);
      expect(getBuiltInCollaborationSkill(skill.name)?.name).toBe(skill.name);
    }

    expect(getBuiltInCollaborationSkill("handoff")?.content).toContain("t3_thread_launch");
    expect(getBuiltInCollaborationSkill("committee")?.content).toContain("delegate_task");
    expect(getBuiltInCollaborationSkill("advisor")?.content).toContain("delegate_task");
  });

  it("parses leading collaboration slash commands and ignores non-matches", () => {
    expect(parseBuiltInCollaborationCommand("/handoff")).toEqual({
      skill: getBuiltInCollaborationSkill("handoff"),
      args: "",
    });
    expect(
      parseBuiltInCollaborationCommand("  /Committee  diagnose flaky reconnect loop  "),
    ).toEqual({
      skill: getBuiltInCollaborationSkill("committee"),
      args: "diagnose flaky reconnect loop",
    });
    expect(parseBuiltInCollaborationCommand("/advisor\ncheck diff safety")).toEqual({
      skill: getBuiltInCollaborationSkill("advisor"),
      args: "check diff safety",
    });

    expect(parseBuiltInCollaborationCommand("/handoff-extra do work")).toBeNull();
    expect(parseBuiltInCollaborationCommand("please run /committee later")).toBeNull();
    expect(parseBuiltInCollaborationCommand("/unknown command")).toBeNull();
  });
});
