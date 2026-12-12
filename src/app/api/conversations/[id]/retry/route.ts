import { retryRunInput } from "@/lib/conversations/contracts";
import { handleMutation, readBody, RequestError, type ConversationRoute } from "@/lib/conversations/http";
import { getModel } from "@/lib/conversations/model";
import { resolveModelProfile } from "@/lib/conversations/model-profiles";
import { getService } from "@/lib/conversations/runtime";

export function POST(request: Request, { params }: ConversationRoute) {
  return handleMutation(request, async () => {
    const { id } = await params;
    const { modelId } = request.body ? await readBody(request, retryRunInput) : {};
    const service = getService();
    await service.reconcile(id);
    const conversation = service.store.getConversation(id);
    if (conversation.activeRunId) throw new RequestError(409, "此会话已有执行中的轮次。");
    const profile = resolveModelProfile(modelId ?? conversation.modelId, modelId !== undefined);
    const run = service.store.begin(id, undefined, undefined, undefined, profile);
    service.launch(run, getModel(profile), profile);
    return Response.json(run, { status: 202 });
  });
}
