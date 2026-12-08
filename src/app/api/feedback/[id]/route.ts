import { handle, type TaskRoute } from "@/lib/http";
import { TaskProblem } from "@/lib/problem";
import { feedback } from "@/lib/scenarios/feedback";

export function GET(_request: Request, { params }: TaskRoute) {
  return handle(async () => {
    const { id } = await params;
    const source = feedback.find((entry) => entry.id === id);
    if (!source) throw new TaskProblem(404, "找不到这条原始反馈。");
    return Response.json(source);
  });
}
