import { afterEach, expect, test, vi } from "vitest";
import type { ConversationSnapshot } from "@/lib/conversations/contracts";

afterEach(() => vi.unstubAllEnvs());

test("protects the active run and resumes its persisted SSE suffix", async () => {
  vi.stubEnv("AGENT_IN_VIEW_DB", ":memory:");
  vi.stubEnv("AGENT_IN_VIEW_TEST_MODEL", "1");
  const list = await import("@/app/api/conversations/route");
  const detail = await import("@/app/api/conversations/[id]/route");
  const stream = await import("@/app/api/conversations/[id]/stream/route");
  const chat = await import("@/app/api/conversations/[id]/chat/route");

  const created = await list.POST(new Request("http://local", {
    method: "POST", body: JSON.stringify({ firstMessage: "slow first answer" }),
  }));
  expect(created.status).toBe(201);
  const { id } = await created.json();
  const route = { params: Promise.resolve({ id }) };
  const recover = async (): Promise<ConversationSnapshot> => (await detail.GET(new Request("http://local"), route)).json();
  const initial = await recover();
  expect(initial.activeRun?.id).toBeTruthy();

  const conflicting = await chat.POST(new Request("http://local", {
    method: "POST", body: JSON.stringify({ text: "another message" }),
  }), route);
  expect(conflicting.status).toBe(409);

  const suffix = await stream.GET(new Request(
    "http://local?runId=" + initial.activeRun?.id + "&afterSeq=" + initial.lastSeq,
  ), route);
  expect(suffix.headers.get("content-type")).toContain("text/event-stream");
  const wire = await suffix.text();
  expect(wire).toContain("slow first answer");
  expect(wire).toContain('"seq":' + (initial.lastSeq + 1));
  const finished = await recover();
  expect(finished.activeRun).toBeNull();
  expect(finished.lastRun?.id).toBe(initial.activeRun?.id);
  expect(finished.messages.filter((message) => message.role === "user")).toHaveLength(1);
  expect(finished.messages.filter((message) => message.role === "assistant")).toHaveLength(1);
});

test("validates request bodies and truncates persisted history to 20 model messages", async () => {
  vi.stubEnv("AGENT_IN_VIEW_DB", ":memory:");
  vi.stubEnv("AGENT_IN_VIEW_TEST_MODEL", "1");
  const list = await import("@/app/api/conversations/route");
  const chat = await import("@/app/api/conversations/[id]/chat/route");
  const create = (body: unknown) => list.POST(new Request("http://local", {
    method: "POST", body: JSON.stringify(body),
  }));
  expect((await create({ firstMessage: "  " })).status).toBe(400);
  expect((await create({ firstMessage: "hello", extra: true })).status).toBe(400);
  const { id, activeRunId } = await (await create({ firstMessage: "context" })).json();
  const stream = await import("@/app/api/conversations/[id]/stream/route");
  await (await stream.GET(new Request("http://local?runId=" + activeRunId + "&afterSeq=0"), {
    params: Promise.resolve({ id }),
  })).text();
  const send = (text: string) => chat.POST(new Request("http://local", {
    method: "POST", body: JSON.stringify({ text }),
  }), { params: Promise.resolve({ id }) });
  for (let turn = 1; turn <= 11; turn++) {
    const response = await send("turn " + turn);
    expect(await response.text()).toContain("已收到：turn " + turn);
  }
  expect(await (await send("inspect context")).text()).toContain("模型收到 20 条消息");
});

test("returns an actionable configuration error when the model is unavailable", async () => {
  vi.stubEnv("AGENT_IN_VIEW_TEST_MODEL", "");
  vi.stubEnv("OPENAI_API_KEY", "");
  vi.stubEnv("OPENAI_BASE_URL", "");
  vi.stubEnv("OPENAI_MODEL", "");
  const list = await import("@/app/api/conversations/route");
  const response = await list.POST(new Request("http://local", {
    method: "POST", body: JSON.stringify({ firstMessage: "你好" }),
  }));
  expect(response.status).toBe(503);
  expect(await response.json()).toMatchObject({ error: expect.stringContaining("OPENAI_API_KEY") });
});

test("persists a model request failure and releases the conversation lock", async () => {
  vi.stubEnv("AGENT_IN_VIEW_DB", ":memory:");
  vi.stubEnv("AGENT_IN_VIEW_TEST_MODEL", "1");
  const list = await import("@/app/api/conversations/route");
  const detail = await import("@/app/api/conversations/[id]/route");
  const stream = await import("@/app/api/conversations/[id]/stream/route");
  const { id, activeRunId } = await (await list.POST(new Request("http://local", {
    method: "POST", body: JSON.stringify({ firstMessage: "fail model request" }),
  }))).json();
  const route = { params: Promise.resolve({ id }) };
  await (await stream.GET(new Request("http://local?runId=" + activeRunId + "&afterSeq=0"), route)).text();
  const recovered = await (await detail.GET(new Request("http://local"), route)).json();
  expect(recovered.lastRun).toMatchObject({ id: activeRunId, status: "failed", error: expect.any(String) });
  expect(recovered.activeRun).toBeNull();
});

test("reconciles an orphaned active run before deleting a conversation after restart", async () => {
  vi.stubEnv("AGENT_IN_VIEW_DB", ":memory:");
  vi.stubEnv("AGENT_IN_VIEW_TEST_MODEL", "1");
  const runtime = await import("@/lib/conversations/runtime");
  const detail = await import("@/app/api/conversations/[id]/route");
  const { conversation } = runtime.getStore().create("orphan active run");
  expect(conversation.activeRunId).toBeTruthy();

  const deleted = await detail.DELETE(new Request("http://local", { method: "DELETE" }), {
    params: Promise.resolve({ id: conversation.id }),
  });
  expect(deleted.status).toBe(204);
  expect((await detail.GET(new Request("http://local"), {
    params: Promise.resolve({ id: conversation.id }),
  })).status).toBe(404);
});

test("fails fast on 4xx stream reconnect errors instead of retrying 60 times", async () => {
  const { ConversationTransport } = await import("@/components/conversations/chat-transport");
  const fetchSpy = vi.spyOn(globalThis, "fetch")
    .mockResolvedValueOnce(Response.json({
      conversation: { id: "c1", title: "test", activeRunId: "r1", createdAt: "", updatedAt: "" },
      messages: [],
      activeRun: { id: "r1", conversationId: "c1", status: "running", lastSeq: 1, error: null, createdAt: "", retry: false },
      lastRun: { id: "r1", conversationId: "c1", status: "running", lastSeq: 1, error: null, createdAt: "", retry: false },
      lastSeq: 1,
      prefix: [],
      artifacts: [],
      approvals: [],
    }))
    .mockResolvedValueOnce(Response.json({ error: "找不到此执行轮次。" }, { status: 404 }));

  try {
    const transport = new ConversationTransport("c1");
    const stream = await transport.reconnectToStream({ chatId: "c1" });
    expect(stream).toBeTruthy();
    const reader = stream!.getReader();
    await expect(reader.read()).rejects.toThrow("找不到此执行轮次。");
    expect(fetchSpy).toHaveBeenCalledTimes(2);
  } finally {
    fetchSpy.mockRestore();
  }
});
