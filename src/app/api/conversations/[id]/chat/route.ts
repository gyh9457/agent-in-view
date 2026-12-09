import { sendMessage } from "@/lib/conversations/contracts";
import { handle, readBody, type ConversationRoute } from "@/lib/conversations/http";
import { getModel } from "@/lib/conversations/model";
import { getService } from "@/lib/conversations/runtime";

export function POST(request: Request, { params }: ConversationRoute) {
  return handle(async () => {
    const { id } = await params;
    const { text, messageId } = await readBody(request, sendMessage);
    const model = await getModel();
    const service = getService();
    await service.reconcile(id);
    const run = service.store.begin(id, text, messageId);
    service.launch(run, model);
    return service.stream(id, run.id, 0, request.signal);
  });
}
