import type { UIMessage, UIMessageChunk } from "ai";
import { type AnySQLiteColumn, index, integer, primaryKey, sqliteTable, text } from "drizzle-orm/sqlite-core";

import type { ApprovalKind, ApprovalResult, ApprovalStatus, ArtifactKind, AttachmentKind, BranchKind, RunStatus, RunTraceSpanKind, RunTraceSpanStatus } from "./contracts";

export const conversations = sqliteTable("conversations", {
  modelId: text("model_id"),
  id: text().primaryKey(),
  title: text().notNull(),
  activeRunId: text("active_run_id"),
  parentConversationId: text("parent_conversation_id").references((): AnySQLiteColumn => conversations.id, { onDelete: "set null" }),
  branchSourceMessageId: text("branch_source_message_id"),
  branchKind: text("branch_kind").$type<BranchKind>(),
  createdAt: text("created_at").notNull(),
  updatedAt: text("updated_at").notNull(),
}, (table) => [index("conversations_parent").on(table.parentConversationId)]);

export const messages = sqliteTable("messages", {
  position: integer().primaryKey({ autoIncrement: true }),
  id: text().notNull().unique(),
  conversationId: text("conversation_id").notNull().references(() => conversations.id, { onDelete: "cascade" }),
  message: text({ mode: "json" }).$type<UIMessage>().notNull(),
}, (table) => [index("messages_conversation_position").on(table.conversationId, table.position)]);

export const attachments = sqliteTable("attachments", {
  id: text().primaryKey(),
  sha256: text().notNull(),
  kind: text().$type<AttachmentKind>().notNull(),
  filename: text().notNull(),
  mediaType: text("media_type").notNull(),
  sizeBytes: integer("size_bytes").notNull(),
  createdAt: text("created_at").notNull(),
});

export const runs = sqliteTable("runs", {
  id: text().primaryKey(),
  conversationId: text("conversation_id").notNull().references(() => conversations.id, { onDelete: "cascade" }),
  status: text().$type<RunStatus>().notNull(),
  lastSeq: integer("last_seq").notNull().default(0),
  error: text(),
  modelId: text("model_id"),
  modelLabel: text("model_label"),
  modelContextWindow: integer("model_context_window"),
  modelSupportsVision: integer("model_supports_vision", { mode: "boolean" }),
  retryOfRunId: text("retry_of_run_id").references((): AnySQLiteColumn => runs.id),
  completedAt: text("completed_at"),
  durationMs: integer("duration_ms"),
  outputTokens: integer("output_tokens"),
  stepCount: integer("step_count").notNull().default(0),
  retryCount: integer("retry_count").notNull().default(0),
  calibrationInputTokens: integer("calibration_input_tokens"),
  inputTokens: integer("input_tokens"),
  estimatedInputTokens: integer("estimated_input_tokens"),
  retry: integer({ mode: "boolean" }).notNull().default(false),
  createdAt: text("created_at").notNull(),
}, (table) => [index("runs_conversation").on(table.conversationId)]);

export const runTraceSpans = sqliteTable("run_trace_spans", {
  id: integer().primaryKey({ autoIncrement: true }),
  runId: text("run_id").notNull().references(() => runs.id, { onDelete: "cascade" }),
  kind: text().$type<RunTraceSpanKind>().notNull(),
  status: text().$type<RunTraceSpanStatus>().notNull(),
  startedAt: text("started_at").notNull(),
  durationMs: integer("duration_ms"),
  stepIndex: integer("step_index"),
  inputTokens: integer("input_tokens"),
  outputTokens: integer("output_tokens"),
  finishReason: text("finish_reason"),
  toolCallId: text("tool_call_id"),
  toolName: text("tool_name"),
  approvalWaitMs: integer("approval_wait_ms"),
  error: text(),
}, (table) => [index("run_trace_spans_run_id_id").on(table.runId, table.id)]);

export const compactionCheckpoints = sqliteTable("compaction_checkpoints", {
  id: text().primaryKey(),
  conversationId: text("conversation_id").notNull().references(() => conversations.id, { onDelete: "cascade" }),
  runId: text("run_id").notNull().references(() => runs.id, { onDelete: "cascade" }),
  boundaryMessageId: text("boundary_message_id").notNull().references(() => messages.id, { onDelete: "cascade" }),
  boundaryPosition: integer("boundary_position").notNull(),
  coveredMessageCount: integer("covered_message_count").notNull(),
  summary: text().notNull(),
  summaryTokens: integer("summary_tokens").notNull(),
  previousCheckpointId: text("previous_checkpoint_id").references((): AnySQLiteColumn => compactionCheckpoints.id),
  createdAt: text("created_at").notNull(),
}, (table) => [index("compaction_checkpoints_conversation_boundary").on(table.conversationId, table.boundaryPosition)]);

export const runEvents = sqliteTable("run_events", {
  runId: text("run_id").notNull().references(() => runs.id, { onDelete: "cascade" }),
  seq: integer().notNull(),
  chunk: text({ mode: "json" }).$type<UIMessageChunk>().notNull(),
}, (table) => [primaryKey({ columns: [table.runId, table.seq] })]);

export const artifacts = sqliteTable("artifacts", {
  id: text().primaryKey(),
  conversationId: text("conversation_id").notNull().references(() => conversations.id, { onDelete: "cascade" }),
  kind: text().$type<ArtifactKind>().notNull(),
  language: text(),
  currentVersion: integer("current_version").notNull(),
  createdAt: text("created_at").notNull(),
  updatedAt: text("updated_at").notNull(),
}, (table) => [index("artifacts_conversation").on(table.conversationId)]);

export const artifactVersions = sqliteTable("artifact_versions", {
  artifactId: text("artifact_id").notNull().references(() => artifacts.id, { onDelete: "cascade" }),
  version: integer().notNull(),
  title: text().notNull(),
  content: text().notNull(),
  contentHash: text("content_hash").notNull(),
  createdAt: text("created_at").notNull(),
}, (table) => [primaryKey({ columns: [table.artifactId, table.version] })]);

export const approvals = sqliteTable("approvals", {
  id: text().primaryKey(),
  conversationId: text("conversation_id").notNull().references(() => conversations.id, { onDelete: "cascade" }),
  runId: text("run_id").notNull().references(() => runs.id, { onDelete: "cascade" }),
  kind: text().$type<ApprovalKind>().notNull(),
  status: text().$type<ApprovalStatus>().notNull(),
  artifactId: text("artifact_id").references(() => artifacts.id, { onDelete: "cascade" }),
  targetVersion: integer("target_version"),
  libraryItemId: text("library_item_id"),
  libraryItemTitle: text("library_item_title"),
  toolCallId: text("tool_call_id"),
  toolName: text("tool_name"),
  toolServerId: text("tool_server_id"),
  toolServerName: text("tool_server_name"),
  toolDisplayName: text("tool_display_name"),
  toolInput: text("tool_input"),
  createdAt: text("created_at").notNull(),
  decidedAt: text("decided_at"),
}, (table) => [index("approvals_conversation").on(table.conversationId)]);

export const libraryItems = sqliteTable("library_items", {
  id: text().primaryKey(),
  approvalId: text("approval_id").notNull().unique(),
  sourceConversationId: text("source_conversation_id").references(() => conversations.id, { onDelete: "set null" }),
  kind: text().$type<ArtifactKind>().notNull(),
  language: text(),
  version: integer().notNull(),
  contentHash: text("content_hash").notNull(),
  title: text().notNull(),
  content: text().notNull(),
  createdAt: text("created_at").notNull(),
});

export const approvalReceipts = sqliteTable("approval_receipts", {
  approvalId: text("approval_id").notNull().references(() => approvals.id, { onDelete: "cascade" }),
  key: text().notNull(),
  fingerprint: text().notNull(),
  result: text({ mode: "json" }).$type<ApprovalResult>().notNull(),
}, (table) => [primaryKey({ columns: [table.approvalId, table.key] })]);
