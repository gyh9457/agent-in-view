import { sendMessage } from "@/lib/conversations/contracts";
import { handleMutation, readBody, RequestError, type ConversationRoute } from "@/lib/conversations/http";
import { getModel } from "@/lib/conversations/model";
import { resolveModelProfile } from "@/lib/conversations/model-profiles";
import { getService } from "@/lib/conversations/runtime";

export function POST(request: Request, { params }: ConversationRoute) {
  return handleMutation(request, async () => {
    const { id } = await params;
    const { text, messageId, attachmentIds, modelId } = await readBody(request, sendMessage);
    const service = getService();
    const attachments = service.store.attachmentParts(attachmentIds);
    await service.reconcile(id);
    const conversation = service.store.getConversation(id);
    if (conversation.activeRunId) throw new RequestError(409, "此会话已有执行中的轮次。");
    const profile = resolveModelProfile(modelId ?? conversation.modelId, modelId !== undefined);
    const run = service.store.begin(id, text, messageId, attachments, profile);
    service.launch(run, getModel(profile), profile);
    return service.stream(id, run.id, 0, request.signal);
  });
}
