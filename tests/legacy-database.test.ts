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
