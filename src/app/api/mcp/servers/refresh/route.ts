import { handle } from "@/lib/conversations/http";
import { mcpClientManager } from "@/lib/mcp/client-manager";

export const runtime = "nodejs";

export function POST() {
  return handle(async () => Response.json({ servers: await mcpClientManager.refresh() }));
}
