import { createServer } from "node:http";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, expect, test, vi } from "vitest";
import { GET as library } from "@/app/api/library/route";
import { POST as create } from "@/app/api/tasks/route";
import { GET as recover } from "@/app/api/tasks/[id]/route";
import { POST as decide } from "@/app/api/tasks/[id]/approvals/[approvalId]/route";
import { POST as chat } from "@/app/api/tasks/[id]/chat/route";
import { POST as edit } from "@/app/api/tasks/[id]/draft/route";
import { POST as retry } from "@/app/api/tasks/[id]/retry/route";
import { GET as stream } from "@/app/api/tasks/[id]/stream/route";
import { taskService } from "@/lib/agent/task-service";
import { TaskStore } from "@/lib/db/task-store";
import type { ApprovalDecision, DecisionResult, Progress, Scenario, TaskRecovery, TaskSnapshot } from "@/lib/task";

const dir = mkdtempSync(join(tmpdir(), "agent-in-view-api-"));
const filename = join(dir, "test.db");
let orphan: { id: string; runId: string };

beforeAll(() => {
  const store = new TaskStore(filename);
  const task = store.createTask("happy-path");
  const { runId } = store.start(task.id, { id: "orphan-prompt", text: "Review weekly feedback" });
  store.beginStep(task.id, runId, "retrieve");
  store.completeStep(task.id, runId, "retrieve", [], "Saved retrieval");
  store.beginStep(task.id, runId, "group");
  orphan = { id: task.id, runId };
  store.close();
  vi.stubEnv("AGENT_IN_VIEW_DB", filename);
  vi.stubEnv("OPENAI_API_KEY", "");
});

afterAll(() => {
  taskService().store.close();
  vi.unstubAllEnvs();
  rmSync(dir, { recursive: true, force: true });
});

const get = (path = "") => new Request(`http://localhost/${path}`);
const post = (body: unknown) => new Request("http://localhost", {
  method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
});
const route = (id: string) => ({ params: Promise.resolve({ id }) });

function progress(sse: string): Progress[] {
  return sse.split("\n").flatMap((line) => {
    if (!line.startsWith('data: {"type":"data-progress"')) return [];
    return [JSON.parse(line.slice(6)).data as Progress];
  });
}

async function createTask(scenario: Scenario = "happy-path"): Promise<TaskSnapshot> {
  const response = await create(post({ scenario }));
  expect(response.status).toBe(201);
  return response.json();
}

async function task(id: string): Promise<TaskRecovery> {
  const response = await recover(get(), route(id));
  expect(response.status).toBe(200);
  return response.json();
}

async function start(id: string) {
  const response = await chat(post({ messageId: "prompt", text: "Summarize this week" }), route(id));
  expect(response.status).toBe(200);
  return progress(await response.text());
}

function approvalInput(recovery: TaskRecovery, decision: ApprovalDecision["decision"] = "approve"): ApprovalDecision {
  const draft = recovery.snapshot.drafts.at(-1)!;
  return { decision, draftVersion: draft.version, contentHash: draft.contentHash, idempotencyKey: "original-request" };
}

function decideTask(recovery: TaskRecovery, input = approvalInput(recovery)) {
  return decide(post(input), { params: Promise.resolve({ id: recovery.snapshot.id, approvalId: recovery.snapshot.approval!.id }) });
}

test("rejects stale versions and conflicting hashes and binds an atomic, idempotent approval to v2", async () => {
  const { id } = await createTask();
  await start(id);
  const v1 = await task(id);
  const edited = await edit(post({ title: "Revised weekly feedback", markdown: "[FB-003]", draftVersion: 1 }), route(id));
  expect(edited.status).toBe(200);
  const v2 = await task(id);

  expect(v2.snapshot.approval?.id).toBe(v1.snapshot.approval?.id);
  expect(v2.snapshot.drafts[0]).toEqual(v1.snapshot.drafts[0]);
  expect((await decideTask(v1)).status).toBe(409);
  for (const contentHash of ["wrong", "", "a".repeat(65)]) {
    expect((await decideTask(v2, { ...approvalInput(v2), contentHash })).status).toBe(409);
  }
  const request = approvalInput(v2);
  const attempts = await Promise.all([decideTask(v2), decideTask(v2), decideTask(v2, { ...request, idempotencyKey: "another-click" })]);
  expect(attempts.map((response) => response.status)).toEqual([200, 200, 200]);
  const [first, second, third]: DecisionResult[] = await Promise.all(attempts.map((response) => response.json()));
  expect(first).toEqual(second);
  expect(first).toEqual(third);
  expect(first.document).toMatchObject({ title: "Revised weekly feedback", markdown: "[FB-003]", draftVersion: 2 });
  expect((await decideTask(v2, { ...request, decision: "reject" })).status).toBe(409);
  expect((await edit(post({ title: "After approval", markdown: "Should be rejected", draftVersion: 2 }), route(id))).status).toBe(409);
  const libraryDocuments = await (await library()).json() as { taskId: string; id: string }[];
  expect(libraryDocuments.filter((document) => document.taskId === id).map((document) => document.id)).toEqual([first.document?.id]);
});

test("rejection ends a task without writing a library document", async () => {
  const { id } = await createTask("user-reject");
  await start(id);
  const pending = await task(id);
  const request = approvalInput(pending, "reject");
  const result: DecisionResult = await (await decideTask(pending, request)).json();
  expect(result.document).toBeNull();
  expect((await task(id)).snapshot).toMatchObject({ status: "rejected", document: null, drafts: pending.snapshot.drafts });
  expect((await (await library()).json() as { taskId: string }[]).some((document) => document.taskId === id)).toBe(false);
});

test("uses the recovered cursor to resume the original run without repeating events", async () => {
  const { id } = await createTask("disconnect-resume");
  const [first] = await start(id);
  const loaded = await task(id);
  expect(first?.runId).toBe(loaded.snapshot.activeRunId);
  expect(loaded.lastSeq).toBeGreaterThanOrEqual(first.seq);
  const joined = await stream(get(`stream?runId=${first.runId}&afterSeq=${loaded.lastSeq}`), route(id));
  const later = progress(await joined.text());
  expect(later.length).toBeGreaterThan(0);
  expect(later.every((event) => event.runId === first.runId && event.seq > loaded.lastSeq)).toBe(true);
  expect(later.map((event) => event.seq)).toEqual([...new Set(later.map((event) => event.seq))].sort((a, b) => a - b));
  expect((await task(id)).snapshot.status).toBe("awaiting_approval");
});

test("retains checkpoints after a tool failure and coalesces explicit retries into a new run", async () => {
  const { id } = await createTask("tool-failure");
  const [first] = await start(id);
  const failed = await task(id);
  expect(failed.snapshot.status).toBe("failed");
  expect(failed.snapshot.steps.slice(0, 2).map((step) => step.status)).toEqual(["completed", "completed"]);

  const [a, b] = await Promise.all([
    retry(post({ runId: first.runId }), route(id)),
    retry(post({ runId: first.runId }), route(id)),
  ]);
  const one: { runId: string } = await a.json();
  const two: { runId: string } = await b.json();
  expect(one.runId).not.toBe(first.runId);
  expect(two.runId).toBe(one.runId);
  const resumed = await stream(get(`stream?runId=${one.runId}&afterSeq=${failed.lastSeq}`), route(id));
  expect(progress(await resumed.text()).map(({ label }) => label)).toEqual(["撰写周报", "周报已生成"]);
  const ready = await task(id);
  expect(ready.snapshot.steps.slice(0, 2)).toEqual(failed.snapshot.steps.slice(0, 2));
});

test("restores a persisted orphaned run as interrupted, then reuses its checkpoint", async () => {
  const interrupted = await task(orphan.id);
  expect(interrupted.snapshot).toMatchObject({ activeRunId: null, lastRunId: orphan.runId, status: "interrupted" });
  expect(interrupted.snapshot.steps[0]).toMatchObject({ id: "retrieve", status: "completed", outputJson: [] });
  expect((await task(orphan.id)).snapshot.status).toBe("interrupted");
  const response = await retry(post({ runId: orphan.runId }), route(orphan.id));
  expect(response.status).toBe(200);
  const { runId } = await response.json();
  expect(runId).not.toBe(orphan.runId);
  const resumed = await stream(get(`stream?runId=${runId}&afterSeq=${interrupted.lastSeq}`), route(orphan.id));
  expect(progress(await resumed.text()).filter((event) => event.label === "检索反馈")).toEqual([]);
  expect((await task(orphan.id)).snapshot.status).toBe("awaiting_approval");
});

test("runs Live against a compatible model endpoint and saves through the same approval API", async () => {
  let received = "";
  let endpoint: string | undefined;
  const model = createServer(async (request, response) => {
    request.setEncoding("utf8");
    for await (const chunk of request) received += String(chunk);
    endpoint = request.url;
    response.setHeader("content-type", "application/json");
    response.end(JSON.stringify({
      id: "chatcmpl-mock", object: "chat.completion", created: 1, model: "fixture",
      choices: [{ index: 0, finish_reason: "stop", message: { role: "assistant", content: "场景验证：需要恢复原任务。 [FB-001]" } }],
      usage: { prompt_tokens: 5, completion_tokens: 6, total_tokens: 11 },
    }));
  });
  await new Promise<void>((resolve) => model.listen(0, "127.0.0.1", resolve));
  const address = model.address();
  if (!address || typeof address === "string") throw new Error("Model fixture could not start");

  vi.stubEnv("OPENAI_API_KEY", "fixture-key");
  vi.stubEnv("OPENAI_BASE_URL", `http://127.0.0.1:${address.port}/v1`);
  vi.stubEnv("OPENAI_MODEL", "fixture");
  try {
    const { id } = await createTask("live");
    await start(id);
    const pending = await task(id);
    expect(pending.snapshot.drafts[0]?.markdown).toContain("场景验证：需要恢复原任务。 [FB-001]");
    expect(endpoint).toBe("/v1/chat/completions");
    expect(received).toContain("FB-006");
    const saved = await decideTask(pending);
    expect(saved.status).toBe(200);
    expect((await saved.json() as DecisionResult).document?.markdown).toContain("[FB-001]");
  } finally {
    vi.unstubAllEnvs();
    await new Promise<void>((resolve, reject) => model.close((error) => error ? reject(error) : resolve()));
  }
});
