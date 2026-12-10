import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, test, vi } from "vitest";
import { POST as create } from "@/app/api/conversations/route";
import { GET as detail, PATCH as update } from "@/app/api/conversations/[id]/route";
import { POST as chat } from "@/app/api/conversations/[id]/chat/route";
import { POST as retry } from "@/app/api/conversations/[id]/retry/route";
import { GET as stream } from "@/app/api/conversations/[id]/stream/route";
import { POST as decide } from "@/app/api/conversations/[id]/approvals/[approvalId]/route";
import { GET as trace } from "@/app/api/conversations/[id]/runs/[runId]/trace/route";
import { openConversationDatabase } from "@/lib/conversations/connection";
import { RunService } from "@/lib/conversations/run-service";
import { createStore } from "@/lib/conversations/store";

afterEach(() => vi.unstubAllEnvs());

const request = (body?: unknown) => new Request("http://local", body === undefined ? undefined : {
  method: "POST", body: JSON.stringify(body),
});
const route = (id: string) => ({ params: Promise.resolve({ id }) });
const recover = async (id: string) => (await detail(request(), route(id))).json();
const traceRoute = (id: string, runId: string) => ({ params: Promise.resolve({ id, runId }) });
const traceDetails = async (id: string, runId: string) => (await trace(request(), traceRoute(id, runId))).json();
const finish = async (id: string, runId: string) => (await stream(new Request(
  "http://local?runId=" + runId + "&afterSeq=0",
), route(id))).text();
const start = async (firstMessage: string) => (await create(request({ firstMessage }))).json();

test("streams and persists ordered model steps, tools and approval wait before and after restart", async () => {
  const directory = mkdtempSync(join(tmpdir(), "agent-in-view-trace-"));
  const filename = join(directory, "trace.db");
  vi.stubEnv("AGENT_IN_VIEW_DB", filename);
  vi.stubEnv("AGENT_IN_VIEW_TEST_MODEL", "1");
  try {
    const published = await start("publish plan");
    expect(await finish(published.id, published.activeRunId)).toContain('"type":"data-trace"');
    const { approvals, runTraces } = await recover(published.id);
    expect(runTraces[0]).toMatchObject({
      runId: published.activeRunId, status: "completed", stepCount: 3, outputTokens: 3, retryCount: 0,
    });
    expect(runTraces[0]).not.toHaveProperty("spans");

    const publish = approvals[0];
    const decision = await decide(request({
      decision: "approve", version: publish.targetVersion, contentHash: (await recover(published.id)).artifacts[0].contentHash,
      idempotencyKey: "trace-publish",
    }), { params: Promise.resolve({ id: published.id, approvalId: publish.id }) });
    const { libraryItemId } = await decision.json();
    const { id, activeRunId } = await start("delete item " + libraryItemId);
    await vi.waitFor(async () => {
      expect((await traceDetails(id, activeRunId)).spans).toEqual([
        expect.objectContaining({ kind: "step", stepIndex: 1, finishReason: "tool-calls", status: "completed" }),
        expect.objectContaining({ kind: "tool", toolName: "deleteLibraryItem", status: "awaiting_approval" }),
      ]);
    });
    const pending = await recover(id);
    expect((await update(request({ modelId: "test-small" }), route(id))).status).toBe(409);
    expect(pending.prefix.some(({ chunk }: { chunk: { type: string } }) => chunk.type === "data-trace")).toBe(true);
    expect((await trace(request(), traceRoute(published.id, activeRunId))).status).toBe(404);

    // Reopen the same database with a fresh execution registry while completed spans are already durable.
    const backup = join(directory, "restarted.db");
    const source = openConversationDatabase(filename);
    try {
      await source.backup(backup);
    } finally {
      source.close();
    }
    const reopened = openConversationDatabase(backup);
    try {
      const restarted = new RunService(createStore(reopened));
      const recovered = await restarted.recover(id);
      expect(recovered.runTraces[0]).toMatchObject({ status: "failed", stepCount: 1, outputTokens: 1 });
      expect(restarted.store.trace(id, activeRunId).spans).toEqual([
        expect.objectContaining({ kind: "step", status: "completed", outputTokens: 1 }),
        expect.objectContaining({ kind: "tool", status: "failed", approvalWaitMs: expect.any(Number) }),
      ]);
    } finally {
      reopened.close();
    }

    // Wake the original execution to release its in-process subscription after the simulated restart.
    const service = (await import("@/lib/conversations/runtime")).getService();
    await service.stop(id, activeRunId);
    await finish(id, activeRunId);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("records approval waits and compaction alongside successful model steps", async () => {
  vi.stubEnv("AGENT_IN_VIEW_DB", ":memory:");
  vi.stubEnv("AGENT_IN_VIEW_TEST_MODEL", "1");
  const published = await start("publish plan");
  await finish(published.id, published.activeRunId);
  const { approvals, artifacts } = await recover(published.id);
  const release = (id: string, approvalId: string, input: unknown) => decide(request(input), {
    params: Promise.resolve({ id, approvalId }),
  });
  const { libraryItemId } = await (await release(published.id, approvals[0].id, {
    decision: "approve", version: artifacts[0].version, contentHash: artifacts[0].contentHash,
    idempotencyKey: "approve-publish",
  })).json();
  const deletion = await start("delete item " + libraryItemId);
  await vi.waitFor(async () => {
    expect((await recover(deletion.id)).activeRun?.status).toBe("awaiting_approval");
  });
  const pending = await recover(deletion.id);
  await new Promise((resolve) => setTimeout(resolve, 15));
  expect((await release(deletion.id, pending.approvals[0].id, {
    decision: "reject", idempotencyKey: "reject-delete",
  })).status).toBe(200);
  await finish(deletion.id, deletion.activeRunId);
  const result = await traceDetails(deletion.id, deletion.activeRunId);
  expect(result.summary).toMatchObject({ stepCount: 2, inputTokens: expect.any(Number), outputTokens: 2 });
  expect(result.spans[1]).toMatchObject({ toolName: "deleteLibraryItem", status: "rejected" });
  expect(result.spans[1].approvalWaitMs).toBeGreaterThan(0);
  expect(result.spans[1].durationMs).toBeGreaterThanOrEqual(result.spans[1].approvalWaitMs);

  vi.stubEnv("OPENAI_CONTEXT_WINDOW", "1000");
  const base = await start("first historical message " + "汉".repeat(900));
  await finish(base.id, base.activeRunId);
  const response = await chat(request({ text: "next message" }), route(base.id));
  const runId = response.headers.get("X-Run-Id")!;
  await response.text();
  expect((await traceDetails(base.id, runId)).spans[0]).toMatchObject({
    kind: "compaction", status: "completed", durationMs: expect.any(Number),
  });
});

test("links explicit failed attempts with their original model snapshots", async () => {
  vi.stubEnv("AGENT_IN_VIEW_DB", ":memory:");
  vi.stubEnv("AGENT_IN_VIEW_TEST_MODEL", "1");
  const { id, activeRunId } = await start("fail model request");
  await finish(id, activeRunId);
  const attempt = async (modelId: string) => {
    const next = await (await retry(request({ modelId }), route(id))).json();
    await finish(id, next.id);
    return next.id;
  };
  const second = await attempt("test-small");
  const third = await attempt("test-alternate");
  const result = await traceDetails(id, third);
  expect(result.summary).toMatchObject({ status: "completed", retryCount: 2, retryOfRunId: second, outputTokens: 3 });
  expect(result.priorAttempts).toEqual([
    expect.objectContaining({ runId: second, modelId: "test-small", status: "failed", error: expect.any(String) }),
    expect.objectContaining({ runId: activeRunId, modelId: "test-vision", status: "failed", durationMs: expect.any(Number) }),
  ]);
  expect(result.priorAttempts[0].spans[0]).toMatchObject({ kind: "step", status: "failed", error: expect.any(String) });
});
