import Database from "better-sqlite3";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { createStore } from "@/lib/conversations/store";
import { openConversationDatabase } from "@/lib/conversations/connection";

test("opens the legacy database with only the new workbench schema", () => {
  const directory = mkdtempSync(join(tmpdir(), "agent-in-view-migration-"));
  const filename = join(directory, "legacy.db");
  try {
    const legacy = new Database(filename);
    legacy.exec(`
      CREATE TABLE tasks (id TEXT PRIMARY KEY, scenario TEXT, steps TEXT, messages TEXT);
      CREATE TABLE approval_requests (id TEXT PRIMARY KEY, task_id TEXT REFERENCES tasks(id));
      CREATE TABLE approval_receipts (approval_id TEXT REFERENCES approval_requests(id), key TEXT);
      CREATE TABLE draft_versions (task_id TEXT REFERENCES tasks(id), version INTEGER);
      CREATE TABLE library_documents (approval_id TEXT REFERENCES approval_requests(id));
      CREATE TABLE unrelated_data (name TEXT);
      INSERT INTO tasks VALUES ('legacy', 'replay', '[]', '[]');
    `);
    legacy.close();
    const migrated = openConversationDatabase(filename);
    try {
      const names = migrated.prepare("SELECT name FROM sqlite_schema WHERE type = 'table'").pluck().all();
      expect(names).not.toContain("tasks");
      expect(names).not.toContain("approval_requests");
      expect(names).not.toContain("draft_versions");
      expect(names).not.toContain("library_documents");
      expect(names).toEqual(expect.arrayContaining(["conversations", "library_items", "approval_receipts", "unrelated_data"]));
      expect(migrated.pragma("foreign_key_list('approval_receipts')")).toMatchObject([{ table: "approvals" }]);
      expect(createStore(migrated).create("新工作台").conversation.title).toBe("新工作台");
    } finally {
      migrated.close();
    }
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("migrates existing conversations and keeps their branches after parent deletion", () => {
  const directory = mkdtempSync(join(tmpdir(), "agent-in-view-branch-migration-"));
  const filename = join(directory, "legacy.db");
  try {
    const legacy = new Database(filename);
    legacy.exec(`
      CREATE TABLE conversations (
        id TEXT PRIMARY KEY NOT NULL, title TEXT NOT NULL, active_run_id TEXT,
        created_at TEXT NOT NULL, updated_at TEXT NOT NULL
      );
      CREATE TABLE messages (
        position INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT NOT NULL UNIQUE,
        conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE, message TEXT NOT NULL
      );
      CREATE TABLE runs (
        id TEXT PRIMARY KEY NOT NULL, conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
        status TEXT NOT NULL, last_seq INTEGER NOT NULL DEFAULT 0, error TEXT, retry INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL
      );
      CREATE TABLE approvals (
        id TEXT PRIMARY KEY NOT NULL, conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
        run_id TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE, kind TEXT NOT NULL, status TEXT NOT NULL,
        artifact_id TEXT, target_version INTEGER, library_item_id TEXT, library_item_title TEXT,
        tool_call_id TEXT, created_at TEXT NOT NULL, decided_at TEXT
      );
      CREATE TABLE approval_receipts (
        approval_id TEXT NOT NULL REFERENCES approvals(id) ON DELETE CASCADE,
        key TEXT NOT NULL, fingerprint TEXT NOT NULL, result TEXT NOT NULL, PRIMARY KEY (approval_id, key)
      );
      INSERT INTO conversations VALUES ('parent', 'Old conversation', NULL, '2026-01-01', '2026-01-01');
      INSERT INTO runs (id, conversation_id, status, created_at) VALUES ('old-run', 'parent', 'completed', '2026-01-01');
      INSERT INTO messages (id, conversation_id, message) VALUES (
        'question', 'parent', '{"id":"question","role":"user","parts":[{"type":"text","text":"Old question"}]}'
      );
      INSERT INTO approvals (id, conversation_id, run_id, kind, status, library_item_id, library_item_title, tool_call_id, created_at, decided_at)
        VALUES ('old-approval', 'parent', 'old-run', 'tool_action', 'approved', 'old-item', 'Old item', 'old-call', '2026-01-01', '2026-01-02');
      INSERT INTO approval_receipts VALUES ('old-approval', 'old-key', '["approve",null,null]', '{"status":"approved","libraryItemId":"old-item"}');
    `);
    legacy.close();
    const migrated = openConversationDatabase(filename);
    try {
      const store = createStore(migrated);
      expect(migrated.pragma("table_info('attachments')")).toEqual([
        expect.objectContaining({ name: "id", type: "TEXT", pk: 1 }),
        expect.objectContaining({ name: "sha256", type: "TEXT", notnull: 1 }),
        expect.objectContaining({ name: "kind", type: "TEXT", notnull: 1 }),
        expect.objectContaining({ name: "filename", type: "TEXT", notnull: 1 }),
        expect.objectContaining({ name: "media_type", type: "TEXT", notnull: 1 }),
        expect.objectContaining({ name: "size_bytes", type: "INTEGER", notnull: 1 }),
        expect.objectContaining({ name: "created_at", type: "TEXT", notnull: 1 }),
      ]);
      expect(store.list()[0]).toMatchObject({ id: "parent", parentConversationId: null });
      expect(store.recover("parent")).toMatchObject({
        compactionCheckpoints: [],
        conversation: { modelId: null },
        approvals: [{
          id: "old-approval", status: "approved", libraryItemId: "old-item", libraryItemTitle: "Old item",
          toolCallId: "old-call", toolName: null, toolServerId: null, toolServerName: null, toolDisplayName: null, toolInput: null,
        }],
        lastRun: {
          inputTokens: null, modelId: null, modelLabel: null,
          retryOfRunId: null, completedAt: null, durationMs: null, outputTokens: null,
        },
      });
      expect(store.decide("parent", "old-approval", { decision: "approve", idempotencyKey: "old-key" }))
        .toEqual({ status: "approved", libraryItemId: "old-item" });
      expect(migrated.pragma("index_list('conversations')")).toContainEqual(expect.objectContaining({ name: "conversations_parent" }));
      const { conversation } = store.branch("parent", { kind: "edit", sourceMessageId: "question", text: "New question" });
      expect(store.recover(conversation.id).parentConversation).toEqual({ id: "parent", title: "Old conversation" });
      store.remove("parent");
      expect(store.recover(conversation.id)).toMatchObject({
        conversation: { parentConversationId: null }, parentConversation: null,
        messages: [{ role: "user", parts: [{ type: "text", text: "New question" }] }],
      });
    } finally {
      migrated.close();
    }
    const reopened = openConversationDatabase(filename);
    try {
      const store = createStore(reopened);
      const { conversation, run } = store.create("After migration");
      store.finish(run, "completed", null, undefined, { inputTokens: 100, estimatedInputTokens: 90 });
      expect(store.recover(conversation.id).lastRun?.inputTokens).toBe(100);
    } finally {
      reopened.close();
    }
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
