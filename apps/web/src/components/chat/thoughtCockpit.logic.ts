export type CockpitStepStatus = "done" | "active" | "failed";

export type CockpitTaskKind = "thinking" | "explore" | "command" | "edit" | "subagent";

export type CockpitStepVerb =
  | "think"
  | "read"
  | "search"
  | "edit"
  | "run"
  | "web"
  | "mcp"
  | "subagent"
  | "tool";

export interface CockpitEntryLike {
  readonly id: string;
  readonly itemType?: string | undefined;
  readonly toolSurface?: string | undefined;
  readonly toolLifecycleStatus?: string | undefined;
  readonly command?: string | undefined;
  readonly changedFiles?: ReadonlyArray<string> | undefined;
  readonly structuredPayload?: object | undefined;
}

export interface CockpitStepItem {
  readonly id: string;
  readonly label: string;
  readonly shortLabel: string;
  readonly verb: CockpitStepVerb;
  readonly status: CockpitStepStatus;
  readonly command?: string | undefined;
}

export interface DeriveCockpitStepsResult {
  readonly taskKind: CockpitTaskKind;
  readonly steps: ReadonlyArray<CockpitStepItem>;
  readonly visibleSteps: ReadonlyArray<CockpitStepItem>;
  readonly hiddenEarlierCount: number;
  readonly completedCount: number;
  readonly totalCount: number;
  readonly failedCount: number;
}

export interface SplitToolLabelPathResult {
  readonly primary: string;
  readonly secondaryPath?: string;
}

const DEFAULT_MAX_VISIBLE_STEPS = 4;

export function collapseCockpitStepLabel(label: string): string {
  return label.replace(/\s+/g, " ").trim();
}

export function splitToolLabelPath(label: string): SplitToolLabelPathResult {
  const collapsed = collapseCockpitStepLabel(label);
  if (!collapsed) return { primary: "" };

  const tokens = collapsed.split(" ");
  let secondaryPath: string | undefined;

  const updated = tokens.map((token) => {
    const match = /^([`"'(]?)(.*?)([`"'),:;!?]*)$/.exec(token);
    if (!match) return token;
    const [, prefix, core = "", suffix] = match;
    if (!core.includes("/") && !core.includes("\\")) return token;

    const separator = core.includes("\\") && !core.includes("/") ? "\\" : "/";
    const parts = core.split(/[/\\]/).filter((part) => part.length > 0);
    if (parts.length < 3) return token;

    const basename = parts.at(-1)!;
    if (secondaryPath === undefined) {
      secondaryPath = parts.slice(-3, -1).join(separator);
    }
    return `${prefix}${basename}${suffix}`;
  });

  const primary = updated.join(" ");
  return secondaryPath ? { primary, secondaryPath } : { primary };
}

export function deriveShortStepLabel(label: string, maxChars = 18): string {
  const { primary } = splitToolLabelPath(label);
  if (!primary) return "";
  const collapsed = primary
    .split(" ")
    .map((token) => {
      if (!token.includes("/") && !token.includes("\\")) return token;
      const parts = token.split(/[/\\]/).filter((part) => part.length > 0);
      return parts.at(-1) ?? token;
    })
    .join(" ");
  if (collapsed.length <= maxChars) return collapsed;
  return `${collapsed.slice(0, Math.max(1, maxChars - 1)).trimEnd()}…`;
}

function stripTrailingEllipsis(text: string): string {
  return text.replace(/[.…]+$/, "").trim();
}

export function resolveDistinctPeekText(candidate: string | undefined, headerText: string): string {
  const cleanCandidate = collapseCockpitStepLabel(candidate ?? "");
  if (!cleanCandidate) return "";
  const cleanHeader = stripTrailingEllipsis(collapseCockpitStepLabel(headerText));
  if (!cleanHeader) return cleanCandidate;

  const candidateShort = splitToolLabelPath(cleanCandidate).primary;
  const headerShort = stripTrailingEllipsis(splitToolLabelPath(cleanHeader).primary);

  const candidateVariants = [cleanCandidate, candidateShort];
  const headerVariants = [cleanHeader, headerShort];

  for (const cand of candidateVariants) {
    for (const head of headerVariants) {
      if (!head) continue;
      if (cand === head || head.includes(cand) || cand.includes(head)) {
        return "";
      }
    }
  }

  // Also compare path basenames / trailing prefix when header is truncated (e.g. `LiveThoughtC…`)
  const headerTail = stripTrailingEllipsis(cleanHeader.split(/[·:]/).at(-1) ?? "").trim();
  if (headerTail.length >= 4 && (cleanCandidate.includes(headerTail) || candidateShort.includes(headerTail))) {
    return "";
  }

  return cleanCandidate;
}

function isSubagentNotification(payload: object | undefined): boolean {
  if (!payload || !("type" in payload) || payload.type !== "notification") return false;
  if (!("source" in payload) || !payload.source || typeof payload.source !== "object") {
    return false;
  }
  if (!("kind" in payload.source)) return false;
  return payload.source.kind === "subagent" || payload.source.kind === "delegated_task";
}

export function inferCockpitStepVerb(entry: CockpitEntryLike): CockpitStepVerb {
  if (entry.itemType === "subagent" || isSubagentNotification(entry.structuredPayload)) {
    return "subagent";
  }
  if (entry.itemType === "reasoning") {
    return "think";
  }
  if (
    entry.itemType === "file_change" ||
    entry.toolSurface === "edit" ||
    (entry.changedFiles?.length ?? 0) > 0
  ) {
    return "edit";
  }
  if (
    entry.itemType === "command_execution" ||
    entry.toolSurface === "command" ||
    Boolean(entry.command?.trim())
  ) {
    return "run";
  }
  if (
    entry.itemType === "web_search" ||
    entry.toolSurface === "web" ||
    entry.toolSurface === "browser"
  ) {
    return "web";
  }
  if (entry.toolSurface === "search") {
    return "search";
  }
  if (entry.toolSurface === "read") {
    return "read";
  }
  if (entry.itemType === "mcp_tool_call" || entry.itemType === "dynamic_tool") {
    return "mcp";
  }
  return "tool";
}

export function classifyCockpitTaskKind(steps: ReadonlyArray<CockpitStepItem>): CockpitTaskKind {
  if (steps.length === 0) {
    return "thinking";
  }
  const activeSteps = steps.filter((step) => step.status === "active");
  const focus = activeSteps.length > 0 ? activeSteps : steps.slice(-1);

  if (focus.every((step) => step.verb === "think")) {
    return "thinking";
  }
  if (focus.some((step) => step.verb === "subagent")) {
    return "subagent";
  }
  if (focus.some((step) => step.verb === "edit")) {
    return "edit";
  }
  if (focus.some((step) => step.verb === "run" || step.status === "failed")) {
    return "command";
  }
  return "explore";
}

function cleanThoughtLineText(raw: string): string {
  return raw
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/^[ \t]*(?:#{1,6}|[-*+]|\d+\.)[ \t]+/gm, "")
    .replace(/\*\*([^*\r\n]+)\*\*/g, "$1")
    .replace(/`+|~~/g, "")
    .replace(/(^|[^\w*])[*_](?!\s)([^*_\n]+)(?<!\s)[*_](?![\w*])/g, "$1$2")
    .replace(/\s+/g, " ")
    .trim();
}

const THOUGHT_TAIL_MAX_CHARS = 8_192;

export function extractLatestThoughtLine(markdown: string): string {
  if (!markdown) return "";
  let tail =
    markdown.length > THOUGHT_TAIL_MAX_CHARS
      ? markdown.slice(markdown.length - THOUGHT_TAIL_MAX_CHARS)
      : markdown;
  if (tail.length > 0) {
    const firstCode = tail.charCodeAt(0);
    if (firstCode >= 0xdc00 && firstCode <= 0xdfff) {
      tail = tail.slice(1);
    }
  }
  const withoutCodeFences = tail.replace(/```[\s\S]*?(?:```|$)/g, "\n");

  let latestHeading: { readonly index: number; readonly text: string } | null = null;
  const headingPatterns = [
    /^[ \t]*\*\*([^*\r\n]+)\*\*[ \t]*$/gm,
    /^[ \t]*#{1,6}[ \t]+([^\r\n]+)$/gm,
  ];
  for (const pattern of headingPatterns) {
    pattern.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = pattern.exec(withoutCodeFences)) !== null) {
      const cleaned = cleanThoughtLineText(match[1] ?? "");
      if (cleaned && (!latestHeading || match.index >= latestHeading.index)) {
        latestHeading = { index: match.index, text: cleaned };
      }
    }
  }
  if (latestHeading) {
    return latestHeading.text;
  }

  const paragraphs = withoutCodeFences
    .split(/\r?\n[ \t]*\r?\n+/)
    .map((paragraph) => cleanThoughtLineText(paragraph))
    .filter((paragraph) => paragraph.length > 0);
  const lastParagraph = paragraphs.at(-1);
  if (!lastParagraph) return "";

  const boundary = /[.?!]["'”’)]?(?=\s|$)|[。！？]["'”’）」』]?/g;
  const sentences: string[] = [];
  let cursor = 0;
  let endMatch: RegExpExecArray | null;
  while ((endMatch = boundary.exec(lastParagraph)) !== null) {
    const endPos = endMatch.index + endMatch[0].length;
    const part = lastParagraph.slice(cursor, endPos).trim();
    if (part) sentences.push(part);
    cursor = endPos;
  }
  const remainder = lastParagraph.slice(cursor).trim();
  if (remainder) sentences.push(remainder);

  if (sentences.length === 0) return lastParagraph;
  const tailSentence = sentences.at(-1)!;
  if (tailSentence.length < 6 && sentences.length > 1) {
    return sentences.at(-2)!;
  }
  return tailSentence;
}

export function deriveCockpitSteps<T extends CockpitEntryLike>(input: {
  readonly entries: ReadonlyArray<T>;
  readonly isLive: boolean;
  readonly resolveLabel: (entry: T) => string;
  readonly isFailed?: (entry: T) => boolean;
  readonly maxVisible?: number;
}): DeriveCockpitStepsResult {
  const maxVisible = Math.max(1, input.maxVisible ?? DEFAULT_MAX_VISIBLE_STEPS);
  const lastIndex = input.entries.length - 1;
  const hasInProgressLifecycle = input.entries.some(
    (entry) => entry.toolLifecycleStatus === "inProgress",
  );

  let completedCount = 0;
  let failedCount = 0;

  const steps: CockpitStepItem[] = input.entries.map((entry, index) => {
    const failed = input.isFailed?.(entry) ?? false;
    const status: CockpitStepStatus = failed
      ? "failed"
      : input.isLive
        ? hasInProgressLifecycle
          ? entry.toolLifecycleStatus === "inProgress"
            ? "active"
            : "done"
          : index === lastIndex
            ? "active"
            : "done"
        : "done";

    if (status === "done") {
      completedCount += 1;
    } else if (status === "failed") {
      failedCount += 1;
    }

    const label = collapseCockpitStepLabel(input.resolveLabel(entry));
    const command = entry.command?.trim() || undefined;
    return {
      id: entry.id,
      label,
      shortLabel: deriveShortStepLabel(label),
      verb: inferCockpitStepVerb(entry),
      status,
      ...(command ? { command } : {}),
    };
  });

  const hiddenEarlierCount = Math.max(0, steps.length - maxVisible);
  const visibleSteps = hiddenEarlierCount > 0 ? steps.slice(-maxVisible) : steps;

  return {
    taskKind: classifyCockpitTaskKind(steps),
    steps,
    visibleSteps,
    hiddenEarlierCount,
    completedCount,
    totalCount: steps.length,
    failedCount,
  };
}
