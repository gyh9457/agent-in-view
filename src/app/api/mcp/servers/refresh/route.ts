import { handleMutation } from "@/lib/conversations/http";
import { mcpClientManager } from "@/lib/mcp/client-manager";

export const runtime = "nodejs";

export function POST(request: Request) {
  return handleMutation(request, async () => Response.json({ servers: await mcpClientManager.refresh() }));
}
