import { taskService } from "@/lib/agent/task-service";
import { handle, nonnegativeInteger, requiredText, type TaskRoute } from "@/lib/http";
import { TaskProblem } from "@/lib/problem";
import { runStream } from "@/lib/stream/response";

export function GET(request: Request, { params }: TaskRoute) {
  return handle(async () => {
    const { id } = await params;
    const query = new URL(request.url).searchParams;
    const afterSeq = nonnegativeInteger(Number(query.get("afterSeq") ?? "0"), "afterSeq");
    const service = taskService();
    const task = service.recover(id);
    const runId = query.get("runId") ?? task.snapshot.activeRunId;
    if (!runId) return new Response(null, { status: 204 });
    requiredText(runId, "runId", 128);
    if (task.snapshot.lastRunId !== runId) throw new TaskProblem(409, "执行轮次已改变，请先重新加载任务。");
    if (afterSeq > task.lastSeq) throw new TaskProblem(409, "续流游标超过当前任务进度。");
    if (!task.snapshot.activeRunId && afterSeq === task.lastSeq) return new Response(null, { status: 204 });
    return runStream(service, id, runId, afterSeq, request.signal);
  });
}
