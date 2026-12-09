import { handle, type ConversationRoute } from "@/lib/conversations/http";
import { getModel } from "@/lib/conversations/model";
import { getService } from "@/lib/conversations/runtime";

export function POST(_request: Request, { params }: ConversationRoute) {
  return handle(async () => {
    const { id } = await params;
    const model = await getModel();
    const service = getService();
    await service.reconcile(id);
    const run = service.store.begin(id);
    service.launch(run, model);
    return Response.json(run, { status: 202 });
  });
}
