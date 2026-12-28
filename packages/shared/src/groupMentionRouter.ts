export interface GroupMentionTarget {
  readonly handle: string;
}

const MENTION_REGEX = /(?:^|[\s(])@([a-z0-9][a-z0-9_-]*)/gi;
const MAX_MENTION_TARGETS = 12;

/**
 * Extracts explicit `@handle` mentions from a group message and resolves which participant handles
 * should execute next, respecting peer-mention policy, explicit-mention mode, and hop budget.
 */
export function resolveGroupMentionTargets(input: {
  readonly text: string;
  readonly senderKind: "user" | "agent" | "system";
  readonly senderHandle: string;
  readonly hopDepth: number;
  readonly maxAutoTurns: number;
  readonly allowPeerMentions: boolean;
  readonly requireExplicitMention?: boolean;
  readonly participants: ReadonlyArray<GroupMentionTarget>;
}): ReadonlyArray<string> {
  if (input.participants.length === 0) return [];
  if (input.senderKind === "system") return [];

  if (input.senderKind === "agent") {
    if (!input.allowPeerMentions) return [];
    if (input.hopDepth >= input.maxAutoTurns) return [];
  }

  const validHandles = new Map(
    input.participants.map((p) => [p.handle.toLowerCase(), p.handle] as const),
  );
  const resolved: Array<string> = [];
  const seen = new Set<string>();
  const senderLower = input.senderHandle.toLowerCase();

  let match: RegExpExecArray | null;
  MENTION_REGEX.lastIndex = 0;
  while ((match = MENTION_REGEX.exec(input.text)) !== null) {
    if (resolved.length >= MAX_MENTION_TARGETS) break;
    const token = (match[1] ?? "").toLowerCase();
    if (!token) continue;
    if (token === "all" || token === "everyone") {
      // Only users can broadcast to @all so peer replies cannot trigger exponential fan-out.
      if (input.senderKind !== "user") continue;
      for (const participant of input.participants) {
        if (resolved.length >= MAX_MENTION_TARGETS) break;
        if (!seen.has(participant.handle)) {
          seen.add(participant.handle);
          resolved.push(participant.handle);
        }
      }
      continue;
    }
    const canonical = validHandles.get(token);
    if (!canonical) continue;
    if (input.senderKind === "agent" && token === senderLower) continue;
    if (!seen.has(canonical)) {
      seen.add(canonical);
      resolved.push(canonical);
    }
  }

  // In pure-agent rooms without explicit-mention mode, unmentioned user prompts go to the lead agent.
  if (resolved.length === 0 && input.senderKind === "user" && !input.requireExplicitMention) {
    const first = input.participants[0];
    if (first) resolved.push(first.handle);
  }

  return resolved;
}

/** Extracts `@handle` mentions targeting human members (excluding agent handles). */
export function extractHumanMentions(input: {
  readonly text: string;
  readonly senderHandle?: string;
  readonly members: ReadonlyArray<GroupMentionTarget>;
}): ReadonlyArray<string> {
  if (input.members.length === 0) return [];
  const validHandles = new Map(
    input.members.map((m) => [m.handle.toLowerCase(), m.handle] as const),
  );
  const resolved: Array<string> = [];
  const seen = new Set<string>();
  const senderLower = input.senderHandle?.toLowerCase() ?? "";

  let match: RegExpExecArray | null;
  MENTION_REGEX.lastIndex = 0;
  while ((match = MENTION_REGEX.exec(input.text)) !== null) {
    if (resolved.length >= MAX_MENTION_TARGETS) break;
    const token = (match[1] ?? "").toLowerCase();
    if (!token || token === senderLower) continue;
    const canonical = validHandles.get(token);
    if (!canonical || seen.has(canonical)) continue;
    seen.add(canonical);
    resolved.push(canonical);
  }

  return resolved;
}
