import { readFileSync } from "node:fs";
import { z } from "zod";
import { RequestError } from "@/lib/conversations/http";

const serverConfig = z.strictObject({
  id: z.string().regex(/^[a-zA-Z0-9_-]{1,32}$/),
  name: z.string().trim().min(1),
  transport: z.literal("stdio"),
  command: z.string().refine((command) => command.trim().length > 0),
  args: z.array(z.string()).default([]),
  env: z.record(z.string(), z.string()).default({}),
  cwd: z.string().optional(),
  enabled: z.boolean().default(true),
  approval: z.enum(["always", "never"]).default("always"),
  autoApproveTools: z.array(z.string()).default([]),
  listToolsTimeoutMs: z.number().int().positive().default(15_000),
  callToolTimeoutMs: z.number().int().positive().default(30_000),
});

const catalogConfig = z.array(serverConfig).refine((servers) =>
  new Set(servers.map(({ id }) => id)).size === servers.length);

export type McpServerConfig = z.infer<typeof serverConfig>;

export function readMcpServers(): McpServerConfig[] {
  const source = process.env.MCP_SERVERS?.trim();
  if (!source) return [];
  try {
    return catalogConfig.parse(JSON.parse(source.startsWith("[") ? source : readFileSync(source, "utf8")));
  } catch {
    throw new RequestError(503, "MCP_SERVERS 配置无效，请检查服务端 MCP 服务目录。");
  }
}

export function requiresMcpApproval(server: McpServerConfig, toolName: string): boolean {
  return !(server.approval === "never" || server.autoApproveTools.includes(toolName));
}
