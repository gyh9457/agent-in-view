import { randomUUID } from "node:crypto";
import type Database from "better-sqlite3";
import { and, asc, desc, eq, gt, isNull, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/better-sqlite3";
import type { UIMessage, UIMessageChunk } from "ai";
import type { Run, RunStatus } from "./contracts";
import { createApprovalStore } from "./approval-store";
import { createArtifactStore } from "./artifact-store";
import { RequestError } from "./http";
import { approvals, conversations, messages, runs, runEvents } from "./schema";

export function createStore(sqlite: Database.Database) {
  const db = drizzle(sqlite);
  type Transaction = Parameters<Parameters<typeof db.transaction>[0]>[0];

  function getConversation(id: string) {
    const conversation = db.select().from(conversations).where(eq(conversations.id, id)).get();
    if (!conversation) throw new RequestError(404, "找不到此会话。");
    return conversation;
  }

  function getRun(id: string) {
    const run = db.select().from(runs).where(eq(runs.id, id)).get();
    if (!run) throw new RequestError(404, "找不到此执行轮次。");
    return run;
  }

  function addUserMessage(tx: Transaction, id: string, text: string, messageId: string = randomUUID()) {
    if (tx.select({ id: messages.id }).from(messages).where(eq(messages.id, messageId)).get()) {
      throw new RequestError(409, "这条消息已存在，请恢复会话。");
    }
    tx.insert(messages).values({
      id: messageId, conversationId: id,
      message: { id: messageId, role: "user", parts: [{ type: "text", text }] },
    }).run();
  }

  function startRun(tx: Transaction, id: string, retry = false) {
    const runId = randomUUID();
    const now = new Date().toISOString();
    const update = tx.update(conversations).set({ activeRunId: runId, updatedAt: now })
      .where(and(eq(conversations.id, id), isNull(conversations.activeRunId))).run();
    if (update.changes === 0) {
      getConversation(id);
      throw new RequestError(409, "此会话已有执行中的轮次。");
    }
    return tx.insert(runs).values({ id: runId, conversationId: id, status: "running", retry, createdAt: now }).returning().get();
  }

  function events(runId: string, afterSeq: number) {
    return db.select().from(runEvents).where(and(eq(runEvents.runId, runId), gt(runEvents.seq, afterSeq)))
      .orderBy(asc(runEvents.seq)).all();
  }

  const artifactStore = createArtifactStore(db);
  const approvalStore = createApprovalStore(db);
  return {
    ...approvalStore,
    ...artifactStore,
    list() {
      return db.select().from(conversations).orderBy(desc(conversations.updatedAt), desc(conversations.id)).all();
    },
    create(firstMessage: string) {
      return db.transaction((tx) => {
        const id = randomUUID();
        const now = new Date().toISOString();
        const conversation = tx.insert(conversations).values({
          id, title: Array.from(firstMessage).slice(0, 30).join(""), createdAt: now, updatedAt: now,
        }).returning().get();
        addUserMessage(tx, id, firstMessage);
        const run = startRun(tx, id);
        return { conversation: { ...conversation, activeRunId: run.id }, run };
      }, { behavior: "immediate" });
    },
    getRun,
    getConversation,
    begin(id: string, text?: string, messageId?: string) {
      return db.transaction((tx) => {
        if (text === undefined) {
          const last = tx.select().from(runs).where(eq(runs.conversationId, id)).orderBy(desc(sql`rowid`)).get();
          if (last?.status !== "failed" && last?.status !== "stopped") {
            throw new RequestError(409, "此会话没有可重试的执行轮次。");
          }
        }
        const run = startRun(tx, id, text === undefined);
        if (text !== undefined) addUserMessage(tx, id, text, messageId);
        return run;
      }, { behavior: "immediate" });
    },
    append(runId: string, chunk: UIMessageChunk) {
      return db.transaction((tx) => {
        const { lastSeq } = tx.update(runs).set({ lastSeq: sql`${runs.lastSeq} + 1` })
          .where(eq(runs.id, runId)).returning({ lastSeq: runs.lastSeq }).get();
        return tx.insert(runEvents).values({ runId, seq: lastSeq, chunk }).returning().get();
      }, { behavior: "immediate" });
    },
    finish(run: Run, status: RunStatus, error: string | null, message?: UIMessage) {
      db.transaction((tx) => {
        const update = tx.update(conversations).set({ activeRunId: null })
          .where(and(eq(conversations.id, run.conversationId), eq(conversations.activeRunId, run.id))).run();
        if (!update.changes) return;
        tx.update(approvals).set({ status: "cancelled", decidedAt: new Date().toISOString() }).where(and(
          eq(approvals.runId, run.id), eq(approvals.kind, "tool_action"), eq(approvals.status, "pending"),
        )).run();
        if (message?.parts.length) {
          tx.insert(messages).values({ id: message.id, conversationId: run.conversationId, message }).run();
        }
        const { lastSeq } = tx.update(runs).set({ status, error, lastSeq: sql`${runs.lastSeq} + 1` })
          .where(eq(runs.id, run.id)).returning({ lastSeq: runs.lastSeq }).get();
        tx.insert(runEvents).values({ runId: run.id, seq: lastSeq, chunk: { type: "finish" } }).run();
      }, { behavior: "immediate" });
    },
    events,
    recentMessages(id: string) {
      return db.select({ value: messages.message }).from(messages)
        .where(eq(messages.conversationId, id)).orderBy(desc(messages.position)).limit(20).all()
        .reverse().map(({ value }) => value);
    },
    recover(id: string) {
      return db.transaction((tx) => {
        const conversation = getConversation(id);
        const lastRun = tx.select().from(runs).where(eq(runs.conversationId, id)).orderBy(desc(sql`rowid`)).get() ?? null;
        const activeRun = conversation.activeRunId && lastRun?.id === conversation.activeRunId ? lastRun : null;
        const history = tx.select({ value: messages.message }).from(messages)
          .where(eq(messages.conversationId, id)).orderBy(asc(messages.position)).all();
        return {
          conversation, activeRun, lastRun, lastSeq: lastRun?.lastSeq ?? 0,
          messages: history.map(({ value }) => value),
          artifacts: artifactStore.listArtifacts(id),
          approvals: approvalStore.listApprovals(id),
          prefix: activeRun ? events(activeRun.id, 0) : [],
        };
      });
    },
    rename(id: string, title: string) {
      getConversation(id);
      return db.update(conversations).set({ title, updatedAt: new Date().toISOString() }).where(eq(conversations.id, id)).returning().get();
    },
    remove(id: string) {
      db.transaction((tx) => {
        if (getConversation(id).activeRunId) throw new RequestError(409, "请先停止此会话的执行轮次。");
        tx.delete(conversations).where(eq(conversations.id, id)).run();
      }, { behavior: "immediate" });
    },
  };
}

export type ConversationStore = ReturnType<typeof createStore>;
