import { sendMessage } from "@/lib/conversations/contracts";
import { handle, readBody, type ConversationRoute } from "@/lib/conversations/http";
import { getModel } from "@/lib/conversations/model";
import { getService } from "@/lib/conversations/runtime";

export function POST(request: Request, { params }: ConversationRoute) {
  return handle(async () => {
    const { id } = await params;
    const { text, messageId, attachmentIds } = await readBody(request, sendMessage);
    const service = getService();
    const attachments = service.store.attachmentParts(attachmentIds);
    const model = await getModel();
    await service.reconcile(id);
    const run = service.store.begin(id, text, messageId, attachments);
    service.launch(run, model);
    return service.stream(id, run.id, 0, request.signal);
  });
}
