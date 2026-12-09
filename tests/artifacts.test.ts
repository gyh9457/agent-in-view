import { afterEach, expect, test, vi } from "vitest";
import type { ConversationSnapshot } from "@/lib/conversations/contracts";

afterEach(() => vi.unstubAllEnvs());

test("creates Markdown and code via tools and retains immutable edited versions", async () => {
  vi.stubEnv("AGENT_IN_VIEW_DB", ":memory:");
  vi.stubEnv("AGENT_IN_VIEW_TEST_MODEL", "1");
  const list = await import("@/app/api/conversations/route");
  const recover = await import("@/app/api/conversations/[id]/route");
  const stream = await import("@/app/api/conversations/[id]/stream/route");
  const artifacts = await import("@/app/api/conversations/[id]/artifacts/[artifactId]/route");
  const chat = await import("@/app/api/conversations/[id]/chat/route");
  const created = await list.POST(new Request("http://local", {
    method: "POST", body: JSON.stringify({ firstMessage: "create artifacts" }),
  }));
  const { id, activeRunId } = await created.json();
  const route = { params: Promise.resolve({ id }) };
  await (await stream.GET(new Request("http://local?runId=" + activeRunId + "&afterSeq=0"), route)).text();
  const snapshot: ConversationSnapshot = await (await recover.GET(new Request("http://local"), route)).json();
  expect(snapshot.artifacts.map((item) => item.kind).sort()).toEqual(["code", "markdown"]);
  const markdown = snapshot.artifacts.find((item) => item.kind === "markdown")!;
  const artifactRoute = { params: Promise.resolve({ id, artifactId: markdown.id }) };
  const save = (content: string) => artifacts.PATCH(new Request("http://local", {
    method: "PATCH", body: JSON.stringify({ title: "计划", content, expectedVersion: 1 }),
  }), artifactRoute);
  expect((await save("Changed")).status).toBe(200);
  expect((await save("Stale")).status).toBe(409);
  const versions = await (await artifacts.GET(new Request("http://local"), artifactRoute)).json();
  expect(versions.versions).toMatchObject([
    { version: 2, content: "Changed" }, { version: 1, content: "# 原始计划" },
  ]);
  expect(versions.versions[0].contentHash).not.toBe(versions.versions[1].contentHash);

  const code = snapshot.artifacts.find((item) => item.kind === "code")!;
  await (await chat.POST(new Request("http://local", {
    method: "POST", body: JSON.stringify({ text: "update artifact " + code.id }),
  }), route)).text();
  const updated = await (await artifacts.GET(new Request("http://local"), {
    params: Promise.resolve({ id, artifactId: code.id }),
  })).json();
  expect(updated.versions).toMatchObject([
    { version: 2, content: "# Agent 更新" }, { version: 1, content: "const answer = 42;" },
  ]);
});
