import { createBranch } from "@/lib/conversations/contracts";
import { handle, readBody, type ConversationRoute } from "@/lib/conversations/http";
import { getModel, hasModelConfiguration } from "@/lib/conversations/model";
import { getService } from "@/lib/conversations/runtime";

export function POST(request: Request, { params }: ConversationRoute) {
  return handle(async () => {
    const { id } = await params;
    const input = await readBody(request, createBranch);
    const service = getService();
    if (!hasModelConfiguration()) service.store.validateBranch(id, input);
    const model = await getModel();
    const { conversation, run } = service.store.branch(id, input);
    service.launch(run, model);
    return Response.json(conversation, { status: 201 });
  });
}
