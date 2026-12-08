import { taskService } from "@/lib/agent/task-service";
import { handle, requestBody, requiredText, type TaskRoute } from "@/lib/http";

export function POST(request: Request, { params }: TaskRoute) {
  return handle(async () => {
    const { id } = await params;
    const input = await requestBody(request);
    return Response.json(taskService().retry(id, requiredText(input.runId, "runId", 128)));
  });
}
