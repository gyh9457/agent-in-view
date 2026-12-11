import { handle } from "@/lib/conversations/http";
import { mcpClientManager } from "@/lib/mcp/client-manager";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export function GET() {
  return handle(async () => Response.json({ servers: await mcpClientManager.status() }));
}
