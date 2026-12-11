import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import * as collection from "@/app/api/conversations/route";
import * as detail from "@/app/api/conversations/[id]/route";
import * as branch from "@/app/api/conversations/[id]/branch/route";
import * as chat from "@/app/api/conversations/[id]/chat/route";
import * as stream from "@/app/api/conversations/[id]/stream/route";
import { openConversationDatabase } from "@/lib/conversations/connection";
import type { Conversation, ConversationSnapshot } from "@/lib/conversations/contracts";

beforeEach(() => {
  vi.stubEnv("AGENT_IN_VIEW_DB", ":memory:");
  vi.stubEnv("AGENT_IN_VIEW_TEST_MODEL", "1");
});
afterEach(() => vi.unstubAllEnvs());

const route = (id: string) => ({ params: Promise.resolve({ id }) });
const request = (body: object) => new Request("http://local", { method: "POST", body: JSON.stringify(body) });
const recover = async (id: string): Promise<ConversationSnapshot> =>
  (await detail.GET(new Request("http://local"), route(id))).json();
const finish = async ({ id, activeRunId }: Conversation) => {
  await (await stream.GET(new Request("http://local?runId=" + activeRunId + "&afterSeq=0"), route(id))).text();
  return recover(id);
};
const start = async (firstMessage: string): Promise<Conversation> =>
  (await collection.POST(request({ firstMessage }))).json();
const send = async (id: string, text: string) => {
  await (await chat.POST(request({ text }), route(id))).text();
};

test("edits a historical user message in a new conversation with its own run and message IDs", async () => {
  const { id } = (await finish(await start("First question"))).conversation;
  await send(id, "Second question");
  await send(id, "Third question");
  const original = await recover(id);
  const sourceMessageId = original.messages[2].id;
  const edit = (input: object) => branch.POST(request({ kind: "edit", sourceMessageId, text: "  A new direction  ", ...input }), route(id));
  expect((await edit({ text: "  " })).status).toBe(400);
  expect((await edit({ sourceMessageId: original.messages[1].id })).status).toBe(400);
  expect((await edit({ sourceMessageId: "missing" })).status).toBe(404);

  const result = await edit({});
  expect(result.status).toBe(201);
  const created: Conversation = await result.json();
  expect(created).toMatchObject({ parentConversationId: id, branchSourceMessageId: sourceMessageId, branchKind: "edit", title: "A new direction" });
  expect(created.activeRunId).toBeTruthy();
  const child = await finish(created);
  expect(child.lastRun).toMatchObject({ status: "completed", retry: false });
  expect(child.messages.map(({ parts }) => parts.find((part) => part.type === "text")?.text)).toEqual([
    "First question", "已收到：First question", "A new direction", "已收到：A new direction",
  ]);
  expect(child.messages.every(({ id }) => !original.messages.some((message) => message.id === id))).toBe(true);
  expect(child.parentConversation).toEqual({ id, title: "First question" });
  expect(await recover(id)).toEqual({ ...original, branches: [expect.objectContaining({ id: created.id, branchSourceMessageId: sourceMessageId })] });

  const first: Conversation = await (await edit({ sourceMessageId: original.messages[0].id })).json();
  expect((await finish(first)).messages.map(({ role }) => role)).toEqual(["user", "assistant"]);
});

test("branches from saved history without stopping an active parent run", async () => {
  const parent = await start("slow original run");
  const before = await recover(parent.id);
  expect(before.activeRun?.status).toBe("running");
  const response = await branch.POST(request({
    kind: "edit", sourceMessageId: before.messages[0].id, text: "Parallel branch",
  }), route(parent.id));
  expect(response.status).toBe(201);
  expect((await finish(await response.json())).lastRun?.status).toBe("completed");
  expect((await recover(parent.id)).activeRun?.id).toBe(parent.activeRunId);
  expect((await finish(parent)).lastRun?.status).toBe("completed");
});

test("regenerates a historical assistant message from its preceding user message", async () => {
  const parent = await start("First context");
  await finish(parent);
  await send(parent.id, "inspect context");
  await send(parent.id, "Later context");
  await detail.PATCH(new Request("http://local", {
    method: "PATCH", body: JSON.stringify({ title: "Renamed conversation" }),
  }), route(parent.id));
  const original = await recover(parent.id);
  const regenerate = (sourceMessageId: string) => branch.POST(request({ kind: "regenerate", sourceMessageId }), route(parent.id));
  expect((await regenerate("missing")).status).toBe(404);
  expect((await regenerate(original.messages[2].id)).status).toBe(400);

  const response = await regenerate(original.messages[3].id);
  expect(response.status).toBe(201);
  const created: Conversation = await response.json();
  expect(created).toMatchObject({ title: "Renamed conversation", branchKind: "regenerate", branchSourceMessageId: original.messages[3].id });
  const child = await finish(created);
  expect(child.lastRun).toMatchObject({ status: "completed", retry: false });
  expect(child.messages.map(({ parts }) => parts.find((part) => part.type === "text")?.text)).toEqual([
    "First context", "已收到：First context", "inspect context", "模型收到 3 条消息",
  ]);
  expect(child.messages.every(({ id }) => !original.messages.some((message) => message.id === id))).toBe(true);
  expect((await recover(parent.id)).messages).toEqual(original.messages);
});

test("inherits the highest referenced artifact version and isolates approvals and library side effects", async () => {
  const artifactApi = await import("@/app/api/conversations/[id]/artifacts/[artifactId]/route");
  const approvalApi = await import("@/app/api/conversations/[id]/approvals/[approvalId]/route");
  const library = await import("@/app/api/library/route");
  const parent = await start("publish plan");
  const initial = await finish(parent);
  const original = initial.artifacts[0];
  const decide = (id: string, approvalId: string, input: object) => approvalApi.POST(request(input), {
    params: Promise.resolve({ id, approvalId }),
  });
  const published = await decide(parent.id, initial.approvals[0].id, {
    decision: "approve", version: 1, contentHash: original.contentHash, idempotencyKey: "initial-publication",
  });
  expect(published.status).toBe(200);
  const { libraryItemId } = await published.json();

  await send(parent.id, "update artifact " + original.id);
  const beforeCut = await recover(parent.id);
  expect(beforeCut.artifacts[0]).toMatchObject({ version: 2, title: "更新计划" });
  await send(parent.id, "Cut here");
  const cut = (await recover(parent.id)).messages.at(-2)!;
  const artifactRoute = (id: string, artifactId: string) => ({ params: Promise.resolve({ id, artifactId }) });
  const readArtifact = async (id: string, artifactId: string) =>
    (await artifactApi.GET(new Request("http://local"), artifactRoute(id, artifactId))).json();
  const save = (id: string, artifactId: string, expectedVersion: number) => artifactApi.PATCH(request({
    expectedVersion, title: "Later change", content: "# Independent edit",
  }), artifactRoute(id, artifactId));
  expect((await save(parent.id, original.id, 2)).status).toBe(200);
  await send(parent.id, "publish plan");

  const deleting = await chat.POST(request({ text: "delete item " + libraryItemId }), route(parent.id));
  await vi.waitFor(async () => expect((await recover(parent.id)).activeRun?.status).toBe("awaiting_approval"));
  const pending = await recover(parent.id);
  expect(pending.approvals.filter(({ status }) => status === "pending").map(({ kind }) => kind))
    .toEqual(expect.arrayContaining(["tool_action", "publish_artifact"]));
  const fork = (id: string, sourceMessageId: string) => branch.POST(request({
    kind: "edit", sourceMessageId, text: "Explore the snapshot",
  }), route(id));
  try {
    const response = await fork(parent.id, cut.id);
    expect(response.status).toBe(201);
    const child = await finish(await response.json());
    expect(child.approvals).toEqual([]);
    expect(child.artifacts).toHaveLength(1);
    const copy = child.artifacts[0];
    expect(copy.id).not.toBe(original.id);
    expect(copy).toMatchObject({ version: 1, title: "更新计划", contentHash: beforeCut.artifacts[0].contentHash });
    expect((await readArtifact(child.conversation.id, copy.id)).versions).toMatchObject([{ version: 1, content: "# Agent 更新" }]);
    const inheritedParts = child.messages.slice(0, 4).flatMap(({ parts }) => parts);
    expect(inheritedParts.filter((part) => part.type === "data-artifact")).toEqual(
      expect.arrayContaining([expect.objectContaining({ data: { artifactId: copy.id } })]),
    );
    expect(inheritedParts.filter((part) => part.type === "tool-updateArtifact")).toMatchObject([
      { output: { artifactId: copy.id, version: 1 } },
    ]);
    expect(JSON.stringify(inheritedParts.filter(({ type }) => type !== "text"))).not.toContain(original.id);

    const nested = await finish(await (await fork(child.conversation.id, child.messages[4].id)).json());
    expect(nested.artifacts).toMatchObject([{ version: 1, contentHash: copy.contentHash }]);
    expect((await save(child.conversation.id, copy.id, 1)).status).toBe(200);
    expect((await readArtifact(parent.id, original.id)).currentVersion).toBe(3);

    await send(child.conversation.id, "publish artifact " + copy.id);
    const ready = await recover(child.conversation.id);
    const publication = ready.approvals[0];
    expect(publication).toMatchObject({ status: "pending", artifactId: copy.id, targetVersion: 2 });
    expect((await decide(child.conversation.id, publication.id, {
      decision: "approve", version: 2, contentHash: ready.artifacts[0].contentHash, idempotencyKey: "branch-publication",
    })).status).toBe(200);
    expect(await (await library.GET(new Request("http://local"))).json()).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: libraryItemId, sourceConversationId: parent.id }),
      expect.objectContaining({ sourceConversationId: child.conversation.id, content: "# Independent edit" }),
    ]));
    expect((await recover(parent.id)).approvals).toEqual(pending.approvals);
    expect((await recover(parent.id)).activeRun?.id).toBe(pending.activeRun?.id);
  } finally {
    const deletion = pending.approvals.find(({ kind }) => kind === "tool_action")!;
    await decide(parent.id, deletion.id, { decision: "reject", idempotencyKey: "clean-up-deletion" });
    await deleting.text();
  }
});

test("lists direct branches and preserves nested descendants after deleting a parent", async () => {
  const parent = await finish(await start("Tree root"));
  async function fork(from: ConversationSnapshot, text: string) {
    const response = await branch.POST(request({ kind: "edit", sourceMessageId: from.messages[0].id, text }),
      route(from.conversation.id));
    expect(response.status).toBe(201);
    return finish(await response.json());
  }
  const child = await fork(parent, "Child branch");
  const grandchild = await fork(child, "Grandchild branch");
  const sibling = await fork(parent, "Sibling branch");
  const summary = (snapshot: ConversationSnapshot) => expect.objectContaining({ id: snapshot.conversation.id });
  const children = (await recover(parent.conversation.id)).branches;
  expect(children).toHaveLength(2);
  expect(children).toEqual(expect.arrayContaining([summary(child), summary(sibling)]));
  expect((await recover(child.conversation.id)).branches).toEqual([summary(grandchild)]);
  expect((await detail.DELETE(new Request("http://local"), route(parent.conversation.id))).status).toBe(204);

  const restored = await recover(child.conversation.id);
  expect(restored.parentConversation).toBeNull();
  expect(restored.conversation.parentConversationId).toBeNull();
  expect(restored.messages).toEqual(child.messages);
  expect(restored.branches).toEqual([summary(grandchild)]);
  expect(await (await collection.GET(new Request("http://local"))).json()).toEqual(expect.arrayContaining([
    expect.objectContaining({ id: child.conversation.id, parentConversationId: null }),
    expect.objectContaining({ id: sibling.conversation.id, parentConversationId: null }),
    expect.objectContaining({ id: grandchild.conversation.id, parentConversationId: child.conversation.id }),
  ]));
});

test("regenerates a saved partial failure with a separate run and no earlier attempt artifacts", async () => {
  const parent = await finish(await start("fail after artifact"));
  expect(parent.lastRun?.status).toBe("failed");
  const partial = parent.messages.at(-1)!;
  expect(partial).toMatchObject({ role: "assistant" });
  expect(parent.artifacts).toHaveLength(1);

  const response = await branch.POST(request({ kind: "regenerate", sourceMessageId: partial.id }),
    route(parent.conversation.id));
  expect(response.status).toBe(201);
  const child = await finish(await response.json());
  expect(child.lastRun).toMatchObject({ status: "failed", retry: false });
  expect(child.messages.map(({ role }) => role)).toEqual(["user", "assistant"]);
  expect(child.messages.at(-1)?.id).not.toBe(partial.id);
  expect(child.artifacts).toHaveLength(1);
  expect(child.artifacts[0].id).not.toBe(parent.artifacts[0].id);
  expect((await recover(parent.conversation.id)).artifacts).toEqual(parent.artifacts);
});

test("regenerates a stopped partial answer but rejects its streaming prefix as a source", async () => {
  const stop = await import("@/app/api/conversations/[id]/stop/route");
  const parent = await start("slow stopped source");
  const regenerate = (sourceMessageId: string) =>
    branch.POST(request({ kind: "regenerate", sourceMessageId }), route(parent.id));
  await vi.waitFor(async () => {
    expect((await recover(parent.id)).messages.at(-1)?.parts).toContainEqual(
      expect.objectContaining({ type: "text", text: "前缀。 " }),
    );
  });
  expect((await regenerate(parent.activeRunId!)).status).toBe(404);
  expect((await stop.POST(request({ runId: parent.activeRunId }), route(parent.id))).status).toBe(204);
  const stopped = await finish(parent);
  expect(stopped.lastRun?.status).toBe("stopped");
  const response = await regenerate(stopped.messages.at(-1)!.id);
  expect(response.status).toBe(201);
  const child = await finish(await response.json());
  expect(child.lastRun?.status).toBe("completed");
  expect(child.messages.map(({ role }) => role)).toEqual(["user", "assistant"]);
  expect((await recover(parent.id)).messages).toEqual(stopped.messages);
});

test("rejects an assistant without a previous user and drops unresolved artifact notifications from copied history", async () => {
  const directory = mkdtempSync(join(tmpdir(), "agent-in-view-branch-history-"));
  const filename = join(directory, "history.db");
  vi.stubEnv("AGENT_IN_VIEW_DB", filename);
  try {
    const sqlite = openConversationDatabase(filename);
    try {
      sqlite.exec(`
        INSERT INTO conversations (id, title, created_at, updated_at)
          VALUES ('parent', 'Imported history', '2026-01-01', '2026-01-01');
        INSERT INTO messages (id, conversation_id, message) VALUES
          ('assistant-first', 'parent', '{"id":"assistant-first","role":"assistant","parts":[
            {"type":"text","text":"Saved partial result"},
            {"type":"data-artifact","data":{"artifactId":"no-tool-output"}}
          ]}'),
          ('user-second', 'parent', '{"id":"user-second","role":"user","parts":[{"type":"text","text":"Original question"}]}');
      `);
    } finally {
      sqlite.close();
    }
    expect((await branch.POST(request({
      kind: "regenerate", sourceMessageId: "assistant-first",
    }), route("parent"))).status).toBe(400);
    const created = await branch.POST(request({
      kind: "edit", sourceMessageId: "user-second", text: "New question",
    }), route("parent"));
    expect(created.status).toBe(201);
    const child = await finish(await created.json());
    expect(child.messages[0].parts).toEqual([{ type: "text", text: "Saved partial result" }]);
    expect(child.artifacts).toEqual([]);
    expect((await recover("parent")).messages[0].parts).toHaveLength(2);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("reports invalid sources even when a model is unavailable and creates no branch for a valid request", async () => {
  const parent = await finish(await start("Original question"));
  vi.stubEnv("AGENT_IN_VIEW_TEST_MODEL", "");
  vi.stubEnv("OPENAI_API_KEY", "");
  const regenerate = (sourceMessageId: string) => branch.POST(
    request({ kind: "regenerate", sourceMessageId }), route(parent.conversation.id),
  );
  expect((await regenerate("missing")).status).toBe(404);
  expect((await regenerate(parent.messages[0].id)).status).toBe(400);
  const unavailable = await regenerate(parent.messages[1].id);
  expect(unavailable.status).toBe(400);
  expect(await unavailable.json()).toMatchObject({ error: expect.stringContaining("切换") });
  expect((await recover(parent.conversation.id)).branches).toEqual([]);
});

test("continues the same branch run when a model uses the parent's artifact version", async () => {
  const parent = await finish(await start("create artifacts"));
  const id = parent.conversation.id;
  const original = parent.artifacts.find(({ title }) => title === "计划")!;
  await send(id, "update artifact " + original.id);
  await send(id, "update from v2");
  const before = await recover(id);
  expect(before.artifacts.find((artifact) => artifact.id === original.id)?.version).toBe(3);

  const seeded = await branch.POST(request({
    kind: "edit", sourceMessageId: before.messages.at(-2)!.id, text: "update from v2",
  }), route(id));
  expect(seeded.status).toBe(201);
  const created: Conversation = await seeded.json();
  const after = await finish(created);
  expect(after.lastRun).toMatchObject({ id: created.activeRunId, status: "completed", retry: false });
  const copy = after.artifacts.find(({ title }) => title === "分支更新")!;
  expect(copy.id).not.toBe(original.id);
  const attempts = after.messages.at(-1)?.parts.filter(({ type }) => type === "tool-updateArtifact");
  expect(attempts).toMatchObject([
    { input: { expectedVersion: 2 }, output: { status: "version_conflict", currentVersion: 1, content: "# Agent 更新" } },
    { input: { expectedVersion: 1 }, output: { artifactId: copy.id, version: 2 } },
  ]);
  expect(after.artifacts.find((artifact) => artifact.id === copy.id)).toMatchObject({ version: 2, title: "分支更新" });
  expect((await recover(id)).artifacts).toEqual(before.artifacts);
});
