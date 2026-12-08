import { taskService } from "@/lib/agent/task-service";
import { handle, requestBody, requiredText, type TaskRoute } from "@/lib/http";
import { runStream } from "@/lib/stream/response";

export function POST(request: Request, { params }: TaskRoute) {
  return handle(async () => {
    const { id } = await params;
    const input = await requestBody(request);
    const prompt = {
      id: requiredText(input.messageId, "messageId", 128),
      text: requiredText(input.text, "text", 3000),
    };
    const service = taskService();
    const { runId, disconnect } = service.start(id, prompt);
    return runStream(service, id, runId, 0, request.signal, disconnect);
  });
}
