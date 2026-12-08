import Database from "better-sqlite3";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";

export function openDatabase(filename: string) {
  if (filename !== ":memory:") mkdirSync(dirname(filename), { recursive: true });
  const database = new Database(filename);
  database.pragma("journal_mode = WAL");
  database.pragma("foreign_keys = ON");
  database.exec(`
    CREATE TABLE IF NOT EXISTS tasks (
      id TEXT PRIMARY KEY NOT NULL, scenario TEXT NOT NULL, status TEXT NOT NULL,
      active_run_id TEXT, last_run_id TEXT, retry_of TEXT, last_seq INTEGER NOT NULL,
      steps TEXT NOT NULL, messages TEXT NOT NULL, error TEXT
    );
    CREATE TABLE IF NOT EXISTS draft_versions (
      task_id TEXT NOT NULL REFERENCES tasks(id), version INTEGER NOT NULL,
      title TEXT NOT NULL, markdown TEXT NOT NULL, content_hash TEXT NOT NULL,
      created_at TEXT NOT NULL, PRIMARY KEY (task_id, version)
    );
    CREATE TABLE IF NOT EXISTS approval_requests (
      id TEXT PRIMARY KEY NOT NULL, task_id TEXT NOT NULL UNIQUE REFERENCES tasks(id),
      status TEXT NOT NULL, draft_version INTEGER NOT NULL,
      FOREIGN KEY (task_id, draft_version) REFERENCES draft_versions(task_id, version)
    );
    CREATE TABLE IF NOT EXISTS library_documents (
      id TEXT PRIMARY KEY NOT NULL, task_id TEXT NOT NULL UNIQUE REFERENCES tasks(id),
      approval_id TEXT NOT NULL UNIQUE REFERENCES approval_requests(id),
      draft_version INTEGER NOT NULL, title TEXT NOT NULL, markdown TEXT NOT NULL,
      content_hash TEXT NOT NULL, created_at TEXT NOT NULL,
      FOREIGN KEY (task_id, draft_version) REFERENCES draft_versions(task_id, version)
    );
    CREATE TABLE IF NOT EXISTS approval_receipts (
      approval_id TEXT NOT NULL REFERENCES approval_requests(id), key TEXT NOT NULL,
      fingerprint TEXT NOT NULL, result TEXT NOT NULL, PRIMARY KEY (approval_id, key)
    );
  `);
  return database;
}
