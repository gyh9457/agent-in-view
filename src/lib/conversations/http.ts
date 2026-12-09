import type { ZodType } from "zod";

export class RequestError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export type ConversationRoute = { params: Promise<{ id: string }> };

export async function handle(action: () => Response | Promise<Response>) {
  try {
    return await action();
  } catch (error) {
    if (error instanceof RequestError) return Response.json({ error: error.message }, { status: error.status });
    console.error("Conversation request failed", error);
    return Response.json({ error: "服务器暂时无法处理请求。" }, { status: 500 });
  }
}

export async function readBody<T>(request: Request, schema: ZodType<T>): Promise<T> {
  const parsed = schema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) throw new RequestError(400, "请求参数无效。");
  return parsed.data;
}
