import { foreignKey, integer, primaryKey, sqliteTable, text } from "drizzle-orm/sqlite-core";
import type { ApprovalRequest, DecisionResult, Scenario, TaskMessage, TaskStatus, TaskStep } from "@/lib/task";

export const tasks = sqliteTable("tasks", {
  id: text().primaryKey(),
  scenario: text().$type<Scenario>().notNull(),
  status: text().$type<TaskStatus>().notNull(),
  activeRunId: text("active_run_id"),
  lastRunId: text("last_run_id"),
  retryOf: text("retry_of"),
  lastSeq: integer("last_seq").notNull(),
  steps: text({ mode: "json" }).$type<TaskStep[]>().notNull(),
  messages: text({ mode: "json" }).$type<TaskMessage[]>().notNull(),
  error: text(),
});

export const drafts = sqliteTable("draft_versions", {
  taskId: text("task_id").notNull().references(() => tasks.id),
  version: integer().notNull(),
  title: text().notNull(),
  markdown: text().notNull(),
  contentHash: text("content_hash").notNull(),
  createdAt: text("created_at").notNull(),
}, (table) => [primaryKey({ columns: [table.taskId, table.version] })]);

export const approvals = sqliteTable("approval_requests", {
  id: text().primaryKey(),
  taskId: text("task_id").notNull().unique().references(() => tasks.id),
  status: text().$type<ApprovalRequest["status"]>().notNull(),
  draftVersion: integer("draft_version").notNull(),
}, (table) => [foreignKey({
  columns: [table.taskId, table.draftVersion],
  foreignColumns: [drafts.taskId, drafts.version],
})]);

export const documents = sqliteTable("library_documents", {
  id: text().primaryKey(),
  taskId: text("task_id").notNull().unique().references(() => tasks.id),
  approvalId: text("approval_id").notNull().unique().references(() => approvals.id),
  draftVersion: integer("draft_version").notNull(),
  title: text().notNull(),
  markdown: text().notNull(),
  contentHash: text("content_hash").notNull(),
  createdAt: text("created_at").notNull(),
}, (table) => [foreignKey({
  columns: [table.taskId, table.draftVersion],
  foreignColumns: [drafts.taskId, drafts.version],
})]);

export const receipts = sqliteTable("approval_receipts", {
  approvalId: text("approval_id").notNull().references(() => approvals.id),
  key: text().notNull(),
  fingerprint: text().notNull(),
  result: text({ mode: "json" }).$type<DecisionResult>().notNull(),
}, (table) => [primaryKey({ columns: [table.approvalId, table.key] })]);
