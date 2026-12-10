import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { ConversationSnapshot, RunEvent } from "@/lib/conversations/contracts";
import { POST as create } from "@/app/api/conversations/route";
import { GET as detail } from "@/app/api/conversations/[id]/route";
import { POST as chat } from "@/app/api/conversations/[id]/chat/route";
import { POST as stop } from "@/app/api/conversations/[id]/stop/route";
import { GET as subscribe } from "@/app/api/conversations/[id]/stream/route";
import { POST as branch } from "@/app/api/conversations/[id]/branch/route";
import { POST as decide } from "@/app/api/conversations/[id]/approvals/[approvalId]/route";
import { getStore } from "@/lib/conversations/runtime";
import { contextBudget, contextUsage, estimateTokens, tailStart } from "@/lib/conversations/context-budget";

const route = (id: string) => ({ params: Promise.resolve({ id }) });
const request = (body: object) => new Request("http://local", {
  method: "POST", body: JSON.stringify(body),
});

async function snapshot(id: string): Promise<ConversationSnapshot> {
  return (await detail(new Request("http://local"), route(id))).json();
}

function stream(id: string, runId: string) {
  return subscribe(new Request("http://local?runId=" + runId + "&afterSeq=0"), route(id));
}

async function start(firstMessage: string): Promise<string> {
  const { id, activeRunId } = await (await create(request({ firstMessage }))).json();
  await (await stream(id, activeRunId)).text();
  return id;
}

const send = (id: string, text: string) => chat(request({ text }), route(id));
const historical = (label: string) => label + " " + "a".repeat(1100);
const later = "second historical message " + "b".repeat(900);

function events(wire: string): RunEvent[] {
  return wire.split("\n").filter((line) => line.startsWith('data: {"type":"data-run-event"'))
    .map((line) => JSON.parse(line.slice(6)).data);
}

beforeEach(() => {
  vi.stubEnv("AGENT_IN_VIEW_DB", ":memory:");
  vi.stubEnv("AGENT_IN_VIEW_TEST_MODEL", "1");
  vi.stubEnv("OPENAI_CONTEXT_WINDOW", "1200");
});
afterEach(() => vi.unstubAllEnvs());

test("rolls summaries forward while preserving the full persisted conversation", async () => {
  const first = historical("first historical message");
  const id = await start(first);
  await (await send(id, later)).text();
  const original = await snapshot(id);
  expect(original.compactionCheckpoints).toEqual([]);
  expect(original.contextUsage).toMatchObject({ contextWindow: 1200, threshold: 0.8, calibrated: true });

  const firstPass = await (await send(id, "inspect compacted context")).text();
  expect(events(firstPass).filter(({ chunk }) => chunk.type === "data-compaction").map(({ chunk }) => chunk))
    .toMatchObject([{ data: { status: "started" } }, { data: { status: "completed" } }]);
  expect(firstPass).toContain("保留对话目标与约束");
  expect(firstPass).toContain('earlyMessage\\":false');
  const compacted = await snapshot(id);
  expect(compacted.messages.slice(0, 4)).toEqual(original.messages);
  const [checkpoint] = compacted.compactionCheckpoints;
  expect(checkpoint).toMatchObject({
    boundaryMessageId: original.messages[2].id, coveredMessageCount: 3, previousCheckpointId: null,
  });
  expect(compacted.lastRun).toMatchObject({ status: "completed", inputTokens: expect.any(Number) });
  expect(compacted.contextUsage.inputTokens).toBeLessThan(original.contextUsage.inputTokens);

  await (await send(id, historical("third historical message"))).text();
  await (await send(id, later)).text();
  await (await send(id, "inspect compacted context")).text();
  const rolled = await snapshot(id);
  expect(rolled.compactionCheckpoints).toHaveLength(2);
  expect(rolled.compactionCheckpoints[0]).toEqual(checkpoint);
  expect(rolled.compactionCheckpoints[1]).toMatchObject({
    previousCheckpointId: checkpoint.id, summary: "已合并前序摘要与新增约束。",
  });
});

test.each(["fail compaction", "truncated compaction", "empty compaction"])("continues with recent messages after %s", async (marker) => {
  const id = await start(historical(marker));
  await (await send(id, "recent historical message " + "b".repeat(1600))).text();
  vi.stubEnv("OPENAI_COMPACTION_THRESHOLD", "0.7");
  const wire = await (await send(id, "inspect compacted context")).text();
  expect(events(wire).filter(({ chunk }) => chunk.type === "data-compaction").map(({ chunk }) => chunk))
    .toMatchObject([{ data: { status: "started" } }, { data: { status: "failed", reason: expect.any(String) } }]);
  expect(wire).toContain('messages\\":3');
  expect(await snapshot(id)).toMatchObject({ compactionCheckpoints: [], lastRun: { status: "completed" } });
});

test("falls back when the summary timeout aborts without stopping the run", async () => {
  const id = await start(historical("slow compaction"));
  await (await send(id, later)).text();
  const timeout = vi.spyOn(AbortSignal, "timeout").mockImplementationOnce(() =>
    AbortSignal.abort(new DOMException("Summary deadline reached", "TimeoutError")));
  try {
    const wire = await (await send(id, "Continue after deadline")).text();
    expect(timeout).toHaveBeenCalledWith(90_000);
    expect(events(wire).filter(({ chunk }) => chunk.type === "data-compaction").map(({ chunk }) => chunk))
      .toMatchObject([{ data: { status: "started" } }, { data: { status: "failed" } }]);
    expect(await snapshot(id)).toMatchObject({ compactionCheckpoints: [], lastRun: { status: "completed" } });
  } finally {
    timeout.mockRestore();
  }
});

test("stops an in-flight summary request without saving a checkpoint", async () => {
  const id = await start(historical("slow compaction"));
  await (await send(id, later)).text();
  const response = await send(id, "stop during compaction");
  const runId = response.headers.get("X-Run-Id")!;
  const pending = await snapshot(id);
  expect(pending.prefix).toContainEqual(expect.objectContaining({
    chunk: expect.objectContaining({ type: "data-compaction", data: { status: "started" } }),
  }));
  expect((await stop(request({ runId }), route(id))).ok).toBe(true);
  await response.text();
  expect(await snapshot(id)).toMatchObject({ compactionCheckpoints: [], lastRun: { status: "stopped" } });
});

test("keeps the tool call and result together while clipping only the model copy of a large output", async () => {
  const store = getStore();
  const { conversation: { id }, run } = store.create("Find references");
  const output = "tool result " + "中".repeat(20_000) + "original end";
  store.finish(run, "completed", null, {
    id: run.id, role: "assistant", parts: [{
      type: "tool-searchLibrary", toolCallId: "historical-tool", state: "output-available",
      input: { query: "references" }, output,
    }],
  });
  const wire = await (await send(id, "inspect tool history")).text();
  expect(wire).toContain('call\\":true');
  expect(wire).toContain("tool result");
  expect(wire).toContain(" […]");
  expect(wire).not.toContain("original end");
  expect((await snapshot(id)).messages[1].parts[0]).toMatchObject({ output });
});

test("clips an oversized first prompt to the window without checkpointing the triggering message", async () => {
  const text = "First prompt " + "中".repeat(2000) + "Full original ending";
  const id = await start(text);
  const recovered = await snapshot(id);
  expect(recovered).toMatchObject({ compactionCheckpoints: [], lastRun: { status: "completed" } });
  expect(recovered.messages[0].parts).toEqual([{ type: "text", text }]);
  expect(recovered.messages[1].parts).toContainEqual(expect.objectContaining({
    type: "text", text: expect.stringMatching(/^已收到：First prompt 中+ \[…\]$/),
  }));
});

test("leaves space for the current user message when the artifact directory is large", async () => {
  const store = getStore();
  const { conversation: { id }, run } = store.create("Make artifacts");
  for (let index = 0; index < 12; index++) {
    store.createArtifact(id, { title: "产".repeat(150) + index, kind: "markdown", content: "" });
  }
  store.finish(run, "completed", null);
  const text = "Latest prompt " + "中".repeat(300);
  expect(await (await send(id, text)).text()).toContain("已收到：" + text);
  const recovered = await snapshot(id);
  expect(recovered.artifacts).toHaveLength(12);
  expect(recovered.contextUsage.inputTokens).toBeLessThan(recovered.contextUsage.contextWindow);
});

test("estimates mixed Chinese and English and keeps the latest user at a tight budget", () => {
  vi.stubEnv("OPENAI_CONTEXT_WINDOW", "Infinity");
  vi.stubEnv("OPENAI_COMPACTION_THRESHOLD", "-1");
  expect(contextBudget()).toEqual({ contextWindow: 128_000, threshold: 0.8 });
  expect(estimateTokens("上下文abcd")).toBe(4);
  expect(tailStart([
    { id: "earlier", role: "user", parts: [{ type: "text", text: "earlier" }] },
    { id: "latest", role: "user", parts: [{ type: "text", text: "中".repeat(1000) }] },
    { id: "partial", role: "assistant", parts: [{ type: "text", text: "partial" }] },
  ], 20)).toBe(1);
});

test("uses measured input tokens plus the estimated change in the next model input", () => {
  expect(contextUsage("system", [
    { id: "new", role: "user", parts: [{ type: "text", text: "中".repeat(20) }] },
  ], { inputTokens: 100, estimatedInputTokens: 10 })).toMatchObject({ inputTokens: 116, calibrated: true });
});

test.each(["approve", "reject"] as const)("continues a %s decision with the same summary and full active message baseline", async (decision) => {
  const id = await start(historical("first historical message"));
  await (await send(id, later)).text();
  await (await send(id, "inspect compacted context")).text();
  const checkpoints = (await snapshot(id)).compactionCheckpoints;
  expect(checkpoints).toHaveLength(1);
  vi.stubEnv("OPENAI_CONTEXT_WINDOW", "10000");
  for (let turn = 0; turn < 12; turn++) await (await send(id, "active turn " + turn)).text();

  const publishId = await start("publish plan");
  const published = await snapshot(publishId);
  const approval = published.approvals[0];
  const { version, contentHash } = published.artifacts[0];
  const { libraryItemId } = await (await decide(request({
    version, contentHash, decision: "approve", idempotencyKey: "publish-for-compaction",
  }), { params: Promise.resolve({ id: publishId, approvalId: approval.id }) })).json();

  const response = await send(id, "delete item " + libraryItemId);
  const runId = response.headers.get("X-Run-Id");
  await vi.waitFor(async () => {
    expect((await snapshot(id)).activeRun?.status).toBe("awaiting_approval");
  });
  const pending = (await snapshot(id)).approvals[0];
  expect((await decide(request({ decision, idempotencyKey: "delete-item-decision" }), {
    params: Promise.resolve({ id, approvalId: pending.id }),
  })).ok).toBe(true);
  const wire = await response.text();
  expect(wire).toContain("删除决断：" + (decision === "approve" ? "approved" : "rejected") + "；模型收到 30 条消息和历史摘要");
  expect(wire).not.toContain("data-compaction");
  expect(await snapshot(id)).toMatchObject({ compactionCheckpoints: checkpoints, lastRun: { id: runId, status: "completed" } });
});

test("branches at the matching historical checkpoint and remaps its boundary into the branch", async () => {
  const id = await start(historical("first historical message"));
  await (await send(id, later)).text();
  await (await send(id, "inspect compacted context")).text();
  await (await send(id, historical("third historical message"))).text();
  await (await send(id, later)).text();
  await (await send(id, "inspect compacted context")).text();
  const parent = await snapshot(id);
  expect(parent.compactionCheckpoints).toHaveLength(2);
  const [first, latest] = parent.compactionCheckpoints;
  vi.stubEnv("OPENAI_CONTEXT_WINDOW", "10000");

  const createBranch = async (body: object) => {
    const response = await branch(request(body), route(id));
    expect(response.status).toBe(201);
    const { id: childId, activeRunId } = await response.json();
    const wire = await (await stream(childId, activeRunId)).text();
    return { child: await snapshot(childId), wire };
  };
  const { child, wire } = await createBranch({
    kind: "edit", sourceMessageId: parent.messages[4].id, text: "inspect compacted context",
  });
  expect(wire).toContain(first.summary);
  expect(wire).not.toContain(latest.summary);
  expect(child.compactionCheckpoints).toHaveLength(1);
  expect(child.compactionCheckpoints[0]).toMatchObject({
    conversationId: child.conversation.id, summary: first.summary, coveredMessageCount: 3,
    boundaryMessageId: child.messages[2].id, previousCheckpointId: null,
  });
  expect(child.messages[2].id).not.toBe(first.boundaryMessageId);

  const regeneratedAfter = await createBranch({ kind: "regenerate", sourceMessageId: parent.messages[5].id });
  expect(regeneratedAfter.child.compactionCheckpoints).toHaveLength(1);
  expect(regeneratedAfter.child.compactionCheckpoints[0]?.boundaryMessageId).toBe(regeneratedAfter.child.messages[2].id);
  expect(regeneratedAfter.wire).toContain(first.summary);
  expect(regeneratedAfter.wire).not.toContain(latest.summary);

  const regeneratedAtBoundary = await createBranch({ kind: "regenerate", sourceMessageId: parent.messages[3].id });
  expect(regeneratedAtBoundary.child.compactionCheckpoints).toEqual([]);
  expect(regeneratedAtBoundary.wire).toContain(later);

  const early = await createBranch({ kind: "edit", sourceMessageId: parent.messages[2].id, text: "Early replacement" });
  expect(early.child.compactionCheckpoints).toEqual([]);
  expect((await snapshot(id)).compactionCheckpoints).toEqual(parent.compactionCheckpoints);
  getStore().remove(id);
  expect((await snapshot(child.conversation.id)).compactionCheckpoints).toEqual(child.compactionCheckpoints);
});

test("remaps artifact IDs in the inherited summary and keeps them usable after deleting the parent", async () => {
  vi.stubEnv("OPENAI_CONTEXT_WINDOW", "10000");
  const parentId = await start("create artifacts");
  const store = getStore();
  const artifacts = (await snapshot(parentId)).artifacts;
  expect(artifacts).toHaveLength(2);
  const run = store.begin(parentId, "Branch here");
  const [, boundary, source] = store.contextMessages(parentId, 0);
  const summary = artifacts.map(({ id, title }) => title + ": " + id).join("\n");
  store.completeCompaction(run, {
    boundaryMessageId: boundary.id, boundaryPosition: boundary.position, coveredMessageCount: 2,
    previousCheckpointId: null, summary, summaryTokens: estimateTokens(summary),
  });
  store.finish(run, "completed", null);

  const response = await branch(request({
    kind: "edit", sourceMessageId: source.id, text: "inspect compacted context",
  }), route(parentId));
  expect(response.status).toBe(201);
  const { id, activeRunId } = await response.json();
  const wire = await (await stream(id, activeRunId)).text();
  const child = await snapshot(id);
  expect(child.artifacts).toHaveLength(artifacts.length);
  const [inherited] = child.compactionCheckpoints;
  for (const artifact of artifacts) {
    const copy = child.artifacts.find(({ title }) => title === artifact.title);
    expect(copy?.id).toBeTruthy();
    expect(inherited.summary).toContain(artifact.title + ": " + copy?.id);
    expect(wire).toContain(copy?.id);
    expect(wire).not.toContain(artifact.id);
  }
  store.remove(parentId);
  expect((await snapshot(id)).compactionCheckpoints).toEqual([inherited]);
  const continued = await (await send(id, "inspect compacted context")).text();
  for (const { id: artifactId } of child.artifacts) expect(continued).toContain(artifactId);
});
