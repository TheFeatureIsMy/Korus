import * as DateTime from "effect/DateTime";
import * as NodeSqlite from "node:sqlite";
import * as NodeURL from "node:url";

export interface AntigravityConversationRecord {
  readonly conversationId: string;
  readonly title: string;
  readonly cwd: string;
  readonly lastModifiedMs: number;
  readonly updatedAtIso: string;
  readonly archivedAt: string | null;
  readonly messages: ReadonlyArray<{
    readonly role: "user" | "assistant";
    readonly text: string;
  }>;
}

/**
 * Decode Antigravity's `workspace_uris` column into local filesystem paths.
 * Accepts JSON arrays or whitespace/comma-separated `file://` URIs across POSIX and Windows.
 */
export function parseAntigravityWorkspaceUris(raw: string): ReadonlyArray<string> {
  const trimmed = raw.trim();
  if (trimmed.length === 0) return [];

  let candidates: ReadonlyArray<string>;
  if (trimmed.startsWith("[")) {
    try {
      const parsed: unknown = JSON.parse(trimmed);
      candidates = Array.isArray(parsed)
        ? parsed.filter((item): item is string => typeof item === "string")
        : [];
    } catch {
      candidates = [];
    }
  } else {
    candidates = trimmed.split(/[\s,]+/).filter((item) => item.length > 0);
  }

  const paths: Array<string> = [];
  for (const entry of candidates) {
    if (entry.startsWith("file://")) {
      try {
        paths.push(NodeURL.fileURLToPath(entry));
      } catch {
        continue;
      }
    } else if (entry.startsWith("/") || /^[A-Za-z]:[\\/]/.test(entry)) {
      paths.push(entry);
    }
  }
  return paths;
}

/**
 * Read-only, portable scanner for Antigravity's local `conversation_summaries.db`.
 * Returns `[]` cleanly if the database is absent, locked, or uses an unrecognized schema.
 */
export function readAntigravityConversations(
  databasePath: string,
  limit = 200,
): ReadonlyArray<AntigravityConversationRecord> {
  try {
    const db = new NodeSqlite.DatabaseSync(databasePath, { readOnly: true });
    try {
      db.exec("PRAGMA busy_timeout = 100");
      const summaryRows = db
        .prepare(
          `SELECT conversation_id, title, preview, workspace_uris, last_modified_time
           FROM conversation_summaries
           WHERE killed = 0 AND (parent_conversation_id IS NULL OR parent_conversation_id = '')
           ORDER BY last_modified_time DESC
           LIMIT ?`,
        )
        .all(limit) as Array<{
        readonly conversation_id?: unknown;
        readonly title?: unknown;
        readonly preview?: unknown;
        readonly workspace_uris?: unknown;
        readonly last_modified_time?: unknown;
      }>;

      const ftsRowsByConversation = new Map<
        string,
        Array<{ readonly userBody: string; readonly agentBody: string }>
      >();
      const archivedConversationIds = new Set<string>();
      try {
        const ftsRows = db
          .prepare(
            `SELECT conversation_id, chunk_index, archived, user_body, agent_body
             FROM conversations_fts
             ORDER BY conversation_id, CAST(chunk_index AS INTEGER) ASC`,
          )
          .all() as Array<{
          readonly conversation_id?: unknown;
          readonly chunk_index?: unknown;
          readonly archived?: unknown;
          readonly user_body?: unknown;
          readonly agent_body?: unknown;
        }>;
        for (const row of ftsRows) {
          if (typeof row.conversation_id !== "string") continue;
          if (Number(row.archived) === 1) {
            archivedConversationIds.add(row.conversation_id);
          }
          if (Number(row.chunk_index) < 0) continue;
          const bucket = ftsRowsByConversation.get(row.conversation_id) ?? [];
          bucket.push({
            userBody: typeof row.user_body === "string" ? row.user_body.trim() : "",
            agentBody: typeof row.agent_body === "string" ? row.agent_body.trim() : "",
          });
          ftsRowsByConversation.set(row.conversation_id, bucket);
        }
      } catch {
        // Optional FTS table; fall back to summary preview when unavailable.
      }

      const records: Array<AntigravityConversationRecord> = [];
      for (const row of summaryRows) {
        if (
          typeof row.conversation_id !== "string" ||
          row.conversation_id.trim().length === 0 ||
          typeof row.workspace_uris !== "string"
        ) {
          continue;
        }
        const workspacePaths = parseAntigravityWorkspaceUris(row.workspace_uris);
        const cwd = workspacePaths[0];
        if (!cwd) continue;

        const rawTime =
          typeof row.last_modified_time === "string" ? Date.parse(row.last_modified_time) : NaN;
        const lastModifiedMs = Number.isFinite(rawTime) ? rawTime : 0;
        const updatedAtIso =
          typeof row.last_modified_time === "string" && Number.isFinite(rawTime)
            ? DateTime.formatIso(DateTime.makeUnsafe(lastModifiedMs))
            : "1970-01-01T00:00:00.000Z";
        const title =
          typeof row.title === "string" && row.title.trim().length > 0
            ? row.title.trim()
            : "Antigravity session";

        const messages: Array<{ readonly role: "user" | "assistant"; readonly text: string }> = [];
        const chunks = ftsRowsByConversation.get(row.conversation_id) ?? [];
        for (const chunk of chunks) {
          if (chunk.userBody.length > 0) {
            messages.push({ role: "user", text: chunk.userBody });
          }
          if (chunk.agentBody.length > 0) {
            messages.push({ role: "assistant", text: chunk.agentBody });
          }
        }
        if (messages.length === 0 && typeof row.preview === "string" && row.preview.trim().length > 0) {
          messages.push({ role: "assistant", text: row.preview.trim() });
        }

        const archivedAt = archivedConversationIds.has(row.conversation_id) ? updatedAtIso : null;
        records.push({
          conversationId: row.conversation_id,
          title,
          cwd,
          lastModifiedMs,
          updatedAtIso,
          archivedAt,
          messages,
        });
      }
      return records;
    } finally {
      db.close();
    }
  } catch {
    return [];
  }
}
