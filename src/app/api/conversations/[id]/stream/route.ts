import { runCursor } from "@/lib/conversations/contracts";
import { handle, RequestError, type ConversationRoute } from "@/lib/conversations/http";
import { getService } from "@/lib/conversations/runtime";

export function GET(request: Request, { params }: ConversationRoute) {
  return handle(async () => {
    const { id } = await params;
    const parsed = runCursor.safeParse(Object.fromEntries(new URL(request.url).searchParams));
    if (!parsed.success) throw new RequestError(400, "执行轮次游标无效。");
    const service = getService();
    await service.reconcile(id);
    return service.stream(id, parsed.data.runId, parsed.data.afterSeq, request.signal);
  });
}
