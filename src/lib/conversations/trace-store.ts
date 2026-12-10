import { and, asc, eq, getTableColumns, inArray, sql } from "drizzle-orm";
import type { BetterSQLite3Database } from "drizzle-orm/better-sqlite3";
import type { RunTraceAttempt, RunTraceDetail, RunTraceSpan, RunTraceSummary } from "./contracts";
import { RequestError } from "./http";
import { approvals, runs, runTraceSpans } from "./schema";

type TraceQuery = BetterSQLite3Database;
export type TraceStart = Pick<RunTraceSpan, "kind"> & Partial<Pick<RunTraceSpan, "stepIndex" | "toolCallId" | "toolName">>;
export type TraceResult = Pick<RunTraceSpan, "status"> & Partial<Pick<RunTraceSpan,
  "durationMs" | "inputTokens" | "outputTokens" | "finishReason" | "approvalWaitMs" | "error"
>>;

export function elapsed(start: string, end = new Date().toISOString()) {
  return Math.max(0, Date.parse(end) - Date.parse(start));
}

export function traceSummary(run: typeof runs.$inferSelect): RunTraceSummary {
  const { id: runId, modelId, modelLabel, status, error, stepCount, durationMs, inputTokens, outputTokens, retryCount, retryOfRunId } = run;
  return {
    runId, modelId, modelLabel, status, error, stepCount, inputTokens, outputTokens, retryCount, retryOfRunId,
    durationMs: status === "running" || status === "awaiting_approval" ? elapsed(run.createdAt) : durationMs,
  };
}

export function startTraceSpan(db: TraceQuery, runId: string, input: TraceStart) {
  const span = db.insert(runTraceSpans).values({
    runId, ...input, status: "running", startedAt: new Date().toISOString(),
  }).returning().get();
  if (input.kind === "step") {
    db.update(runs).set({ stepCount: sql`${runs.stepCount} + 1` }).where(eq(runs.id, runId)).run();
  }
  return span;
}

export function updateTraceSpan(db: TraceQuery, runId: string, id: number, result: TraceResult) {
  const pending = and(eq(runTraceSpans.runId, runId), eq(runTraceSpans.id, id),
    inArray(runTraceSpans.status, ["running", "awaiting_approval"]));
  const span = db.select().from(runTraceSpans).where(pending).get();
  if (!span) return false;
  db.update(runTraceSpans).set({
    ...result,
    durationMs: result.status === "awaiting_approval" ? null : result.durationMs ?? elapsed(span.startedAt),
  }).where(pending).run();
  if (result.inputTokens != null || result.outputTokens != null) {
    db.update(runs).set({
      inputTokens: result.inputTokens == null ? undefined : sql`coalesce(${runs.inputTokens}, 0) + ${result.inputTokens}`,
      outputTokens: result.outputTokens == null ? undefined : sql`coalesce(${runs.outputTokens}, 0) + ${result.outputTokens}`,
    }).where(eq(runs.id, runId)).run();
  }
  return true;
}

export function settleApprovalSpan(db: TraceQuery, runId: string, toolCallId: string | null,
  status: "approved" | "rejected", approvalCreatedAt: string, decidedAt: string,
) {
  if (!toolCallId) return false;
  const span = db.select().from(runTraceSpans).where(and(
    eq(runTraceSpans.runId, runId), eq(runTraceSpans.toolCallId, toolCallId),
    eq(runTraceSpans.status, "awaiting_approval"),
  )).get();
  if (!span) return false;
  return updateTraceSpan(db, runId, span.id, {
    status, durationMs: elapsed(span.startedAt, decidedAt), approvalWaitMs: elapsed(approvalCreatedAt, decidedAt),
  });
}

export function closeOpenSpans(db: TraceQuery, runId: string, completedAt: string, stopped: boolean, error: string | null) {
  const pending = db.select().from(runTraceSpans).where(and(eq(runTraceSpans.runId, runId),
    inArray(runTraceSpans.status, ["running", "awaiting_approval"]))).all();
  for (const span of pending) {
    const approval = span.status === "awaiting_approval" && span.toolCallId
      ? db.select().from(approvals).where(and(eq(approvals.runId, runId), eq(approvals.toolCallId, span.toolCallId))).get()
      : undefined;
    const end = approval?.decidedAt ?? completedAt;
    const decided = approval?.status === "approved" || approval?.status === "rejected" ? approval.status : null;
    updateTraceSpan(db, runId, span.id, {
      status: decided ?? (stopped ? "stopped" : "failed"),
      durationMs: elapsed(span.startedAt, end),
      approvalWaitMs: approval ? elapsed(approval.createdAt, end) : null,
      error: decided || stopped ? null : error ?? "执行阶段未完成。",
    });
  }
}

export function readTrace(db: TraceQuery, conversationId: string, runId: string): RunTraceDetail {
  function find(id: string) {
    return db.select().from(runs).where(and(eq(runs.id, id), eq(runs.conversationId, conversationId))).get();
  }

  function spans(id: string) {
    const { runId: runReference, ...fields } = getTableColumns(runTraceSpans);
    return db.select(fields).from(runTraceSpans).where(eq(runReference, id)).orderBy(asc(runTraceSpans.id)).all();
  }

  const run = find(runId);
  if (!run) throw new RequestError(404, "找不到此执行轮次。");
  const priorAttempts: RunTraceAttempt[] = [];
  for (let priorId = run.retryOfRunId; priorId;) {
    const prior = find(priorId);
    if (!prior) break;
    priorAttempts.push({ ...traceSummary(prior), spans: spans(priorId) });
    priorId = prior.retryOfRunId;
  }
  return { summary: traceSummary(run), spans: spans(runId), priorAttempts };
}
