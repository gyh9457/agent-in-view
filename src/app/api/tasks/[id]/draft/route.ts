import { taskService } from "@/lib/agent/task-service";
import { handle, nonnegativeInteger, requestBody, requiredText, type TaskRoute } from "@/lib/http";

export function POST(request: Request, { params }: TaskRoute) {
  return handle(async () => {
    const { id } = await params;
    const body = await requestBody(request);
    const recovery = taskService().store.edit(id, nonnegativeInteger(body.draftVersion, "draftVersion"), {
      title: requiredText(body.title, "title", 200),
      markdown: requiredText(body.markdown, "markdown", 80_000),
    });
    return Response.json(recovery);
  });
}
