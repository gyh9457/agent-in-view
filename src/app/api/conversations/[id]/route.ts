import { updateConversation } from "@/lib/conversations/contracts";
import { handle, handleMutation, readBody, RequestError, type ConversationRoute } from "@/lib/conversations/http";
import { resolveModelProfile } from "@/lib/conversations/model-profiles";
import { getService, getStore } from "@/lib/conversations/runtime";

export function GET(_request: Request, { params }: ConversationRoute) {
  return handle(async () => Response.json(await getService().recover((await params).id)));
}

export function PATCH(request: Request, { params }: ConversationRoute) {
  return handleMutation(request, async () => {
    const input = await readBody(request, updateConversation);
    const { id } = await params;
    const service = getService();
    if (input.modelId !== undefined) {
      await service.reconcile(id);
      if (service.store.getConversation(id).activeRunId) throw new RequestError(409, "执行轮次结束后才能切换模型。");
      resolveModelProfile(input.modelId, true);
    }
    return Response.json(service.store.update(id, input));
  });
}

export function DELETE(request: Request, { params }: ConversationRoute) {
  return handleMutation(request, async () => {
    const id = (await params).id;
    await getService().reconcile(id);
    getStore().remove(id);
    return new Response(null, { status: 204 });
  });
}
