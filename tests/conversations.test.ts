import { afterEach, expect, test, vi } from "vitest";

afterEach(() => vi.unstubAllEnvs());

test("creates, restores, renames and removes a conversation", async () => {
  vi.stubEnv("AGENT_IN_VIEW_DB", ":memory:");
  vi.stubEnv("AGENT_IN_VIEW_TEST_MODEL", "1");
  const list = await import("@/app/api/conversations/route");
  const item = await import("@/app/api/conversations/[id]/route");
  const firstMessage = "🙂".repeat(30) + " and more";
  const created = await list.POST(new Request("http://local/api/conversations", {
    method: "POST",
    body: JSON.stringify({ firstMessage }),
  }));
  expect(created.status).toBe(201);
  const { id, activeRunId } = await created.json();
  const route = { params: Promise.resolve({ id }) };
  const stream = await import("@/app/api/conversations/[id]/stream/route");
  await (await stream.GET(new Request("http://local?runId=" + activeRunId + "&afterSeq=0"), route)).text();
  const recovered = await (await item.GET(new Request("http://local"), route)).json();
  expect(recovered.conversation.title).toBe("🙂".repeat(30));
  expect(recovered.messages[0].parts).toEqual([{ type: "text", text: firstMessage }]);

  const renamed = await item.PATCH(new Request("http://local", {
    method: "PATCH",
    body: JSON.stringify({ title: "工作记录" }),
  }), route);
  expect(renamed.status).toBe(200);
  expect(await (await list.GET(new Request("http://local"))).json()).toMatchObject([{ id, title: "工作记录" }]);

  expect((await item.DELETE(new Request("http://local"), route)).status).toBe(204);
  expect((await item.GET(new Request("http://local"), route)).status).toBe(404);
});
