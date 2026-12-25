import type { ProviderApprovalDecision } from "@t3tools/contracts";
import { msg } from "gt-react";

import { m } from "../i18n/messages";

const CODE_FENCE_REGEX = /```[\s\S]*?```/g;
const INLINE_CODE_REGEX = /`([^`]*)`/g;
const MARKDOWN_LINK_REGEX = /\[([^\]]+)\]\(([^)]+)\)/g;
const MARKDOWN_IMAGE_REGEX = /!\[([^\]]*)\]\(([^)]+)\)/g;
const HEADING_PREFIX_REGEX = /^\s{0,3}#{1,6}\s+/gm;
const BLOCKQUOTE_PREFIX_REGEX = /^\s*>\s?/gm;
const LIST_PREFIX_REGEX = /^\s*(?:[-*+]|\d+\.)\s+/gm;
const EMPHASIS_REGEX = /(\*\*|__|\*|_|~~)/g;
const HTML_TAG_REGEX = /<\/?[a-zA-Z][^>]*>/g;
const CJK_CHAR_REGEX = /[\u3040-\u30ff\u3400-\u9fff\uf900-\ufaff]/;

const ACCEPT_PHRASES = new Set([
  "accept",
  "allow",
  "approve",
  "approved",
  "confirm",
  "go ahead",
  "ok",
  "okay",
  "proceed",
  "yes",
  "yes allow",
  "yes approve",
  "同意",
  "允许",
  "批准",
  "确认",
  "通过",
  "可以",
  "好",
  "好的",
  "执行",
]);

const DECLINE_PHRASES = new Set([
  "cancel",
  "decline",
  "deny",
  "no",
  "nope",
  "reject",
  "stop",
  "拒绝",
  "不同意",
  "不允许",
  "取消",
  "不要",
  "阻止",
  "驳回",
]);

export function containsCjkText(text: string): boolean {
  return CJK_CHAR_REGEX.test(text);
}

/**
 * Strips Markdown formatting and code blocks from an assistant message so spoken
 * readouts stay concise, natural, and safe for TTS engines.
 */
export function formatAssistantTextForSpeech(markdown: string, maxChars = 600): string {
  const trimmed = markdown.trim();
  if (!trimmed) return "";

  const hadCodeBlock = CODE_FENCE_REGEX.test(trimmed);
  let text = trimmed
    .replace(CODE_FENCE_REGEX, " ")
    .replace(MARKDOWN_IMAGE_REGEX, "$1")
    .replace(MARKDOWN_LINK_REGEX, "$1")
    .replace(INLINE_CODE_REGEX, "$1")
    .replace(HEADING_PREFIX_REGEX, "")
    .replace(BLOCKQUOTE_PREFIX_REGEX, "")
    .replace(LIST_PREFIX_REGEX, "")
    .replace(EMPHASIS_REGEX, "")
    .replace(HTML_TAG_REGEX, " ")
    .replace(/\s+/g, " ")
    .trim();

  if (!text) {
    return hadCodeBlock ? m(msg("Code output is ready on screen.")) : "";
  }

  if (text.length <= maxChars) return text;
  const slice = text.slice(0, maxChars);
  const lastSentenceBoundary = Math.max(
    slice.lastIndexOf("。"),
    slice.lastIndexOf("."),
    slice.lastIndexOf("！"),
    slice.lastIndexOf("!"),
    slice.lastIndexOf("？"),
    slice.lastIndexOf("?"),
  );
  if (lastSentenceBoundary >= Math.floor(maxChars * 0.45)) {
    return slice.slice(0, lastSentenceBoundary + 1).trim();
  }
  const lastSpace = slice.lastIndexOf(" ");
  if (lastSpace >= Math.floor(maxChars * 0.7)) {
    return `${slice.slice(0, lastSpace).trim()}...`;
  }
  return `${slice.trim()}...`;
}

export function parseVoiceApprovalCommand(transcript: string): ProviderApprovalDecision | null {
  const normalized = transcript
    .trim()
    .toLowerCase()
    .replace(/^[\s"'`.,!?。！？，、]+|[\s"'`.,!?。！？，、]+$/g, "")
    .replace(/\s+/g, " ");
  if (!normalized || normalized.length > 24) return null;
  if (ACCEPT_PHRASES.has(normalized)) return "accept";
  if (DECLINE_PHRASES.has(normalized)) return "decline";
  return null;
}

export function formatApprovalPromptForSpeech(approval: {
  readonly requestKind: string;
  readonly detail?: string | undefined;
  readonly reason?: string | undefined;
}): string {
  const detail = approval.detail?.trim() || approval.reason?.trim() || "";
  const clipped = detail.length > 120 ? `${detail.slice(0, 120).trim()}...` : detail;
  const kind = approval.requestKind.replace(/_/g, " ");
  return clipped
    ? m(msg`Approval requested for ${{ kind }}: ${{ detail: clipped }}`)
    : m(msg`Approval requested for ${{ kind }}.`);
}
