import { createHash } from "node:crypto";
import { jsonSchema, tool, type JSONSchema7, type ToolSet } from "ai";
import type { ContentBlock } from "@modelcontextprotocol/sdk/types.js";
import { RequestError } from "@/lib/conversations/http";
import { McpClientError, mcpClientManager, type McpCallOptions } from "./client-manager";
import { requiresMcpApproval, type McpServerConfig } from "./config";

export type McpToolMetadata = {
  serverId: string;
  serverName: string;
  toolName: string;
  requiresApproval: boolean;
};

const outputLimit = 16_000;
const truncationNotice = "\n[MCP 工具输出已截断]";

function blockText(block: ContentBlock): string {
  if (block.type === "text") return block.text;
  if (block.type === "resource" && "text" in block.resource) return block.resource.text;
  const mimeType = block.type === "resource" ? block.resource.mimeType : block.mimeType;
  return `[非文本内容: ${mimeType?.slice(0, 128) || block.type}]`;
}

function normalizeContent(content: ContentBlock[]) {
  let text = "";
  for (const [index, block] of content.entries()) {
    if (index > 0) text += "\n";
    text += blockText(block).slice(0, outputLimit + 1 - text.length);
    if (text.length > outputLimit) {
      const prefix = text.slice(0, outputLimit - truncationNotice.length).replace(/[\uD800-\uDBFF]$/, "");
      return { text: prefix + truncationNotice, truncated: true };
    }
  }
  return { text, truncated: false };
}

export async function executeMcpTool(
  server: McpServerConfig,
  toolName: string,
  input: Record<string, unknown>,
  signal: AbortSignal,
  options?: McpCallOptions,
) {
  const target = { serverId: server.id, serverName: server.name, toolName };
  try {
    const result = await mcpClientManager.callTool(server, toolName, input, signal, options);
    signal.throwIfAborted();
    const content = normalizeContent(Array.isArray(result.content) ? result.content : []);
    return result.isError === true
      ? { ...target, ...content, status: "error" as const, code: "isError", error: "MCP 工具返回错误。" }
      : { ...target, ...content, status: "ok" as const };
  } catch (error) {
    if (signal.aborted || (error instanceof McpClientError && error.code === "cancelled")) throw error;
    if (error instanceof McpClientError) {
      return { ...target, status: "error" as const, code: error.code, error: error.message };
    }
    return { ...target, status: "error" as const, error: "MCP 工具调用失败。" };
  }
}

function namespacedName(serverId: string, toolName: string) {
  const prefix = `mcp__${serverId}__`;
  const safeName = toolName.replace(/[^a-zA-Z0-9_-]/g, "_");
  const maxLength = 64 - prefix.length;
  if (safeName.length <= maxLength) return prefix + safeName;
  const digest = createHash("sha256").update(toolName).digest("hex").slice(0, 12);
  return prefix + safeName.slice(0, maxLength - digest.length - 1) + "_" + digest;
}

export async function discoverMcpRunTools(builtIns: ToolSet, signal: AbortSignal) {
  const definitions: ToolSet = {};
  const metadata = new Map<string, McpToolMetadata>();
  const approvalExecutors = new Map<string, (
    input: Record<string, unknown>, signal: AbortSignal,
  ) => ReturnType<typeof executeMcpTool>>();
  const reserved = new Set(Object.keys(builtIns));
  const catalog = await mcpClientManager.discoverForRun(signal).catch((error: unknown) => {
    if (!(error instanceof RequestError) || signal.aborted) throw error;
    console.error(error.message);
    return [];
  });
  for (const { server, tools } of catalog) {
    for (const discovered of tools) {
      const name = namespacedName(server.id, discovered.name);
      if (reserved.has(name)) {
        // Ambiguous names must never route to either server or tool.
        delete definitions[name];
        metadata.delete(name);
        approvalExecutors.delete(name);
        continue;
      }
      reserved.add(name);
      const target = {
        serverId: server.id, serverName: server.name, toolName: discovered.name,
        requiresApproval: requiresMcpApproval(server, discovered.name),
      };
      metadata.set(name, target);
      const schema = {
        description: discovered.description,
        inputSchema: jsonSchema<Record<string, unknown>>(discovered.inputSchema as JSONSchema7),
      };
      const execute = (input: Record<string, unknown>, signal: AbortSignal) => executeMcpTool(
        server, discovered.name, input, signal, { retryAfterCrash: !target.requiresApproval },
      );
      if (target.requiresApproval) {
        approvalExecutors.set(name, execute);
      }
      definitions[name] = target.requiresApproval ? tool(schema) : tool({
        ...schema,
        execute: (input, options) => execute(input, options.abortSignal ?? signal),
      });
    }
  }
  return { definitions, metadata, approvalExecutors };
}
