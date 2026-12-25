import { describe, expect, it } from "vite-plus/test";

import {
  containsCjkText,
  formatApprovalPromptForSpeech,
  formatAssistantTextForSpeech,
  parseVoiceApprovalCommand,
} from "./voiceCall.logic";

describe("voiceCall.logic", () => {
  it("strips code fences and markdown formatting for spoken assistant readouts", () => {
    const input = [
      "## Summary",
      "Fixed the **race condition** in [`SpeechService.ts`](file:///tmp/SpeechService.ts).",
      "",
      "```ts",
      "const foo = 1;",
      "```",
      "",
      "- Ran unit tests",
      "- Verified build passes",
    ].join("\n");

    expect(formatAssistantTextForSpeech(input)).toBe(
      "Summary Fixed the race condition in SpeechService.ts. Ran unit tests Verified build passes",
    );
    expect(formatAssistantTextForSpeech("```bash\necho hi\n```")).toBe(
      "Code output is ready on screen.",
    );
    expect(formatAssistantTextForSpeech("   ")).toBe("");
  });

  it("truncates long responses near sentence boundaries", () => {
    const first = "First sentence completed cleanly.";
    const second = "Second sentence adds many extra characters to push past the limit.";
    const result = formatAssistantTextForSpeech(`${first} ${second}`, 55);
    expect(result).toBe(first);
  });

  it("recognizes standalone English and Chinese spoken approval commands", () => {
    expect(parseVoiceApprovalCommand("Approve.")).toBe("accept");
    expect(parseVoiceApprovalCommand(" 同意！ ")).toBe("accept");
    expect(parseVoiceApprovalCommand("允许")).toBe("accept");
    expect(parseVoiceApprovalCommand("Reject")).toBe("decline");
    expect(parseVoiceApprovalCommand("拒绝。")).toBe("decline");
    expect(parseVoiceApprovalCommand("Do not run that command yet")).toBeNull();
    expect(parseVoiceApprovalCommand("I approve the plan if you also fix tests")).toBeNull();
  });

  it("detects CJK text and formats approval prompts concisely", () => {
    expect(containsCjkText("已完成修复")).toBe(true);
    expect(containsCjkText("Fix applied")).toBe(false);
    expect(
      formatApprovalPromptForSpeech({
        requestKind: "command",
        detail: "pnpm test",
      }),
    ).toBe("Approval requested for command: pnpm test");
  });
});
