import { taskService } from "@/lib/agent/task-service";
import { handle, type TaskRoute } from "@/lib/http";

export function GET(_request: Request, { params }: TaskRoute) {
  return handle(async () => {
    const { id } = await params;
    return Response.json(taskService().recover(id), { headers: { "Cache-Control": "no-store" } });
  });
}
