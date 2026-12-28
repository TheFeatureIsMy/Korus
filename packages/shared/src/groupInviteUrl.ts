import { GROUP_GUEST_INVITE_PARAM, GROUP_GUEST_PAGE_PATH } from "@t3tools/contracts";

export type GroupInviteAction = "share-agent";

export interface ParsedGroupInviteUrl {
  readonly baseUrl: string;
  readonly inviteId: string;
  readonly token: string;
  readonly action?: GroupInviteAction | undefined;
  readonly suggestedAgentHandle?: string | undefined;
  readonly suggestedRolePrompt?: string | undefined;
}

/**
 * Parses a single-group invite URL such as:
 * `https://host.example/group-guest?invite=inv_xxx#token=secret`
 * Optional query params `action=share-agent`, `agent=<handle>`, and `role=<prompt>`
 * guide the client to open the Share Local Agent flow right after joining.
 */
export function parseGroupInviteUrl(raw: string): ParsedGroupInviteUrl | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
  const inviteId = parsed.searchParams.get(GROUP_GUEST_INVITE_PARAM)?.trim() ?? "";
  const hashParams = new URLSearchParams(
    parsed.hash.startsWith("#") ? parsed.hash.slice(1) : parsed.hash,
  );
  const token = hashParams.get("token")?.trim() || parsed.searchParams.get("token")?.trim() || "";
  if (!inviteId || !token) return null;
  const rawAction = parsed.searchParams.get("action")?.trim();
  const action: GroupInviteAction | undefined =
    rawAction === "share-agent" ? "share-agent" : undefined;
  const rawAgent = parsed.searchParams.get("agent")?.trim();
  const suggestedAgentHandle = rawAgent
    ? normalizeGroupHandleInput(rawAgent) || undefined
    : undefined;
  const rawRole = parsed.searchParams.get("role")?.trim();
  const suggestedRolePrompt = rawRole ? rawRole.slice(0, 400) : undefined;
  return {
    baseUrl: parsed.origin,
    inviteId,
    token,
    ...(action !== undefined ? { action } : {}),
    ...(suggestedAgentHandle !== undefined ? { suggestedAgentHandle } : {}),
    ...(suggestedRolePrompt !== undefined ? { suggestedRolePrompt } : {}),
  };
}

/** Builds a full single-group invite URL with the secret placed in the URL fragment. */
export function buildGroupInviteUrl(
  baseUrl: string,
  inviteId: string,
  inviteToken: string,
  options?: {
    readonly action?: GroupInviteAction;
    readonly agentHandle?: string;
    readonly rolePrompt?: string;
  },
): string {
  const normalizedBase = baseUrl.trim().replace(/\/+$/u, "");
  const url = new URL(GROUP_GUEST_PAGE_PATH, `${normalizedBase}/`);
  url.searchParams.set(GROUP_GUEST_INVITE_PARAM, inviteId);
  if (options?.action) {
    url.searchParams.set("action", options.action);
  }
  if (options?.agentHandle?.trim()) {
    const clean = normalizeGroupHandleInput(options.agentHandle);
    if (clean) url.searchParams.set("agent", clean);
  }
  if (options?.rolePrompt?.trim()) {
    url.searchParams.set("role", options.rolePrompt.trim().slice(0, 400));
  }
  url.hash = new URLSearchParams([["token", inviteToken]]).toString();
  return url.toString();
}

/** Normalizes arbitrary text into a valid lowercase group `@handle` (empty if no valid chars). */
export function normalizeGroupHandleInput(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/^[^a-z0-9]+/, "")
    .replace(/-+$/g, "")
    .slice(0, 48);
}
