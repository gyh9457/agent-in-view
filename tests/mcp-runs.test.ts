import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { asSchema, jsonSchema, tool } from "ai";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { POST as create } from "@/app/api/conversations/route";
import { GET as recover } from "@/app/api/conversations/[id]/route";
import { POST as decide } from "@/app/api/conversations/[id]/approvals/[approvalId]/route";
import { POST as stop } from "@/app/api/conversations/[id]/stop/route";
import { GET as stream } from "@/app/api/conversations/[id]/stream/route";
import { GET as trace } from "@/app/api/conversations/[id]/runs/[runId]/trace/route";
import { GET as mcpStatus } from "@/app/api/mcp/servers/route";
import { mcpClientManager } from "@/lib/mcp/client-manager";
import { discoverMcpRunTools } from "@/lib/mcp/run-tools";
import type { McpServerConfig } from "@/lib/mcp/config";
import type { ConversationSnapshot, DecisionInput, RunEvent, RunTraceDetail } from "@/lib/conversations/contracts";

const fixturePath = fileURLToPath(new URL("./fixtures/mcp-server.mjs", import.meta.url));
let tempDir: string;
let startLog: string;

beforeEach(() => {
  tempDir = mkdtempSync(join(tmpdir(), "agent-in-view-mcp-runs-"));
  startLog = join(tempDir, "starts");
  vi.stubEnv("AGENT_IN_VIEW_DB", ":memory:");
  vi.stubEnv("AGENT_IN_VIEW_TEST_MODEL", "1");
});

afterEach(async () => {
  try {
    await mcpClientManager.closeAll();
    if (existsSync(startLog)) {
      for (const pid of readFileSync(startLog, "utf8").trim().split("\n").map(Number)) {
        expect(() => process.kill(pid, 0)).toThrow(/ESRCH/);
      }
    }
  } finally {
    vi.unstubAllEnvs();
    rmSync(tempDir, { recursive: true, force: true });
  }
});

function fixture(overrides: Partial<McpServerConfig> = {}) {
  return {
    id: "fixture", name: "Fixture", transport: "stdio", command: process.execPath, args: [fixturePath],
    env: { MCP_FIXTURE_START_LOG: startLog },
    ...overrides,
  };
}

function configure(...servers: ReturnType<typeof fixture>[]) {
  vi.stubEnv("MCP_SERVERS", JSON.stringify(servers));
}

async function start(firstMessage: string) {
  const response = await create(new Request("http://local", { method: "POST", body: JSON.stringify({ firstMessage }) }));
  expect(response.status).toBe(201);
  const { id, activeRunId: runId }: { id: string; activeRunId: string } = await response.json();
  return { id, runId };
}

type StartedRun = Awaited<ReturnType<typeof start>>;

async function readTrace({ id, runId }: StartedRun): Promise<RunTraceDetail> {
  const response = await trace(new Request("http://local"), { params: Promise.resolve({ id, runId }) });
  expect(response.status).toBe(200);
  return response.json();
}

async function finish(run: StartedRun) {
  const { id, runId } = run;
  const response = await stream(new Request(`http://local?runId=${runId}&afterSeq=0`), { params: Promise.resolve({ id }) });
  expect(response.status).toBe(200);
  const events = (await response.text()).split("\n")
    .filter((line) => line.startsWith("data: {"))
    .map((line): { type: string; data: RunEvent } => JSON.parse(line.slice(6)))
    .filter(({ type }) => type === "data-run-event").map(({ data }) => data.chunk);
  return { events, trace: await readTrace(run) };
}

async function snapshot({ id }: StartedRun): Promise<ConversationSnapshot> {
  const response = await recover(new Request("http://local"), { params: Promise.resolve({ id }) });
  expect(response.status).toBe(200);
  return response.json();
}

function pendingApproval(run: StartedRun) {
  return vi.waitFor(async () => {
    const current = await snapshot(run);
    expect(current.activeRun).toMatchObject({ id: run.runId, status: "awaiting_approval" });
    const pending = current.approvals.find(({ status }) => status === "pending");
    expect(pending).toBeDefined();
    return pending!;
  });
}

function decideTool({ id }: StartedRun, approvalId: string, input: DecisionInput) {
  return decide(new Request("http://local", {
    method: "POST", body: JSON.stringify(input),
  }), { params: Promise.resolve({ id, approvalId }) });
}

test.each([
  { approval: "never" },
  { autoApproveTools: ["lookup_doc"] },
] satisfies Partial<McpServerConfig>[])("executes an auto-approved tool with %j and continues the Run", async (policy) => {
  configure(fixture(policy));
  const result = await finish(await start("mcp lookup draft"));
  expect(result.events).toEqual(expect.arrayContaining([
    expect.objectContaining({ type: "tool-input-available", toolName: "mcp__fixture__lookup_doc", input: { query: "draft" } }),
    expect.objectContaining({ type: "tool-output-available", output: {
      status: "ok", serverId: "fixture", serverName: "Fixture", toolName: "lookup_doc",
      text: "Fixture document: draft", truncated: false,
    } }),
    expect.objectContaining({ type: "text-delta", delta: "MCP result: Fixture document: draft" }),
  ]));
  expect(result.trace.summary.status).toBe("completed");
  expect(result.trace.spans).toContainEqual(expect.objectContaining({
    kind: "tool", toolName: "mcp__fixture__lookup_doc", status: "completed", durationMs: expect.any(Number),
  }));
});

test("replays bounded mixed content with non-text blocks reduced to metadata", async () => {
  configure(fixture({ approval: "never" }));
  const run = await start("mcp large");
  await finish(run);
  const { events, trace } = await finish(run);
  const toolOutput = events.find((event) => event.type === "tool-output-available")?.output;
  expect(toolOutput).toMatchObject({ status: "ok", truncated: true });
  const { text } = toolOutput as { text: string };
  expect(text.length).toBeLessThanOrEqual(16_000);
  expect(text).toMatch(/^\[非文本内容: image\/gif\]\nFixture text resource\.\n\[非文本内容: application\/octet-stream\]\n\[非文本内容: resource_link\]\nx+/);
  expect(text).toMatch(/\[MCP 工具输出已截断\]$/);
  expect(JSON.stringify(events)).not.toMatch(/R0lGODlh|Zml4dHVyZSBiaW5hcnk=/);
  expect(events).toContainEqual(expect.objectContaining({ type: "text-delta", delta: `MCP result length: ${text.length}` }));
  expect(trace.summary.status).toBe("completed");
});

test.each([
  { mode: "isError", code: "isError", error: "MCP 工具返回错误。", text: "Fixture soft failure." },
  { mode: "error", code: "call", error: "MCP 工具调用失败。" },
  { mode: "timeout", code: "timeout", error: "MCP 服务请求超时。" },
])("continues the Run and records a failed tool span after $mode", async ({ mode, code, error, text }) => {
  configure(fixture({
    approval: "never", callToolTimeoutMs: 150,
    env: { MCP_FIXTURE_START_LOG: startLog, MCP_FIXTURE_SECRET: "fixture-private-error" },
  }));
  const result = await finish(await start(`mcp fail ${mode}`));
  expect(result.events).toEqual(expect.arrayContaining([
    expect.objectContaining({ type: "tool-output-available", output: {
      status: "error", serverId: "fixture", serverName: "Fixture", toolName: "fail_tool", error, code,
      ...(text === undefined ? {} : { text, truncated: false }),
    } }),
    expect.objectContaining({ type: "text-delta", delta: `MCP error: ${text ?? error}` }),
  ]));
  expect(JSON.stringify(result)).not.toContain("fixture-private-error");
  expect(result.trace.summary).toMatchObject({ status: "completed", stepCount: 2 });
  expect(result.trace.spans).toContainEqual(expect.objectContaining({
    kind: "tool", toolName: "mcp__fixture__fail_tool", status: "failed", durationMs: expect.any(Number), error,
  }));
  if (mode === "timeout") {
    const span = result.trace.spans.find(({ kind }: { kind: string }) => kind === "tool");
    expect(span?.durationMs).toBeGreaterThanOrEqual(100);
  }
});

test("stops a pending MCP call without giving the model a soft failure", async () => {
  const callLog = join(tempDir, "calls");
  configure(fixture({ approval: "never", env: { MCP_FIXTURE_START_LOG: startLog, MCP_FIXTURE_CALL_LOG: callLog } }));
  const run = await start("mcp fail timeout");
  await vi.waitFor(() => expect(readFileSync(callLog, "utf8")).toBe("fail_tool\n"));
  const response = await stop(new Request("http://local", {
    method: "POST", body: JSON.stringify({ runId: run.runId }),
  }), { params: Promise.resolve({ id: run.id }) });
  expect(response.status).toBe(204);
  const result = await finish(run);
  expect(result.trace.summary.status).toBe("stopped");
  expect(result.events.some(({ type }) => type === "tool-output-available" || type === "text-delta")).toBe(false);
  expect(result.trace.spans).toContainEqual(expect.objectContaining({
    kind: "tool", toolName: "mcp__fixture__fail_tool", status: "stopped",
  }));
  expect((await finish(await start("mcp lookup after stop"))).trace.summary.status).toBe("completed");
});

test("waits for explicit approval even when an MCP tool advertises a read-only hint", async () => {
  const callLog = join(tempDir, "calls");
  configure(fixture({ env: { MCP_FIXTURE_START_LOG: startLog, MCP_FIXTURE_CALL_LOG: callLog } }));
  const run = await start("mcp lookup private");
  const pending = await pendingApproval(run);
  expect(existsSync(callLog)).toBe(false);
  expect((await decideTool(run, pending.id, { decision: "reject", idempotencyKey: "read-only" })).status).toBe(200);
  const result = await finish(run);
  expect(result.events).toContainEqual(expect.objectContaining({
    type: "tool-input-available", toolName: "mcp__fixture__lookup_doc",
  }));
  expect(result.events).toContainEqual(expect.objectContaining({
    type: "tool-output-available", output: expect.objectContaining({ status: "rejected" }),
  }));
  expect(existsSync(callLog)).toBe(false);
});

test("commits and replays an MCP approval while the write is still blocked", async () => {
  const callLog = join(tempDir, "calls");
  const noteLog = join(tempDir, "notes");
  const gate = join(tempDir, "release");
  configure(fixture({ env: {
    MCP_FIXTURE_START_LOG: startLog, MCP_FIXTURE_CALL_LOG: callLog,
    MCP_FIXTURE_NOTE_LOG: noteLog, MCP_FIXTURE_NOTE_GATE: gate,
  } }));
  const run = await start("mcp write private draft");
  const pending = await pendingApproval(run);
  expect(pending).toMatchObject({
    kind: "tool_action", status: "pending", toolCallId: expect.any(String),
    toolName: "mcp__fixture__write_note", toolServerId: "fixture", toolServerName: "Fixture",
    toolDisplayName: "write_note", toolInput: '{"text":"private draft"}',
  });
  expect(existsSync(callLog)).toBe(false);
  const decision = { decision: "approve", idempotencyKey: "write" } as const;
  expect((await decideTool(run, pending.id, { ...decision, version: 1, contentHash: "a".repeat(64) })).status).toBe(400);
  const response = await decideTool(run, pending.id, decision);
  expect(response.status).toBe(200);
  const receipt = await response.json();
  expect(receipt).toEqual({
    status: "approved", toolCallId: pending.toolCallId, toolName: "mcp__fixture__write_note", toolServerId: "fixture",
  });
  try {
    await vi.waitFor(() => expect(readFileSync(callLog, "utf8")).toBe("write_note\n"));
    expect(existsSync(noteLog)).toBe(false);
    expect((await snapshot(run)).activeRun?.status).toBe("running");
    const replay = await decideTool(run, pending.id, decision);
    expect(replay.status).toBe(200);
    expect(await replay.json()).toEqual(receipt);
    expect((await decideTool(run, pending.id, { ...decision, decision: "reject" })).status).toBe(409);
  } finally {
    writeFileSync(gate, "");
  }
  const result = await finish(run);
  expect(result.events).toEqual(expect.arrayContaining([
    expect.objectContaining({ type: "data-approval", data: { approvalId: pending.id } }),
    expect.objectContaining({ type: "tool-output-available", output: expect.objectContaining({ status: "ok" }) }),
    expect.objectContaining({ type: "text-delta", delta: "MCP result: Fixture note 1 recorded." }),
  ]));
  expect(result.trace.summary).toMatchObject({ runId: run.runId, status: "completed" });
  expect(result.trace.spans.filter(({ toolCallId }) => toolCallId === pending.toolCallId)).toMatchObject([
    { kind: "tool", status: "approved", approvalWaitMs: expect.any(Number) },
    { kind: "tool", status: "completed", durationMs: expect.any(Number), approvalWaitMs: null },
  ]);
  expect(await (await decideTool(run, pending.id, decision)).json()).toEqual(receipt);
  expect(readFileSync(callLog, "utf8")).toBe("write_note\n");
  expect(readFileSync(noteLog, "utf8")).toBe('{"text":"private draft"}\n');
});

test("records a rejected MCP write and resumes the same Run without a tool call", async () => {
  const callLog = join(tempDir, "calls");
  configure(fixture({ env: { MCP_FIXTURE_START_LOG: startLog, MCP_FIXTURE_CALL_LOG: callLog } }));
  const run = await start("mcp write declined");
  const pending = await pendingApproval(run);
  expect((await decideTool(run, pending.id, { decision: "reject", idempotencyKey: "decline" })).status).toBe(200);
  const result = await finish(run);
  expect(existsSync(callLog)).toBe(false);
  expect((await snapshot(run)).approvals).toMatchObject([{ id: pending.id, status: "rejected" }]);
  expect(result.trace.summary).toMatchObject({ runId: run.runId, status: "completed" });
  expect(result.trace.spans.filter(({ toolCallId }) => toolCallId === pending.toolCallId)).toMatchObject([
    { kind: "tool", status: "rejected", approvalWaitMs: expect.any(Number) },
  ]);
  expect(result.events).toEqual(expect.arrayContaining([
    expect.objectContaining({ type: "tool-output-available", output: {
      status: "rejected", serverId: "fixture", serverName: "Fixture", toolName: "write_note", message: "用户拒绝执行此工具。",
    } }),
    expect.objectContaining({ type: "text-delta", delta: "MCP rejected: 用户拒绝执行此工具。" }),
  ]));
});

test("fails an oversized MCP approval request without storing a partial parameter snapshot", async () => {
  const callLog = join(tempDir, "calls");
  configure(fixture({ env: { MCP_FIXTURE_START_LOG: startLog, MCP_FIXTURE_CALL_LOG: callLog } }));
  const run = await start("mcp oversized");
  const result = await finish(run);
  expect(existsSync(callLog)).toBe(false);
  expect((await snapshot(run)).approvals).toEqual([]);
  expect(result.trace.summary.status).toBe("failed");
  expect(result.events).toContainEqual(expect.objectContaining({ type: "tool-output-error", errorText: "工具审批参数过长。" }));
});

test("resolves consecutive MCP approvals once per tool call", async () => {
  const callLog = join(tempDir, "calls");
  configure(fixture({ env: { MCP_FIXTURE_START_LOG: startLog, MCP_FIXTURE_CALL_LOG: callLog } }));
  const run = await start("mcp write twice");
  const first = await pendingApproval(run);
  const decision = { decision: "approve", idempotencyKey: "approve" } as const;
  expect((await decideTool(run, first.id, decision)).status).toBe(200);
  const second = await pendingApproval(run);
  expect(second.id).not.toBe(first.id);
  expect(second.toolInput).toBe('{"text":"second note"}');
  expect(readFileSync(callLog, "utf8")).toBe("write_note\n");
  expect((await decideTool(run, second.id, decision)).status).toBe(200);
  const result = await finish(run);
  expect(result.events.filter(({ type }) => type === "tool-output-available")).toHaveLength(2);
  expect(readFileSync(callLog, "utf8")).toBe("write_note\nwrite_note\n");
  expect(result.events).toContainEqual(expect.objectContaining({ type: "text-delta", delta: "MCP result: Fixture note 2 recorded." }));
  expect(result.trace.summary.status).toBe("completed");
});

test("waits for all MCP approvals in a step before executing approved tools", async () => {
  const callLog = join(tempDir, "calls");
  configure(fixture({ env: { MCP_FIXTURE_START_LOG: startLog, MCP_FIXTURE_CALL_LOG: callLog } }));
  const run = await start("mcp write parallel");
  const [second, first] = await vi.waitFor(async () => {
    const current = await snapshot(run);
    expect(current.approvals).toHaveLength(2);
    return current.approvals;
  });
  expect((await decideTool(run, first.id, { decision: "approve", idempotencyKey: "approve" })).status).toBe(200);
  expect((await snapshot(run)).activeRun?.status).toBe("awaiting_approval");
  expect(existsSync(callLog)).toBe(false);
  expect((await decideTool(run, second.id, { decision: "reject", idempotencyKey: "reject" })).status).toBe(200);
  const result = await finish(run);
  expect(result.events.filter(({ type }) => type === "tool-output-available")).toHaveLength(2);
  expect(readFileSync(callLog, "utf8")).toBe("write_note\n");
  expect(result.trace.summary).toMatchObject({ status: "completed", stepCount: 2 });
});

test.each([
  { mode: "isError", code: "isError", error: "MCP 工具返回错误。", reply: "Fixture soft failure." },
  { mode: "timeout", code: "timeout", error: "MCP 服务请求超时。", reply: "MCP 服务请求超时。" },
  { mode: "stale", code: "unavailable", error: "MCP 服务不可用。", reply: "MCP 服务不可用。" },
])("feeds an approved MCP tool's $mode failure back to the model", async ({ mode, code, error, reply }) => {
  const callLog = join(tempDir, "calls");
  configure(fixture({ callToolTimeoutMs: 200, env: { MCP_FIXTURE_START_LOG: startLog, MCP_FIXTURE_CALL_LOG: callLog } }));
  const run = await start(`mcp fail ${mode === "stale" ? "isError" : mode}`);
  const pending = await pendingApproval(run);
  if (mode === "stale") {
    configure(fixture({ enabled: false }));
    await mcpClientManager.refresh();
  }
  expect((await decideTool(run, pending.id, { decision: "approve", idempotencyKey: "fail" })).status).toBe(200);
  const result = await finish(run);
  expect((await snapshot(run)).approvals).toMatchObject([{ id: pending.id, status: "approved" }]);
  expect(result.trace.summary).toMatchObject({ runId: run.runId, status: "completed" });
  expect(result.trace.spans.filter(({ toolCallId }) => toolCallId === pending.toolCallId)).toMatchObject([
    { kind: "tool", status: "approved", approvalWaitMs: expect.any(Number) },
    { kind: "tool", status: "failed", durationMs: expect.any(Number), error },
  ]);
  expect(result.events).toEqual(expect.arrayContaining([
    expect.objectContaining({ type: "tool-output-available", output: expect.objectContaining({ status: "error", code, error }) }),
    expect.objectContaining({ type: "text-delta", delta: "MCP error: " + reply }),
  ]));
  if (mode === "stale") expect(existsSync(callLog)).toBe(false);
  else expect(readFileSync(callLog, "utf8")).toBe("fail_tool\n");
});

test("stops an approved MCP tool in flight without rewriting the approval", async () => {
  const callLog = join(tempDir, "calls");
  configure(fixture({ env: { MCP_FIXTURE_START_LOG: startLog, MCP_FIXTURE_CALL_LOG: callLog } }));
  const run = await start("mcp fail timeout");
  const pending = await pendingApproval(run);
  expect((await decideTool(run, pending.id, { decision: "approve", idempotencyKey: "stop" })).status).toBe(200);
  await vi.waitFor(() => expect(readFileSync(callLog, "utf8")).toBe("fail_tool\n"));
  const response = await stop(new Request("http://local", {
    method: "POST", body: JSON.stringify({ runId: run.runId }),
  }), { params: Promise.resolve({ id: run.id }) });
  expect(response.status).toBe(204);
  const result = await finish(run);
  expect(result.trace.summary.status).toBe("stopped");
  expect(result.trace.spans.filter(({ toolCallId }) => toolCallId === pending.toolCallId)).toMatchObject([
    { status: "approved", approvalWaitMs: expect.any(Number) },
    { status: "stopped", durationMs: expect.any(Number) },
  ]);
  expect((await snapshot(run)).approvals).toMatchObject([{ id: pending.id, status: "approved" }]);
  expect(result.events.some(({ type }) => type === "tool-output-available" || type === "text-delta")).toBe(false);
});

test("does not replay an approved MCP call when the server crashes after receiving it", async () => {
  const callLog = join(tempDir, "calls");
  const crashMarker = join(tempDir, "crashed");
  configure(fixture({ env: {
    MCP_FIXTURE_START_LOG: startLog, MCP_FIXTURE_CALL_LOG: callLog, MCP_FIXTURE_CRASH_MARKER: crashMarker,
  } }));
  const run = await start("mcp crash");
  const pending = await pendingApproval(run);
  expect((await decideTool(run, pending.id, { decision: "approve", idempotencyKey: "crash" })).status).toBe(200);
  const result = await finish(run);
  expect(existsSync(crashMarker)).toBe(true);
  expect(readFileSync(callLog, "utf8")).toBe("crash_once\n");
  expect((await snapshot(run)).approvals).toMatchObject([{ id: pending.id, status: "approved" }]);
  expect(result.trace.spans).toContainEqual(expect.objectContaining({ toolCallId: pending.toolCallId, status: "failed" }));
  expect(result.events).toContainEqual(expect.objectContaining({
    type: "tool-output-available", output: expect.objectContaining({ status: "error", code: "closed" }),
  }));
  expect(result.events).toContainEqual(expect.objectContaining({ type: "text-delta", delta: "MCP error: MCP 服务连接已断开。" }));
  expect(result.trace.summary.status).toBe("completed");
});

test.each(["failed spawn", "discovery timeout"])("isolates %s from both built-in and healthy MCP tools", async (failure) => {
  const broken = failure === "failed spawn" ? { command: join(tempDir, "missing-command") } : {
    env: { MCP_FIXTURE_START_LOG: startLog, MCP_FIXTURE_LIST_TIMEOUT: "1" }, listToolsTimeoutMs: 300,
  };
  configure(fixture({ id: "broken", ...broken }), fixture({ approval: "never" }));
  const builtIn = await finish(await start("search library draft"));
  expect(builtIn.events).toContainEqual(expect.objectContaining({ type: "tool-output-available", output: [] }));
  expect(builtIn.trace.summary.status).toBe("completed");
  const healthy = await finish(await start("mcp lookup draft"));
  expect(healthy.events).toContainEqual(expect.objectContaining({ type: "text-delta", delta: "MCP result: Fixture document: draft" }));
  expect(healthy.trace.summary.status).toBe("completed");
});

test.each([undefined, "  ", "[invalid-fixture-config"])("keeps built-in tools with MCP_SERVERS=%s", async (source) => {
  vi.stubEnv("MCP_SERVERS", source);
  const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
  try {
    const result = await finish(await start("search library draft"));
    expect(result.trace.summary.status).toBe("completed");
    expect(result.events).toContainEqual(expect.objectContaining({ type: "tool-output-available", output: [] }));
    expect(existsSync(startLog)).toBe(false);
    if (source === "[invalid-fixture-config") {
      expect(log).toHaveBeenCalledWith("MCP_SERVERS 配置无效，请检查服务端 MCP 服务目录。");
      expect((await mcpStatus()).status).toBe(503);
    } else {
      expect(log).not.toHaveBeenCalled();
    }
  } finally {
    log.mockRestore();
  }
});

test("rejects a stale auto-approved tool after the server catalog is replaced", async () => {
  const callLog = join(tempDir, "calls");
  const server = fixture({ approval: "never", env: { MCP_FIXTURE_START_LOG: startLog, MCP_FIXTURE_CALL_LOG: callLog } });
  configure(server);
  const { signal } = new AbortController();
  const { definitions } = await discoverMcpRunTools({}, signal);
  const definition = definitions.mcp__fixture__lookup_doc;
  expect(await asSchema(definition.inputSchema).jsonSchema).toMatchObject({
    type: "object", properties: { query: { type: "string" } },
  });

  configure({ ...server, approval: "always" });
  await mcpClientManager.refresh();
  const result = await definition.execute?.({ query: "draft" }, { toolCallId: "lookup", messages: [], abortSignal: signal });
  expect(result).toMatchObject({ status: "error", code: "unavailable" });
  expect(existsSync(callLog)).toBe(false);
});

test("routes sanitized names to original tools and omits names that collide", async () => {
  const callLog = join(tempDir, "calls");
  const longName = "lookup".repeat(20);
  configure(fixture({
    autoApproveTools: ["lookup:manual"],
    env: {
      MCP_FIXTURE_START_LOG: startLog, MCP_FIXTURE_CALL_LOG: callLog,
      MCP_FIXTURE_LOOKUP_NAMES: JSON.stringify(["lookup/doc", "lookup.doc", "lookup:manual", longName]),
    },
  }));
  const { signal } = new AbortController();
  const builtIns = { mcp__fixture__echo_large: tool({ inputSchema: jsonSchema({ type: "object" }) }) };
  const { definitions, metadata } = await discoverMcpRunTools(builtIns, signal);
  expect(definitions).not.toHaveProperty("mcp__fixture__lookup_doc");
  expect(definitions).not.toHaveProperty("mcp__fixture__echo_large");
  expect(metadata.get("mcp__fixture__lookup_manual")).toEqual({
    serverId: "fixture", serverName: "Fixture", toolName: "lookup:manual", requiresApproval: false,
  });
  const longKey = [...metadata].find(([, target]) => target.toolName === longName)?.[0];
  expect(longKey).toMatch(/^mcp__fixture__[A-Za-z0-9_-]{1,50}$/);
  expect(longKey!.length).toBeLessThanOrEqual(64);
  expect([...(await discoverMcpRunTools(builtIns, signal)).metadata.keys()]).toContain(longKey);
  const result = await definitions.mcp__fixture__lookup_manual.execute?.({ query: "draft" }, {
    toolCallId: "lookup", messages: [], abortSignal: signal,
  });
  expect(result).toMatchObject({ status: "ok", toolName: "lookup:manual", text: "Fixture document: draft" });
  expect(readFileSync(callLog, "utf8")).toBe("lookup:manual\n");
});
