import { afterEach, beforeEach, expect, test, vi } from "vitest";
import * as collection from "@/app/api/conversations/route";
import * as branch from "@/app/api/conversations/[id]/branch/route";
import * as chat from "@/app/api/conversations/[id]/chat/route";
import * as download from "@/app/api/conversations/[id]/export/route";
import * as stream from "@/app/api/conversations/[id]/stream/route";
import type { Conversation } from "@/lib/conversations/contracts";
import { getService, getStore } from "@/lib/conversations/runtime";

beforeEach(() => {
  vi.stubEnv("AGENT_IN_VIEW_DB", ":memory:");
  vi.stubEnv("AGENT_IN_VIEW_TEST_MODEL", "1");
  vi.stubEnv("OPENAI_MODELS", "");
});
afterEach(() => vi.unstubAllEnvs());

const route = (id: string) => ({ params: Promise.resolve({ id }) });
const post = (body: object) => new Request("http://local", { method: "POST", body: JSON.stringify(body) });
const exported = (id: string) => download.GET(new Request("http://local"), route(id));
const finish = async ({ id, activeRunId }: Conversation) =>
  (await stream.GET(new Request("http://local?runId=" + activeRunId + "&afterSeq=0"), route(id))).text();

test("downloads a branch with a UTF-8 filename, model and persisted active-run transcript", async () => {
  expect((await exported("missing")).status).toBe(404);
  const parent: Conversation = await (await collection.POST(post({ firstMessage: "Origin conversation" }))).json();
  await finish(parent);
  const service = getService();
  const sourceMessageId = (await service.recover(parent.id)).messages[0].id;
  const child: Conversation = await (await branch.POST(post({
    kind: "edit", sourceMessageId, text: "slow 中文",
  }), route(parent.id))).json();
  service.store.update(child.id, { title: "中文/记录" });
  try {
    await vi.waitFor(async () => expect((await service.recover(child.id)).messages.at(-1)?.parts)
      .toContainEqual(expect.objectContaining({ type: "text", text: "前缀。 " })));
    const response = await exported(child.id);
    expect(response.status).toBe(200);
    expect(response.headers.get("Content-Type")).toBe("text/markdown; charset=utf-8");
    expect(response.headers.get("Content-Disposition")).toBe(
      "attachment; filename=\"conversation.md\"; filename*=UTF-8''%E4%B8%AD%E6%96%87%20%E8%AE%B0%E5%BD%95.md",
    );
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    const markdown = await response.text();
    expect(markdown).toMatch(/^# 中文\/记录\n\n导出时间：\d{4}-\d{2}-\d{2}T/);
    expect(markdown).toContain("模型：测试视觉模型");
    expect(markdown).toContain("分支自：Origin conversation");
    expect(markdown).toContain("执行轮次正在进行");
    expect(markdown).toMatch(/## 用户\n\nslow 中文[\s\S]*## 助手\n\n前缀。/);
  } finally {
    await finish(child);
  }
});

test("preserves an inherited tool rejection in a branch export", async () => {
  const store = getStore();
  const { conversation, run } = store.create("Delete the draft");
  store.finish(run, "completed", null, {
    id: run.id,
    role: "assistant",
    parts: [{
      type: "dynamic-tool", toolName: "deleteLibraryItem", toolCallId: "inherited-delete",
      state: "output-available", input: {}, output: { status: "rejected" },
    }],
  });
  const sourceMessageId = "after-rejected-delete";
  const followUp = store.begin(conversation.id, "Continue with the draft", sourceMessageId);
  store.finish(followUp, "completed", null);
  const child = store.branch(conversation.id, { kind: "edit", sourceMessageId, text: "Try another approach" });
  store.finish(child.run, "completed", null);

  const markdown = await (await exported(child.conversation.id)).text();
  expect(markdown).toContain("deleteLibraryItem：已拒绝");
});

test("exports an MCP approval label and a separate soft failure status", async () => {
  const store = getStore();
  const { conversation, run } = store.create("Record a note");
  const request = {
    toolCallId: "mcp-note", toolName: "mcp__docs__write_note",
    serverId: "docs", serverName: "本地[文档]", displayName: "write.note",
    input: { text: "private note" },
  };
  const approval = store.requestToolApproval(run, request, 0);
  store.decide(conversation.id, approval.id, { decision: "approve", idempotencyKey: "approve-note" });
  store.finish(run, "completed", null, {
    id: run.id,
    role: "assistant",
    parts: [{
      type: "dynamic-tool", toolName: request.toolName, toolCallId: request.toolCallId,
      state: "output-available", input: request.input,
      output: { status: "error", code: "isError", error: "private error" },
    }],
  });

  const markdown = await (await exported(conversation.id)).text();
  expect(markdown).toContain("- 审批：MCP 工具 本地\\[文档\\] / write.note（已批准）");
  expect(markdown).toContain("- 工具：mcp\\_\\_docs\\_\\_write\\_note：失败");
  expect(markdown).not.toMatch(/资料库条目|private/);
});

test("exports visible dialogue, attachment metadata, tool statuses, approvals and the latest artifact summary", async () => {
  const store = getStore();
  const { conversation, run } = store.create("My question", [{
    type: "data-attachment",
    data: { id: "attachment-id", kind: "text", filename: "notes.txt", sizeBytes: 10,
      url: "/private-content", mediaType: "text/plain" },
  }, {
    type: "data-attachment",
    data: { id: "image-id", kind: "image", filename: "photo.png", sizeBytes: 20,
      url: "/private-image", mediaType: "image/png" },
  }]);
  const { id } = conversation;
  const artifact = store.createArtifact(id, { kind: "markdown", title: "First title", content: "old artifact text" });
  const saved = store.saveArtifact(id, artifact.artifactId, {
    expectedVersion: 1, title: "Latest title",
    content: "# Summary heading\n\n**Visible summary** " + "long ".repeat(60) + "private artifact tail",
  });
  const publication = store.requestPublish(run, artifact.artifactId);
  const { libraryItemId } = store.decide(id, publication.id, {
    decision: "approve", version: 2, contentHash: saved.contentHash, idempotencyKey: "publish",
  });
  const deletion = store.requestDelete(run, "delete-call", libraryItemId!, 0);
  store.decide(id, deletion.id, { decision: "reject", idempotencyKey: "reject" });
  store.finish(run, "completed", null, {
    id: run.id,
    role: "assistant",
    parts: [
      { type: "text", text: "Visible reply **with Markdown**" },
      { type: "reasoning", text: "private reasoning" },
      { type: "dynamic-tool", toolName: "createArtifact", toolCallId: "create-call", state: "output-available",
        input: { content: "private input" }, output: { content: "private output" } },
      { type: "dynamic-tool", toolName: "deleteLibraryItem", toolCallId: "delete-call", state: "output-available",
        input: { libraryItemId }, output: { status: "rejected" } },
    ],
  });
  const response = await exported(id);
  expect(response.headers.get("Content-Disposition")).toContain('filename="My question.md"');
  const markdown = await response.text();
  expect(markdown).toMatch(/## 用户\n\nMy question[\s\S]*## 助手\n\nVisible reply \*\*with Markdown\*\*/);
  expect(markdown).toContain("notes.txt（文本）");
  expect(markdown).toContain("photo.png（图片）");
  expect(markdown).toContain("createArtifact：成功");
  expect(markdown).toContain("deleteLibraryItem：已拒绝");
  expect(markdown).toContain("审批：Latest title（已拒绝）");
  expect(markdown).toContain("## 关联产物");
  expect(markdown).toContain("Latest title（Markdown · v2 · 已发布至资料库）");
  expect(markdown).toContain("Summary heading Visible summary");
  expect(markdown).not.toContain("**Visible summary**");
  expect(markdown).not.toContain("long ".repeat(34));
  expect(markdown).not.toMatch(/private|old artifact text/);

  store.saveArtifact(id, artifact.artifactId, { expectedVersion: 2, title: "New draft", content: "Next version" });
  expect(await (await exported(id)).text()).toContain("New draft（Markdown · v3 · v2 已发布至资料库）");
  store.update(id, { title: "..." });
  expect((await exported(id)).headers.get("Content-Disposition")).toContain("filename*=UTF-8''conversation.md");
  store.update(id, { title: "NUL.md" });
  expect((await exported(id)).headers.get("Content-Disposition")).toContain("filename*=UTF-8''_NUL.md");
  store.update(id, { title: "中文.md" });
  expect((await exported(id)).headers.get("Content-Disposition")).toContain('filename="conversation.md"');
});

test("preserves snake_case identifiers while removing emphasis from an artifact summary", async () => {
  const store = getStore();
  const { conversation, run } = store.create("Summarize the migration");
  store.createArtifact(conversation.id, {
    kind: "markdown", title: "Migration", content: "_Rename_ foo_bar_baz and foo__bar__baz to `new_file_name`.",
  });
  store.finish(run, "completed", null);
  const markdown = await (await exported(conversation.id)).text();
  expect(markdown).toContain("Rename foo\\_bar\\_baz and foo\\_\\_bar\\_\\_baz to new\\_file\\_name.");
});

test("exports pending inline approval with the corresponding assistant tool call", async () => {
  const parent: Conversation = await (await collection.POST(post({ firstMessage: "publish plan" }))).json();
  await finish(parent);
  const service = getService();
  const snapshot = await service.recover(parent.id);
  const publication = snapshot.approvals[0];
  const pendingExport = await (await exported(parent.id)).text();
  expect(pendingExport).toContain("待发布审批");
  const { libraryItemId } = await service.decide(parent.id, publication.id, {
    decision: "approve", version: 1, contentHash: snapshot.artifacts[0].contentHash, idempotencyKey: "publish-plan",
  });
  const response = await chat.POST(post({ text: "delete item " + libraryItemId }), route(parent.id));
  await vi.waitFor(async () => expect((await service.recover(parent.id)).activeRun?.status).toBe("awaiting_approval"));
  const approval = (await service.recover(parent.id)).approvals[0];
  try {
    const markdown = await (await exported(parent.id)).text();
    expect(markdown).toContain("deleteLibraryItem：待审批");
    expect(markdown).toContain(`审批：${approval.libraryItemTitle}（待审批）`);
  } finally {
    await service.decide(parent.id, approval.id, { decision: "approve", idempotencyKey: "approve-deletion" });
    await response.text();
  }
  expect(await (await exported(parent.id)).text()).toContain(`审批：${approval.libraryItemTitle}（已批准）`);
});
