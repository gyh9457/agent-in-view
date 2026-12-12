import { createBranch } from "@/lib/conversations/contracts";
import { handleMutation, readBody, type ConversationRoute } from "@/lib/conversations/http";
import { getModel } from "@/lib/conversations/model";
import { resolveModelProfile } from "@/lib/conversations/model-profiles";
import { getService } from "@/lib/conversations/runtime";

export function POST(request: Request, { params }: ConversationRoute) {
  return handleMutation(request, async () => {
    const { id } = await params;
    const input = await readBody(request, createBranch);
    const service = getService();
    const { conversation, run, profile } = service.store.branch(id, input,
      (modelId) => resolveModelProfile(modelId, input.modelId !== undefined));
    service.launch(run, getModel(profile), profile);
    return Response.json(conversation, { status: 201 });
  });
}
