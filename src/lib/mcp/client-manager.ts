import { addAbortListener } from "node:events";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { ErrorCode, McpError, type Tool } from "@modelcontextprotocol/sdk/types.js";
import { readMcpServers, requiresMcpApproval, type McpServerConfig } from "./config";

export type PublicMcpServerStatus = Pick<McpServerConfig,
  "id" | "name" | "transport" | "enabled" | "approval" | "autoApproveTools"
> & {
  status: "connected" | "disconnected" | "error" | "disabled";
  error: string | null;
  tools: { name: string; description: string; requiresApproval: boolean }[];
};

const messages = {
  unavailable: "MCP 服务不可用。",
  connect: "无法连接 MCP 服务。",
  closed: "MCP 服务连接已断开。",
  timeout: "MCP 服务请求超时。",
  list: "无法获取 MCP 工具清单。",
  call: "MCP 工具调用失败。",
  cancelled: "MCP 工具调用已取消。",
};

export class McpClientError extends Error {
  constructor(readonly code: keyof typeof messages) {
    super(messages[code]);
    this.name = "McpClientError";
  }
}

class ManagedTransport extends StdioClientTransport {
  closing?: Promise<void>;
  private closingPid: number | null = null;

  override close() {
    if (!this.closing) {
      this.closingPid = this.pid;
      // Client.connect also closes the transport when initialization fails.
      this.closing = super.close().finally(() => { this.closingPid = null; });
    }
    return this.closing;
  }

  killChild() {
    const pid = this.pid ?? this.closingPid;
    if (!pid) return;
    try { process.kill(pid, "SIGKILL"); } catch { /* The child may already have exited. */ }
  }
}

type Connection = {
  transport: ManagedTransport;
  ready: Promise<Client>;
  connected: boolean;
  crashed: boolean;
  waiters: number;
};

type ServerEntry = {
  config: McpServerConfig;
  error: string | null;
  tools: Tool[] | null;
  retired: boolean;
  connection?: Connection;
  discovery?: Promise<Tool[]>;
};

export type McpCallOptions = { retryAfterCrash?: boolean };

function createCatalog(configs: McpServerConfig[]): Map<string, ServerEntry> {
  return new Map(configs.map((config) => [config.id, {
    config, error: null, tools: null, retired: false,
  }]));
}

function boundedTimeout(timeout: number) {
  return Math.min(timeout, 2_147_483_647);
}

async function waitWithSignal<Result>(pending: Promise<Result>, signal: AbortSignal) {
  signal.throwIfAborted();
  let listener: ReturnType<typeof addAbortListener> | undefined;
  try {
    return await Promise.race([pending, new Promise<never>((_, reject) => {
      listener = addAbortListener(signal, () => reject(signal.reason));
    })]);
  } finally {
    listener?.[Symbol.dispose]();
  }
}

class McpClientManager {
  private entries?: Map<string, ServerEntry>;
  private readonly transports = new Set<ManagedTransport>();
  private lifecycle: Promise<unknown> = Promise.resolve();

  constructor() {
    const killChildren = () => {
      for (const transport of this.transports) transport.killChild();
    };
    process.once("exit", killChildren);
    for (const signal of ["SIGINT", "SIGTERM"] as const) {
      process.on(signal, function onSignal() {
        killChildren();
        if (process.listenerCount(signal) === 1) {
          // When there is no application signal handler, preserve Node's default exit behavior.
          process.off(signal, onSignal);
          process.kill(process.pid, signal);
        }
      });
    }
  }

  private catalog() {
    this.entries ??= createCatalog(readMcpServers());
    return this.entries;
  }

  private entry(serverId: string) {
    const entry = this.catalog().get(serverId);
    if (!entry?.config.enabled) throw new McpClientError("unavailable");
    return entry;
  }

  private connect(entry: ServerEntry): Connection {
    if (entry.connection) return entry.connection;
    const { command, args, env, cwd, listToolsTimeoutMs, callToolTimeoutMs } = entry.config;
    const transport = new ManagedTransport({ command, args, env, cwd, stderr: "ignore" });
    const client = new Client({ name: "agent-in-view", version: "0.1.0" });
    this.transports.add(transport);

    const connection: Connection = {
      transport,
      connected: false,
      crashed: false,
      waiters: 0,
      ready: client.connect(transport, { timeout: boundedTimeout(Math.max(listToolsTimeoutMs, callToolTimeoutMs)) }).then(() => {
        connection.connected = true;
        return client;
      }).catch(async (error: unknown) => {
        await transport.close();
        this.transports.delete(transport);
        if (entry.connection === connection) entry.connection = undefined;
        throw error;
      }),
    };
    client.onclose = () => {
      connection.crashed = !transport.closing;
      if (entry.connection !== connection) return;
      entry.connection = undefined;
      entry.tools = null;
      if (connection.crashed) {
        this.transports.delete(transport);
        entry.error = messages.closed;
      }
    };
    entry.connection = connection;
    return connection;
  }

  private async waitForConnection(entry: ServerEntry, connection: Connection, signal: AbortSignal) {
    connection.waiters += 1;
    try {
      return await waitWithSignal(connection.ready, signal);
    } finally {
      connection.waiters -= 1;
      if (signal.aborted && !connection.connected && connection.waiters === 0 && entry.connection === connection) {
        entry.connection = undefined;
        const { transport } = connection;
        // Mark the shutdown intentional before killing a child that may ignore stdin closure.
        const closed = transport.close();
        transport.killChild();
        await closed;
        this.transports.delete(transport);
      }
    }
  }

  private discover(entry: ServerEntry): Promise<Tool[]> {
    if (entry.discovery) return entry.discovery;
    entry.discovery = this.request(entry, "list", async (client, options, connection) => {
      const tools: Tool[] = [];
      const cursors = new Set<string>();
      let cursor: string | undefined;
      do {
        const page = await client.listTools({ cursor }, options);
        tools.push(...page.tools);
        cursor = page.nextCursor;
        if (cursor === undefined) break;
        if (cursors.has(cursor)) throw new McpClientError("list");
        cursors.add(cursor);
      } while (true);
      if (entry.connection === connection) entry.tools = tools;
      return tools;
    }).finally(() => { entry.discovery = undefined; });
    return entry.discovery;
  }

  private async request<Result>(
    entry: ServerEntry,
    operation: "list" | "call",
    execute: (client: Client, options: { signal: AbortSignal; timeout: number }, connection: Connection) => Promise<Result>,
    callerSignal?: AbortSignal,
    retryAfterCrash = true,
  ): Promise<Result> {
    if (callerSignal?.aborted) throw new McpClientError("cancelled");
    const timeout = boundedTimeout(operation === "list" ? entry.config.listToolsTimeoutMs : entry.config.callToolTimeoutMs);
    const controller = new AbortController();
    const { signal } = controller;
    const timer = setTimeout(() => controller.abort(), timeout).unref();
    const cancellation = callerSignal && addAbortListener(callerSignal, () => controller.abort());
    try {
      let retry = retryAfterCrash;
      for (;;) {
        if (entry.retired) throw new McpClientError("closed");
        const connection = this.connect(entry);
        try {
          const client = await this.waitForConnection(entry, connection, signal);
          const result = await execute(client, { signal, timeout }, connection);
          if (entry.connection === connection) entry.error = null;
          return result;
        } catch (error) {
          if (callerSignal?.aborted) throw new McpClientError("cancelled");
          if (entry.retired) throw new McpClientError("closed");
          const timedOut = signal.aborted || (error instanceof McpError && error.code === ErrorCode.RequestTimeout);
          if (connection.crashed && retry && !timedOut) {
            retry = false;
            continue;
          }
          const connectionFailed = connection.crashed || !connection.connected;
          const code = timedOut ? "timeout" : connection.crashed ? "closed" : connectionFailed ? "connect" : operation;
          if ((timedOut || connectionFailed || operation === "list") && (!entry.connection || entry.connection === connection)) {
            entry.error = messages[code];
          }
          throw new McpClientError(code);
        }
      }
    } finally {
      clearTimeout(timer);
      cancellation?.[Symbol.dispose]();
    }
  }

  async listTools(serverId: string): Promise<Tool[]> {
    await this.lifecycle;
    return this.discover(this.entry(serverId));
  }

  async discoverForRun(signal: AbortSignal) {
    await waitWithSignal(this.lifecycle, signal);
    signal.throwIfAborted();
    const enabled = [...this.catalog().values()].filter(({ config }) => config.enabled);
    return waitWithSignal(Promise.all(enabled.map(async (entry) => ({
      server: entry.config,
      tools: entry.error === null && entry.tools !== null ? entry.tools : await this.discover(entry).catch(() => []),
    }))), signal);
  }

  async callTool(
    server: string | McpServerConfig, name: string, args: Record<string, unknown> = {}, signal?: AbortSignal,
    { retryAfterCrash }: McpCallOptions = {},
  ) {
    if (signal) await waitWithSignal(this.lifecycle, signal).catch(() => { throw new McpClientError("cancelled"); });
    else await this.lifecycle;
    const entry = this.entry(typeof server === "string" ? server : server.id);
    // A discovered tool's approval policy belongs to the catalog that exposed it.
    if (typeof server !== "string" && entry.config !== server) throw new McpClientError("unavailable");
    return this.request(entry, "call", (client, options) =>
      client.callTool({ name, arguments: args }, undefined, options), signal, retryAfterCrash);
  }

  async status(): Promise<PublicMcpServerStatus[]> {
    await this.lifecycle;
    return this.catalogStatus(this.catalog());
  }

  private async catalogStatus(entries: Map<string, ServerEntry>): Promise<PublicMcpServerStatus[]> {
    return Promise.all([...entries.values()].map(async (entry) => {
      const { id, name, transport, enabled, approval, autoApproveTools } = entry.config;
      if (enabled && entry.tools === null && entry.error === null) {
        await this.discover(entry).catch(() => undefined);
      }
      return {
        id, name, transport, enabled, approval, autoApproveTools: [...autoApproveTools],
        status: !enabled ? "disabled" : entry.error ? "error" : entry.connection?.connected ? "connected" : "disconnected",
        error: entry.error,
        tools: (entry.tools ?? []).map((tool) => ({
          name: tool.name,
          description: tool.description ?? "",
          requiresApproval: requiresMcpApproval(entry.config, tool.name),
        })),
      };
    }));
  }

  private schedule<Result>(update: () => Promise<Result>): Promise<Result> {
    const pending = this.lifecycle.then(update);
    this.lifecycle = pending.catch(() => undefined);
    return pending;
  }

  async refresh(): Promise<PublicMcpServerStatus[]> {
    const entries = await this.schedule(async () => {
      const updated = createCatalog(readMcpServers());
      await this.closeCatalog();
      this.entries = updated;
      return updated;
    });
    return this.catalogStatus(entries);
  }

  closeAll(): Promise<void> {
    return this.schedule(() => this.closeCatalog());
  }

  private async closeCatalog(): Promise<void> {
    const entries = this.entries;
    this.entries = undefined;
    for (const entry of entries?.values() ?? []) entry.retired = true;
    await Promise.all([...this.transports].map(async (transport) => {
      await transport.close();
      this.transports.delete(transport);
    }));
  }
}

const processCache = globalThis as typeof globalThis & { agentInViewMcpClientManager?: McpClientManager };
export const mcpClientManager = processCache.agentInViewMcpClientManager ??= new McpClientManager();
