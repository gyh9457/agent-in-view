import { taskService } from "@/lib/agent/task-service";
import { handle, requestBody } from "@/lib/http";
import { TaskProblem } from "@/lib/problem";
import { scenarios, type Scenario } from "@/lib/task";

export function POST(request: Request) {
  return handle(async () => {
    const { scenario } = await requestBody(request);
    if (scenario !== "live" && !scenarios.some(({ id }) => id === scenario)) throw new TaskProblem(400, "请选择有效的任务场景。");
    return Response.json(taskService().create(scenario as Scenario), { status: 201 });
  });
}
