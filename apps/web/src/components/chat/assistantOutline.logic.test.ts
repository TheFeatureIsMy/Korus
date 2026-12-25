import { assert, describe, it } from "vite-plus/test";
import { extractAssistantOutline } from "./assistantOutline.logic";

describe("extractAssistantOutline", () => {
  it("returns empty for short replies or replies with fewer than two headings", () => {
    const shortReply = "# One\nShort text\n# Two\nMore";
    assert.deepStrictEqual(extractAssistantOutline(shortReply), []);

    const singleHeading = `# Overview\n\n${"Detailed prose sentence. ".repeat(30)}`;
    assert.deepStrictEqual(extractAssistantOutline(singleHeading), []);
  });

  it("extracts headings while ignoring fenced code blocks and stripping inline markdown", () => {
    const body = [
      "## **Root** `cause` [analysis](https://example.com)",
      "A".repeat(260),
      "```markdown",
      "# Inside code fence should be ignored",
      "## Also ignored",
      "```",
      "### Step 1: Fix *race* condition",
      "B".repeat(260),
      "### Step 1: Fix *race* condition",
    ].join("\n");

    assert.deepStrictEqual(extractAssistantOutline(body), [
      { level: 2, text: "Root cause analysis", occurrence: 0 },
      { level: 3, text: "Step 1: Fix race condition", occurrence: 0 },
      { level: 3, text: "Step 1: Fix race condition", occurrence: 1 },
    ]);
  });
});
