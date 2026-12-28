// @effect-diagnostics nodeBuiltinImport:off -- test builds a temporary SQLite fixture on disk.
import { expect, it } from "@effect/vitest";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeSqlite from "node:sqlite";

import { readAntigravityConversations } from "./AntigravitySessionScanner.ts";

it("excludes child subagent conversations and propagates archive flags from conversations_fts", () => {
  const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "korus-ag-scan-"));
  const dbPath = NodePath.join(dir, "conversation_summaries.db");
  try {
    const db = new NodeSqlite.DatabaseSync(dbPath);
    db.exec(`
      CREATE TABLE conversation_summaries (
        conversation_id TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        preview TEXT NOT NULL,
        workspace_uris TEXT NOT NULL,
        last_modified_time TEXT NOT NULL,
        killed INTEGER NOT NULL DEFAULT 0,
        parent_conversation_id TEXT NOT NULL DEFAULT ''
      );
      CREATE TABLE conversations_fts (
        conversation_id TEXT,
        chunk_index INTEGER,
        archived INTEGER,
        user_body TEXT,
        agent_body TEXT
      );
    `);
    const insertSummary = db.prepare(
      `INSERT INTO conversation_summaries (conversation_id, title, preview, workspace_uris, last_modified_time, killed, parent_conversation_id)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    );
    insertSummary.run(
      "top-active",
      "Active thread",
      "",
      JSON.stringify(["file:///tmp/project"]),
      "2026-12-25T08:00:00.000Z",
      0,
      "",
    );
    insertSummary.run(
      "top-archived",
      "Archived thread",
      "",
      JSON.stringify(["file:///tmp/project"]),
      "2026-12-20T08:00:00.000Z",
      0,
      "",
    );
    insertSummary.run(
      "child-subagent",
      "Subagent work",
      "",
      JSON.stringify(["file:///tmp/project"]),
      "2026-12-25T08:05:00.000Z",
      0,
      "top-active",
    );
    const insertFts = db.prepare(
      `INSERT INTO conversations_fts (conversation_id, chunk_index, archived, user_body, agent_body)
       VALUES (?, ?, ?, ?, ?)`,
    );
    insertFts.run("top-active", 0, 0, "Hello", "World");
    insertFts.run("top-archived", -1, 1, "", "");
    insertFts.run("top-archived", 0, 0, "Old question", "Old answer");
    db.close();

    const rows = readAntigravityConversations(dbPath);
    expect(rows.map((row) => row.conversationId)).toEqual(["top-active", "top-archived"]);
    expect(rows[0]?.archivedAt).toBeNull();
    expect(rows[0]?.messages).toEqual([
      { role: "user", text: "Hello" },
      { role: "assistant", text: "World" },
    ]);
    expect(rows[1]?.archivedAt).toBe("2026-12-20T08:00:00.000Z");
  } finally {
    NodeFS.rmSync(dir, { recursive: true, force: true });
  }
});
