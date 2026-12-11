import Database from "better-sqlite3";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";

export function openConversationDatabase(filename: string) {
  if (filename !== ":memory:") mkdirSync(dirname(filename), { recursive: true });
  const sqlite = new Database(filename);
  sqlite.pragma("journal_mode = WAL");
  sqlite.pragma("foreign_keys = ON");
  const initialize = sqlite.transaction(() => {
    const legacyColumns = sqlite.pragma("table_info('tasks')") as { name: string }[];
    const isLegacy = ["scenario", "steps", "messages"].every((name) => legacyColumns.some((column) => column.name === name));
    if (isLegacy) {
      const receiptReferences = sqlite.pragma("foreign_key_list('approval_receipts')") as { table: string }[];
      if (receiptReferences.some(({ table }) => table === "approval_requests")) sqlite.exec("DROP TABLE approval_receipts");
      sqlite.exec(`
        DROP TABLE IF EXISTS library_documents;
        DROP TABLE IF EXISTS approval_requests;
        DROP TABLE IF EXISTS draft_versions;
        DROP TABLE tasks;
      `);
    }
    sqlite.exec(`
    CREATE TABLE IF NOT EXISTS conversations (
      id TEXT PRIMARY KEY NOT NULL, title TEXT NOT NULL, active_run_id TEXT,
      created_at TEXT NOT NULL, updated_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS messages (
      position INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT NOT NULL UNIQUE,
      conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
      message TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS messages_conversation_position ON messages(conversation_id, position);
    CREATE TABLE IF NOT EXISTS attachments (
      id TEXT PRIMARY KEY NOT NULL, sha256 TEXT NOT NULL, kind TEXT NOT NULL, filename TEXT NOT NULL,
      media_type TEXT NOT NULL, size_bytes INTEGER NOT NULL, created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS runs (
      id TEXT PRIMARY KEY NOT NULL, conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
      status TEXT NOT NULL, last_seq INTEGER NOT NULL DEFAULT 0, error TEXT, retry INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS runs_conversation ON runs(conversation_id);
    CREATE TABLE IF NOT EXISTS run_trace_spans (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      run_id TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
      kind TEXT NOT NULL, status TEXT NOT NULL, started_at TEXT NOT NULL,
      duration_ms INTEGER, step_index INTEGER, input_tokens INTEGER, output_tokens INTEGER, finish_reason TEXT,
      tool_call_id TEXT, tool_name TEXT, approval_wait_ms INTEGER, error TEXT
    );
    CREATE INDEX IF NOT EXISTS run_trace_spans_run_id_id ON run_trace_spans(run_id, id);
    CREATE TABLE IF NOT EXISTS compaction_checkpoints (
      id TEXT PRIMARY KEY NOT NULL,
      conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
      run_id TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
      boundary_message_id TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
      boundary_position INTEGER NOT NULL, covered_message_count INTEGER NOT NULL,
      summary TEXT NOT NULL, summary_tokens INTEGER NOT NULL,
      previous_checkpoint_id TEXT REFERENCES compaction_checkpoints(id),
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS compaction_checkpoints_conversation_boundary
      ON compaction_checkpoints(conversation_id, boundary_position);
    CREATE TABLE IF NOT EXISTS run_events (
      run_id TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
      seq INTEGER NOT NULL, chunk TEXT NOT NULL, PRIMARY KEY (run_id, seq)
    );
    CREATE TABLE IF NOT EXISTS artifacts (
      id TEXT PRIMARY KEY NOT NULL, conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
      kind TEXT NOT NULL, language TEXT, current_version INTEGER NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS artifacts_conversation ON artifacts(conversation_id);
    CREATE TABLE IF NOT EXISTS artifact_versions (
      artifact_id TEXT NOT NULL REFERENCES artifacts(id) ON DELETE CASCADE, version INTEGER NOT NULL,
      title TEXT NOT NULL, content TEXT NOT NULL, content_hash TEXT NOT NULL, created_at TEXT NOT NULL,
      PRIMARY KEY (artifact_id, version)
    );
    CREATE TABLE IF NOT EXISTS approvals (
      id TEXT PRIMARY KEY NOT NULL, conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
      run_id TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE, kind TEXT NOT NULL, status TEXT NOT NULL,
      artifact_id TEXT REFERENCES artifacts(id) ON DELETE CASCADE, target_version INTEGER,
      library_item_id TEXT, library_item_title TEXT, tool_call_id TEXT, created_at TEXT NOT NULL, decided_at TEXT,
      tool_name TEXT, tool_server_id TEXT, tool_server_name TEXT, tool_display_name TEXT, tool_input TEXT
    );
    CREATE INDEX IF NOT EXISTS approvals_conversation ON approvals(conversation_id);
    CREATE TABLE IF NOT EXISTS library_items (
      id TEXT PRIMARY KEY NOT NULL, approval_id TEXT NOT NULL UNIQUE,
      source_conversation_id TEXT REFERENCES conversations(id) ON DELETE SET NULL, kind TEXT NOT NULL,
      language TEXT, version INTEGER NOT NULL, content_hash TEXT NOT NULL, title TEXT NOT NULL,
      content TEXT NOT NULL, created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS approval_receipts (
      approval_id TEXT NOT NULL REFERENCES approvals(id) ON DELETE CASCADE,
      key TEXT NOT NULL, fingerprint TEXT NOT NULL, result TEXT NOT NULL, PRIMARY KEY (approval_id, key)
    );
    `);
    const columns = sqlite.pragma("table_info('conversations')") as { name: string }[];
    const conversationColumns = {
      model_id: "TEXT",
      parent_conversation_id: "TEXT REFERENCES conversations(id) ON DELETE SET NULL",
      branch_source_message_id: "TEXT",
      branch_kind: "TEXT",
    };
    for (const [name, definition] of Object.entries(conversationColumns)) {
      if (!columns.some((column) => column.name === name)) {
        sqlite.exec(`ALTER TABLE conversations ADD COLUMN ${name} ${definition}`);
      }
    }
    const runColumns = sqlite.pragma("table_info('runs')") as { name: string }[];
    const runDefinitions = {
      step_count: "INTEGER NOT NULL DEFAULT 0",
      retry_count: "INTEGER NOT NULL DEFAULT 0",
      calibration_input_tokens: "INTEGER",
      input_tokens: "INTEGER",
      estimated_input_tokens: "INTEGER",
      model_id: "TEXT",
      model_label: "TEXT",
      model_context_window: "INTEGER",
      model_supports_vision: "INTEGER",
      retry_of_run_id: "TEXT REFERENCES runs(id)",
      completed_at: "TEXT",
      duration_ms: "INTEGER",
      output_tokens: "INTEGER",
    };
    for (const [name, definition] of Object.entries(runDefinitions)) {
      if (!runColumns.some((column) => column.name === name)) {
        sqlite.exec(`ALTER TABLE runs ADD COLUMN ${name} ${definition}`);
      }
    }
    const approvalColumns = sqlite.pragma("table_info('approvals')") as { name: string }[];
    for (const name of ["tool_name", "tool_server_id", "tool_server_name", "tool_display_name", "tool_input"]) {
      if (!approvalColumns.some((column) => column.name === name)) {
        sqlite.exec(`ALTER TABLE approvals ADD COLUMN ${name} TEXT`);
      }
    }
    sqlite.exec("CREATE INDEX IF NOT EXISTS conversations_parent ON conversations(parent_conversation_id)");
  });
  try {
    initialize.immediate();
  } catch (error) {
    sqlite.close();
    throw error;
  }
  return sqlite;
}
