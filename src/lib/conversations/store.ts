import { randomUUID } from "node:crypto";
import type Database from "better-sqlite3";
import { and, asc, desc, eq, getTableColumns, gt, lt, lte, isNotNull, isNull, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/better-sqlite3";
import type { UIMessage, UIMessageChunk } from "ai";
import type { AttachmentPart, BranchInput, CompactionCheckpoint, CompactionEvent, ConversationListItem, ModelProfileMetadata, Run, RunStatus } from "./contracts";
import { createApprovalStore } from "./approval-store";
import { createArtifactStore } from "./artifact-store";
import { attachmentReference, createAttachmentStore } from "./attachment-store";
import { RequestError } from "./http";
import type { ModelProfile } from "./model-profiles";
import { estimateTokens, type InputTokenCalibration } from "./context-budget";
import { closeOpenSpans, elapsed, readTrace, startTraceSpan, traceSummary, updateTraceSpan, type TraceResult, type TraceStart } from "./trace-store";
import { approvals, compactionCheckpoints, conversations, messages, runs, runEvents } from "./schema";

function conversationTitle(text: string) {
  return Array.from(text).slice(0, 30).join("");
}

function messageSnippet(text: string, offset: number, query: string) {
  const characters = Array.from(text);
  const end = offset + Array.from(query).length;
  const before = Array.from(characters.slice(0, offset).join("").replace(/\s+/g, " ").trimStart());
  const after = Array.from(characters.slice(end).join("").replace(/\s+/g, " ").trimEnd());
  const snippet = [...before.slice(-40), ...characters.slice(offset, end), ...after.slice(0, 40)]
    .join("").replace(/\s+/g, " ").trim();
  return (before.length > 40 ? "..." : "") + snippet + (after.length > 40 ? "..." : "");
}

export function createStore(sqlite: Database.Database) {
  const db = drizzle(sqlite);
  const attachmentStore = createAttachmentStore(db, sqlite.memory ? ":memory:" : sqlite.name);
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

    const history = db.select().from(messages).where(and(
      eq(messages.conversationId, parentId), lt(messages.position, source.position),
    )).orderBy(asc(messages.position)).all();
    const lastUser = input.kind === "regenerate" ? history.findLastIndex(({ message }) => message.role === "user") : -1;
    if (input.kind === "regenerate" && lastUser === -1) throw new RequestError(400, "此回复之前没有用户消息。");
    const prefix = input.kind === "regenerate" ? history.slice(0, lastUser + 1) : history;
    const attachments = input.kind === "edit" ? attachmentParts(input.attachmentIds) : [];
    return { parent, source, prefix, attachments };
  }

  function getRun(id: string) {
    const run = db.select().from(runs).where(eq(runs.id, id)).get();
    if (!run) throw new RequestError(404, "找不到此执行轮次。");
    return run;
  }

  function attachmentParts(ids: string[] = []): AttachmentPart[] {
    return ids.map((id) => {
      const row = attachmentStore.get(id);
      if (!row) throw new RequestError(400, "找不到消息中的附件。");
      return { type: "data-attachment", data: attachmentReference(row) };
    });
  }

  function addUserMessage(tx: Transaction, id: string, text: string, messageId: string = randomUUID(), attachments: AttachmentPart[] = []) {
    if (tx.select({ id: messages.id }).from(messages).where(eq(messages.id, messageId)).get()) {
      throw new RequestError(409, "这条消息已存在，请恢复会话。");
    }
    const parts: UIMessage["parts"] = text ? [{ type: "text", text }, ...attachments] : attachments;
    tx.insert(messages).values({ id: messageId, conversationId: id, message: { id: messageId, role: "user", parts } }).run();
  }

  function startRun(tx: Transaction, id: string, profile?: ModelProfileMetadata, prior?: typeof runs.$inferSelect) {
    const runId = randomUUID();
    const now = new Date().toISOString();
    const update = tx.update(conversations).set({ activeRunId: runId, updatedAt: now, modelId: profile?.id })
      .where(and(eq(conversations.id, id), isNull(conversations.activeRunId))).run();
    if (update.changes === 0) {
      getConversation(id);
      throw new RequestError(409, "此会话已有执行中的轮次。");
    }
    return tx.insert(runs).values({
      id: runId, conversationId: id, status: "running", retry: Boolean(prior), createdAt: now,
      retryOfRunId: prior?.id, retryCount: prior ? prior.retryCount + 1 : 0,
      modelId: profile?.id, modelLabel: profile?.label, modelContextWindow: profile?.contextWindow,
      modelSupportsVision: profile?.supportsVision,
    }).returning().get();
  }

  function events(runId: string, afterSeq: number) {
    return db.select().from(runEvents).where(and(eq(runEvents.runId, runId), gt(runEvents.seq, afterSeq)))
      .orderBy(asc(runEvents.seq)).all();
  }

  function appendEvent(tx: Transaction, runId: string, chunk: UIMessageChunk) {
    const { lastSeq } = tx.update(runs).set({ lastSeq: sql`${runs.lastSeq} + 1` })
      .where(eq(runs.id, runId)).returning({ lastSeq: runs.lastSeq }).get();
    return tx.insert(runEvents).values({ runId, seq: lastSeq, chunk }).returning().get();
  }

  function appendTraceEvent(tx: Transaction, runId: string) {
    const run = tx.select().from(runs).where(eq(runs.id, runId)).get();
    if (run) appendEvent(tx, runId, { type: "data-trace", data: traceSummary(run), transient: true });
  }

  function checkpoints(id: string) {
    return db.select().from(compactionCheckpoints).where(eq(compactionCheckpoints.conversationId, id))
      .orderBy(asc(compactionCheckpoints.boundaryPosition)).all();
  }

  const { inheritArtifacts, ...artifactStore } = createArtifactStore(db);
  const approvalStore = createApprovalStore(db, appendTraceEvent);
  return {
    ...approvalStore,
    ...artifactStore,
    attachments: attachmentStore,
    attachmentParts,
    list() {
      return db.select().from(conversations).orderBy(desc(conversations.updatedAt), desc(conversations.id)).all();
    },
    search(query: string): ConversationListItem[] {
      const partText = sql`json_extract(part.value, '$.text')`;
      const matchPosition = sql`instr(lower(${partText}), lower(${query}))`;
      const titleMatches = sql<number>`instr(lower(${conversations.title}), lower(${query}))`;
      const matches = db.select({
        ...getTableColumns(conversations),
        titleMatches,
        messageMatch: sql<string | null>`CASE WHEN ${titleMatches} = 0 THEN (
          SELECT json_array(${partText}, ${matchPosition})
          FROM ${messages}, json_each(${messages.message}, '$.parts') AS part
          WHERE ${messages.conversationId} = ${conversations}."id"
            AND json_extract(${messages.message}, '$.role') IN ('user', 'assistant')
            AND json_extract(part.value, '$.type') = 'text'
            AND ${matchPosition} > 0
          ORDER BY ${messages.position}, part.key
          LIMIT 1
        ) END`,
      }).from(conversations).orderBy(desc(conversations.updatedAt), desc(conversations.id)).all();

      return matches.flatMap<ConversationListItem>(({ titleMatches, messageMatch, ...conversation }) => {
        if (titleMatches) return [{ ...conversation, matchSource: "title" }];
        if (!messageMatch) return [];
        const [text, position] = JSON.parse(messageMatch) as [string, number];
        return [{ ...conversation, matchSource: "message", matchSnippet: messageSnippet(text, position - 1, query) }];
      });
    },
    create(firstMessage: string, attachments: AttachmentPart[] = [], profile?: ModelProfileMetadata) {
      return db.transaction((tx) => {
        const id = randomUUID();
        const now = new Date().toISOString();
        const conversation = tx.insert(conversations).values({
          id, modelId: profile?.id, title: conversationTitle(firstMessage || attachments[0]?.data.filename || ""), createdAt: now, updatedAt: now,
        }).returning().get();
        addUserMessage(tx, id, firstMessage, undefined, attachments);
        const run = startRun(tx, id, profile);
        return { conversation: { ...conversation, activeRunId: run.id }, run };
      }, { behavior: "immediate" });
    },
    branch(parentId: string, input: BranchInput, resolveProfile?: (modelId: string | null) => ModelProfile) {
      return db.transaction((tx) => {
        const { parent, source, prefix, attachments } = readBranchSource(parentId, input);
        const profile = resolveProfile?.(input.modelId ?? parent.modelId);
        const id = randomUUID();
        const now = new Date().toISOString();
        const conversation = tx.insert(conversations).values({
          id, modelId: profile?.id ?? parent.modelId, title: input.kind === "edit" ? conversationTitle(input.text || attachments[0]?.data.filename || "") : parent.title,
          createdAt: now, updatedAt: now,
          parentConversationId: parentId, branchSourceMessageId: source.id, branchKind: input.kind,
        }).returning().get();
        const maxBoundaryPosition = input.kind === "regenerate"
          ? (prefix.at(-2)?.position ?? 0)
          : (prefix.at(-1)?.position ?? 0);
        const inherited = tx.select().from(compactionCheckpoints).where(and(
          eq(compactionCheckpoints.conversationId, parentId),
          lte(compactionCheckpoints.boundaryPosition, maxBoundaryPosition),
        )).orderBy(desc(compactionCheckpoints.boundaryPosition)).get();
        const { history, copies } = inheritArtifacts(tx, parentId, id, prefix.map(({ message }) => message));
        let boundary: { id: string; position: number } | undefined;
        for (const value of history) {
          const messageId = randomUUID();
          const copy = tx.insert(messages).values({
            id: messageId, conversationId: id, message: { ...value, id: messageId },
          }).returning({ id: messages.id, position: messages.position }).get();
          if (value.id === inherited?.boundaryMessageId) boundary = copy;
        }
        if (input.kind === "edit") addUserMessage(tx, id, input.text, undefined, attachments);
        const run = startRun(tx, id, profile);
        if (inherited && boundary) {
          let summary = inherited.summary;
          for (const [sourceId, copyId] of copies) summary = summary.replaceAll(sourceId, copyId);
          tx.insert(compactionCheckpoints).values({
            id: randomUUID(), conversationId: id, runId: run.id, createdAt: now,
            boundaryMessageId: boundary.id, boundaryPosition: boundary.position,
            coveredMessageCount: inherited.coveredMessageCount,
            summary, summaryTokens: estimateTokens(summary), previousCheckpointId: null,
          }).run();
        }
        return { conversation: { ...conversation, activeRunId: run.id }, run, profile };
      }, { behavior: "immediate" });
    },
    getRun,
    getConversation,
    begin(id: string, text?: string, messageId?: string, attachments: AttachmentPart[] = [], profile?: ModelProfileMetadata) {
      return db.transaction((tx) => {
        let prior: typeof runs.$inferSelect | undefined;
        if (text === undefined) {
          const last = tx.select().from(runs).where(eq(runs.conversationId, id)).orderBy(desc(sql`rowid`)).get();
          if (last?.status !== "failed" && last?.status !== "stopped") {
            throw new RequestError(409, "此会话没有可重试的执行轮次。");
          }
          prior = last;
        }
        const run = startRun(tx, id, profile, prior);
        if (text !== undefined) addUserMessage(tx, id, text, messageId, attachments);
        return run;
      }, { behavior: "immediate" });
    },
    append(runId: string, chunk: UIMessageChunk) {
      return db.transaction((tx) => appendEvent(tx, runId, chunk), { behavior: "immediate" });
    },
    startTrace(runId: string, input: TraceStart) {
      return db.transaction((tx) => {
        const span = startTraceSpan(tx, runId, input);
        appendTraceEvent(tx, runId);
        return span;
      }, { behavior: "immediate" });
    },
    updateTrace(runId: string, spanId: number, result: TraceResult) {
      db.transaction((tx) => {
        if (updateTraceSpan(tx, runId, spanId, result)) appendTraceEvent(tx, runId);
      }, { behavior: "immediate" });
    },
    trace(id: string, runId: string) {
      return db.transaction((tx) => readTrace(tx, id, runId));
    },
    completeCompaction(run: Run, checkpoint: Omit<CompactionCheckpoint, "id" | "conversationId" | "runId" | "createdAt">,
      trace?: { spanId: number; result: TraceResult },
    ) {
      return db.transaction((tx) => {
        const { summary, ...boundary } = checkpoint;
        const metadata = {
          ...boundary, id: randomUUID(), conversationId: run.conversationId, runId: run.id,
          createdAt: new Date().toISOString(),
        };
        const saved = { ...metadata, summary };
        tx.insert(compactionCheckpoints).values(saved).run();
        const data: CompactionEvent = { status: "completed", checkpoint: metadata };
        appendEvent(tx, run.id, { type: "data-compaction", data, transient: true });
        if (trace && updateTraceSpan(tx, run.id, trace.spanId, trace.result)) appendTraceEvent(tx, run.id);
        return saved;
      }, { behavior: "immediate" });
    },
    finish(run: Run, status: RunStatus, error: string | null, message?: UIMessage,
      usage?: InputTokenCalibration,
    ) {
      db.transaction((tx) => {
        const update = tx.update(conversations).set({ activeRunId: null })
          .where(and(eq(conversations.id, run.conversationId), eq(conversations.activeRunId, run.id))).run();
        if (!update.changes) return;
        const completedAt = new Date().toISOString();
        closeOpenSpans(tx, run.id, completedAt, status === "stopped", error);
        tx.update(approvals).set({ status: "cancelled", decidedAt: completedAt }).where(and(
          eq(approvals.runId, run.id), eq(approvals.kind, "tool_action"), eq(approvals.status, "pending"),
        )).run();
        if (message?.parts.length) {
          tx.insert(messages).values({ id: message.id, conversationId: run.conversationId, message }).run();
        }
        tx.update(runs).set({
          status, error, completedAt, durationMs: elapsed(run.createdAt, completedAt),
          calibrationInputTokens: usage?.inputTokens, estimatedInputTokens: usage?.estimatedInputTokens,
          inputTokens: usage ? sql`coalesce(${runs.inputTokens}, ${usage.inputTokens})` : undefined,
        }).where(eq(runs.id, run.id)).run();
        appendTraceEvent(tx, run.id);
        appendEvent(tx, run.id, { type: "finish" });
      }, { behavior: "immediate" });
    },
    events,
    checkpoints,
    contextMessages(id: string, afterPosition: number) {
      return db.select().from(messages)
        .where(and(eq(messages.conversationId, id), gt(messages.position, afterPosition)))
        .orderBy(asc(messages.position)).all();
    },
    contextCalibration(id: string, modelId: string | null, checkpointRunId?: string) {
      return db.select({
        inputTokens: sql<number | null>`coalesce(${runs.calibrationInputTokens}, ${runs.inputTokens})`,
        estimatedInputTokens: runs.estimatedInputTokens,
      })
        .from(runs).where(and(
          eq(runs.conversationId, id), eq(runs.status, "completed"), isNotNull(runs.estimatedInputTokens),
          modelId === null ? isNull(runs.modelId) : eq(runs.modelId, modelId),
          checkpointRunId ? sql`rowid >= (SELECT rowid FROM ${runs} WHERE id = ${checkpointRunId})` : undefined,
        )).orderBy(desc(sql`rowid`)).get();
    },
    recover(id: string) {
      return db.transaction((tx) => {
        const conversation = getConversation(id);
        const historyRuns = tx.select().from(runs).where(eq(runs.conversationId, id)).orderBy(desc(sql`rowid`)).all();
        const lastRun = historyRuns[0] ?? null;
        const activeRun = conversation.activeRunId && lastRun?.id === conversation.activeRunId ? lastRun : null;
        const compactionEvent = lastRun && tx.select({ chunk: runEvents.chunk }).from(runEvents)
          .where(and(eq(runEvents.runId, lastRun.id), sql`json_extract(${runEvents.chunk}, '$.type') = 'data-compaction'`))
          .orderBy(desc(runEvents.seq)).get();
        const compaction = compactionEvent?.chunk.type === "data-compaction" ? compactionEvent.chunk.data as CompactionEvent : null;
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
          conversation, parentConversation, branches, activeRun, lastRun, runTraces: historyRuns.map(traceSummary), lastSeq: lastRun?.lastSeq ?? 0,
          messages: history.map(({ value }) => value),
          compactionCheckpoints: checkpoints(id),
          lastCompaction: compaction?.status === "started" && !activeRun ? null : compaction,
          inheritedAssistantMessageIds,
          artifacts: artifactStore.listArtifacts(id),
          approvals: approvalStore.listApprovals(id),
          prefix: activeRun ? events(activeRun.id, 0) : [],
        };
      });
    },
    update(id: string, input: { title?: string; modelId?: string }) {
      return db.transaction((tx) => {
        const conversation = getConversation(id);
        if (input.modelId !== undefined && conversation.activeRunId) {
          throw new RequestError(409, "执行轮次结束后才能切换模型。");
        }
        return tx.update(conversations).set({ ...input, updatedAt: new Date().toISOString() })
          .where(eq(conversations.id, id)).returning().get();
      }, { behavior: "immediate" });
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
