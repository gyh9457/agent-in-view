import { TaskProblem } from "./problem";

export type TaskRoute = { params: Promise<{ id: string }> };

export async function handle(action: () => Promise<Response> | Response) {
  try {
    return await action();
  } catch (error) {
    if (error instanceof TaskProblem) return Response.json({ error: error.message }, { status: error.status });
    console.error("Task request failed", error);
    return Response.json({ error: "服务器暂时无法处理请求。" }, { status: 500 });
  }
}

export async function requestBody(request: Request): Promise<Record<string, unknown>> {
  const value: unknown = await request.json().catch(() => null);
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new TaskProblem(400, "请求必须包含 JSON 对象。");
  return value as Record<string, unknown>;
}

export function requiredText(value: unknown, field: string, limit: number) {
  if (typeof value !== "string" || !value.trim() || value.length > limit) {
    throw new TaskProblem(400, `${field} 必须是长度不超过 ${limit} 的非空文本。`);
  }
  return value;
}

export function nonnegativeInteger(value: unknown, field: string) {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) {
    throw new TaskProblem(400, `${field} 必须是非负整数。`);
  }
  return value;
}
