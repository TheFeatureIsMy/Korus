import { describe, expect, it } from "vite-plus/test";
import { extractHumanMentions, resolveGroupMentionTargets } from "./groupMentionRouter.ts";

const PARTICIPANTS = [{ handle: "claude" }, { handle: "codex" }, { handle: "qoder" }] as const;

describe("groupMentionRouter", () => {
  it("routes user messages with explicit @mentions, @all, or default lead fallback", () => {
    expect(
      resolveGroupMentionTargets({
        text: "Please check this @codex and @Qoder",
        senderKind: "user",
        senderHandle: "user",
        hopDepth: 0,
        maxAutoTurns: 3,
        allowPeerMentions: true,
        participants: PARTICIPANTS,
      }),
    ).toEqual(["codex", "qoder"]);

    expect(
      resolveGroupMentionTargets({
        text: "Hey @all review architecture",
        senderKind: "user",
        senderHandle: "user",
        hopDepth: 0,
        maxAutoTurns: 3,
        allowPeerMentions: true,
        participants: PARTICIPANTS,
      }),
    ).toEqual(["claude", "codex", "qoder"]);

    expect(
      resolveGroupMentionTargets({
        text: "No explicit mention defaults to lead agent",
        senderKind: "user",
        senderHandle: "user",
        hopDepth: 0,
        maxAutoTurns: 3,
        allowPeerMentions: true,
        participants: PARTICIPANTS,
      }),
    ).toEqual(["claude"]);

    expect(
      resolveGroupMentionTargets({
        text: "Hey @alice did you push the staging config yet?",
        senderKind: "user",
        senderHandle: "bob",
        hopDepth: 0,
        maxAutoTurns: 3,
        allowPeerMentions: true,
        requireExplicitMention: true,
        participants: PARTICIPANTS,
      }),
    ).toEqual([]);
  });

  it("extracts human member mentions cleanly", () => {
    expect(
      extractHumanMentions({
        text: "Hey @alice and @Bob, let's ping @codex after lunch",
        senderHandle: "owner",
        members: [{ handle: "owner" }, { handle: "alice" }, { handle: "bob" }],
      }),
    ).toEqual(["alice", "bob"]);
  });

  it("enforces agent self-loop prevention, peer toggle, and turn hop budget", () => {
    // Ignores self-mention
    expect(
      resolveGroupMentionTargets({
        text: "@claude @codex verify this patch",
        senderKind: "agent",
        senderHandle: "claude",
        hopDepth: 1,
        maxAutoTurns: 3,
        allowPeerMentions: true,
        participants: PARTICIPANTS,
      }),
    ).toEqual(["codex"]);

    // Stops when hopDepth reaches maxAutoTurns
    expect(
      resolveGroupMentionTargets({
        text: "@codex continue",
        senderKind: "agent",
        senderHandle: "claude",
        hopDepth: 3,
        maxAutoTurns: 3,
        allowPeerMentions: true,
        participants: PARTICIPANTS,
      }),
    ).toEqual([]);

    // Stops when allowPeerMentions is false
    expect(
      resolveGroupMentionTargets({
        text: "@codex continue",
        senderKind: "agent",
        senderHandle: "claude",
        hopDepth: 0,
        maxAutoTurns: 3,
        allowPeerMentions: false,
        participants: PARTICIPANTS,
      }),
    ).toEqual([]);

    // Agents cannot broadcast @all or @everyone to prevent exponential fan-out
    expect(
      resolveGroupMentionTargets({
        text: "@all @everyone please check",
        senderKind: "agent",
        senderHandle: "claude",
        hopDepth: 1,
        maxAutoTurns: 3,
        allowPeerMentions: true,
        participants: PARTICIPANTS,
      }),
    ).toEqual([]);
  });
});
