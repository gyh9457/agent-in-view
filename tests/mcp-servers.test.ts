import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GET } from "@/app/api/mcp/servers/route";
import { POST } from "@/app/api/mcp/servers/refresh/route";
import { readMcpServers, type McpServerConfig } from "@/lib/mcp/config";
import { mcpClientManager } from "@/lib/mcp/client-manager";

const fixturePath = fileURLToPath(new URL("./fixtures/mcp-server.mjs", import.meta.url));
let tempDir: string;

beforeEach(() => {
  tempDir = mkdtempSync(join(tmpdir(), "agent-in-view-mcp-"));
});

afterEach(async () => {
  await mcpClientManager.closeAll();
  vi.unstubAllEnvs();
  rmSync(tempDir, { recursive: true, force: true });
});

function fixture(overrides: Partial<McpServerConfig> = {}) {
  return {
    id: "fixture", name: "Fixture", transport: "stdio", command: process.execPath, args: [fixturePath],
    cwd: tempDir,
    env: {
      MCP_FIXTURE_START_LOG: join(tempDir, "starts"),
      MCP_FIXTURE_CRASH_MARKER: join(tempDir, "crashed"),
      MCP_FIXTURE_SECRET: "fixture-secret-value",
    },
    ...overrides,
  };
}

function configure(...servers: ReturnType<typeof fixture>[]) {
  vi.stubEnv("MCP_SERVERS", JSON.stringify(servers));
}

function childPids() {
  return readFileSync(join(tempDir, "starts"), "utf8").trim().split("\n").map(Number);
}

describe("MCP server configuration", () => {
  it("defaults to an empty catalog when unset or blank", async () => {
    vi.stubEnv("MCP_SERVERS", undefined);
    expect(readMcpServers()).toEqual([]);
    const response = await GET();
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ servers: [] });
    vi.stubEnv("MCP_SERVERS", "  ");
    expect(readMcpServers()).toEqual([]);
  });

  it("accepts inline JSON and local JSON files with the same defaults", () => {
    configure(fixture());
    const [inline] = readMcpServers();
    expect(inline).toMatchObject({ enabled: true, approval: "always", autoApproveTools: [], listToolsTimeoutMs: 15_000, callToolTimeoutMs: 30_000 });
    const configPath = join(tempDir, "servers.json");
    writeFileSync(configPath, JSON.stringify([fixture()]));
    vi.stubEnv("MCP_SERVERS", configPath);
    expect(readMcpServers()).toEqual([inline]);
  });

  it.each([
    ["malformed JSON", "[fixture-private-data"],
    ["unreadable file", "missing-fixture-private-data.json"],
    ["duplicate ID", JSON.stringify([{ id: "duplicate", name: "Fixture", transport: "stdio", command: "ignored" }, { id: "duplicate", name: "Fixture", transport: "stdio", command: "ignored" }])],
    ["unknown field", JSON.stringify([{ id: "bad", name: "Fixture", transport: "stdio", command: "ignored", extra: true }])],
    ["invalid schema", JSON.stringify([{ id: "bad/id", name: "Fixture", transport: "stdio", command: "ignored", callToolTimeoutMs: 0 }])],
  ])("returns sanitized 503 responses for %s", async (_, source) => {
    vi.stubEnv("MCP_SERVERS", source);
    for (const response of [await GET(), await POST(new Request("http://local/api/mcp/servers/refresh", { method: "POST" }))]) {
      expect(response.status).toBe(503);
      expect(await response.json()).toEqual({ error: "MCP_SERVERS 配置无效，请检查服务端 MCP 服务目录。" });
    }
  });
});

describe("MCP server status", () => {
  it("lazily discovers tools over stdio and projects only public fields", async () => {
    configure(fixture({ autoApproveTools: ["write_note"] }));
    expect(existsSync(join(tempDir, "starts"))).toBe(false);

    const response = await GET();
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body).toEqual({ servers: [{
      id: "fixture", name: "Fixture", transport: "stdio", enabled: true,
      approval: "always", autoApproveTools: ["write_note"], status: "connected", error: null,
      tools: [
        { name: "lookup_doc", description: "Look up a fixture document.", requiresApproval: true },
        { name: "write_note", description: "Record a fixture note.", requiresApproval: false },
        { name: "echo_large", description: "Return a large mixed-content result.", requiresApproval: true },
        { name: "fail_tool", description: "Simulate a fixture failure.", requiresApproval: true },
        { name: "crash_once", description: "Crash once, then succeed after reconnecting.", requiresApproval: true },
      ],
    }] });
    expect(JSON.stringify(body)).not.toContain("fixture-secret-value");
    expect(childPids()).toHaveLength(1);
  });

  it("skips disabled servers and isolates a failed spawn from a healthy server", async () => {
    configure(
      fixture({ id: "disabled", enabled: false }),
      fixture({ id: "broken", command: join(tempDir, "fixture-secret-value") }),
      fixture({ approval: "never" }),
    );
    const response = await GET();
    const body = await response.json();
    expect(response.status).toBe(200);
    expect(body.servers).toMatchObject([
      { id: "disabled", status: "disabled", error: null, tools: [] },
      { id: "broken", status: "error", error: "无法连接 MCP 服务。", tools: [] },
      { id: "fixture", status: "connected", error: null },
    ]);
    expect(body.servers[2].tools.every((tool: { requiresApproval: boolean }) => !tool.requiresApproval)).toBe(true);
    expect(JSON.stringify(body)).not.toContain("fixture-secret-value");
    expect(childPids()).toHaveLength(1);
  });

  it("refreshes active and failed servers from updated config and closes replaced processes", async () => {
    configure(fixture(), fixture({ id: "broken", command: join(tempDir, "missing-command") }));
    expect((await (await GET()).json()).servers.map((server: { status: string }) => server.status)).toEqual(["connected", "error"]);
    const [oldPid] = childPids();

    configure(fixture(), fixture({ id: "broken", name: "Recovered" }));
    const response = await POST(new Request("http://local/api/mcp/servers/refresh", { method: "POST" }));
    expect(response.status).toBe(200);
    expect((await response.json()).servers).toMatchObject([
      { id: "fixture", status: "connected" },
      { id: "broken", name: "Recovered", status: "connected" },
    ]);
    expect(childPids()).toHaveLength(3);
    expect(() => process.kill(oldPid, 0)).toThrow(/ESRCH/);
    await mcpClientManager.closeAll();
    for (const pid of childPids()) expect(() => process.kill(pid, 0)).toThrow(/ESRCH/);
  });

  it("serves healthy tools while refresh is waiting for another server's discovery", async () => {
    const server = fixture();
    configure(server, fixture({ id: "slow", env: { ...server.env, MCP_FIXTURE_LIST_TIMEOUT: "1" }, listToolsTimeoutMs: 1_000 }));
    const refresh = POST(new Request("http://local/api/mcp/servers/refresh", { method: "POST" }));
    const call = mcpClientManager.callTool("fixture", "lookup_doc");
    const first = await Promise.race([refresh.then(() => "refresh"), call.then(() => "tool")]);
    expect((await (await refresh).json()).servers).toMatchObject([{ status: "connected" }, { status: "error" }]);
    await call;
    expect(first).toBe("tool");
  });

  it("preserves the active child when refresh rejects invalid configuration", async () => {
    configure(fixture());
    await mcpClientManager.listTools("fixture");
    const [pid] = childPids();

    vi.stubEnv("MCP_SERVERS", "[invalid");
    expect((await POST(new Request("http://local/api/mcp/servers/refresh", { method: "POST" }))).status).toBe(503);
    expect(() => process.kill(pid, 0)).not.toThrow();

    configure(fixture());
    expect(await mcpClientManager.status()).toMatchObject([{ status: "connected" }]);
    expect(childPids()).toEqual([pid]);
  });
});

describe("MCP stdio operations", () => {
  it("shares one lazy connection across concurrent calls and reuses the child", async () => {
    configure(fixture());
    await Promise.all([
      mcpClientManager.listTools("fixture"),
      mcpClientManager.callTool("fixture", "lookup_doc", { query: "todo" }),
      mcpClientManager.callTool("fixture", "write_note", { text: "draft" }),
    ]);
    expect(await mcpClientManager.callTool("fixture", "write_note", { text: "revision" })).toMatchObject({
      content: [{ type: "text", text: "Fixture note 2 recorded." }],
    });
    expect(childPids()).toHaveLength(1);
  });

  it("reconnects once after a crash and reuses the replacement child", async () => {
    configure(fixture());
    expect(await mcpClientManager.callTool("fixture", "crash_once")).toMatchObject({
      content: [{ type: "text", text: "Fixture reconnected." }],
    });
    await mcpClientManager.listTools("fixture");
    expect(new Set(childPids()).size).toBe(2);
  });

  it("stops replaying after a second crash", async () => {
    const server = fixture();
    configure(fixture({ env: { ...server.env, MCP_FIXTURE_CRASH_MARKER: "" } }));
    await expect(mcpClientManager.callTool("fixture", "crash_once")).rejects.toThrow("MCP 服务连接已断开。");
    expect(await mcpClientManager.status()).toMatchObject([{ status: "error", tools: [] }]);
    expect(childPids()).toHaveLength(2);
  });

  it("enforces the call timeout without retrying or affecting other servers", async () => {
    configure(fixture({ callToolTimeoutMs: 100 }), fixture({ id: "healthy" }));
    await mcpClientManager.status();
    await expect(mcpClientManager.callTool("fixture", "fail_tool", { mode: "timeout" })).rejects.toThrow("MCP 服务请求超时。");
    expect(await mcpClientManager.status()).toMatchObject([{ status: "error" }, { status: "connected", error: null }]);
    expect(childPids()).toHaveLength(2);
  });

  it("enforces discovery's own timeout even with a longer call timeout", async () => {
    const server = fixture();
    configure(fixture({ env: { ...server.env, MCP_FIXTURE_LIST_TIMEOUT: "1" }, listToolsTimeoutMs: 500 }));
    expect(await mcpClientManager.status()).toMatchObject([{ status: "error", error: "MCP 服务请求超时。", tools: [] }]);
  });

  it("terminates a hung initialize on the discovery deadline and connects afresh on retry", async () => {
    const { env } = fixture();
    const marker = join(tempDir, "initialize-started");
    configure(fixture({
      env: { ...env, MCP_FIXTURE_INITIALIZE_HANG_ONCE: marker }, listToolsTimeoutMs: 750, callToolTimeoutMs: 15_000,
    }));

    const started = performance.now();
    await expect(mcpClientManager.listTools("fixture")).rejects.toMatchObject({ code: "timeout", message: "MCP 服务请求超时。" });
    expect(performance.now() - started).toBeLessThan(2_000);
    const hungPid = Number(readFileSync(marker, "utf8"));
    expect(childPids()).toEqual([hungPid]);
    expect(() => process.kill(hungPid, 0)).toThrow(/ESRCH/);

    expect(await mcpClientManager.listTools("fixture")).toHaveLength(5);
    expect(new Set(childPids()).size).toBe(2);
  });

  it("keeps an initializing child for other waiters and terminates it when the last waiter cancels", async () => {
    const { env } = fixture();
    const marker = join(tempDir, "initialize-started");
    configure(fixture({
      env: { ...env, MCP_FIXTURE_INITIALIZE_HANG_ONCE: marker }, listToolsTimeoutMs: 750, callToolTimeoutMs: 15_000,
    }));

    const controller = new AbortController();
    const call = mcpClientManager.callTool("fixture", "lookup_doc", {}, controller.signal);
    try {
      await expect(mcpClientManager.listTools("fixture")).rejects.toThrow("MCP 服务请求超时。");
      const hungPid = Number(readFileSync(marker, "utf8"));
      expect(childPids()).toEqual([hungPid]);
      expect(() => process.kill(hungPid, 0)).not.toThrow();

      controller.abort();
      await expect(call).rejects.toMatchObject({ code: "cancelled", message: "MCP 工具调用已取消。" });
      expect(() => process.kill(hungPid, 0)).toThrow(/ESRCH/);
    } finally {
      controller.abort();
      await call.catch(() => undefined);
    }
  });

  it("cancels a call and keeps the server usable", async () => {
    const { env } = fixture();
    const callLog = join(tempDir, "calls");
    configure(fixture({ env: { ...env, MCP_FIXTURE_CALL_LOG: callLog } }));
    await mcpClientManager.listTools("fixture");
    const controller = new AbortController();
    const pending = mcpClientManager.callTool("fixture", "fail_tool", { mode: "timeout" }, controller.signal);
    await vi.waitFor(() => expect(readFileSync(callLog, "utf8")).toBe("fail_tool\n"));
    controller.abort(new Error("fixture-secret-value"));
    await expect(pending).rejects.toThrow("MCP 工具调用已取消。");
    expect(await mcpClientManager.status()).toMatchObject([{ status: "connected", error: null }]);
    expect(childPids()).toHaveLength(1);
  });

  it("sanitizes RPC errors and preserves MCP result content", async () => {
    configure(fixture());
    await expect(mcpClientManager.callTool("fixture", "fail_tool", { mode: "error" })).rejects.toMatchObject({
      code: "call", message: "MCP 工具调用失败。",
    });
    await expect(mcpClientManager.callTool("fixture", "fail_tool", { mode: "isError" })).resolves.toMatchObject({ isError: true });
    const result = await mcpClientManager.callTool("fixture", "echo_large");
    expect(result.content).toEqual(expect.arrayContaining([
      { type: "text", text: "x".repeat(20_000) }, expect.objectContaining({ type: "image" }),
    ]));
    expect(childPids()).toHaveLength(1);
  });
});
