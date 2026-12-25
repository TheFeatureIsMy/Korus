export type BuiltInCollaborationSkillName = "handoff" | "committee" | "advisor";

export interface BuiltInCollaborationSkill {
  readonly name: BuiltInCollaborationSkillName;
  readonly slashCommand: `/${BuiltInCollaborationSkillName}`;
  readonly argumentHint: string;
  readonly description: string;
  readonly content: string;
}

const HANDOFF_SKILL_MARKDOWN = `---
name: handoff
description: Hand off the current task to another agent with full context, constraints, and acceptance criteria.
user-invocable: true
argument-hint: "[--profile <name>] [in a worktree] <task or goal>"
---

# Handoff Skill

Transfer the current task (context, decisions, failed attempts, constraints, and acceptance criteria) to a fresh top-level agent thread. The receiving agent starts with **zero prior conversation history**, so the handoff message must be completely self-contained.

## Prerequisites

1. Call \`t3_agent_profiles_list\` first to inspect saved agent profiles and their \`whenToUse\` notes.
2. Also call \`orchestrator_capabilities\` if you need to check available providers, models, or runtime modes.

## Selecting Target & Isolation

1. **Agent profile**: Honor an explicit profile name if requested (for example \`--profile <name>\` or naming a profile/model). Otherwise pick the profile whose \`whenToUse\` best fits the task, or fall back to an appropriate model from \`orchestrator_capabilities\`.
2. **Workspace isolation**:
   - If the user asks for \`worktree\` or \`in a worktree\`, launch with \`workspaceStrategy: { type: "worktree" }\` (or choose an explicit base ref if requested).
   - Otherwise launch in the current workspace (\`workspaceStrategy: { type: "root" }\` or \`existing_worktree\` when handing off edits on the active checkout).
3. **Preserve intent**: If the task is investigation-only, state "Do NOT edit files." If it is a bugfix or implementation, state clearly what should be modified and verified.

## Handoff Briefing Format

Compose \`message\` for the receiving agent with these sections:

\`\`\`markdown
## Task
[Clear imperative statement of what to accomplish.]

## Context
[Why this task exists and essential background.]

## Relevant files
- \`path/to/file.ts\` - [what it owns and why it matters]

## Current state
[What is completed, what works, and what is still broken or missing.]

## What was tried
- [Approach] - [why it failed or was ruled out]

## Decisions
- [Decision] - [rationale]

## Acceptance criteria
- [ ] [Concrete verification step or test command]

## Constraints
- [Must-not / must-preserve boundaries]
\`\`\`

## Launch

1. Call \`t3_thread_launch\` with:
   - \`title\`: \`[Handoff] <short task summary>\`
   - \`modelSelection\`, \`runtimeMode\`, and \`interactionMode\` from the chosen profile (if any)
   - \`workspaceStrategy\` matching the requested isolation
   - \`message\`: the complete handoff briefing above
2. Return the created thread's \`link\` verbatim to the user and briefly explain what was handed off.
3. Do NOT wait or poll for the handed-off thread unless the user explicitly asked you to wait.
`;

const COMMITTEE_SKILL_MARKDOWN = `---
name: committee
description: Run two contrasting agents in parallel for independent root-cause analysis and planning, then converge on consensus.
user-invocable: true
argument-hint: "<problem, bug, or planning question>"
---

# Committee Skill

Convene two agents from contrasting provider families or reasoning styles to analyze the problem independently in parallel, cross-examine disagreements, and converge on a reliable plan.

## Prerequisites

1. Call \`t3_agent_profiles_list\` to inspect saved agent profiles and \`whenToUse\` notes.
2. Call \`orchestrator_capabilities\` to verify available providers and models so you can select two distinct provider families when possible.

## Selecting Two Contrasting Members

- Member 1: Pick a high-reasoning profile suited to architecture, research, or root-cause analysis (or the first profile named by the user).
- Member 2: Pick a contrasting profile from a **different provider family** (for example Claude vs Codex/GPT or Gemini).
- If fewer than two profiles are configured, select complementary high-reasoning models from \`orchestrator_capabilities\` and mention the chosen models to the user.

## Hard Rules

- **Analysis only - no edits.** End every member prompt with:
  \`\`\`text
  This is analysis only. Do NOT edit, create, or delete any files. Do NOT write code.
  \`\`\`
- **Trust Korus completion wakeups.** Do NOT poll running \`delegate_task\` runs in a loop. End your turn if needed and Korus will wake you when child tasks finish.

## Workflow

1. Formulate a sharp, self-contained problem brief with relevant file paths, symptoms, and constraints (plus the no-edits suffix).
2. Launch both committee members in parallel using \`delegate_task\` with:
   - \`mode: "async"\`
   - \`title\`: \`[Committee] <topic>\`
   - \`role\`: \`committee\`
   - distinct \`target\` selections (honoring any profile \`systemPrompt\` / mode)
3. Once both finish, read their full outputs via \`task_status\` / \`t3_thread_read\`.
4. If the two analyses agree on root cause and plan, synthesize the consensus for the user.
5. If they materially disagree, send a concise cross-critique round via \`t3_thread_send\` (sharing Member A's argument with Member B and vice versa, keeping the no-edits rule) and wait for convergence.
6. Present to the user:
   - Final consensus recommendation
   - Key evidence and file paths verified
   - Where the two members initially diverged and how it resolved
`;

const ADVISOR_SKILL_MARKDOWN = `---
name: advisor
description: Request a read-only second opinion from another agent or profile without delegating code changes.
user-invocable: true
argument-hint: "[--profile <name>] <question, diff, or topic>"
---

# Advisor Skill

Consult a single independent agent as a read-only advisor to review your design, diff, or decision. You remain in control and decide what to act on.

## Prerequisites

1. Call \`t3_agent_profiles_list\` to inspect configured profiles and \`whenToUse\` notes.
2. Call \`orchestrator_capabilities\` if you need to discover additional providers or models.

## Choosing the Advisor

1. If the user specified \`--profile <name>\` (or named a profile), select that profile.
2. Otherwise pick the profile whose \`whenToUse\` matches the topic (architecture, review, UI polish, debugging), preferring a **different provider family** from your current model for a fresh perspective.
3. Fallback: pick an appropriate contrasting model from \`orchestrator_capabilities\`.

## Briefing Rules

Because the advisor starts with zero conversation context, provide a crisp, self-contained briefing containing:
- The specific question or decision to evaluate
- What approaches you already considered or ruled out
- Relevant file paths or symbols to read directly (avoid pasting huge code blobs)
- An explicit ask: \`Give a clear recommendation, concrete risks, and supporting reasoning.\`
- If the user forwarded another skill (e.g. \`/<skill>\` or \`$<skill>\`), tell the advisor explicitly to apply that skill to the task.
- Always end with:
  \`\`\`text
  This is analysis only. Do NOT edit, create, or delete any files. Do NOT write code.
  \`\`\`

## Launch & Synthesize

1. Start the advisor via \`delegate_task\` with \`mode: "async"\`, \`title: "[Advisor] <topic>"\`, \`role: "advisor"\`, and the selected \`target\`.
2. Let Korus's completion wakeup resume you (do not poll), then read the result with \`task_status\` / \`t3_thread_read\`.
3. Present the advisor's verdict alongside your own assessment and recommended next step.
4. If the user asks to keep the advisor for follow-up questions, reuse the same advisor thread via \`t3_thread_send\`.
`;

export const BUILT_IN_COLLABORATION_SKILLS: ReadonlyArray<BuiltInCollaborationSkill> = [
  {
    name: "handoff",
    slashCommand: "/handoff",
    argumentHint: "[--profile <name>] [in a worktree] <task>",
    description: "Hand off the current task to another agent with full context.",
    content: HANDOFF_SKILL_MARKDOWN,
  },
  {
    name: "committee",
    slashCommand: "/committee",
    argumentHint: "<problem or planning topic>",
    description: "Convene two contrasting agents in parallel for root-cause analysis and planning.",
    content: COMMITTEE_SKILL_MARKDOWN,
  },
  {
    name: "advisor",
    slashCommand: "/advisor",
    argumentHint: "[--profile <name>] <question or topic>",
    description: "Consult another agent for a read-only second opinion.",
    content: ADVISOR_SKILL_MARKDOWN,
  },
];

const BY_NAME = new Map<string, BuiltInCollaborationSkill>(
  BUILT_IN_COLLABORATION_SKILLS.map((skill) => [skill.name, skill]),
);

export function getBuiltInCollaborationSkill(
  name: string,
): BuiltInCollaborationSkill | undefined {
  return BY_NAME.get(name.trim().toLowerCase());
}

export function stripSkillFrontmatter(markdown: string): string {
  const match = markdown.match(/^---\s*\r?\n[\s\S]*?\r?\n---\s*(?:\r?\n|$)/);
  return (match ? markdown.slice(match[0].length) : markdown).trim();
}

export function parseBuiltInCollaborationCommand(
  text: string,
): { readonly skill: BuiltInCollaborationSkill; readonly args: string } | null {
  const trimmedStart = text.trimStart();
  const match = /^\/(handoff|committee|advisor)(?=$|\s)([\s\S]*)$/i.exec(trimmedStart);
  if (!match) return null;
  const skill = getBuiltInCollaborationSkill(match[1] ?? "");
  if (!skill) return null;
  return {
    skill,
    args: (match[2] ?? "").trim(),
  };
}
