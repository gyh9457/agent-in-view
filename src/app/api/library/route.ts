import { taskService } from "@/lib/agent/task-service";
import { handle } from "@/lib/http";

export function GET() {
  return handle(() => Response.json(taskService().store.listLibrary(), { headers: { "Cache-Control": "no-store" } }));
}
