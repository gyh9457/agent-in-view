import { randomUUID } from "node:crypto";
import type Database from "better-sqlite3";
import { and, asc, desc, eq, gt, lt, isNull, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/better-sqlite3";
import type { UIMessage, UIMessageChunk } from "ai";
import type { BranchInput, Run, RunStatus } from "./contracts";
import { createApprovalStore } from "./approval-store";
import { createArtifactStore } from "./artifact-store";
import { RequestError } from "./http";
import { approvals, conversations, messages, runs, runEvents } from "./schema";

function conversationTitle(text: string) {
  return Array.from(text).slice(0, 30).join("");
}

export function createStore(sqlite: Database.Database) {
  const db = drizzle(sqlite);
  type Transaction = Parameters<Parameters<typeof db.transaction>[0]>[0];

  function getConversation(id: string) {
    const conversation = db.select().from(conversations).where(eq(conversations.id, id)).get();
    if (!conversation) throw new RequestError(404, "找不到此会话。");
    return conversation;
  }

  function readBranchSource(parentId: string, input: BranchInput) {
    const parent = getConversation(parentId);
    const source = db.select().from(messages).where(and(
      eq(messages.conversationId, parentId), eq(messages.id, input.sourceMessageId),
    )).get();
    if (!source) throw new RequestError(404, "找不到此消息。");
    const expectedRole = input.kind === "edit" ? "user" : "assistant";
    if (source.message.role !== expectedRole) {
      throw new RequestError(400, input.kind === "edit" ? "只能编辑用户消息。" : "只能重新生成助手消息。");
    }

    const history = db.select({ value: messages.message }).from(messages).where(and(
      eq(messages.conversationId, parentId), lt(messages.position, source.position),
    )).orderBy(asc(messages.position)).all().map(({ value }) => value);
    const lastUser = input.kind === "regenerate" ? history.findLastIndex(({ role }) => role === "user") : -1;
    if (input.kind === "regenerate" && lastUser === -1) throw new RequestError(400, "此回复之前没有用户消息。");
    const prefix = input.kind === "regenerate" ? history.slice(0, lastUser + 1) : history;
    return { parent, source, prefix };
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

  const { inheritArtifacts, ...artifactStore } = createArtifactStore(db);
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
          id, title: conversationTitle(firstMessage), createdAt: now, updatedAt: now,
        }).returning().get();
        addUserMessage(tx, id, firstMessage);
        const run = startRun(tx, id);
        return { conversation: { ...conversation, activeRunId: run.id }, run };
      }, { behavior: "immediate" });
    },
    validateBranch(parentId: string, input: BranchInput) {
      readBranchSource(parentId, input);
    },
    branch(parentId: string, input: BranchInput) {
      return db.transaction((tx) => {
        const { parent, source, prefix } = readBranchSource(parentId, input);
        const id = randomUUID();
        const now = new Date().toISOString();
        const conversation = tx.insert(conversations).values({
          id, title: input.kind === "edit" ? conversationTitle(input.text) : parent.title,
          createdAt: now, updatedAt: now,
          parentConversationId: parentId, branchSourceMessageId: source.id, branchKind: input.kind,
        }).returning().get();
        for (const value of inheritArtifacts(tx, parentId, id, prefix)) {
          const messageId = randomUUID();
          tx.insert(messages).values({
            id: messageId, conversationId: id, message: { ...value, id: messageId },
          }).run();
        }
        if (input.kind === "edit") addUserMessage(tx, id, input.text);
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
        const history = tx.select({ value: messages.message, runId: runs.id }).from(messages)
          .leftJoin(runs, and(eq(runs.id, messages.id), eq(runs.conversationId, messages.conversationId)))
          .where(eq(messages.conversationId, id)).orderBy(asc(messages.position)).all();
        // Copied assistant messages have fresh IDs and no matching run in this branch.
        const inheritedAssistantMessageIds = conversation.branchKind ? history
          .filter(({ value, runId }) => value.role === "assistant" && runId === null)
          .map(({ value }) => value.id) : [];
        const parentConversation = conversation.parentConversationId
          ? tx.select({ id: conversations.id, title: conversations.title }).from(conversations)
            .where(eq(conversations.id, conversation.parentConversationId)).get() ?? null
          : null;
        const branches = tx.select({
          id: conversations.id, title: conversations.title, branchSourceMessageId: conversations.branchSourceMessageId,
          branchKind: conversations.branchKind, activeRunId: conversations.activeRunId, createdAt: conversations.createdAt,
        }).from(conversations).where(eq(conversations.parentConversationId, id))
          .orderBy(asc(conversations.createdAt), asc(conversations.id)).all();
        return {
          conversation, parentConversation, branches, activeRun, lastRun, lastSeq: lastRun?.lastSeq ?? 0,
          messages: history.map(({ value }) => value),
          inheritedAssistantMessageIds,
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
