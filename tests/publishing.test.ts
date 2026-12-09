import { afterEach, expect, test, vi } from "vitest";
import type { ConversationSnapshot } from "@/lib/conversations/contracts";

afterEach(() => vi.unstubAllEnvs());

test("publish reviews the latest saved version and concurrent retries write one library item", async () => {
  vi.stubEnv("AGENT_IN_VIEW_DB", ":memory:");
  vi.stubEnv("AGENT_IN_VIEW_TEST_MODEL", "1");
  const list = await import("@/app/api/conversations/route");
  const detail = await import("@/app/api/conversations/[id]/route");
  const stream = await import("@/app/api/conversations/[id]/stream/route");
  const artifacts = await import("@/app/api/conversations/[id]/artifacts/[artifactId]/route");
  const approval = await import("@/app/api/conversations/[id]/approvals/[approvalId]/route");
  const library = await import("@/app/api/library/route");
  const created = await list.POST(new Request("http://local", {
    method: "POST", body: JSON.stringify({ firstMessage: "publish plan" }),
  }));
  const { id, activeRunId } = await created.json();
  const route = { params: Promise.resolve({ id }) };
  await (await stream.GET(new Request("http://local?runId=" + activeRunId + "&afterSeq=0"), route)).text();
  const snapshot: ConversationSnapshot = await (await detail.GET(new Request("http://local"), route)).json();
  expect(snapshot.activeRun).toBeNull();
  expect(snapshot.approvals).toMatchObject([{ kind: "publish_artifact", status: "pending", targetVersion: 1 }]);
  const artifact = snapshot.artifacts[0];
  const target = { params: Promise.resolve({ id, approvalId: snapshot.approvals[0].id }) };
  const approve = (version: number, contentHash: string, idempotencyKey: string, decision = "approve") =>
    approval.POST(new Request("http://local", {
      method: "POST", body: JSON.stringify({ decision, version, contentHash, idempotencyKey }),
    }), target);
  const saved = await artifacts.PATCH(new Request("http://local", {
    method: "PATCH", body: JSON.stringify({ title: "计划", content: "新的检索关键词", expectedVersion: 1 }),
  }), { params: Promise.resolve({ id, artifactId: artifact.id }) });
  const latest = await saved.json();
  expect((await approve(1, artifact.contentHash, "stale")).status).toBe(409);
  expect((await approve(2, "0".repeat(64), "bad-hash")).status).toBe(409);
  const responses = await Promise.all([
    approve(2, latest.contentHash, "retry"),
    approve(2, latest.contentHash, "retry"),
    approve(2, latest.contentHash, "another-click"),
  ]);
  expect(responses.map(({ status }) => status)).toEqual([200, 200, 200]);
  const results = await Promise.all(responses.map((response) => response.json()));
  expect(new Set(results.map((result) => result.libraryItemId)).size).toBe(1);
  expect((await approve(2, latest.contentHash, "retry", "reject")).status).toBe(409);
  const items = await (await library.GET(new Request("http://local?query=检索关键词"))).json();
  expect(items).toMatchObject([{ id: results[0].libraryItemId, sourceConversationId: id, content: "新的检索关键词" }]);
});
