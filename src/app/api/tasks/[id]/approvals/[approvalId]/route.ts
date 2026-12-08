import { taskService } from "@/lib/agent/task-service";
import { handle, nonnegativeInteger, requestBody, requiredText } from "@/lib/http";
import { TaskProblem } from "@/lib/problem";

export function POST(request: Request, { params }: { params: Promise<{ id: string; approvalId: string }> }) {
  return handle(async () => {
    const { id, approvalId } = await params;
    const body = await requestBody(request);
    if (body.decision !== "approve" && body.decision !== "reject") throw new TaskProblem(400, "请选择确认保存或拒绝。");
    if (typeof body.contentHash !== "string") throw new TaskProblem(400, "contentHash 必须是文本。");
    return Response.json(taskService().store.decide(id, approvalId, {
      decision: body.decision,
      draftVersion: nonnegativeInteger(body.draftVersion, "draftVersion"),
      contentHash: body.contentHash,
      idempotencyKey: requiredText(body.idempotencyKey, "idempotencyKey", 128),
    }));
  });
}
