export interface AssistantOutlineHeading {
  readonly level: number;
  readonly text: string;
  readonly occurrence: number;
}

const MIN_OUTLINE_CHAR_LENGTH = 450;
const MAX_OUTLINE_HEADINGS = 8;

function stripInlineMarkdown(raw: string): string {
  return raw
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/`([^`]*)`/g, "$1")
    .replace(/\*\*([^*]+)\*\*/g, "$1")
    .replace(/__([^_]+)__/g, "$1")
    .replace(/\*([^*]+)\*/g, "$1")
    .replace(/_([^_]+)_/g, "$1")
    .replace(/\s+/g, " ")
    .trim();
}

export function extractAssistantOutline(markdown: string): ReadonlyArray<AssistantOutlineHeading> {
  if (markdown.length < MIN_OUTLINE_CHAR_LENGTH) {
    return [];
  }

  const headings: AssistantOutlineHeading[] = [];
  const counts = new Map<string, number>();
  let fenceMarker: string | null = null;

  for (const line of markdown.split(/\r?\n/)) {
    const trimmed = line.trim();
    const fenceMatch = /^(```+|~~~+)/.exec(trimmed);
    if (fenceMatch) {
      const marker = fenceMatch[1]![0]!;
      if (fenceMarker === null) {
        fenceMarker = marker;
      } else if (fenceMarker === marker && trimmed.startsWith(fenceMarker.repeat(3))) {
        fenceMarker = null;
      }
      continue;
    }
    if (fenceMarker !== null) continue;

    const headingMatch = /^(#{1,4})\s+(.+?)\s*#*$/.exec(trimmed);
    if (!headingMatch) continue;

    const level = headingMatch[1]!.length;
    const text = stripInlineMarkdown(headingMatch[2]!);
    if (!text) continue;

    const occurrence = counts.get(text) ?? 0;
    counts.set(text, occurrence + 1);
    headings.push({ level, text, occurrence });
    if (headings.length >= MAX_OUTLINE_HEADINGS) break;
  }

  return headings.length >= 2 ? headings : [];
}
