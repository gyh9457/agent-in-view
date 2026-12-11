import { randomUUID } from "node:crypto";
import { and, desc, eq, or, sql } from "drizzle-orm";
import type { BetterSQLite3Database } from "drizzle-orm/better-sqlite3";
import { approvalFingerprint, type ApprovalResult, type DecisionInput, type Run } from "./contracts";
import { RequestError } from "./http";
import { approvals, approvalReceipts, artifacts, artifactVersions, libraryItems, runs } from "./schema";

import { settleApprovalSpan, updateTraceSpan } from "./trace-store";

type Transaction = Parameters<Parameters<BetterSQLite3Database["transaction"]>[0]>[0];
type ToolApprovalRequest = {
  toolCallId: string; toolName: string; serverId: string; serverName: string; displayName: string; input: unknown;
};
const toolInputLimitBytes = 16_000;

export function createApprovalStore(db: BetterSQLite3Database, appendTraceEvent: (tx: Transaction, runId: string) => void) {
  function insertToolApproval(tx: Transaction, run: Run, spanId: number, fields: Pick<typeof approvals.$inferInsert,
    "toolCallId" | "toolName" | "toolServerId" | "toolServerName" | "toolDisplayName" | "toolInput" | "libraryItemId" | "libraryItemTitle"
  >) {
    const requested = tx.insert(approvals).values({
      id: randomUUID(), conversationId: run.conversationId, runId: run.id,
      kind: "tool_action", status: "pending", createdAt: new Date().toISOString(), ...fields,
    }).returning().get();
    tx.update(runs).set({ status: "awaiting_approval" }).where(eq(runs.id, run.id)).run();
    if (updateTraceSpan(tx, run.id, spanId, { status: "awaiting_approval" })) appendTraceEvent(tx, run.id);
    return requested;
  }

  function listLibrary(query: string, limit?: number) {
    const keyword = query.toLowerCase();
    const byKeyword = db.select().from(libraryItems).where(or(
      sql`instr(lower(${libraryItems.title}), ${keyword}) > 0`,
      sql`instr(lower(${libraryItems.content}), ${keyword}) > 0`,
    )).orderBy(desc(libraryItems.createdAt), desc(libraryItems.id));
    return (limit === undefined ? byKeyword : byKeyword.limit(limit)).all();
  }

  return {
    listLibrary,
    listApprovals(conversationId: string) {
      return db.select().from(approvals).where(eq(approvals.conversationId, conversationId))
        .orderBy(desc(sql`rowid`)).all();
    },
    requestDelete(run: Run, toolCallId: string, libraryItemId: string, spanId: number) {
      return db.transaction((tx) => {
        const item = tx.select().from(libraryItems).where(eq(libraryItems.id, libraryItemId)).get();
        if (!item) throw new RequestError(404, "找不到要删除的资料库条目。");
        return insertToolApproval(tx, run, spanId, {
          toolCallId, toolName: "deleteLibraryItem", libraryItemId, libraryItemTitle: item.title,
        });
      }, { behavior: "immediate" });
    },
    requestToolApproval(run: Run, request: ToolApprovalRequest, spanId: number) {
      if (typeof request.input !== "object" || request.input === null || Array.isArray(request.input)) {
        throw new RequestError(400, "工具审批参数必须是 JSON 对象。");
      }
      const toolInput = JSON.stringify(request.input);
      if (Buffer.byteLength(toolInput) > toolInputLimitBytes) {
        throw new RequestError(400, "工具审批参数过长。");
      }
      return db.transaction((tx) => insertToolApproval(tx, run, spanId, {
        toolCallId: request.toolCallId, toolName: request.toolName, toolInput,
        toolServerId: request.serverId, toolServerName: request.serverName, toolDisplayName: request.displayName,
      }), { behavior: "immediate" });
    },
    getToolApprovals(runId: string) {
      return db.select().from(approvals).where(and(eq(approvals.runId, runId), eq(approvals.kind, "tool_action")))
        .orderBy(sql`rowid`).all();
    },
    requestPublish(run: Run, artifactId: string) {
      return db.transaction((tx) => {
        const artifact = tx.select().from(artifacts).where(and(
          eq(artifacts.id, artifactId), eq(artifacts.conversationId, run.conversationId),
        )).get();
        if (!artifact) throw new RequestError(404, "找不到此产物。");
        const pending = tx.select().from(approvals).where(and(
          eq(approvals.artifactId, artifactId), eq(approvals.status, "pending"),
        )).get();
        if (pending) return pending;
        return tx.insert(approvals).values({
          id: randomUUID(), conversationId: run.conversationId, runId: run.id,
          kind: "publish_artifact", status: "pending", artifactId, targetVersion: artifact.currentVersion,
          createdAt: new Date().toISOString(),
        }).returning().get();
      }, { behavior: "immediate" });
    },
    decide(conversationId: string, approvalId: string, input: DecisionInput): ApprovalResult {
      return db.transaction((tx) => {
        const approval = tx.select().from(approvals).where(and(
          eq(approvals.id, approvalId), eq(approvals.conversationId, conversationId),
        )).get();
        if (!approval) throw new RequestError(404, "找不到此审批。");
        const { decision, version, contentHash, idempotencyKey } = input;
        const fingerprint = approvalFingerprint(decision, version, contentHash);
        const prior = tx.select().from(approvalReceipts).where(and(
          eq(approvalReceipts.approvalId, approvalId), eq(approvalReceipts.key, idempotencyKey),
        )).get();
        if (prior) {
          if (prior.fingerprint !== fingerprint) throw new RequestError(409, "此幂等键已用于其他参数。");
          return prior.result;
        }
        const hasVersionBinding = version !== undefined || contentHash !== undefined;
        if (approval.kind === "tool_action" && approval.toolServerId && hasVersionBinding) {
          throw new RequestError(400, "工具审批参数无效。");
        }
        const record = (result: ApprovalResult) => {
          tx.insert(approvalReceipts).values({ approvalId, key: idempotencyKey, fingerprint, result }).run();
          return result;
        };
        if (approval.status !== "pending") {
          const existing = tx.select().from(approvalReceipts).where(eq(approvalReceipts.approvalId, approvalId)).get();
          if (!existing || existing.fingerprint !== fingerprint) throw new RequestError(409, "此审批已处理。");
          return record(existing.result);
        }
        if (approval.kind === "tool_action") {
          const { libraryItemId, toolCallId, toolName, toolServerId } = approval;
          if (hasVersionBinding) {
            throw new RequestError(400, "工具审批参数无效。");
          }
          const tool = toolCallId && toolName && toolServerId ? { toolCallId, toolName, toolServerId } : null;
          if (!libraryItemId && !tool) throw new RequestError(400, "工具审批参数无效。");
          const run = tx.select().from(runs).where(eq(runs.id, approval.runId)).get();
          if (run?.status !== "awaiting_approval") throw new RequestError(409, "此轮次已不再等待审批。");
          const status = decision === "approve" ? "approved" : "rejected";
          if (status === "approved" && libraryItemId) tx.delete(libraryItems).where(eq(libraryItems.id, libraryItemId)).run();
          const decidedAt = new Date().toISOString();
          tx.update(approvals).set({ status, decidedAt }).where(eq(approvals.id, approvalId)).run();
          const pending = tx.select({ id: approvals.id }).from(approvals).where(and(
            eq(approvals.runId, run.id), eq(approvals.kind, "tool_action"), eq(approvals.status, "pending"),
          )).get();
          if (!pending) tx.update(runs).set({ status: "running" }).where(eq(runs.id, run.id)).run();
          if (settleApprovalSpan(tx, run.id, approval.toolCallId, status, approval.createdAt, decidedAt)) {
            appendTraceEvent(tx, run.id);
          }
          return record(!libraryItemId && tool ? { status, ...tool } : { status, libraryItemId });
        }
        if (!approval.artifactId || version === undefined || contentHash === undefined) {
          throw new RequestError(400, "发布审批需要指定版本和内容哈希。");
        }
        const artifact = tx.select().from(artifacts).where(eq(artifacts.id, approval.artifactId)).get();
        const reviewed = tx.select().from(artifactVersions).where(and(
          eq(artifactVersions.artifactId, approval.artifactId), eq(artifactVersions.version, version),
        )).get();
        if (!artifact || artifact.currentVersion !== version || approval.targetVersion !== version || reviewed?.contentHash !== contentHash) {
          throw new RequestError(409, "产物版本已变更。请核验最新版本后重新审批。");
        }
        const decidedAt = new Date().toISOString();
        const status = decision === "approve" ? "approved" : "rejected";
        const libraryItemId = decision === "approve" ? randomUUID() : null;
        if (libraryItemId) {
          tx.insert(libraryItems).values({
            id: libraryItemId, approvalId, sourceConversationId: conversationId,
            kind: artifact.kind, language: artifact.language, version, contentHash,
            title: reviewed.title, content: reviewed.content, createdAt: decidedAt,
          }).run();
        }
        tx.update(approvals).set({ status, decidedAt }).where(eq(approvals.id, approvalId)).run();
        return record({ status, libraryItemId });
      }, { behavior: "immediate" });
    },
  };
}
