import { afterEach, expect, test, vi } from "vitest";
import type { ConversationSnapshot } from "@/lib/conversations/contracts";

afterEach(() => vi.unstubAllEnvs());

test("pauses a deletion with its target, resumes the same run, and retains the decision", async () => {
  vi.stubEnv("AGENT_IN_VIEW_DB", ":memory:");
  vi.stubEnv("AGENT_IN_VIEW_TEST_MODEL", "1");
  vi.stubEnv("AGENT_IN_VIEW_SSE_HEARTBEAT_MS", "10");
  const list = await import("@/app/api/conversations/route");
  const detail = await import("@/app/api/conversations/[id]/route");
  const stream = await import("@/app/api/conversations/[id]/stream/route");
  const approval = await import("@/app/api/conversations/[id]/approvals/[approvalId]/route");
  const library = await import("@/app/api/library/route");
  const start = async (firstMessage: string) => {
    const { id, activeRunId } = await (await list.POST(new Request("http://local", {
      method: "POST", body: JSON.stringify({ firstMessage }),
    }))).json();
    const params = Promise.resolve({ id });
    const recover = async (): Promise<ConversationSnapshot> => (await detail.GET(new Request("http://local"), { params })).json();
    const resume = async () => stream.GET(new Request("http://local?runId=" + activeRunId + "&afterSeq=0"), { params });
    return { id, runId: activeRunId, recover, resume };
  };

  const publish = await start("publish plan");
  await (await publish.resume()).text();
  const published = await publish.recover();
  const { version, contentHash } = published.artifacts[0];
  const decide = async (id: string, approvalId: string, body: unknown) => approval.POST(new Request("http://local", {
    method: "POST", body: JSON.stringify(body),
  }), { params: Promise.resolve({ id, approvalId }) });
  const { libraryItemId } = await (await decide(publish.id, published.approvals[0].id, {
    version, contentHash, decision: "approve", idempotencyKey: "publish",
  })).json();
  const deletion = await start("delete item " + libraryItemId);
  await vi.waitFor(async () => {
    expect((await deletion.recover()).activeRun?.status).toBe("awaiting_approval");
  });
  const pending = await deletion.recover();
  const { getStore } = await import("@/lib/conversations/runtime");
  const persisted = getStore().events(deletion.runId, 0);
  const subscribe = (signal?: AbortSignal) => stream.GET(new Request(
    `http://local?runId=${deletion.runId}&afterSeq=${pending.lastSeq}`, { signal },
  ), { params: Promise.resolve({ id: deletion.id }) });
  const reader = (await subscribe(AbortSignal.timeout(500))).body!.pipeThrough(new TextDecoderStream()).getReader();
  try {
    expect((await reader.read()).value).toMatch(/^data: \{"type":"data-heartbeat","data":\{"ts":\d+\}\}\n\n$/);
  } finally {
    await reader.cancel();
  }
  expect(getStore().events(deletion.runId, 0)).toEqual(persisted);
  expect((await deletion.recover()).lastSeq).toBe(pending.lastSeq);
  const abort = new AbortController();
  const abortedWire = (await subscribe(abort.signal)).text();
  abort.abort();
  expect(await abortedWire).toBe("data: [DONE]\n\n");
  expect(pending.approvals[0]).toMatchObject({
    kind: "tool_action", status: "pending", libraryItemId, libraryItemTitle: "计划",
  });
  expect(await (await library.GET(new Request("http://local"))).json()).toHaveLength(1);
  const deletionId = pending.approvals[0].id;
  const decision = { decision: "approve", idempotencyKey: "delete" };
  expect((await decide(deletion.id, deletionId, { ...decision, version, contentHash })).status).toBe(400);
  expect((await decide(deletion.id, deletionId, decision)).status).toBe(200);
  expect((await decide(deletion.id, deletionId, {
    ...decision, idempotencyKey: "delete-with-version", version, contentHash,
  })).status).toBe(400);
  const wire = await (await subscribe()).text();
  expect(wire).toContain("删除决断：approved");
  const resumedEvents = wire.split("\n\n").filter((frame) => frame.includes('"type":"data-run-event"'))
    .map((frame) => JSON.parse(frame.slice(6)).data.seq);
  expect(resumedEvents).toEqual(getStore().events(deletion.runId, pending.lastSeq).map(({ seq }) => seq));
  expect(resumedEvents[0]).toBe(pending.lastSeq + 1);
  const finished = await deletion.recover();
  expect(finished.lastRun?.id).toBe(deletion.runId);
  expect(finished.approvals[0].status).toBe("approved");
  expect(await (await library.GET(new Request("http://local"))).json()).toHaveLength(0);
});

test("continues generating a closing reply when deleteLibraryItem is requested on step 10", async () => {
  const { MockLanguageModelV3 } = await import("ai/test");
  const { openConversationDatabase } = await import("@/lib/conversations/connection");
  const { createStore } = await import("@/lib/conversations/store");
  const { RunService } = await import("@/lib/conversations/run-service");

  const store = createStore(openConversationDatabase(":memory:"));
  const service = new RunService(store);
  const setup = store.create("setup");
  const artifact = store.createArtifact(setup.conversation.id, { title: "计划", kind: "markdown", content: "# 内容" });
  const publishApproval = store.requestPublish(setup.run, artifact.artifactId);
  const { libraryItemId } = store.decide(setup.conversation.id, publishApproval.id, {
    decision: "approve", version: artifact.version, contentHash: artifact.contentHash, idempotencyKey: "pub-10",
  });
  store.finish(setup.run, "completed", null);

  let step = 0;
  const model = new MockLanguageModelV3({
    async doStream() {
      step++;
      const finishChunk = {
        type: "finish" as const,
        finishReason: { unified: "stop" as const, raw: "stop" },
        usage: {
          inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 },
          outputTokens: { total: 1, text: 1, reasoning: 0 },
        },
      };
      return {
        stream: new ReadableStream({
          start(controller) {
            if (step < 10) {
              controller.enqueue({
                type: "tool-call", toolCallId: "search-" + step, toolName: "searchLibrary",
                input: JSON.stringify({ query: "计划" }),
              });
            } else if (step === 10) {
              controller.enqueue({
                type: "tool-call", toolCallId: "delete-10", toolName: "deleteLibraryItem",
                input: JSON.stringify({ libraryItemId }),
              });
            } else {
              controller.enqueue({ type: "text-start", id: "t-final" });
              controller.enqueue({ type: "text-delta", id: "t-final", delta: "第10步审批后已完成收尾。" });
              controller.enqueue({ type: "text-end", id: "t-final" });
            }
            controller.enqueue(finishChunk);
            controller.close();
          },
        }),
      };
    },
  });

  const { conversation, run } = store.create("delete on step 10");
  service.launch(run, model);
  await vi.waitFor(() => {
    expect(store.getRun(run.id).status).toBe("awaiting_approval");
  });
  const pendingApproval = store.recover(conversation.id).approvals[0];
  await service.decide(conversation.id, pendingApproval.id, { decision: "approve", idempotencyKey: "del-10" });
  await vi.waitFor(() => {
    expect(store.getRun(run.id).status).toBe("completed");
  });
  const recovered = await service.recover(conversation.id);
  const reply = recovered.messages.at(-1)?.parts.filter((part) => part.type === "text").map((part) => part.text).join("");
  expect(reply).toContain("第10步审批后已完成收尾。");
});
