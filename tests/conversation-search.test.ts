import { afterEach, beforeEach, expect, test, vi } from "vitest";
import * as collection from "@/app/api/conversations/route";
import * as branch from "@/app/api/conversations/[id]/branch/route";
import * as detail from "@/app/api/conversations/[id]/route";
import * as chat from "@/app/api/conversations/[id]/chat/route";
import * as stream from "@/app/api/conversations/[id]/stream/route";
import type { Conversation, ConversationSnapshot } from "@/lib/conversations/contracts";
import { getStore } from "@/lib/conversations/runtime";

beforeEach(() => {
  vi.stubEnv("AGENT_IN_VIEW_DB", ":memory:");
  vi.stubEnv("AGENT_IN_VIEW_TEST_MODEL", "1");
});
afterEach(() => vi.unstubAllEnvs());

const route = (id: string) => ({ params: Promise.resolve({ id }) });
const post = (body: object) => new Request("http://local", { method: "POST", body: JSON.stringify(body) });
const list = (query?: string) => collection.GET(new Request("http://local/api/conversations" +
  (query === undefined ? "" : "?" + new URLSearchParams({ query }))));

test("searches titles and visible message parts with a compact snippet and preserves the unfiltered contract", async () => {
  const store = getStore();
  const { conversation, run } = store.create("Preface " + "long ".repeat(12) + "\n  NeEdLe" + "\n ".repeat(30) + "tail ".repeat(20));
  store.update(conversation.id, { title: "Renamed" });
  store.finish(run, "completed", null, {
    id: run.id,
    role: "assistant",
    parts: [
      { type: "text", text: "Assistant phrase" },
      { type: "reasoning", text: "private reasoning" },
      { type: "dynamic-tool", toolName: "check", toolCallId: "tool", state: "output-available",
        input: "private input", output: "private output" },
      { type: "data-attachment", data: { filename: "private attachment", content: "private file content" } },
    ],
  });
  const preferred = store.create("Needle again").conversation;
  const matches = await (await list("  nEEdLe ")).json();
  expect(matches).toEqual([
    expect.objectContaining({ id: preferred.id, matchSource: "title" }),
    expect.objectContaining({ id: conversation.id, matchSource: "message", matchSnippet: expect.stringMatching(/^\.\.\..*NeEdLe tail.*\.\.\.$/) }),
  ]);
  expect(matches[0].matchSnippet).toBeUndefined();
  expect(await (await list("assistant PHRASE")).json()).toMatchObject([
    { id: conversation.id, matchSource: "message", matchSnippet: "Assistant phrase" },
  ]);
  expect(await (await list("private")).json()).toEqual([]);
  expect(await (await list()).json()).toEqual(store.list());
  expect(await (await list("   ")).json()).toEqual(await (await list()).json());
  expect((await list("x".repeat(201))).status).toBe(400);
});

test("searches copied messages in both conversations and isolates diverging messages", async () => {
  const parent: Conversation = await (await collection.POST(post({ firstMessage: "Root with inherited keyword" }))).json();
  await (await stream.GET(new Request("http://local?runId=" + parent.activeRunId + "&afterSeq=0"), route(parent.id))).text();
  await (await chat.POST(post({ text: "Parent-exclusive text" }), route(parent.id))).text();
  const snapshot: ConversationSnapshot = await (await detail.GET(new Request("http://local"), route(parent.id))).json();
  const child: Conversation = await (await branch.POST(post({
    kind: "edit", sourceMessageId: snapshot.messages[2].id, text: "Branch-exclusive text",
  }), route(parent.id))).json();
  await (await stream.GET(new Request("http://local?runId=" + child.activeRunId + "&afterSeq=0"), route(child.id))).text();
  const ids = async (query: string) => (await (await list(query)).json()).map(({ id }: Conversation) => id);
  expect(await ids("inherited keyword")).toEqual([child.id, parent.id]);
  expect(await ids("parent-exclusive")).toEqual([parent.id]);
  expect(await ids("branch-exclusive")).toEqual([child.id]);
});
